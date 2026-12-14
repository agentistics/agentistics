/**
 * cloud/tunnel/approval.ts — numeric comparison with commitment (tunnel contract §5 steps 1–4, T4).
 *
 * THIS machine is the trusted device T. A candidate X (a new viewer, or another of the person's machines
 * becoming a trusted approver) arrives with its public key and a commitment `cX = sha256(nX)` to a random
 * 16-byte nonce. T answers with its own key and a fresh `nT`; X then reveals `nX`, T checks the commitment
 * and both sides derive the six digits
 *
 *     SAS = uint32be(sha256("agentistics-sas-v1" ‖ pubX ‖ pubT ‖ nX ‖ nT ‖ context)[0..4]) mod 10⁶
 * context = UTF-8 JSON [kind, id, userId]. Both devices must bind the same candidate identity.
 *
 * (pubX/pubT = the raw SPKI DER bytes, nX/nT = the 16 raw bytes). A Cloud in the middle has to commit to its
 * key before it sees nT, so it gets ONE guess per attempt (10⁻⁶) and every failed attempt is visible.
 *
 * The person TYPES the digits X shows; this module never hands T's own SAS out, so whoever drives the doors
 * (a CLI, the MCP, an agent) cannot confirm without looking at X. One wrong code ends the attempt. The
 * pending pairings live in memory only (a restart forgets them), at most `MAX_PENDING`, for `PAIRING_TTL_MS`.
 * Applying a confirmed pairing (the store write, the vault's step-up) is the caller's — see service.ts.
 *
 * THE CODE BACK (tunnel 1.4 §5 step 4 / §5.5, E12.MITM). X must not trust the pubT an offer carries before a
 * person proved it: a Cloud in the middle can hand X its own key. So once the person typed X's six digits here
 * (and passed the presence gate), T shows a SECOND code — the same bytes under `CONFIRM_LABEL` — which the person
 * types on X; X trusts pubT, and opens what it sealed, only once that matches (`CONFIRM_ENTRIES` tries, the last
 * wrong one ends the attempt). The code back is computed at reveal and handed out by `confirm` ON SUCCESS ONLY:
 * no list, no `ready`, no refusal carries it, and no door sends it to the Cloud.
 *
 * T also PINS the candidate's key read in step 1 (`Pending.req.publicKey`): `sameCandidateKey` compares every
 * later read of the directory with it, and a change ends the attempt (the caller DELETEs it, audited). The
 * commitment binds only nX, so a Cloud that sees nX could otherwise grind a pubX' matching both codes.
 */
import { fromB64, toB64, type EnvelopeBackend } from '../../../../contract/src/envelope'
import { ID } from './viewers'

export const SAS_LABEL = 'agentistics-sas-v1'
/** The code back's label (tunnel 1.4 §5.5): same transcript, different label, so it is never the SAS itself. */
export const CONFIRM_LABEL = 'agentistics-sas-confirm-v1'
/** How many times the person may type the code back on the candidate; the last wrong one ends the attempt. */
export const CONFIRM_ENTRIES = 3
export const NONCE_BYTES = 16
export const MAX_PENDING = 4
export const PAIRING_TTL_MS = 10 * 60_000

export type CandidateKind = 'viewer' | 'machine'

/** What X sends first (§5 step 1): its id, its person, its key, its commitment. */
export interface PairingRequest {
  kind: CandidateKind
  id: string
  userId: string
  /** X25519 SPKI base64. */
  publicKey: string
  /** sha256(nX), lowercase hex. */
  commitment: string
  label: string
}

export type PairingRefusal = 'invalid' | 'no_pairing' | 'commitment_mismatch' | 'not_revealed' | 'code_mismatch' | 'self' | 'key_changed'

const enc = new TextEncoder()
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
const cat = (...p: Uint8Array[]) => { const o = new Uint8Array(p.reduce((a, b) => a + b.length, 0)); let i = 0; for (const x of p) { o.set(x, i); i += x.length } return o }
const HEX64 = /^[0-9a-f]{64}$/

export async function commitmentOf(backend: EnvelopeBackend, nonce: Uint8Array): Promise<string> {
  return hex(await backend.sha256(nonce))
}

type Candidate = Pick<PairingRequest, 'kind' | 'id' | 'userId'>

async function sixDigits(backend: EnvelopeBackend, label: string, pubX: string, pubT: string, nX: Uint8Array, nT: Uint8Array, candidate: Candidate): Promise<string> {
  const x = fromB64(pubX)
  const t = fromB64(pubT)
  if (!x || !t) throw new Error('invalid key')
  const context = enc.encode(JSON.stringify([candidate.kind, candidate.id, candidate.userId]))
  const h = await backend.sha256(cat(enc.encode(label), x, t, nX, nT, context))
  const n = new DataView(h.buffer, h.byteOffset, 4).getUint32(0, false)
  return String(n % 1_000_000).padStart(6, '0')
}

/** Six digits, zero-padded. Throws on a key that is not base64 (callers validate first). */
export function sasOf(backend: EnvelopeBackend, pubX: string, pubT: string, nX: Uint8Array, nT: Uint8Array, candidate: Candidate): Promise<string> {
  return sixDigits(backend, SAS_LABEL, pubX, pubT, nX, nT, candidate)
}

/** The code back (tunnel 1.4 §5.5): `sasOf`'s formula under `CONFIRM_LABEL`, over the very same bytes. */
export function confirmOf(backend: EnvelopeBackend, pubX: string, pubT: string, nX: Uint8Array, nT: Uint8Array, candidate: Candidate): Promise<string> {
  return sixDigits(backend, CONFIRM_LABEL, pubX, pubT, nX, nT, candidate)
}

/** Constant-time over the six characters (the code is short; this keeps timing out of the question). */
export const sameCode = (a: string, b: string) => {
  if (a.length !== 6 || b.length !== 6) return false
  let d = 0
  for (let i = 0; i < 6; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return d === 0
}

/** T's key as the candidate may use it: ONLY ever built by `CodeBackGate` once the code back matched. */
export interface ConfirmedApprover { id: string; publicKey: string; confirmed: true }

/**
 * The CANDIDATE's side of the code back (tunnel 1.4 §5.5), isomorphic: any public V (and the T4 machine
 * candidate, should it ever keep T's key) holds the offer's pubT here and trusts it only after the person typed
 * the code T showed. `CONFIRM_ENTRIES` entries, counted synchronously (two typings in flight cannot share one
 * entry); the last wrong one ENDS the attempt (`onEnd` is where the caller DELETEs it on the Cloud, audited).
 * No oracle: a wrong entry says only how many remain, never the expected code; the SAS itself is not accepted.
 */
export class CodeBackGate {
  private entries = 0
  private state: 'waiting' | 'confirmed' | 'ended' = 'waiting'
  private constructor(private readonly expected: string, private readonly approverKey: { id: string; publicKey: string }) {}

  /** From the candidate's own transcript: its key and nonce, the offer's pubT and nT, its own identity. */
  static async create(backend: EnvelopeBackend, t: { pubX: string; pubT: string; nX: Uint8Array; nT: Uint8Array; candidate: Candidate; approverId: string }): Promise<CodeBackGate> {
    return new CodeBackGate(await confirmOf(backend, t.pubX, t.pubT, t.nX, t.nT, t.candidate), { id: t.approverId, publicKey: t.pubT })
  }

  type(code: unknown): { ok: true } | { ok: false; left: number; ended: boolean } {
    if (this.state === 'confirmed') return { ok: true }
    if (this.state === 'ended') return { ok: false, left: 0, ended: true }
    const typed = typeof code === 'string' ? code.replace(/\s+/g, '') : ''
    if (/^\d{6}$/.test(typed) && sameCode(typed, this.expected)) { this.state = 'confirmed'; return { ok: true } }
    this.entries++
    const left = CONFIRM_ENTRIES - this.entries
    if (left <= 0) this.state = 'ended'
    return { ok: false, left: Math.max(0, left), ended: left <= 0 }
  }

  get ended(): boolean { return this.state === 'ended' }
  /** null until the code back matched: nothing sealed by pubT may be opened (nor acknowledged) before that. */
  approver(): ConfirmedApprover | null {
    return this.state === 'confirmed' ? { ...this.approverKey, confirmed: true } : null
  }
}

export function validRequest(v: unknown): v is PairingRequest {
  if (!v || typeof v !== 'object') return false
  const o = v as Record<string, unknown>
  const key = fromB64(typeof o.publicKey === 'string' ? o.publicKey : '')
  return (o.kind === 'viewer' || o.kind === 'machine') && typeof o.id === 'string' && ID.test(o.id)
    && typeof o.userId === 'string' && ID.test(o.userId) && typeof o.publicKey === 'string' && o.publicKey.length < 200
    && key !== null && key.length >= 32 && typeof o.commitment === 'string' && HEX64.test(o.commitment)
    && typeof o.label === 'string' && o.label.length <= 80
}

interface Pending {
  req: PairingRequest
  nT: Uint8Array
  createdAt: number
  sas: string | null
  /** The code back, computed with `sas`; leaves this book only through a successful `confirm`. */
  confirm: string | null
}

export interface BeginAnswer { pairingId: string; publicKey: string; nonce: string; expiresAt: string }
export interface PairingView { pairingId: string; kind: CandidateKind; id: string; label: string; revealed: boolean; expiresAt: string }

export class PairingBook {
  private pending = new Map<string, Pending>()
  /** Attempts that ended on a wrong commitment or a wrong code — every failed attempt is visible (§5). */
  failed = 0

  constructor(
    private readonly backend: EnvelopeBackend,
    /** T: this machine's own id and envelope key. */
    private readonly self: () => Promise<{ id: string; publicKey: string }>,
    private readonly now: () => number = Date.now,
  ) {}

  private sweep(): void {
    const t = this.now()
    for (const [id, p] of this.pending) if (t - p.createdAt >= PAIRING_TTL_MS) this.pending.delete(id)
  }

  private live(pairingId: string): Pending | null {
    this.sweep()
    return typeof pairingId === 'string' ? this.pending.get(pairingId) ?? null : null
  }

  list(): PairingView[] {
    this.sweep()
    return [...this.pending].map(([pairingId, p]) => ({
      pairingId, kind: p.req.kind, id: p.req.id, label: p.req.label, revealed: p.sas !== null,
      expiresAt: new Date(p.createdAt + PAIRING_TTL_MS).toISOString(),
    }))
  }

  /** §5 step 2: T picks nT and answers (pubT, nT). A fifth pending pairing pushes out the oldest. */
  async begin(req: unknown): Promise<{ ok: true; answer: BeginAnswer } | { ok: false; refuse: PairingRefusal }> {
    if (!validRequest(req)) return { ok: false, refuse: 'invalid' }
    const me = await this.self()
    if (req.publicKey === me.publicKey || (req.kind === 'machine' && req.id === me.id)) return { ok: false, refuse: 'self' }
    this.sweep()
    while (this.pending.size >= MAX_PENDING) this.pending.delete(this.pending.keys().next().value as string)
    const pairingId = toB64(this.backend.randomBytes(12)).replace(/\+/g, '-').replace(/\//g, '_')
    const nT = this.backend.randomBytes(NONCE_BYTES)
    const createdAt = this.now()
    this.pending.set(pairingId, { req: { ...req }, nT, createdAt, sas: null, confirm: null })
    return { ok: true, answer: { pairingId, publicKey: me.publicKey, nonce: toB64(nT), expiresAt: new Date(createdAt + PAIRING_TTL_MS).toISOString() } }
  }

  /** §5 step 3: X reveals nX. A nonce that does not open the commitment ends the attempt. */
  async reveal(pairingId: string, nonce: unknown): Promise<{ ok: true } | { ok: false; refuse: PairingRefusal }> {
    const p = this.live(pairingId)
    if (!p) return { ok: false, refuse: 'no_pairing' }
    const nX = typeof nonce === 'string' ? fromB64(nonce) : null
    if (!nX || nX.length !== NONCE_BYTES) return { ok: false, refuse: 'invalid' }
    if (p.sas !== null) return { ok: false, refuse: 'invalid' }
    if ((await commitmentOf(this.backend, nX)) !== p.req.commitment) {
      this.pending.delete(pairingId)
      this.failed++
      return { ok: false, refuse: 'commitment_mismatch' }
    }
    const pubT = (await this.self()).publicKey
    p.sas = await sasOf(this.backend, p.req.publicKey, pubT, nX, p.nT, p.req)
    p.confirm = await confirmOf(this.backend, p.req.publicKey, pubT, nX, p.nT, p.req)
    return { ok: true }
  }

  /**
   * §5 step 4: the person typed the six digits X shows. Right → the candidate (removed from the book: it is
   * the caller's to apply) AND the code back for the person to type on X (§5.5). Wrong → the attempt is over
   * (one guess) and nothing else is said.
   */
  confirm(pairingId: string, code: unknown): { ok: true; candidate: PairingRequest; confirmCode: string } | { ok: false; refuse: PairingRefusal } {
    const p = this.live(pairingId)
    if (!p) return { ok: false, refuse: 'no_pairing' }
    if (p.sas === null) return { ok: false, refuse: 'not_revealed' }
    const typed = typeof code === 'string' ? code.replace(/\s+/g, '') : ''
    this.pending.delete(pairingId)
    if (!/^\d{6}$/.test(typed) || !sameCode(typed, p.sas) || p.confirm === null) { this.failed++; return { ok: false, refuse: 'code_mismatch' } }
    return { ok: true, candidate: p.req, confirmCode: p.confirm }
  }

  /**
   * T's pin on the candidate key read in step 1: true only when `publicKey` is the one this attempt began with.
   * A live pairing whose key changed is ENDED here (counted as failed); the caller ends it on the Cloud too.
   */
  sameCandidateKey(pairingId: string, publicKey: unknown): boolean {
    const p = this.live(pairingId)
    if (!p) return false
    if (typeof publicKey === 'string' && publicKey === p.req.publicKey) return true
    this.pending.delete(pairingId)
    this.failed++
    return false
  }

  /** Whether `confirm` could run now (used to ask the vault's step-up only for a live, revealed pairing). */
  ready(pairingId: string): boolean { return this.live(pairingId)?.sas != null }

  cancel(pairingId: string): boolean { return this.pending.delete(pairingId) }
}
