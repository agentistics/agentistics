/**
 * `manifest.json` of agentistics-checkpoint/v1: its shape, its validation and its canonical bytes (JCS).
 * PURE. The sha256 of these bytes is part of the AAD, so the manifest is sealed together with the content.
 */
import { createHash } from 'node:crypto'
import { CheckpointError, ID_PATTERN, canonicalJson, toHex, utf8 } from './format.ts'

export const MANIFEST_ENTRY = 'manifest.json'
/** The fixed entries a checkpoint may carry besides `manifest.json` and `harness/…`. */
export const FIXED_ENTRIES = ['journal.ndjson', 'repo.bundle', 'tracked.patch', 'untracked.tar'] as const
export const HARNESS_DIR = 'harness/'

export interface ManifestFile {
  name: string
  size: number
  /** Lower-case hex. */
  sha256: string
}

export interface CheckpointManifest {
  v: 1
  checkpointId: string
  sessionId: string
  seq: number
  journalSeq: number
  /** ISO 8601, UTC. */
  createdAt: string
  source: { kind: 'remote-runner' | 'machine'; id: string }
  harness: string
  harnessSessionRef: string | null
  repo: { host: string; remote: string; branch: string; baseCommit: string } | null
  /** Sorted by name; every entry of the tar but `manifest.json`. */
  files: ManifestFile[]
  /** Paths left out of `untracked.tar` (`.env*`, class `secret`, the scanner, the 100 MiB ceiling). Sorted. */
  excluded: string[]
  env: { lockfiles: string[]; toolchains: Record<string, string> }
  /** Vault key ids the session used. Ids only: never a value. */
  credentialRefs: string[]
  artifactManifestSha256: string | null
}

const HEX64 = /^[0-9a-f]{64}$/
const fail = (): never => { throw new CheckpointError('manifest') }
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown, max = 1024): v is string => typeof v === 'string' && v.length > 0 && v.length <= max && !v.includes('\0')
const nat = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
const exactKeys = (o: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(o).length === keys.length && keys.every(k => Object.hasOwn(o, k))
const sortedUnique = (a: readonly string[]) => a.every((s, i) => i === 0 || a[i - 1]! < s)

/** A relative path with no `..`, no empty or `.` segment, no backslash and at most 255 bytes. */
export function isSafeEntryPath(p: string): boolean {
  if (!str(p, 255) || utf8(p).length > 255 || p.includes('\\') || p.startsWith('/')) return false
  return p.split('/').every(s => s.length > 0 && s !== '.' && s !== '..')
}

export function isAllowedEntryName(name: string): boolean {
  if (!isSafeEntryPath(name)) return false
  return (FIXED_ENTRIES as readonly string[]).includes(name) || (name.startsWith(HARNESS_DIR) && name.length > HARNESS_DIR.length)
}

export function validateManifest(m: unknown): asserts m is CheckpointManifest {
  if (!isObj(m)) fail()
  const o = m as Record<string, unknown>
  if (!exactKeys(o, ['v', 'checkpointId', 'sessionId', 'seq', 'journalSeq', 'createdAt', 'source', 'harness', 'harnessSessionRef', 'repo', 'files', 'excluded', 'env', 'credentialRefs', 'artifactManifestSha256'])) fail()
  if (o.v !== 1) fail()
  if (!str(o.checkpointId, 128) || !ID_PATTERN.test(o.checkpointId as string)) fail()
  if (!str(o.sessionId, 128) || !ID_PATTERN.test(o.sessionId as string)) fail()
  if (!nat(o.seq) || !nat(o.journalSeq)) fail()
  if (!str(o.createdAt, 64) || Number.isNaN(Date.parse(o.createdAt as string))) fail()
  const src = o.source
  if (!isObj(src) || !exactKeys(src, ['kind', 'id']) || (src.kind !== 'remote-runner' && src.kind !== 'machine') || !str(src.id, 256)) fail()
  if (!str(o.harness, 64)) fail()
  if (o.harnessSessionRef !== null && !str(o.harnessSessionRef, 512)) fail()
  const repo = o.repo
  if (repo !== null) {
    if (!isObj(repo) || !exactKeys(repo, ['host', 'remote', 'branch', 'baseCommit'])) fail()
    const r = repo as Record<string, unknown>
    if (!str(r.host, 256) || !str(r.remote, 1024) || !str(r.branch, 256) || typeof r.baseCommit !== 'string' || !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(r.baseCommit)) fail()
  }
  if (!Array.isArray(o.files)) fail()
  const files = o.files as unknown[]
  for (const f of files) {
    if (!isObj(f) || !exactKeys(f, ['name', 'size', 'sha256'])) fail()
    const ff = f as Record<string, unknown>
    if (typeof ff.name !== 'string' || !isAllowedEntryName(ff.name) || !nat(ff.size) || typeof ff.sha256 !== 'string' || !HEX64.test(ff.sha256)) fail()
  }
  if (!sortedUnique(files.map(f => (f as ManifestFile).name))) fail()
  if (!Array.isArray(o.excluded) || !(o.excluded as unknown[]).every(p => str(p, 4096)) || !sortedUnique(o.excluded as string[])) fail()
  const env = o.env
  if (!isObj(env) || !exactKeys(env, ['lockfiles', 'toolchains'])) fail()
  const e = env as Record<string, unknown>
  if (!Array.isArray(e.lockfiles) || !(e.lockfiles as unknown[]).every(p => str(p, 1024)) || !sortedUnique(e.lockfiles as string[])) fail()
  if (!isObj(e.toolchains) || !Object.values(e.toolchains).every(v => str(v, 128))) fail()
  if (!Array.isArray(o.credentialRefs) || !(o.credentialRefs as unknown[]).every(k => str(k, 256)) || !sortedUnique(o.credentialRefs as string[])) fail()
  if (o.artifactManifestSha256 !== null && (typeof o.artifactManifestSha256 !== 'string' || !HEX64.test(o.artifactManifestSha256))) fail()
}

/** The canonical bytes of `manifest.json`. */
export function encodeManifest(m: CheckpointManifest): Uint8Array {
  validateManifest(m)
  return utf8(canonicalJson(m))
}

export const sha256Hex = (b: Uint8Array): string => toHex(createHash('sha256').update(b).digest())

/** Parses `manifest.json`; only its canonical encoding is accepted. */
export function decodeManifest(bytes: Uint8Array): CheckpointManifest {
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8')
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { return fail() }
  validateManifest(parsed)
  if (canonicalJson(parsed) !== text) fail()
  return parsed
}
