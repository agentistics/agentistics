/**
 * remote-runner/lease.ts — the runner's identity: the lease read from a secrets volume, traded for an ephemeral
 * machine credential, and the keys that exist only in this process's memory.
 *
 * What it guarantees, each with a test:
 *   - the lease comes from a FILE whose path arrives in a variable (a secret never travels in the environment);
 *   - the Ed25519 (DPoP) and X25519 (envelope) keys are generated here, kept in memory, never written;
 *   - a lease that is over (410) ends the run CLEANLY — nothing is retried, nothing is left behind;
 *   - the certificate that comes back is checked against what this runner knows (its own keys, its execution, its person)
 *     with the contract's verifier, and a certificate for anybody else is refused.
 */
import { generateKeyPairSync, type KeyObject } from 'node:crypto'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { verifyRunnerCert, type CloudKey, type RunnerCert, type RunnerCertBody } from '../../../contract/src/runner-cert/index'
import { readCappedObject } from '../cloud/capped-body'
import { createProof, type Ed25519PublicJwk } from '../cloud/dpop'

export interface LeaseFile {
  leaseToken: string
  workspaceId?: string
  executionId?: string
  /** The person this execution belongs to, when the launcher knows it. A certificate for another person is refused. */
  personId?: string
  hubUrl?: string
  /** The execution's mTLS client certificate and key (PEM), for the local relay. Memory only, like the lease. */
  tlsCert?: string
  tlsKey?: string
}

/** The file is either the bare token or a JSON object with `leaseToken`; the launcher's own variables fill what it leaves out. */
export function readLeaseFile(path: string, read: (p: string) => string = p => readFileSync(p, 'utf8')): LeaseFile | null {
  let raw: string
  try { raw = read(path).trim() } catch { return null }
  if (!raw) return null
  if (raw.startsWith('{')) {
    try {
      const o = JSON.parse(raw) as Record<string, unknown>
      if (typeof o.leaseToken !== 'string' || !o.leaseToken) return null
      const s = (k: string) => (typeof o[k] === 'string' && o[k] ? (o[k] as string) : undefined)
      return { leaseToken: o.leaseToken, workspaceId: s('workspaceId'), executionId: s('executionId'), personId: s('personId'), hubUrl: s('hubUrl'), tlsCert: s('tlsCert'), tlsKey: s('tlsKey') }
    } catch { return null }
  }
  return /^\S+$/.test(raw) ? { leaseToken: raw } : null
}

/**
 * Reads the lease into MEMORY and then REMOVES the file, before any child exists. The harness, a test run and the host all
 * run as the same uid, so a lease file that stays readable is a lease every child can trade for an identity of its own.
 * A file that cannot be removed is refused: a readable secret next to children is worse than no run.
 */
export function takeLeaseFile(
  path: string,
  io: { read?: (p: string) => string; remove?: (p: string) => void; exists?: (p: string) => boolean } = {},
): { ok: true; lease: LeaseFile } | { ok: false; error: string } {
  const lease = readLeaseFile(path, io.read)
  if (!lease) return { ok: false, error: 'the lease file is missing or empty' }
  const remove = io.remove ?? (p => rmSync(p, { force: true }))
  const exists = io.exists ?? existsSync
  try { remove(path) } catch { /* judged by the check below */ }
  if (exists(path)) return { ok: false, error: 'the lease file cannot be removed (it must not stay readable by the harness)' }
  return { ok: true, lease }
}

export interface RunnerKeys {
  signingKey: KeyObject
  signingJwk: Ed25519PublicJwk
  /** X25519 SPKI DER, base64 — what the certificate pins. */
  envelopePublic: string
  envelopePrivate: KeyObject
  /** PKCS8 DER, base64: the form the tunnel's handshake takes. Memory only. */
  envelopePrivatePkcs8: string
}

export function generateRunnerKeys(): RunnerKeys {
  const s = generateKeyPairSync('ed25519')
  const e = generateKeyPairSync('x25519')
  const jwk = s.publicKey.export({ format: 'jwk' }) as { x: string }
  return {
    signingKey: s.privateKey,
    signingJwk: { kty: 'OKP', crv: 'Ed25519', x: jwk.x },
    envelopePublic: (e.publicKey.export({ type: 'spki', format: 'der' }) as Buffer).toString('base64'),
    envelopePrivate: e.privateKey,
    envelopePrivatePkcs8: (e.privateKey.export({ type: 'pkcs8', format: 'der' }) as Buffer).toString('base64'),
  }
}

export interface RunnerIdentity {
  machineId: string
  accessToken: string
  /** ms epoch the token stops being accepted. */
  accessUntil: number
  runnerCert: RunnerCert
  certBody: RunnerCertBody
  cloudKey: CloudKey
}

export type ExchangeOutcome =
  | { ok: true; identity: RunnerIdentity }
  /** The execution is over (410): end cleanly. */
  | { ok: false; kind: 'lease_over' }
  | { ok: false; kind: 'refused'; reason: string }

export interface ExchangeInput {
  hubUrl: string
  workspaceId: string
  executionId: string
  leaseToken: string
  keys: RunnerKeys
  /** The person the launcher says owns this execution. */
  personId?: string
  fetch?: typeof fetch
  now?: () => number
  timeoutMs?: number
}

/** A renewal that does not answer is `unreachable`: every caller shares it, so a hung one would hold them all. */
export const IDENTITY_TIMEOUT_MS = 20_000

/**
 * `POST /v1/runner/{ws}/executions/{id}/identity` with the lease as Bearer. The same call, with the same keys, gives a fresh access
 * token (they last 15 minutes) and a fresh certificate: that is how the runner renews.
 */
export async function exchangeLease(i: ExchangeInput): Promise<ExchangeOutcome> {
  const f = i.fetch ?? fetch
  const now = i.now ?? Date.now
  let res: Response
  try {
    res = await f(`${i.hubUrl.replace(/\/+$/, '')}/v1/runner/${encodeURIComponent(i.workspaceId)}/executions/${encodeURIComponent(i.executionId)}/identity`, {
      method: 'POST',
      headers: { authorization: `Bearer ${i.leaseToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ signingJwk: i.keys.signingJwk, envelopeKey: i.keys.envelopePublic }),
      signal: AbortSignal.timeout(i.timeoutMs ?? IDENTITY_TIMEOUT_MS),
    })
  } catch { return { ok: false, kind: 'refused', reason: 'unreachable' } }
  if (res.status === 410) return { ok: false, kind: 'lease_over' }
  if (res.status !== 201) return { ok: false, kind: 'refused', reason: `status_${res.status}` }
  let b: Record<string, unknown>
  try { b = await readCappedObject(res, 256 * 1024) } catch { return { ok: false, kind: 'refused', reason: 'bad_body' } }
  const cert = b.runnerCert as RunnerCert | undefined
  const cloudKey = b.cloudKey as CloudKey | undefined
  if (typeof b.machineId !== 'string' || typeof b.accessToken !== 'string' || typeof b.expiresIn !== 'number' || !cert || !cloudKey) return { ok: false, kind: 'refused', reason: 'bad_body' }
  // The certificate must be ABOUT this runner: the verifier checks signature, window and person; the rest is compared here.
  // With no person known by the launcher the certificate's own is taken, so only a known person can tell "another person".
  let named = i.personId
  if (named === undefined) { try { named = (JSON.parse(Buffer.from(cert.body, 'base64url').toString('utf8')) as { personId?: string }).personId } catch { /* the verifier refuses it */ } }
  const v = await verifyRunnerCert(cert, { pinned: cloudKey, personId: named ?? '', now: new Date(now()), machineId: b.machineId })
  if (!v.ok) return { ok: false, kind: 'refused', reason: `cert_${v.refuse}` }
  const body = v.body
  if (body.executionId !== i.executionId || body.workspaceId !== i.workspaceId || body.x25519Pub !== i.keys.envelopePublic) return { ok: false, kind: 'refused', reason: 'cert_not_mine' }
  return { ok: true, identity: { machineId: b.machineId, accessToken: b.accessToken, accessUntil: now() + b.expiresIn * 1000, runnerCert: cert, certBody: body, cloudKey } }
}

/** DPoP + Authorization for a request to the Cloud, renewing the token (a second exchange) when it is about to run out. */
export function createCloudSession(o: { exchange: () => Promise<ExchangeOutcome>; keys: RunnerKeys; hubUrl: string; now?: () => number; renewBeforeMs?: number }) {
  const now = o.now ?? Date.now
  let current: RunnerIdentity | null = null
  let renewing: Promise<RunnerIdentity> | null = null
  let issued: number | null = null
  const ensure = async (): Promise<RunnerIdentity> => {
    if (current && current.accessUntil - now() > (o.renewBeforeMs ?? 60_000)) return current
    renewing ??= o.exchange().then(r => {
      if (!r.ok) throw new LeaseEndedError(r.kind === 'lease_over' ? 'lease_over' : r.reason)
      issued = now()
      return (current = r.identity)
    }).finally(() => { renewing = null })
    return renewing
  }
  return {
    identity: ensure,
    /** ms epoch of the latest exchange. */
    issuedAt: () => issued,
    /** The certificate to present in `hello`, as of the latest exchange. */
    currentCert: () => current?.runnerCert,
    async signedHeaders(path: string, method = 'GET'): Promise<Record<string, string>> {
      const id = await ensure()
      const url = `${o.hubUrl.replace(/\/+$/, '')}${path}`
      return { authorization: `DPoP ${id.accessToken}`, dpop: createProof({ privateKey: o.keys.signingKey, publicJwk: o.keys.signingJwk, method, url, now: now(), accessToken: id.accessToken }) }
    },
  }
}

export class LeaseEndedError extends Error {
  override readonly name = 'LeaseEndedError'
  /** `why` decides (runner.ts `CLEAN_END`); `detail` is only logged — e.g. a 401's `invalid_token` against `invalid_dpop_proof` (a proof this client got wrong). */
  constructor(readonly why: string, readonly detail?: string) { super(detail ? `${why} (${detail})` : why) }
}
