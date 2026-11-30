/**
 * cloud/backup-snapshot.ts — one object (the backup archive, or the vault bundle) to the Cloud and
 * back. Everything is sealed HERE, before any byte leaves; the Cloud sees ciphertext and sizes only.
 *
 * ## Sealing (packages/vault/src/artifact)
 * - A snapshot is ONE object under ONE data key (DEK). **A new DEK for every attempt**: a retry gets a
 *   new snapshot id AND a new DEK, because a chunk sealed twice under the same DEK and index with a
 *   changed plaintext would break GCM (chunk.ts). Re-asking for fresh upload URLs inside ONE attempt
 *   re-seals identical plaintext, which is harmless.
 * - The object is cut into 4 MiB chunks (`sealChunks`, streaming; objectId = the snapshot id).
 * - The manifest is its own sealed part. It must not share the chunks' key and nonce space, so its key
 *   is HKDF(DEK, "agentistics/backup/manifest/v1") and its objectId is `<snapshotId>/manifest`: one DEK
 *   (one wrap, per the contract) still gives the two parts unrelated chunk keys.
 * - The DEK is wrapped to the backup public key with THIS device as sender (`wrapForBackupKey`).
 *
 * ## Restore
 * Verifies each downloaded part against the digest the Cloud listed, unwraps the DEK only for a sender
 * whose certificate verifies under the backup key (the pins), opens chunks into a temporary file and
 * renames it only after the stream finished clean and the size and sha256 match the sealed manifest.
 */
import { createHash, hkdfSync, randomBytes } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
// The pure modules by path: the package index also carries the vault's file writers, which this module must not reach.
import { unwrapFromBackupKey, wrapForBackupKey, type BackupKeypair } from '../../../vault/src/artifact/backup-key'
import { verifySenderCerts } from '../../../vault/src/artifact/backup-sender-cert'
import { BackupStreamError, chunkCount, newObjectKey, openChunk, openChunks, sealChunk, sealChunks } from '../../../vault/src/artifact/chunk'
import { BACKUP, type BackupDetail, type BackupKey } from '@agentistics/contract'
import { BackupApi, BackupApiError } from './backup-api'

/** The files an upload reads and a restore writes: handed in by the service (vault/io.ts `realStreamFiles`). */
export interface SnapshotFiles {
  size(path: string): Promise<number>
  read(path: string): AsyncIterable<Uint8Array>
  /** A temporary file beside `path`: `commit` syncs it and renames it there, `abort` removes it. */
  create(path: string): Promise<{ write(data: Uint8Array): Promise<void>; commit(): Promise<void>; abort(): Promise<void> }>
  moveInto(from: string, to: string): Promise<void>
}

const MANIFEST_INFO = 'agentistics/backup/manifest/v1'
/** Ask for fresh upload URLs when the reservation is older than this (they last `urlExpiresInS`). */
const REFRESH_URLS_AFTER_MS = (BACKUP.urlExpiresInS - 300) * 1000

export type SnapshotKind = 'ab' | 'vb'
/** `ab-` = an agentop backup archive, `vb-` = its vault bundle. The id is random and carries nothing else. */
export const newSnapshotId = (kind: SnapshotKind): string => `${kind}-${randomBytes(18).toString('base64url')}`
export const snapshotKindOf = (id: string): SnapshotKind | null => (id.startsWith('ab-') ? 'ab' : id.startsWith('vb-') ? 'vb' : null)

const manifestKey = (dek: Uint8Array): Uint8Array => new Uint8Array(hkdfSync('sha256', dek, new Uint8Array(0), MANIFEST_INFO, 32))
const manifestId = (snapshotId: string) => `${snapshotId}/manifest`
const sha256Hex = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')

/** What the sealed manifest part says; the Cloud never sees it. */
export interface SnapshotManifest {
  v: 1
  kind: 'agentop-backup' | 'vault-bundle'
  createdAt: string
  hostname: string
  /** The object's file name, as the restore writes it. */
  name: string
  bytes: number
  sha256: string
  /** `agentop-backup` only. */
  agentopVersion?: string
  layers?: string[]
  harnesses?: string[]
  sessions?: number
  /** `agentop-backup` only: the snapshot id of its vault bundle, when one was uploaded. */
  vaultBundle?: string | null
}

export type UploadOutcome =
  | { ok: true; snapshotId: string; bytes: number; sealedBytes: number; attempts: number }
  | { ok: false; reason: string; retryable: boolean; status?: number; code?: string }

export interface UploadDeps {
  files: SnapshotFiles
  api: BackupApi
  sender: BackupKeypair
  backupPublicKey: Uint8Array
  log?: (l: string) => void
  now?: () => number
  sleep?: (ms: number) => Promise<unknown>
  maxAttempts?: number
}

class Transient extends Error {}

/**
 * Seal and upload the file at `path`. `manifest` is completed with `bytes` and `sha256` here (hashed
 * while sealing, so the file is read once per attempt). Never deletes or edits the file.
 */
export async function uploadSnapshot(
  deps: UploadDeps, o: { kind: SnapshotKind; path: string; manifest: Omit<SnapshotManifest, 'v' | 'bytes' | 'sha256' | 'name'> & { name?: string } },
): Promise<UploadOutcome> {
  const log = deps.log ?? (() => {})
  const now = deps.now ?? Date.now
  const max = deps.maxAttempts ?? 2
  let lastReason = 'the upload failed'
  for (let attempt = 1; attempt <= max; attempt++) {
    try {
      const out = await attemptUpload(deps, o, log, now)
      return { ...out, attempts: attempt }
    } catch (e) {
      if (e instanceof BackupApiError) return { ok: false, reason: e.sentence, retryable: false, status: e.status, code: e.code }
      if (e instanceof BackupStreamError) return { ok: false, reason: 'The file changed while it was being sealed (its size is not what it was a moment ago). Nothing was uploaded; try again.', retryable: true }
      if (e instanceof Transient) { lastReason = e.message; log(`cloud backup: ${e.message} — trying again with a new key`); await (deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(2000 * attempt); continue }
      if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return { ok: false, reason: `the file to upload is gone: ${o.path}`, retryable: false }
      lastReason = 'the Cloud could not be reached'
      log(`cloud backup: ${lastReason} — trying again with a new key`)
      await (deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(2000 * attempt)
    }
  }
  return { ok: false, reason: `${lastReason} (${max} attempts, each with a new snapshot id and a new key). Nothing partial is kept: an unfinished upload expires in the Cloud by itself.`, retryable: true }
}

async function attemptUpload(
  deps: UploadDeps, o: Parameters<typeof uploadSnapshot>[1], log: (l: string) => void, now: () => number,
): Promise<Omit<Extract<UploadOutcome, { ok: true }>, 'attempts'>> {
  const { api } = deps
  const size = await deps.files.size(o.path)
  if (size > BACKUP.maxChunks * BACKUP.chunkBytes) throw new BackupApiError(413, 'too_large', `This is ${(size / 1024 ** 3).toFixed(1)} GiB: more than one Cloud backup can hold (${(BACKUP.maxChunks * BACKUP.chunkBytes / 1024 ** 3).toFixed(0)} GiB). It stays on this machine.`)
  const snapshotId = newSnapshotId(o.kind)
  const dek = newObjectKey()
  const mKey = manifestKey(dek)
  try {
    // sha256 of the plaintext first (one read), so the manifest can carry it; the second read seals.
    const hash = createHash('sha256')
    for await (const piece of deps.files.read(o.path)) hash.update(piece)
    const manifest: SnapshotManifest = { v: 1, ...o.manifest, name: o.manifest.name ?? basename(o.path), bytes: size, sha256: hash.digest('hex') } as SnapshotManifest
    const sealedManifest = sealChunk({ dek: mKey, objectId: manifestId(snapshotId), index: 0, total: 1, plaintext: new TextEncoder().encode(JSON.stringify(manifest)) })
    const chunks = chunkCount(size)
    const start = { snapshotId, chunks, totalBytes: size, manifestBytes: sealedManifest.length }

    let reserved = await api.startBackup(start)
    let reservedAt = now()
    const urls = new Map(reserved.upload.map((u) => [u.part, u]))
    const send = async (part: string, bytes: Uint8Array): Promise<void> => {
      if (now() - reservedAt > REFRESH_URLS_AFTER_MS) {
        reserved = await api.startBackup(start)
        reservedAt = now()
        for (const u of reserved.upload) urls.set(u.part, u)
      }
      const u = urls.get(part)
      if (!u) throw new Transient(`the Cloud gave no upload address for part ${part}`)
      let status = await api.putPart(u.url, u.headers, bytes)
      if (status === 401 || status === 403) {
        // The signed URL expired mid-upload: ask for fresh ones for what is still missing, once.
        reserved = await api.startBackup(start)
        reservedAt = now()
        for (const n of reserved.upload) urls.set(n.part, n)
        const fresh = urls.get(part)
        if (!fresh) throw new Transient(`the Cloud gave no upload address for part ${part}`)
        status = await api.putPart(fresh.url, fresh.headers, bytes)
      }
      if (status < 200 || status >= 300) throw new Transient(`the Cloud's storage refused part ${part} (HTTP ${status})`)
    }

    await send('manifest', sealedManifest)
    const digests: string[] = []
    let sealedBytes = sealedManifest.length
    for await (const c of sealChunks(deps.files.read(o.path), { dek, objectId: snapshotId, size })) {
      await send(String(c.index), c.data)
      digests.push(sha256Hex(c.data))
      sealedBytes += c.data.length
      log(`cloud backup: part ${c.index + 1}/${c.total} sent`)
    }
    const dekWrap = wrapForBackupKey(dek, deps.sender, deps.backupPublicKey)
    await api.commitBackup(snapshotId, { dekWrap, chunkDigests: digests })
    return { ok: true, snapshotId, bytes: size, sealedBytes }
  } finally {
    dek.fill(0)
    mKey.fill(0)
  }
}

// ── restore ─────────────────────────────────────────────────────────────────────────────────────

export interface SenderPins {
  /** The pins to try, each with its revocation instant (null = not revoked). */
  pins: { key: Uint8Array; revokedAt: string | null }[]
}

/**
 * The senders whose certificate verifies under the backup key. A revoked sender stays in the list with
 * its instant: `unwrapSnapshot` accepts it only for a snapshot committed BEFORE that instant.
 */
export function pinsFrom(key: BackupKey, backupPrivateKey: Uint8Array): SenderPins {
  const verified = verifySenderCerts(key.senderCerts, backupPrivateKey)
  const revokedAt = new Map(key.senderCerts.map((c) => [c.senderPublicKey, c.revokedAt]))
  return { pins: verified.map((k) => ({ key: k, revokedAt: revokedAt.get(Buffer.from(k).toString('base64')) ?? null })) }
}

export type UnwrapOutcome = { ok: true; dek: Uint8Array; warning?: string } | { ok: false; reason: string }

/** Unwrap a snapshot's DEK with only the pins that were valid when the snapshot was made. */
export function unwrapSnapshot(detail: Pick<BackupDetail, 'dekWrap' | 'committedAt'>, backupPrivateKey: Uint8Array, pins: SenderPins): UnwrapOutcome {
  const committed = Date.parse(detail.committedAt)
  const usable = pins.pins.filter((p) => p.revokedAt === null || (Number.isFinite(committed) && committed < Date.parse(p.revokedAt)))
  const r = unwrapFromBackupKey(detail.dekWrap, backupPrivateKey, usable.map((p) => p.key))
  if (!r.ok) {
    if (r.code === 'unknown-sender') {
      const wrapSender = Buffer.from(detail.dekWrap.senderPublicKey, 'base64')
      const revoked = pins.pins.find((p) => p.revokedAt !== null && Buffer.from(p.key).equals(wrapSender))
      return { ok: false, reason: revoked
        ? 'This backup was made by a device that was revoked before it was written. It is refused.'
        : 'This backup was sealed by a device none of your backup key\'s certificates vouch for. It is refused: someone other than your devices may have written it.' }
    }
    return { ok: false, reason: r.code === 'malformed' ? 'The key stored with this backup is damaged.' : 'This backup\'s key does not open with your backup key.' }
  }
  const wrapSender = Buffer.from(r.senderPublicKey)
  const revoked = pins.pins.find((p) => p.revokedAt !== null && Buffer.from(p.key).equals(wrapSender))
  return { ok: true, dek: r.dek, ...(revoked ? { warning: `This backup was made by a device that was revoked on ${revoked.revokedAt}; it is older than that, so it is accepted.` } : {}) }
}

export interface DownloadedSnapshot { path: string; manifest: SnapshotManifest; warning?: string }

/** Read the sealed manifest of one snapshot (the restore's first read). */
export async function readManifest(api: BackupApi, detail: BackupDetail, dek: Uint8Array): Promise<SnapshotManifest> {
  const part = detail.download.find((d) => d.part === BACKUP.manifestPart)
  if (!part) throw new BackupApiError(502, 'invalid_response', 'The Cloud listed no manifest for this backup.')
  const sealed = await api.getPart(part.url, part.headers)
  const mKey = manifestKey(dek)
  try {
    const r = openChunk({ dek: mKey, objectId: manifestId(detail.id), index: 0, total: 1, sealed })
    if (!r.ok) throw new BackupApiError(502, 'tampered', 'The manifest of this backup does not verify: it was altered or is not from your backup key.')
    return JSON.parse(new TextDecoder().decode(r.plaintext)) as SnapshotManifest
  } finally { mKey.fill(0) }
}

/**
 * Download one snapshot into `destDir` as `<manifest.name>`: parts are checked against the Cloud's
 * digests, opened in order into `<name>.part-<random>`, and the file is renamed only when the stream
 * ended clean, the size matches and sha256 equals the sealed manifest's. On ANY failure the temporary
 * file is removed and nothing is left under the final name.
 */
export async function downloadSnapshot(
  files: SnapshotFiles, api: BackupApi, detail: BackupDetail, dek: Uint8Array, destDir: string, log: (l: string) => void = () => {},
): Promise<DownloadedSnapshot> {
  const manifest = await readManifest(api, detail, dek)
  const name = basename(manifest.name)
  if (!name || name.startsWith('.') || name !== manifest.name) throw new BackupApiError(502, 'tampered', 'The backup names a file this version will not write.')
  if (manifest.bytes !== detail.totalBytes) throw new BackupApiError(502, 'tampered', 'The backup\'s manifest and the Cloud disagree about its size.')
  const final = join(destDir, name)
  const hash = createHash('sha256')
  const out = await files.create(final)
  let written = 0
  try {
    const parts = detail.download.filter((d) => d.part !== BACKUP.manifestPart).sort((a, b) => Number(a.part) - Number(b.part))
    if (parts.length !== detail.chunks || detail.chunkDigests.length !== detail.chunks) throw new BackupApiError(502, 'invalid_response', 'The Cloud did not list every part of this backup.')
    async function* sealedParts(): AsyncGenerator<Uint8Array> {
      for (const p of parts) {
        const bytes = await api.getPart(p.url, p.headers)
        if (sha256Hex(bytes) !== detail.chunkDigests[Number(p.part)]) throw new BackupStreamError('tampered')
        log(`cloud restore: part ${Number(p.part) + 1}/${detail.chunks}`)
        yield bytes
      }
    }
    for await (const plain of openChunks(sealedParts(), { dek, objectId: detail.id, total: detail.chunks })) {
      hash.update(plain)
      await out.write(plain)
      written += plain.length
    }
    if (written !== manifest.bytes || hash.digest('hex') !== manifest.sha256) throw new BackupStreamError('tampered')
    await out.commit()
    return { path: final, manifest }
  } catch (e) {
    await out.abort().catch(() => {})
    if (e instanceof BackupStreamError) throw new BackupApiError(502, e.code, 'This backup did not verify (a part is missing, altered or out of order). Nothing was written; the copy in the Cloud is untouched.')
    throw e
  }
}

export const destDirOf = (p: string): string => dirname(p)
