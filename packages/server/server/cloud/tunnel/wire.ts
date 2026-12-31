/**
 * cloud/tunnel/wire.ts — PURE: the machine's side of the relay frames (tunnel contract 1.6.0).
 *
 * Builders for what the machine sends and a strict-enough reader for what it receives. Unknown frame
 * types are ignored (tolerant reader); a known one with a bad shape is reported so the caller can
 * drop the socket rather than act on half a frame.
 */

/** The tunnel contract this client speaks, and the header that says so before the upgrade. */
/**
 * 1.4.0 (E12.MITM): this machine shows the code back (§5.5) and pins the candidate key it read in step 1. No new frame.
 * 1.5.0 (RN.5): the optional `runnerCert` of a `hello`, which only a remote runner's ephemeral machine sends.
 * 1.6.0 (RN.4c): `open.admit`, a viewer admitted by the sealed open (client.ts). The number goes 1.4.0 → 1.6.0 on the public line.
 */
export const TUNNEL_CONTRACT = '1.6.0'
export const TUNNEL_VERSION_HEADER = 'agentistics-tunnel'
export const MACHINE_TUNNEL_PATH = '/v1/machine/tunnel'

export const CH_PATTERN = /^[A-Za-z0-9_-]{22}$/
export const SEMVER_PATTERN = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/
export const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/

/** Close codes (§7). */
export const CLOSE = {
  protocolError: 4400, unauthorized: 4401, notAllowed: 4403, idle: 4408,
  upgradeRequired: 4426, rateLimited: 4429, draining: 4503, internal: 4500,
} as const

/** `data` frames per direction that may be unacknowledged (§3.2). */
export const FLOW_WINDOW = 64
/** Plaintext per data frame: the base64 box and its frame stay under `maxFrameBytes` (§4.3). */
export const MAX_PLAINTEXT_BYTES = 192_512
export const MAX_AUDITS_PER_MINUTE = 30

export const REFUSE_CODES = ['not_approved', 'consent_required', 'busy', 'remote_access_off', 'upgrade_required'] as const
export type RefuseCode = (typeof REFUSE_CODES)[number]
export const CLOSE_CHANNEL_CODES = ['bye', 'integrity', 'idle', 'rekey', 'revoked'] as const
export type CloseChannelCode = (typeof CLOSE_CHANNEL_CODES)[number]
export const SESSION_OPEN_REFUSE_CODES = ['remote_sessions_off', 'unknown_project', 'harness_missing', 'busy', 'invalid', 'not_allowed'] as const
export type SessionOpenRefuseCode = (typeof SESSION_OPEN_REFUSE_CODES)[number]

export interface Admit { publicKey: string; fingerprint: string; label: string }

export interface Welcome { contract: string; min: string; maxFrameBytes: number; heartbeatS: number; drainAtS: number }

export type Incoming =
  | { t: 'welcome' } & Welcome
  | { t: 'drain'; inS: number }
  | { t: 'error'; code: string; reason: string; min?: string }
  /**
   * `admit` (tunnel 1.6.0, only on the Cloud's ephemeral machine): the viewer's public key from the Cloud's approved directory.
   * A machine that did not enable it ignores the field.
   */
  | { t: 'open'; ch: string; from: { viewerId: string; userId: string }; hs: Record<string, unknown>; admit?: Admit }
  | { t: 'data'; ch: string; n: number; box: string }
  | { t: 'ack'; ch: string; n: number }
  | { t: 'close'; ch: string; code: CloseChannelCode }
  /** tunnel 1.2.0: the workspace board moved to `rev` (05-board-sync §3.3). A wake-up for the sync loop, never data. */
  | { t: 'board.changed'; rev: number }

export type Parsed = { ok: true; frame: Incoming } | { ok: 'ignored' } | { ok: false; reason: string }

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown, max = 256): v is string => typeof v === 'string' && v.length >= 1 && v.length <= max
const count = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0

export function parseIncoming(raw: string): Parsed {
  let v: unknown
  try { v = JSON.parse(raw) } catch { return { ok: false, reason: 'not_json' } }
  if (!isObj(v) || typeof v.t !== 'string') return { ok: false, reason: 'not_a_frame' }
  switch (v.t) {
    case 'welcome':
      if (typeof v.contract === 'string' && SEMVER_PATTERN.test(v.contract) && typeof v.min === 'string' && SEMVER_PATTERN.test(v.min)
        && count(v.maxFrameBytes) && count(v.heartbeatS) && count(v.drainAtS)) {
        return { ok: true, frame: { t: 'welcome', contract: v.contract, min: v.min, maxFrameBytes: v.maxFrameBytes, heartbeatS: v.heartbeatS, drainAtS: v.drainAtS } }
      }
      return { ok: false, reason: 'bad_welcome' }
    case 'drain':
      return count(v.inS) ? { ok: true, frame: { t: 'drain', inS: v.inS } } : { ok: false, reason: 'bad_drain' }
    case 'error':
      return typeof v.code === 'string' && typeof v.reason === 'string'
        ? { ok: true, frame: { t: 'error', code: v.code.slice(0, 64), reason: v.reason.slice(0, 300), ...(typeof v.min === 'string' && SEMVER_PATTERN.test(v.min) ? { min: v.min } : {}) } }
        : { ok: false, reason: 'bad_error' }
    case 'open': {
      const from = v.from
      if (typeof v.ch === 'string' && CH_PATTERN.test(v.ch) && isObj(from) && str(from.viewerId, 64) && str(from.userId, 64) && isObj(v.hs)) {
        // A malformed `admit` is no admission (the field is advisory): the open goes on without it and the store decides.
        const a = v.admit
        const admit: Admit | null = isObj(a) && str(a.publicKey, 256) && BASE64_PATTERN.test(a.publicKey) && typeof a.fingerprint === 'string' && a.fingerprint.length <= 128
          ? { publicKey: a.publicKey, fingerprint: a.fingerprint, label: typeof a.label === 'string' ? a.label.slice(0, 80) : '' }
          : null
        return { ok: true, frame: { t: 'open', ch: v.ch, from: { viewerId: from.viewerId, userId: from.userId }, hs: v.hs, ...(admit ? { admit } : {}) } }
      }
      return { ok: false, reason: 'bad_open' }
    }
    case 'data':
      return typeof v.ch === 'string' && CH_PATTERN.test(v.ch) && count(v.n) && typeof v.box === 'string' && v.box.length >= 4 && v.box.length % 4 === 0 && BASE64_PATTERN.test(v.box)
        ? { ok: true, frame: { t: 'data', ch: v.ch, n: v.n, box: v.box } }
        : { ok: false, reason: 'bad_data' }
    case 'ack':
      return typeof v.ch === 'string' && CH_PATTERN.test(v.ch) && count(v.n) ? { ok: true, frame: { t: 'ack', ch: v.ch, n: v.n } } : { ok: false, reason: 'bad_ack' }
    case 'close':
      return typeof v.ch === 'string' && CH_PATTERN.test(v.ch) && (CLOSE_CHANNEL_CODES as readonly unknown[]).includes(v.code)
        ? { ok: true, frame: { t: 'close', ch: v.ch, code: v.code as CloseChannelCode } }
        : { ok: false, reason: 'bad_close' }
    case 'board.changed':
      return count(v.rev) ? { ok: true, frame: { t: 'board.changed', rev: v.rev } } : { ok: false, reason: 'bad_board_changed' }
    default:
      return { ok: 'ignored' }
  }
}

export function compareSemver(a: string, b: string): number {
  const x = a.split('.').map(Number)
  const y = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! < y[i]! ? -1 : 1
  return 0
}

// ── what the machine sends ─────────────────────────────────────────────────────────────────────
export const hello = (agent: string, caps: readonly string[], runnerCert?: unknown) =>
  ({ t: 'hello', contract: TUNNEL_CONTRACT, agent, caps: [...caps], ...(runnerCert !== undefined ? { runnerCert } : {}) })
export const accept = (ch: string, hs: unknown) => ({ t: 'accept', ch, hs })
export const refuse = (ch: string, code: RefuseCode) => ({ t: 'refuse', ch, code })
export const dataFrame = (ch: string, n: number, box: string) => ({ t: 'data', ch, n, box })
export const ack = (ch: string, n: number) => ({ t: 'ack', ch, n })
export const closeChannel = (ch: string, code: CloseChannelCode) => ({ t: 'close', ch, code })

export interface CapacityInput {
  slotsTotal: number; slotsUsed: number; queueDepth: number; oldestWaitS: number
  basis: 'ram' | 'swap' | 'cpu'; measuredAt: string
  harnesses?: string[]; projects?: string[]; remoteSessions?: boolean
}

/** `capacity`: the 1.1 fields only travel when the Cloud's welcome says it speaks 1.1.0 or newer (§3.1b). */
export function capacityFrame(c: CapacityInput, cloudContract: string) {
  const v11 = compareSemver(cloudContract, '1.1.0') >= 0
  return {
    t: 'capacity', slotsTotal: c.slotsTotal, slotsUsed: c.slotsUsed, queueDepth: c.queueDepth, oldestWaitS: c.oldestWaitS, basis: c.basis, measuredAt: c.measuredAt,
    ...(v11 && c.harnesses ? { harnesses: c.harnesses.slice(0, 16) } : {}),
    ...(v11 && c.projects ? { projects: c.projects.slice(0, 512) } : {}),
    ...(v11 && c.remoteSessions !== undefined ? { remoteSessions: c.remoteSessions } : {}),
  }
}

/** `audit` (1.1): what the machine did with a `session.open`, no content. Only for a Cloud that speaks 1.1.0. */
export function auditFrame(ch: string, outcome: 'opened' | 'refused', extra: { code?: SessionOpenRefuseCode; harness?: string }, cloudContract: string) {
  if (compareSemver(cloudContract, '1.1.0') < 0) return null
  const harness = extra.harness && /^[a-z0-9][a-z0-9-]{0,31}$/.test(extra.harness) ? extra.harness : undefined
  return { t: 'audit', ch, event: 'session.open', outcome, ...(outcome === 'refused' ? { code: extra.code ?? 'invalid' } : {}), ...(harness ? { harness } : {}) }
}

/** Full-jitter exponential backoff, 1 s → 60 s (§2). `rand` in [0,1). */
export function backoffMs(attempt: number, rand: () => number = Math.random): number {
  const cap = Math.min(60_000, 1000 * 2 ** Math.max(0, attempt))
  return Math.floor(rand() * cap) + 1
}
