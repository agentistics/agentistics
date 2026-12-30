/**
 * What stays OUT of `untracked.tar`. PURE: the file list and the content scanner come from the caller.
 *
 * In order, a path is left out when:
 *  1. it is not a safe relative path (`unsafe-path`);
 *  2. any segment starts with `.env` or ends with `.env`, in any letter case (`.env`, `.ENV`, `.env.local`, `.envrc`,
 *     `prod.env`, `config/.env/x`), read as Windows would: trailing dots and spaces and an NTFS stream suffix do
 *     not count (`prod.env.`, `prod.env:stream`, `prod.env::$DATA`) (`env-file`);
 *  3. it is of class `secret` (`secret-class`): the caller's classifier, else `defaultSecretClass`, which reads
 *     the file name the same way (`key.pem.`, `id_rsa:stream`);
 *  4. the scanner flags its content (`scanner`);
 *  5. it does not fit under UNTRACKED_MAX_BYTES, counted as tar bytes, in path order (`untracked-cap`).
 *
 * Every path left out is listed, so the manifest's `excluded` and the screen can say what did not travel.
 */
import { UNTRACKED_MAX_BYTES } from './format.ts'
import { isSafeEntryPath } from './manifest.ts'
import { tarEntryBytes, TAR_TRAILER_BYTES } from './tar.ts'

export type ExclusionReason = 'unsafe-path' | 'env-file' | 'secret-class' | 'scanner' | 'untracked-cap'

export interface UntrackedCandidate {
  path: string
  size: number
}

export interface ExclusionRules {
  /** Class `secret` by path. Defaults to `defaultSecretClass`. */
  isSecretClass?: (path: string) => boolean
  /** Content scanner: true = looks like a secret, leave it out. */
  scanner?: (path: string) => boolean | Promise<boolean>
  /** Defaults to UNTRACKED_MAX_BYTES. */
  maxBytes?: number
}

export interface UntrackedPlan {
  /** Sorted by path. */
  included: UntrackedCandidate[]
  /** Sorted by path. */
  excluded: { path: string; reason: ExclusionReason }[]
  /** The exact size `untracked.tar` will have. */
  tarBytes: number
}

/**
 * The names a segment can stand for, in lower case and without trailing dots or spaces (Win32 drops them):
 * cut at the first `:` (what NTFS opens: `x:stream`, `x::$DATA`, `x:stream:$DATA` are all `x`) and cut only at
 * `::` (`:` is an ordinary character on Linux, so `a:prod.env` is a file of its own). A rule matching EITHER
 * excludes, so reading the stream suffix can never let through what the literal name would stop.
 */
const windowsNames = (segment: string): string[] => {
  const l = segment.toLowerCase()
  return [':', '::'].map(sep => l.split(sep)[0]!.replace(/[. ]+$/, ''))
}

export const isEnvPath = (path: string): boolean =>
  path.split('/').some(s => windowsNames(s).some(l => l.startsWith('.env') || l.endsWith('.env')))

const SECRET_NAMES = /^(id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|\.netrc|\.npmrc|\.pypirc|\.pgpass|\.git-credentials|credentials(\.json)?|secrets?\.(json|ya?ml|toml)|.*\.(pem|key|p12|pfx|jks|keystore|kdbx|tfstate|tfstate\.backup))$/i

/** Names that are secrets by convention: private keys, credential files, Terraform state. */
export const defaultSecretClass = (path: string): boolean =>
  windowsNames(path.split('/').pop() ?? '').some(n => SECRET_NAMES.test(n))

const SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{36,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{22,}\b/,
  /\bsk-ant-[A-Za-z0-9_-]{20,}/,
  /\bsk-(proj-)?[A-Za-z0-9_-]{32,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
]
export const SCAN_HEAD_BYTES = 1024 * 1024

/** The built-in content check, over the first SCAN_HEAD_BYTES. A caller's scanner may add to it. */
export function looksLikeSecret(content: Uint8Array): boolean {
  const head = Buffer.from(content.buffer, content.byteOffset, Math.min(content.byteLength, SCAN_HEAD_BYTES)).toString('latin1')
  return SECRET_PATTERNS.some(p => p.test(head))
}

export async function planUntracked(candidates: readonly UntrackedCandidate[], rules: ExclusionRules = {}): Promise<UntrackedPlan> {
  const isSecretClass = rules.isSecretClass ?? defaultSecretClass
  const max = rules.maxBytes ?? UNTRACKED_MAX_BYTES
  const sorted = [...candidates].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const included: UntrackedCandidate[] = []
  const excluded: UntrackedPlan['excluded'] = []
  let tarBytes = TAR_TRAILER_BYTES
  for (const c of sorted) {
    let reason: ExclusionReason | null = null
    if (!isSafeEntryPath(c.path) || !Number.isSafeInteger(c.size) || c.size < 0) reason = 'unsafe-path'
    else if (isEnvPath(c.path)) reason = 'env-file'
    else if (isSecretClass(c.path)) reason = 'secret-class'
    else if (rules.scanner && await rules.scanner(c.path)) reason = 'scanner'
    else if (tarBytes + tarEntryBytes(c.size) > max) reason = 'untracked-cap'
    if (reason !== null) {
      excluded.push({ path: c.path, reason })
      continue
    }
    included.push({ path: c.path, size: c.size })
    tarBytes += tarEntryBytes(c.size)
  }
  return { included, excluded, tarBytes }
}
