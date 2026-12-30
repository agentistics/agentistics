/**
 * pricing-cache.ts — the last VALID price snapshot, on disk (PRECOS S2, spec §4 "Persistência").
 *
 *   <pricing dir>/cache/index.v1.json              which snapshot is current + per-source attempt state
 *   <pricing dir>/cache/snapshots/<snapshotId>.json  immutable snapshots (regenerable; GC keeps the newest few)
 *   <pricing dir>/pinned/<snapshotId>.json         a snapshot a persisted report refers to (NOT regenerable: it is
 *                                                  backed up, and nothing here ever deletes it)
 *
 * Rules, each one a real way to lose money or a report:
 *  - A write is a temp file + `rename`, so a crash or a full disk leaves the PREVIOUS file whole. A failed write
 *    throws; the caller keeps quoting from the snapshot it already holds.
 *  - A snapshot is trusted only when its content id re-derives from its rows (`snapshotIdOf`). A torn, edited
 *    or foreign file reads as "no cache" and the bundled table is used — never a half-read price.
 *  - Promotion is compare-and-swap on the index revision under a lock file, so two processes cannot both
 *    promote from the same base and lose one update.
 *  - GC removes only unreferenced cache snapshots; `pinned/` is never touched.
 *  - Nothing here prices anything and nothing here touches `MODEL_PRICING`.
 */
import {
  closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { snapshotIdOf, type PricingSnapshot, type PriceRow, type SourceState } from '@agentistics/core'

export interface SourceAttempt {
  lastAttemptAt?: string
  /** Consecutive failures: drives the 1h -> 6h -> 24h backoff. */
  failures?: number
  /** Earliest ISO instant of the next automatic attempt. */
  nextAttemptAt?: string
  /** Last explicit (manual) attempt: one per 5 minutes per source. */
  lastManualAt?: string
  etag?: string
  lastModified?: string
}

export interface CacheIndex {
  schemaVersion: 1
  revision: number
  current: string | null
  /** Newest last. */
  history: string[]
  attempts: Record<string, SourceAttempt>
}

export interface CacheIO {
  mkdir(path: string): void
  write(path: string, data: string): void
  rename(from: string, to: string): void
  read(path: string): string
  exists(path: string): boolean
  list(path: string): string[]
  remove(path: string): void
  /** `true` when the file exists and is older than `ms`. */
  olderThan(path: string, ms: number): boolean
  /** Create-exclusive; false when it already exists. */
  lock(path: string): boolean
}

export const nodeCacheIO: CacheIO = {
  mkdir: p => { mkdirSync(p, { recursive: true, mode: 0o700 }) },
  write: (p, d) => writeFileSync(p, d, { mode: 0o600 }),
  rename: (a, b) => renameSync(a, b),
  read: p => readFileSync(p, 'utf8'),
  exists: p => existsSync(p),
  list: p => { try { return readdirSync(p) } catch { return [] } },
  remove: p => { try { unlinkSync(p) } catch { /* already gone */ } },
  olderThan: (p, ms) => { try { return Date.now() - statSync(p).mtimeMs > ms } catch { return false } },
  lock: p => { try { closeSync(openSync(p, 'wx', 0o600)); return true } catch { return false } },
}

export const EMPTY_INDEX: CacheIndex = Object.freeze({ schemaVersion: 1, revision: 0, current: null, history: [], attempts: {} }) as CacheIndex

/** The only origins a cached snapshot may carry: a row of any other origin is not an accepted "last good". */
const ACCEPTED_KINDS = new Set<PriceRow['sourceKind']>(['official-api', 'official-file'])

/** A pin freezes what a report was computed from, so it may carry any origin the report used. */
const ANY_KIND = new Set<PriceRow['sourceKind']>(['official-api', 'official-file', 'bundled-manual', 'user-override'])

const KEEP_SNAPSHOTS = 5
const LOCK_STALE_MS = 60_000

let tmpCounter = 0
const tmpName = (path: string) => `${path}.tmp-${process.pid}-${++tmpCounter}`

export class RevisionConflict extends Error {
  constructor() { super('pricing-cache-revision-conflict') }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const idOk = (id: unknown): id is string => typeof id === 'string' && /^px-[0-9a-f]{16}$/.test(id)

/** Is `v` a snapshot we are willing to quote from? */
export function validSnapshot(v: unknown, expectedId?: string, kinds: ReadonlySet<PriceRow['sourceKind']> = ACCEPTED_KINDS): v is PricingSnapshot {
  if (!isObject(v) || v.schemaVersion !== 1 || !idOk(v.snapshotId)) return false
  if (!Number.isInteger(v.revision) || (v.revision as number) < 0) return false
  if (!isObject(v.rows) || !isObject(v.sources)) return false
  if (expectedId !== undefined && v.snapshotId !== expectedId) return false
  const rows = v.rows as Record<string, PriceRow>
  for (const row of Object.values(rows)) {
    if (!isObject(row) || !kinds.has(row.sourceKind as PriceRow['sourceKind'])) return false
  }
  return snapshotIdOf(rows) === v.snapshotId
}

export interface PricingCache {
  readonly dir: string
  loadIndex(): CacheIndex
  /** The current snapshot, or `null` (nothing cached, corrupt, or foreign) — the caller then uses bundled. */
  loadCurrent(): PricingSnapshot | null
  /**
   * Make `snapshot` current. `expectedRevision` is the index revision the caller built it from; a different
   * one throws {@link RevisionConflict}. Throws on any IO error and leaves the previous state intact.
   */
  promote(snapshot: PricingSnapshot, expectedRevision: number): CacheIndex
  /** Update one source's attempt bookkeeping without touching the snapshot. */
  recordAttempt(sourceId: string, patch: SourceAttempt, expectedRevision?: number): CacheIndex
  /** Persist new per-source states into the CURRENT snapshot's file (rows unchanged, id unchanged). */
  recordSourceState(states: Record<string, SourceState>): PricingSnapshot | null
  pin(snapshotId: string): string
  readPinned(snapshotId: string): PricingSnapshot | null
  listPinned(): string[]
  gc(): string[]
}

export function createPricingCache(dir: string, io: CacheIO = nodeCacheIO): PricingCache {
  const cacheDir = join(dir, 'cache')
  const snapDir = join(cacheDir, 'snapshots')
  const pinDir = join(dir, 'pinned')
  const indexPath = join(cacheDir, 'index.v1.json')
  const lockPath = join(cacheDir, 'write.lock')

  const atomicWrite = (path: string, data: string) => {
    const tmp = tmpName(path)
    try { io.write(tmp, data); io.rename(tmp, path) } catch (e) { io.remove(tmp); throw e }
  }

  const loadIndex = (): CacheIndex => {
    try {
      const j = JSON.parse(io.read(indexPath)) as unknown
      if (isObject(j) && j.schemaVersion === 1 && Number.isInteger(j.revision) && Array.isArray(j.history)
        && isObject(j.attempts) && (j.current === null || idOk(j.current))) {
        return { schemaVersion: 1, revision: j.revision as number, current: j.current as string | null,
          history: (j.history as unknown[]).filter(idOk), attempts: j.attempts as Record<string, SourceAttempt> }
      }
    } catch { /* absent or corrupt: start empty */ }
    return { ...EMPTY_INDEX, history: [], attempts: {} }
  }

  const readSnapshot = (path: string, id: string, kinds?: ReadonlySet<PriceRow['sourceKind']>): PricingSnapshot | null => {
    try {
      const j = JSON.parse(io.read(path)) as unknown
      return validSnapshot(j, id, kinds) ? j : null
    } catch { return null }
  }

  const withLock = <T,>(fn: () => T): T => {
    io.mkdir(cacheDir)
    if (!io.lock(lockPath)) {
      if (io.olderThan(lockPath, LOCK_STALE_MS)) { io.remove(lockPath); if (!io.lock(lockPath)) throw new RevisionConflict() }
      else throw new RevisionConflict()
    }
    try { return fn() } finally { io.remove(lockPath) }
  }

  const gcLocked = (index: CacheIndex): string[] => {
    const keep = new Set(index.history.slice(-KEEP_SNAPSHOTS))
    if (index.current) keep.add(index.current)
    const removed: string[] = []
    for (const f of io.list(snapDir)) {
      const id = f.endsWith('.json') ? f.slice(0, -5) : null
      if (id && idOk(id) && !keep.has(id)) { io.remove(join(snapDir, f)); removed.push(id) }
    }
    return removed
  }

  return {
    dir,
    loadIndex,
    loadCurrent() {
      const idx = loadIndex()
      return idx.current ? readSnapshot(join(snapDir, `${idx.current}.json`), idx.current) : null
    },
    promote(snapshot, expectedRevision) {
      if (!validSnapshot(snapshot)) throw new Error('pricing-cache-invalid-snapshot')
      return withLock(() => {
        const idx = loadIndex()
        if (idx.revision !== expectedRevision) throw new RevisionConflict()
        io.mkdir(snapDir)
        atomicWrite(join(snapDir, `${snapshot.snapshotId}.json`), JSON.stringify(snapshot))
        const history = [...idx.history.filter(h => h !== snapshot.snapshotId), snapshot.snapshotId]
        const next: CacheIndex = { ...idx, revision: idx.revision + 1, current: snapshot.snapshotId, history }
        atomicWrite(indexPath, JSON.stringify(next))
        gcLocked(next)
        return next
      })
    },
    recordAttempt(sourceId, patch, expectedRevision) {
      return withLock(() => {
        const idx = loadIndex()
        if (expectedRevision !== undefined && idx.revision !== expectedRevision) throw new RevisionConflict()
        const next: CacheIndex = { ...idx, revision: idx.revision + 1, attempts: { ...idx.attempts, [sourceId]: { ...idx.attempts[sourceId], ...patch } } }
        atomicWrite(indexPath, JSON.stringify(next))
        return next
      })
    },
    recordSourceState(states) {
      return withLock(() => {
        const idx = loadIndex()
        if (!idx.current) return null
        const path = join(snapDir, `${idx.current}.json`)
        const snap = readSnapshot(path, idx.current)
        if (!snap) return null
        const updated: PricingSnapshot = { ...snap, sources: { ...snap.sources, ...states } }
        atomicWrite(path, JSON.stringify(updated))
        return updated
      })
    },
    pin(snapshotId) {
      if (!idOk(snapshotId)) throw new Error('pricing-cache-bad-id')
      const dest = join(pinDir, `${snapshotId}.json`)
      if (io.exists(dest) && readSnapshot(dest, snapshotId, ANY_KIND)) return dest
      const snap = readSnapshot(join(snapDir, `${snapshotId}.json`), snapshotId, ANY_KIND)
      if (!snap) throw new Error('pricing-cache-snapshot-missing')
      io.mkdir(pinDir)
      atomicWrite(dest, JSON.stringify(snap))
      return dest
    },
    readPinned(snapshotId) {
      return idOk(snapshotId) ? readSnapshot(join(pinDir, `${snapshotId}.json`), snapshotId, ANY_KIND) : null
    },
    listPinned() {
      return io.list(pinDir).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)).filter(idOk)
    },
    gc() {
      return withLock(() => gcLocked(loadIndex()))
    },
  }
}
