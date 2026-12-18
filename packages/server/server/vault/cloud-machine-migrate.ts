/**
 * vault/cloud-machine-migrate.ts — moves the Cloud connection (identity, credential, audit queue) from the vault's data
 * key to the Cloud machine key, and back. Idempotent, safe at every crash point, reversible.
 *
 * PER FILE `k` (identity, credential, audit), legacy = `cloud-k.sealed` (vault key), machine = `cloud-k.machine.sealed`:
 *   1. no legacy file                       → nothing (the key is not even looked at).
 *   2. the key is not `os`                  → stop, touch nothing; ONE audit line per distinct reason (journal `skip`).
 *      THE PASS NEVER CREATES THE KEY (spec §3.1 "never at boot", T1 "only with a person present"): it only `look()`s. A
 *      key that does not exist yet is `key-absent`; it is created by the person's pairing/unlock gesture (`ready()`, which
 *      nothing on the migration path calls — a source lint pins it), and the pass after that gesture stages.
 *   3. open the legacy with the vault, seal with the machine key, write `machine` (tmp + fsync + rename), READ IT BACK,
 *      open it and compare the plaintext, then record `{legacy, machine}` ciphertext hashes in the journal.
 *   4. when every legacy-bearing kind is staged → audit `cloud.mk-migrated`, phase `staged`. THE LEGACY FILE STAYS.
 *   5. CONFIRMATION, in a LATER process than the one that last staged (`stagedBy`, REQUIRED): every journaled machine file
 *      opens by the key alone AND every legacy file still present is byte-identical to the one that was staged → audit
 *      `cloud.mk-confirmed`, THEN the legacy files are scrubbed — the only place they are ever deleted here except a
 *      leftover with the very content of a confirmed machine file — and the phase becomes `confirmed` (the hashes stay).
 *
 * A LEGACY COPY WRITTEN AFTER THE MACHINE COPY IS THE NEWER ONE (spec §3.4, the downgrade case): an older binary only knows
 * `cloud-k.sealed`, so a re-pairing done by it rewrites the legacy file and leaves the machine file exactly as the journal
 * recorded it. That shape — machine hash = journal, legacy hash ≠ journal — is never resolved in favour of the machine copy:
 * the confirmation refuses to scrub, a read answers the legacy copy (through the vault), and the next pass RE-STAGES the
 * legacy content over the stale machine file. A machine file that ALSO changed is a `conflict`: both are kept, audited.
 *
 * The journal is `<vault>/cloud-machine/migrate.json`: `{v, phase, files:{k:{legacy,machine}}, stagedBy, skip?, skips?,
 * confirmed?}` with phases idle → staging → staged → confirmed, and reverting → reverted. The hashes are of CIPHERTEXT
 * (never a plaintext, a kid or a path).
 *
 * THE AUTOMATIC REVERSAL (spec 3.3): `cloudSealedStore` refuses when a machine file exists and does not open — EXCEPT when
 * this journal says the kind is staged-unconfirmed (or mid-reversal), the machine file is byte-identical to the one the
 * migration recorded and the legacy file is the migrated one (never for `audit`) — or the legacy file is the newer one
 * (above). The fallback is a READ through the open vault; nothing is written.
 *
 * THE EXPLICIT REVERSAL (`revertPass`): with the vault open, every machine file is sealed back under the vault key (tmp +
 * verify + rename), then the machine file is scrubbed, then the keystore entry and the key's own files go (LAST), `opt-out`
 * is written so the migration does not redo it, and the journal says `reverted`. Everything is checked BEFORE anything
 * changes. A legacy copy that is not the migrated one is NEVER written over without comparing: if it holds the same content
 * it stays, if it is the newer pairing (above) it stays and the machine copy goes, otherwise the reversal refuses with
 * `conflict` (both kept, audited once). A kind the key cannot open is reversible when its machine file is still the one the journal recorded and a
 * legacy copy opens: then that copy holds at least what the machine file held (the migrated one, a newer one, or the one a
 * crashed reversal already rewrote and verified — which is how a reversal interrupted while the key went away still ends).
 *
 * SERIALISED WITH THE STORE: every pass, confirmation and reversal runs inside `withCloudFiles`, the same in-process queue
 * `cloudSealedStore.write/remove` take, so a store write (the audit outbox, a pairing) can never land between a step's read
 * and its write and be overwritten by older content. A store write of a machine file also moves the journal's recorded
 * machine hash (`journalAfterMachineWrite`, same queue), so the newer-legacy rule survives it.
 *
 * BETWEEN PROCESSES (accepted, B4): `migrate.lock` serialises the pass, the confirmation and the reversal with each other,
 * but the store's write/remove do NOT take it. The guarantee is the SINGLE VAULT HOLDER: only the service process opens the
 * vault and calls `cloudSealedStore` (clients seal through its socket), so the pass and every store write live in one
 * process and the in-process queue covers them. Two holders over one data dir (an old and a new service overlapping during
 * a restart) is outside it: a store write of the other process can be overwritten by a step in flight.
 *
 * This module holds NO writer and no import of the vault's I/O: every effect goes through the injected `MigrateIo` (the
 * real one — `secretFs` + `writeSealedBytes` + `scrubFile` — is bound in `machine-secrets-host.ts`, which also takes the
 * `migrate.lock`, registers the migrator and wraps the confirmation and the reversal in the lock). So the set of raw
 * writers and of modules that reach one does not grow.
 *
 * Audit: `{at, type, code?}` with `code` from the closed `CLOUD_MK_CODES`, once per change of reason (whole pass: `skip`;
 * per kind: `skips`). No value, path, kid, size, hash or stderr.
 */
import { createHash, randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { CLOUD_MACHINE_KINDS, type CloudMachineKind, cloudMachineSealedName, cloudPurpose, cloudSealedName } from '../data-dir'
import { CLOUD_MK_PROTECTOR_FILES, type CloudMachineKey, type CloudMkAuditType, type CloudMkCode } from './cloud-machine-key'

export const MIGRATE_JOURNAL = 'migrate.json'
export const OPT_OUT_FILE = 'opt-out'
const TMP_MARK = '.tmp-'

export type MigratePhase = 'idle' | 'staging' | 'staged' | 'confirmed' | 'reverting' | 'reverted'
export interface KindEntry { legacy: string; machine: string }
export interface MigrateJournal {
  v: 1
  phase: MigratePhase
  files: Partial<Record<CloudMachineKind, KindEntry>>
  /** Which PROCESS last staged something: the confirmation needs a different one. Random per process, never a pid. */
  stagedBy?: string
  /** The last reason the pass stopped without migrating, so a repeated pass does not repeat its audit line. */
  skip?: CloudMkCode
  /** The last reason each KIND was skipped (conflict, unreadable legacy, failed verify): audited once per change. */
  skips?: Partial<Record<CloudMachineKind, CloudMkCode>>
  confirmed?: string
}

// A random id of THIS process: the confirmation must run in a later one than the pass that staged.
let NONCE = randomBytes(8).toString('hex')
/** Test seam: this process becomes "a later process" for the confirmation rule. */
export function __cloudMkNewProcessForTests(): void { NONCE = randomBytes(8).toString('hex') }

// ── crash seam (like `__rekeyCrashAtForTests`) ─────────────────────────────────────────────────

// A test seam: the name of one point to throw at, once.
let _crashAt: string | null = null
// A test seam: every point reached since the last reset.
let _seen: string[] = []
/** Test seam: throw once at a named point. `null` disarms. */
export function __cloudMkCrashAt(point: string | null): void { _crashAt = point }
/** Test seam: every point reached since the last reset, in order — the crash matrix iterates it. */
export function __cloudMkPoints(): string[] { return [..._seen] }
export function __resetCloudMkForTests(): void { _crashAt = null; _seen = []; _unreadableAudited.clear() }
function crash(point: string): void {
  _seen.push(point)
  if (_crashAt === point) { _crashAt = null; throw new Error(`injected crash at ${point}`) }
}

// ── the in-process queue shared with the store ─────────────────────────────────────────────────

// The tail of the queue every step and every store write/remove of the three files runs behind (no value, a promise).
let _cloudFiles: Promise<unknown> = Promise.resolve()
/**
 * Run `fn` after everything queued before it, alone: the pass, the confirmation, the reversal and `cloudSealedStore`'s
 * writes of identity/credential/audit all go through here, so none of them reads a file, awaits, and writes over a change
 * another made meanwhile. Never nest it (a step never calls the store). IN-PROCESS ONLY (B4, accepted): the store does not
 * take `migrate.lock`; what makes this enough is that the single vault holder (the service) is the only process that
 * writes these files.
 */
export function withCloudFiles<T>(fn: () => Promise<T>): Promise<T> {
  const run = _cloudFiles.then(fn, fn)
  _cloudFiles = run.catch(() => undefined)
  return run
}

// ── dependencies ─────────────────────────────────────────────────────────────────────────────────

/** The disk, as whole gestures; the host binds the vault's own `secretFs` writer. */
export interface MigrateIo {
  lstat(path: string): Promise<{ mode: number; isSymlink?: boolean; isDir?: boolean } | null>
  read(path: string): Promise<Uint8Array | null>
  readdir(dir: string): Promise<string[]>
  /** Atomic private write: tmp + fsync + rename, 0600. */
  put(path: string, bytes: Uint8Array): Promise<void>
  /** Move aside, overwrite, unlink. A file that is not there is a no-op. */
  scrub(path: string): Promise<void>
}
export type LegacyOpen = { ok: true; plaintext: Uint8Array } | { ok: false }
/** The part of an OS protector a reversal needs: removing its keystore entry. */
export interface EntryRemover { readonly id: string; remove(record: never, kid: string): Promise<void> }

export interface MigrateDeps {
  io: MigrateIo
  /** The data dir holding `cloud-*.sealed` and `cloud-*.machine.sealed`. */
  dataDir: string
  /** `<vault>/cloud-machine`: the key's directory, the journal and the opt-out marker. */
  mkDir: string
  mk: CloudMachineKey
  vaultOpen: () => boolean
  sealLegacy: (purpose: string, plaintext: Uint8Array) => Promise<Uint8Array>
  openLegacy: (purpose: string, sealed: Uint8Array) => Promise<LegacyOpen>
  /** The OS protectors, to remove the keystore entry on a reversal. */
  protectors: () => EntryRemover[]
  /** The only audit door: a type and an enum code. */
  audit: (type: CloudMkAuditType, code?: CloudMkCode) => void
  lang: () => 'en' | 'pt'
  now: () => string
}

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && Buffer.from(a).equals(Buffer.from(b))
const purposeOf = (k: CloudMachineKind) => cloudPurpose(k)
const tooOpen = (mode: number) => (mode & 0o077) !== 0
type Mk = Parameters<CloudMachineKey['unseal']>[0]
const mkPurpose = (k: CloudMachineKind) => purposeOf(k) as Mk

async function readFileOf(d: Pick<MigrateDeps, 'io'>, path: string): Promise<{ bytes: Uint8Array; tooOpen: boolean } | null> {
  const st = await d.io.lstat(path)
  if (!st) return null
  const bytes = await d.io.read(path)
  return bytes ? { bytes, tooOpen: tooOpen(st.mode) } : null
}

/** PURE. The `sealedAt` a sealed file states about itself, in ms; `null` when the bytes are not a sealed file. */
function sealedAtMs(bytes: Uint8Array): number | null {
  try {
    const t = Date.parse((JSON.parse(new TextDecoder().decode(bytes)) as { sealedAt?: unknown }).sealedAt as string)
    return Number.isFinite(t) ? t : null
  } catch { return null }
}
/**
 * PURE. May a legacy copy that is not the journaled one be the NEWER pairing? Only when it was sealed no earlier than the
 * machine file it would win over. A replayed/restored OLD legacy copy (sealed before the machine file) and bytes that are
 * not a sealed file at all never are. `sealedAt` is not authenticated: this tells an accident (a stale copy) from a
 * re-pairing, it is not a defence against a local writer — who could equally replay an old machine file.
 */
export function legacyNotOlder(legacyBytes: Uint8Array, machineBytes: Uint8Array): boolean {
  const l = sealedAtMs(legacyBytes)
  if (l === null) return false
  const m = sealedAtMs(machineBytes)
  return m === null || l >= m
}

const journalPath = (mkDir: string) => join(mkDir, MIGRATE_JOURNAL)
const optOutPath = (mkDir: string) => join(mkDir, OPT_OUT_FILE)

const PHASES: readonly MigratePhase[] = ['idle', 'staging', 'staged', 'confirmed', 'reverting', 'reverted']
/** PURE. A journal's bytes, or `null` when absent or not ours. */
export function parseJournal(raw: Uint8Array | null): MigrateJournal | null {
  if (!raw) return null
  try {
    const j = JSON.parse(new TextDecoder().decode(raw)) as MigrateJournal
    return j && j.v === 1 && PHASES.includes(j.phase) && j.files && typeof j.files === 'object' ? j : null
  } catch { return null }
}
export async function readMigrateJournal(d: Pick<MigrateDeps, 'io' | 'mkDir'>): Promise<MigrateJournal | null> {
  return parseJournal(await d.io.read(journalPath(d.mkDir)))
}
async function writeJournal(d: Pick<MigrateDeps, 'io' | 'mkDir'>, j: MigrateJournal): Promise<void> {
  await d.io.put(journalPath(d.mkDir), new TextEncoder().encode(JSON.stringify(j) + '\n'))
}
/** Did the person (or a reversal) choose to keep the Cloud connection in the vault? The migration — and any pairing that creates the key — must honour it. */
export async function cloudMkOptedOut(d: Pick<MigrateDeps, 'io' | 'mkDir'>): Promise<boolean> {
  return (await d.io.lstat(optOutPath(d.mkDir))) !== null
}

/** Key states → the audit code of a pass that cannot run. `unsettled` after a `look()` = no key exists yet. */
const SKIP_BY_STATE: Record<string, CloudMkCode> = { unsettled: 'key-absent', none: 'key-none', unavailable: 'key-unavailable', denied: 'key-denied', lost: 'key-lost' }

// ── the pass ─────────────────────────────────────────────────────────────────────────────────────

export interface PassReport { wrote: boolean; staged: CloudMachineKind[]; skipped: { kind: CloudMachineKind | 'all'; code: CloudMkCode }[] }

/** Stage every legacy file under the machine key. Needs the vault open; the CALLER holds `migrate.lock`. Never throws except an injected crash. */
export function migratePass(d: MigrateDeps): Promise<PassReport> { return withCloudFiles(() => migrateNow(d)) }

async function migrateNow(d: MigrateDeps): Promise<PassReport> {
  const rep: PassReport = { wrote: false, staged: [], skipped: [] }
  if (await cloudMkOptedOut(d)) return rep
  const j: MigrateJournal = (await readMigrateJournal(d)) ?? { v: 1, phase: 'idle', files: {} }
  if (j.phase === 'reverting' || j.phase === 'reverted') return rep

  // A crash in the middle of a write leaves `<machine file>.tmp-<hex>`: sealed bytes, never plaintext; finished by removing it.
  const present = new Set(await d.io.readdir(d.dataDir).catch(() => [] as string[]))
  for (const k of CLOUD_MACHINE_KINDS) {
    for (const n of present) if (n.startsWith(cloudMachineSealedName(k) + TMP_MARK)) { await d.io.scrub(join(d.dataDir, n)); rep.wrote = true }
  }

  const legacy: Partial<Record<CloudMachineKind, { bytes: Uint8Array; tooOpen: boolean }>> = {}
  for (const k of CLOUD_MACHINE_KINDS) { const f = await readFileOf(d, join(d.dataDir, cloudSealedName(k))); if (f) legacy[k] = f }
  const kinds = CLOUD_MACHINE_KINDS.filter(k => legacy[k])
  if (kinds.length === 0) return rep
  if (!d.vaultOpen()) { rep.skipped.push({ kind: 'all', code: 'vault-locked' }); return rep }

  // NEVER `ready()`: the key is created only by a person's gesture (spec §3.1/T1). The pass looks, and waits for it.
  const status = await d.mk.look()
  if (status.state !== 'os') {
    const code = SKIP_BY_STATE[status.state] ?? 'key-unavailable'
    rep.skipped.push({ kind: 'all', code })
    if (j.skip !== code) { d.audit('cloud.mk-skipped', code); await writeJournal(d, { ...j, skip: code }); rep.wrote = true }
    return rep
  }

  let dirty = false // an entry changed: the journal is written and the confirmation must wait for a later process
  let skipsChanged = false
  const skipKind = (kind: CloudMachineKind, code: CloudMkCode) => {
    rep.skipped.push({ kind, code })
    if (j.skips?.[kind] !== code) { d.audit('cloud.mk-skipped', code); j.skips = { ...j.skips, [kind]: code }; skipsChanged = true }
  }

  for (const k of kinds) {
    const purpose = purposeOf(k)
    const L = legacy[k]!
    if (L.tooOpen) { skipKind(k, 'legacy-unreadable'); continue }
    const lo = await d.openLegacy(purpose, L.bytes)
    if (!lo.ok) { skipKind(k, 'legacy-unreadable'); continue }
    const mPath = join(d.dataDir, cloudMachineSealedName(k))
    const lPath = join(d.dataDir, cloudSealedName(k))
    const entry = j.files[k]
    const M = await readFileOf(d, mPath)
    if (M) {
      const mo = M.tooOpen ? null : await d.mk.unseal(mkPurpose(k), purpose, M.bytes)
      if (mo?.ok) {
        if (j.phase !== 'confirmed' && entry && entry.legacy === sha(L.bytes)) continue // already staged: nothing to do
        if (same(mo.plaintext, lo.plaintext)) {
          if (j.phase === 'confirmed') { await d.io.scrub(lPath); rep.wrote = true } // a leftover with the very content of the confirmed machine file
          else { j.files[k] = { legacy: sha(L.bytes), machine: sha(M.bytes) }; dirty = true } // staged, the crash came before the journal
          continue
        }
        // They differ. Only when the machine file is still the one the journal recorded is the legacy copy provably the
        // newer one (written after it — an older binary re-paired): then it is re-staged below. Otherwise neither is touched.
        if (!(entry && entry.machine === sha(M.bytes) && legacyNotOlder(L.bytes, M.bytes))) { skipKind(k, 'conflict'); continue }
      } else if (!(entry && entry.legacy === sha(L.bytes) && entry.machine === sha(M.bytes))) {
        // the machine file does not open: only the very copy this migration wrote, beside the very legacy it migrated, is replaced
        skipKind(k, 'conflict'); continue
      }
    }
    const sealed = await d.mk.seal(mkPurpose(k), purpose, lo.plaintext)
    if (!sealed.ok) { skipKind(k, 'key-unavailable'); continue }
    crash(`stage:sealed:${k}`)
    await d.io.put(mPath, sealed.sealed)
    rep.wrote = true
    crash(`stage:written:${k}`)
    const back = await readFileOf(d, mPath)
    const vo = back ? await d.mk.unseal(mkPurpose(k), purpose, back.bytes) : null
    if (!back || !vo?.ok || !same(vo.plaintext, lo.plaintext)) {
      await d.io.scrub(mPath)
      skipKind(k, 'verify-failed')
      continue
    }
    crash(`stage:verified:${k}`)
    j.files[k] = { legacy: sha(L.bytes), machine: sha(back.bytes) }
    j.stagedBy = NONCE
    j.phase = 'staging' // a kind (re)staged: the claim "everything is staged" is made again below, and confirmed again later
    delete j.confirmed
    delete j.skip
    if (j.skips) delete j.skips[k]
    await writeJournal(d, j)
    rep.wrote = true
    crash(`stage:journaled:${k}`)
    rep.staged.push(k)
  }

  const allStaged = kinds.every(k => j.files[k])
  if (allStaged && j.phase === 'staging') {
    d.audit('cloud.mk-migrated')
    crash('stage:audited')
    j.phase = 'staged'
    j.stagedBy = NONCE
    await writeJournal(d, j)
    rep.wrote = true
    crash('stage:phase')
  } else if (dirty) { // an entry recovered from disk (the crash fell between the rename and the journal)
    j.stagedBy = NONCE
    if (j.phase === 'idle') j.phase = 'staging'
    await writeJournal(d, j)
    rep.wrote = true
  } else if (skipsChanged) {
    await writeJournal(d, j)
    rep.wrote = true
  }
  return rep
}

// ── the confirmation ────────────────────────────────────────────────────────────────────────────

/** In a process other than the one that staged: when every journaled machine file opens by the key alone, scrub the legacy copies. The CALLER holds the lock. */
export function confirmPass(d: MigrateDeps): Promise<{ confirmed: boolean }> { return withCloudFiles(() => confirmNow(d)) }

async function confirmNow(d: MigrateDeps): Promise<{ confirmed: boolean }> {
  const j = await readMigrateJournal(d)
  // `stagedBy` is required: a staged claim that does not say which process made it proves no restart.
  if (!j || j.phase !== 'staged' || !j.stagedBy || j.stagedBy === NONCE) return { confirmed: false }
  const kinds = CLOUD_MACHINE_KINDS.filter(k => j.files[k])
  if (kinds.length === 0) return { confirmed: false }
  if ((await d.mk.look()).state !== 'os') return { confirmed: false }
  for (const k of kinds) {
    const M = await readFileOf(d, join(d.dataDir, cloudMachineSealedName(k)))
    if (!M || M.tooOpen) return { confirmed: false }
    const o = await d.mk.unseal(mkPurpose(k), purposeOf(k), M.bytes)
    if (!o.ok) return { confirmed: false }
    // A legacy copy that is not the one staged was written after it (an older binary re-paired): it is NEWER data. It is
    // never scrubbed here; the next pass re-stages it (and a read already answers it).
    const L = await readFileOf(d, join(d.dataDir, cloudSealedName(k)))
    if (L && sha(L.bytes) !== j.files[k]!.legacy) return { confirmed: false }
  }
  d.audit('cloud.mk-confirmed')
  crash('confirm:audited')
  for (const k of kinds) {
    await d.io.scrub(join(d.dataDir, cloudSealedName(k)))
    crash(`confirm:scrubbed:${k}`)
  }
  // The hashes stay: they are what tells a legacy copy that reappears later (a downgrade that re-paired) from a leftover.
  await writeJournal(d, { v: 1, phase: 'confirmed', files: j.files, confirmed: d.now() })
  crash('confirm:journal')
  return { confirmed: true }
}

// ── reads: when the legacy copy answers ──────────────────────────────────────────────────────────

/**
 * PURE. Does the legacy copy answer a read of `kind` instead of the machine file? Always only when the machine file is
 * byte-identical to the one the journal recorded (a machine file that changed since is the newest data: answered or refused,
 * never an older copy), and then:
 *  - the legacy file is NOT the one the journal recorded → it was written after the machine copy (spec §3.4, a downgrade
 *    that re-paired, or a reversal that already rewrote it): it is the newer one when it was sealed no earlier than the
 *    machine file (`legacyNotOlder`: a replayed old copy or junk never is) — every kind, any phase that has hashes;
 *  - it IS the recorded one → only for a machine file that does NOT open (`machineOpens` false), only before the
 *    confirmation or mid-reversal, never `audit` (spec §3.3, the automatic reversal).
 */
export function journalAllowsLegacy(journalBytes: Uint8Array | null, kind: CloudMachineKind, machineBytes: Uint8Array, legacyBytes: Uint8Array, machineOpens = false): boolean {
  const j = parseJournal(journalBytes)
  if (!j || j.phase === 'idle' || j.phase === 'reverted') return false
  const e = j.files[kind]
  if (!e || e.machine !== sha(machineBytes)) return false
  if (e.legacy !== sha(legacyBytes)) return legacyNotOlder(legacyBytes, machineBytes)
  return !machineOpens && kind !== 'audit' && (j.phase === 'staging' || j.phase === 'staged' || j.phase === 'reverting')
}
/**
 * PURE. The journal after the STORE wrote a machine file of `kind` (a re-pairing by this binary, the audit outbox): the
 * recorded machine hash follows the legitimate write, so "the machine file is the one the journal knows" stays true and a
 * legacy copy written after it is still recognised as the newer one (B2). `null` = nothing to record (no journal, no entry
 * for the kind, a phase without hashes, or already current). Called inside `withCloudFiles`, right after the write.
 */
export function journalAfterMachineWrite(journalBytes: Uint8Array | null, kind: CloudMachineKind, machineBytes: Uint8Array): Uint8Array | null {
  const j = parseJournal(journalBytes)
  if (!j || !(j.phase === 'staging' || j.phase === 'staged' || j.phase === 'confirmed')) return null
  const e = j.files[kind]
  const h = sha(machineBytes)
  if (!e || e.machine === h) return null
  j.files[kind] = { legacy: e.legacy, machine: h }
  return new TextEncoder().encode(JSON.stringify(j) + '\n')
}
// The (kind, legacy ciphertext hash) pairs a read already audited as unopenable: one audit line per copy, not per read.
const _unreadableAudited = new Set<string>()
/** A read found a newer-looking legacy copy that does not open with the vault open (B3): audit it ONCE per distinct copy. */
export function firstUnreadableLegacy(kind: CloudMachineKind, legacyBytes: Uint8Array): boolean {
  const key = `${kind}:${sha(legacyBytes)}`
  if (_unreadableAudited.has(key)) return false
  _unreadableAudited.add(key)
  return true
}
/** Where the journal lives, for the one reader outside this module (the sealed-file store). */
export const migrateJournalPath = journalPath

// ── the explicit reversal ────────────────────────────────────────────────────────────────────────

export type RevertResult = { ok: true; already?: boolean } | { ok: false; code: 'locked' | 'busy' | 'conflict' | 'not-reversible' | 'verify-failed'; sentence: string }
const S = {
  locked: { en: 'Unlock the vault first: moving the Cloud connection back needs it.', pt: 'Destrave o cofre primeiro: guardar a ligação com a Cloud de volta nele precisa disso.' },
  busy: { en: 'Another step is moving the Cloud connection right now. Try again in a moment.', pt: 'Outra etapa está mexendo na ligação com a Cloud agora. Tente de novo em instantes.' },
  conflict: { en: 'The Cloud connection was paired again by another version, so two different copies exist. Nothing was changed: open the vault again or reconnect to the Cloud, then try again.', pt: 'A ligação com a Cloud foi pareada de novo por outra versão, então existem duas cópias diferentes. Nada foi alterado: abra o cofre de novo ou reconecte à Cloud e tente outra vez.' },
  notReversible: { en: 'The Cloud connection cannot be moved back safely right now, so nothing was changed.', pt: 'A ligação com a Cloud não pode ser guardada de volta com segurança agora, então nada foi alterado.' },
  verify: { en: 'The copy kept in the vault did not read back correctly, so nothing was removed.', pt: 'A cópia guardada no cofre não foi lida de volta corretamente, então nada foi removido.' },
} as const
export const REVERT_SENTENCES = S

/** Remove the keystore entry and the key's own files (the LAST step of a reversal). */
async function forgetKey(d: MigrateDeps): Promise<void> {
  const raw = await d.io.read(join(d.mkDir, 'machine.json'))
  if (raw) {
    try {
      const m = JSON.parse(new TextDecoder().decode(raw)) as { kid?: string; wrapper?: { type: string } }
      const p = m.wrapper ? d.protectors().find(x => x.id === m.wrapper!.type) : undefined
      if (p && m.wrapper && typeof m.kid === 'string') await p.remove(m.wrapper as never, m.kid).catch(() => {})
    } catch { /* an unreadable meta names no entry */ }
  }
  for (const f of ['machine.json', 'machine.key', ...CLOUD_MK_PROTECTOR_FILES]) await d.io.scrub(join(d.mkDir, f))
  d.mk.dispose()
}

/** Move the Cloud connection back under the vault key and drop the machine key. The CALLER holds the lock. */
export function revertPass(d: MigrateDeps): Promise<RevertResult> { return withCloudFiles(() => revertNow(d)) }

/** A refusal is audited once per (kind, state of the two files) in a process: pressing the verb again must not grow the trail, and a refusal writes nothing to disk. */
function firstTime(d: MigrateDeps, k: CloudMachineKind, why: string, ...bytes: (Uint8Array | undefined)[]): boolean {
  const key = [d.dataDir, k, why, ...bytes.map(b => (b ? sha(b) : '-'))].join('|')
  if (_unreadableAudited.has(key)) return false
  _unreadableAudited.add(key)
  return true
}

async function revertNow(d: MigrateDeps): Promise<RevertResult> {
  const say = (k: keyof typeof S) => S[k][d.lang()]
  if (!d.vaultOpen()) return { ok: false, code: 'locked', sentence: say('locked') }
  const j: MigrateJournal = (await readMigrateJournal(d)) ?? { v: 1, phase: 'idle', files: {} }
  const optOut = await cloudMkOptedOut(d)
  const keyFiles = await Promise.all(['machine.json', 'machine.key', ...CLOUD_MK_PROTECTOR_FILES].map(f => d.io.lstat(join(d.mkDir, f))))
  const machineFiles = await Promise.all(CLOUD_MACHINE_KINDS.map(k => readFileOf(d, join(d.dataDir, cloudMachineSealedName(k)))))
  if (j.phase === 'reverted' && optOut && machineFiles.every(f => !f) && keyFiles.every(f => !f)) return { ok: true, already: true }

  const state = (await d.mk.look()).state
  // Preflight: every kind must be reversible BEFORE anything changes.
  const plan: { kind: CloudMachineKind; plain?: Uint8Array }[] = []
  for (const [i, k] of CLOUD_MACHINE_KINDS.entries()) {
    const M = machineFiles[i]
    if (!M) continue
    const o = state === 'os' && !M.tooOpen ? await d.mk.unseal(mkPurpose(k), purposeOf(k), M.bytes) : null
    const L = await readFileOf(d, join(d.dataDir, cloudSealedName(k)))
    const e = j.files[k]
    const lo = L && !L.tooOpen ? await d.openLegacy(purposeOf(k), L.bytes) : null
    if (o?.ok) {
      // No legacy copy, or the very one the migration staged: the machine copy is at least as new — it goes back.
      if (!L || (e && e.legacy === sha(L.bytes))) { plan.push({ kind: k, plain: o.plaintext }); continue }
      // Any OTHER legacy copy is never written over without comparing (B1). It already holds this content (a crashed
      // reversal rewrote it): it stays. It is the newer pairing (the machine file is still the journaled one and the legacy
      // copy was sealed no earlier): it stays and the machine copy goes. Otherwise there is no telling which is newer.
      if (lo?.ok && (same(lo.plaintext, o.plaintext) || (e && e.machine === sha(M.bytes) && legacyNotOlder(L.bytes, M.bytes)))) { plan.push({ kind: k }); continue }
      if (!lo?.ok) {
        // audited ONCE per change, like the conflict below: a person pressing the verb again must not grow the audit trail
        if (firstTime(d, k, 'legacy-unreadable', M.bytes, L?.bytes)) d.audit('cloud.mk-skipped', 'legacy-unreadable')
        return { ok: false, code: 'not-reversible', sentence: say('notReversible') }
      }
      if (j.skips?.[k] !== 'conflict') { d.audit('cloud.mk-skipped', 'conflict'); await writeJournal(d, { ...j, skips: { ...j.skips, [k]: 'conflict' } }) }
      return { ok: false, code: 'conflict', sentence: say('conflict') }
    }
    // The key cannot open it: reversible only while the machine file is still the one the journal recorded and a legacy
    // copy opens — the migrated copy, a newer one, or the one a crashed reversal already rewrote from this very machine file.
    if (e && L && lo?.ok && e.machine === sha(M.bytes)) { plan.push({ kind: k }); continue }
    if (firstTime(d, k, 'not-reversible', M.bytes, L?.bytes)) d.audit('cloud.mk-skipped', 'not-reversible')
    return { ok: false, code: 'not-reversible', sentence: say('notReversible') }
  }

  // `files` stay: a read during (or after a crash in) the reversal answers the rewritten legacy copy through them.
  await writeJournal(d, { ...j, phase: 'reverting' })
  crash('revert:journal')
  for (const { kind: k, plain } of plan) {
    const lPath = join(d.dataDir, cloudSealedName(k))
    if (plain) {
      const prev = await readFileOf(d, lPath)
      await d.io.put(lPath, await d.sealLegacy(purposeOf(k), plain))
      crash(`revert:legacy:${k}`)
      const back = await readFileOf(d, lPath)
      const vo = back && !back.tooOpen ? await d.openLegacy(purposeOf(k), back.bytes) : null
      if (!vo?.ok || !same(vo.plaintext, plain)) {
        // put back what was there (or nothing): a copy that does not read back must not be left where a read would answer it
        if (prev) await d.io.put(lPath, prev.bytes); else await d.io.scrub(lPath)
        d.audit('cloud.mk-skipped', 'verify-failed')
        return { ok: false, code: 'verify-failed', sentence: say('verify') }
      }
    }
    await d.io.scrub(join(d.dataDir, cloudMachineSealedName(k)))
    crash(`revert:machine:${k}`)
  }
  // what a write or swap of a machine file left beside it (`.prev`, `.rekey`, a crashed tmp) goes with it: nothing of the key stays readable
  for (const n of await d.io.readdir(d.dataDir).catch(() => [] as string[])) {
    if (CLOUD_MACHINE_KINDS.some(k => n.startsWith(cloudMachineSealedName(k) + '.'))) await d.io.scrub(join(d.dataDir, n))
  }
  await forgetKey(d)
  crash('revert:forgot')
  await d.io.put(optOutPath(d.mkDir), new TextEncoder().encode('{"v":1}\n'))
  crash('revert:optout')
  d.audit('cloud.mk-reverted')
  await writeJournal(d, { v: 1, phase: 'reverted', files: {} })
  crash('revert:journal-final')
  return { ok: true }
}
