/**
 * @agentistics/contract/runner-cert — the viewer's check of the Nuvem's per-execution certificate (contract 1.26, tunnel 1.5.0;
 * Cloud `docs/specs/contract/rn5-identidade.md` §2). ISOMORPHIC: WebCrypto only (Ed25519 verify, SHA-256), no `node:` import, so the
 * same function runs in the viewer's browser and in Bun. Held to `fixtures/v1/runner-cert.json` (the Cloud runs the same vectors).
 *
 * The certificate is `{v, alg, kid, body, sig}`: `body` = base64url of the JSON with `RUNNER_CERT.bodyFields`, `sig` = Ed25519 over the
 * ASCII bytes `RUNNER_CERT.domain + body`, by the person's Nuvem key whose `kid` = base64url(sha256(SPKI DER)). The key to check
 * against is the one the viewer PINNED through E12 — never one the certificate or the relay names. Every rule fails closed, in order.
 */
import { RUNNER_CERT } from '../index'

export interface RunnerCert { v: 1; alg: 'Ed25519'; kid: string; body: string; sig: string }
export interface RunnerCertBody {
  personId: string
  workspaceId: string
  runnerSessionId: string
  executionId: string
  machineId: string
  /** The ephemeral machine's X25519 envelope key, SPKI DER base64: the viewer seals its handshake to it. */
  x25519Pub: string
  notBefore: string
  notAfter: string
}
/** The person's Nuvem key as pinned. */
export interface CloudKey { kid: string; alg: 'Ed25519'; publicKey: string }
export type RunnerCertRefusal = (typeof RUNNER_CERT.refusals)[number]
export type RunnerCertResult = { ok: true; body: RunnerCertBody } | { ok: false; refuse: RunnerCertRefusal }

const B64URL = /^[A-Za-z0-9_-]+$/
const B64 = /^[A-Za-z0-9+/]+={0,2}$/
const KID = /^[A-Za-z0-9_-]{43}$/
const SAFE = /^[A-Za-z0-9_-]{1,128}$/
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/
const MAX_BODY_CHARS = 2048
/** X25519 SubjectPublicKeyInfo: this 12-byte prefix, then the 32-byte key. */
const X25519_SPKI_PREFIX = [0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x03, 0x21, 0x00]
const ED25519_SPKI_PREFIX = [0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00]

function fromB64(s: string): Uint8Array | null {
  if (!B64.test(s) || s.length % 4 !== 0) return null
  try {
    const bin = atob(s)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  } catch { return null }
}
function fromB64url(s: string): Uint8Array | null {
  if (!B64URL.test(s)) return null
  const std = s.replace(/-/g, '+').replace(/_/g, '/')
  return fromB64(std + '='.repeat((4 - (std.length % 4)) % 4))
}
function toB64url(b: Uint8Array): string {
  let bin = ''
  for (const x of b) bin += String.fromCharCode(x)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
const hasPrefix = (b: Uint8Array, prefix: number[], len: number) => b.length === len && prefix.every((x, i) => b[i] === x)
const ascii = (s: string) => new TextEncoder().encode(s)
const sha256 = async (b: Uint8Array) => new Uint8Array(await crypto.subtle.digest('SHA-256', b as BufferSource))

/** `kid` of a public key: base64url(sha256(SPKI DER)). */
export async function kidOf(spkiB64: string): Promise<string | null> {
  const der = fromB64(spkiB64)
  return der ? toB64url(await sha256(der)) : null
}

/** What the relay and the Cloud compare: base64url(sha256(body + "." + sig)). */
export async function certFingerprint(cert: Pick<RunnerCert, 'body' | 'sig'>): Promise<string> {
  return toB64url(await sha256(ascii(`${cert.body}.${cert.sig}`)))
}

function isShape(v: unknown): v is RunnerCert {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false
  const o = v as Record<string, unknown>
  const keys = Object.keys(o)
  if (keys.length !== 5 || !['v', 'alg', 'kid', 'body', 'sig'].every((k) => keys.includes(k))) return false
  return o.v === RUNNER_CERT.version && o.alg === RUNNER_CERT.alg && typeof o.kid === 'string' && KID.test(o.kid)
    && typeof o.body === 'string' && o.body.length <= MAX_BODY_CHARS && B64URL.test(o.body)
    && typeof o.sig === 'string' && o.sig.length === 86 && B64URL.test(o.sig)
}

function parseBody(body: string): RunnerCertBody | null {
  const bytes = fromB64url(body)
  if (!bytes) return null
  let o: unknown
  try { o = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) } catch { return null }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null
  const r = o as Record<string, unknown>
  const fields = RUNNER_CERT.bodyFields
  if (Object.keys(r).length !== fields.length || !fields.every((f) => typeof r[f] === 'string')) return null
  for (const f of ['personId', 'workspaceId', 'runnerSessionId', 'executionId', 'machineId'] as const) if (!SAFE.test(r[f] as string)) return null
  if (!ISO.test(r.notBefore as string) || !ISO.test(r.notAfter as string)) return null
  const x = r.x25519Pub as string
  const der = x.length <= 256 ? fromB64(x) : null
  if (!der || !hasPrefix(der, X25519_SPKI_PREFIX, 44)) return null
  return r as unknown as RunnerCertBody
}

/**
 * The viewer's check. `pinned` = the person's Nuvem key the viewer pinned through E12; `personId` = the person signed in to this viewer;
 * `machineId` (optional) = the machine the viewer is about to open. The first rule that fails refuses (`RUNNER_CERT.refusals`).
 */
export async function verifyRunnerCert(cert: unknown, opts: { pinned: CloudKey; personId: string; now: Date; machineId?: string }): Promise<RunnerCertResult> {
  const no = (refuse: RunnerCertRefusal): RunnerCertResult => ({ ok: false, refuse })
  if (!isShape(cert)) return no('malformed')
  const spki = fromB64(opts.pinned.publicKey)
  if (cert.kid !== opts.pinned.kid || !spki || !hasPrefix(spki, ED25519_SPKI_PREFIX, 44) || (await kidOf(opts.pinned.publicKey)) !== opts.pinned.kid) return no('unpinned')
  const sig = fromB64url(cert.sig)
  if (!sig || sig.length !== 64) return no('malformed')
  let good = false
  try {
    const key = await crypto.subtle.importKey('spki', spki as BufferSource, { name: 'Ed25519' }, false, ['verify'])
    good = await crypto.subtle.verify({ name: 'Ed25519' }, key, sig as BufferSource, ascii(`${RUNNER_CERT.domain}${cert.body}`) as BufferSource)
  } catch { good = false }
  if (!good) return no('bad_signature')
  const body = parseBody(cert.body)
  if (!body) return no('malformed')
  if (body.personId !== opts.personId) return no('wrong_person')
  const nb = Date.parse(body.notBefore), na = Date.parse(body.notAfter)
  if (!(na > nb) || na - nb > RUNNER_CERT.maxValidityS * 1000) return no('too_long')
  const t = opts.now.getTime()
  if (t < nb - RUNNER_CERT.skewS * 1000) return no('not_yet_valid')
  if (t > na) return no('expired')
  if (opts.machineId !== undefined && body.machineId !== opts.machineId) return no('wrong_machine')
  return { ok: true, body }
}
