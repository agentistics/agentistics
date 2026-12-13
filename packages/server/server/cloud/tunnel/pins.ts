/**
 * cloud/tunnel/pins.ts — `viewer.pins` (tunnel contract 02 §5.3, 1.3): the keys of the person's machines a new
 * viewer V pins, sealed by the trusted device T that approved it.
 *
 * EMIT (this machine is T): after the person confirmed V's six digits, T seals the WHOLE set it trusts at `at` —
 * itself plus its pinned trusted machines of that person, never the Cloud's list — to V's key (the one the digits
 * confirmed). RECEIVE (V's side, isomorphic over the envelope backend): V opens it against pubT only once the person
 * CONFIRMED that key with the code back (tunnel 1.4 §5.5 — `CodeBackGate.approver()` in approval.ts is the only thing
 * that builds such an approver), never the offer's key on its own nor one the Cloud names afterwards; before the code
 * back matched V neither reads nor acknowledges its mailbox. A newer `at` replaces the set, an older one changes
 * nothing. A machine never applies `viewer.pins` (instructions.ts answers `unsupported_type`).
 */
import {
  cloudInstanceId, ENVELOPE_FRESH_MS, ENVELOPE_SKEW_MS, fromB64, open as openEnvelope, peekEnvelope,
  type EnvelopeBackend, type EnvelopePrivateKey, type SealedEnvelope,
} from '../../../../contract/src/envelope'
import { sealInstruction, type InstructionIdentity, type PinsInstruction } from './instructions'
import type { ConfirmedApprover } from './approval'
import { ID, type ViewerStore } from './viewers'

export const MAX_PINNED_MACHINES = 64

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const isoMs = (v: unknown) => (typeof v === 'string' && v.length <= 40 ? Date.parse(v) : NaN)
const validKey = (v: unknown) => typeof v === 'string' && v.length < 200 && (fromB64(v)?.length ?? 0) >= 32

/** T's pins for V: itself first, then every trusted machine of that person it PINS. */
export async function buildPins(me: InstructionIdentity & { label?: string }, viewers: ViewerStore, v: { viewerId: string; userId: string }, at: string): Promise<PinsInstruction> {
  const machines: PinsInstruction['machines'] = [{ machineId: me.machineId, envelopeKey: me.envelopePublicKey, ...(me.label ? { label: me.label.slice(0, 80) } : {}) }]
  for (const m of await viewers.trustedMachines()) {
    if (m.userId !== v.userId || m.machineId === me.machineId) continue
    machines.push({ machineId: m.machineId, envelopeKey: m.publicKey, ...(m.label ? { label: m.label.slice(0, 80) } : {}) })
  }
  return { t: 'viewer.pins', viewerId: v.viewerId, userId: v.userId, machines: machines.slice(0, MAX_PINNED_MACHINES), at }
}

export function sealPins(backend: EnvelopeBackend, me: InstructionIdentity, viewer: { viewerId: string; publicKey: string }, pins: PinsInstruction): Promise<SealedEnvelope> {
  return sealInstruction(backend, me, { id: viewer.viewerId, publicKey: viewer.publicKey }, pins)
}

export type PinsRefusal = 'malformed' | 'not_trusted' | 'stale' | 'wrong_viewer' | 'wrong_person' | 'not_confirmed'
export type PinsResult =
  | { ok: true; outcome: 'replaced' | 'unchanged'; pins: PinsInstruction }
  | { ok: false; refuse: PinsRefusal }

/**
 * V's side. `approver` = T's id and key AS CONFIRMED BY THE CODE BACK (`confirmed: true`, from `CodeBackGate`);
 * anything else is refused before the envelope is even looked at. `current` = the set V holds (its `at`).
 * Every check fails closed and nothing is read before the envelope authenticates against that pin.
 */
export async function openPins(backend: EnvelopeBackend, v: {
  viewerId: string
  userId: string
  workspaceId: string
  publicKey: string
  privateKey: EnvelopePrivateKey
  approver: ConfirmedApprover
  current?: { at: string } | null
  now?: () => number
}, envelope: unknown): Promise<PinsResult> {
  const no = (refuse: PinsRefusal): PinsResult => ({ ok: false, refuse })
  // Runtime check too: a caller that forged the type (or passed the offer's key) still gets nothing.
  if (!v.approver || (v.approver as { confirmed?: unknown }).confirmed !== true) return no('not_confirmed')
  const env = peekEnvelope(envelope)
  if (!env) return no('malformed')
  if (env.senderMachineId !== v.approver.id) return no('not_trusted')
  const nowMs = (v.now ?? Date.now)()
  const opened = await openEnvelope(backend, {
    envelope, recipientPrivateKey: v.privateKey, recipientPublicKey: v.publicKey,
    pinnedSenderPublicKey: v.approver.publicKey, expectedSenderMachineId: v.approver.id,
    expectedRecipientMachineId: v.viewerId, expectedInstanceId: cloudInstanceId(v.workspaceId), now: new Date(nowMs),
  })
  if (!opened.ok) return no(opened.reason === 'stale' ? 'stale' : 'not_trusted')
  let p: unknown
  try { p = JSON.parse(opened.plaintext) } catch { return no('malformed') }
  if (!isObj(p) || p.t !== 'viewer.pins' || !Array.isArray(p.machines) || p.machines.length === 0 || p.machines.length > MAX_PINNED_MACHINES) return no('malformed')
  if (typeof p.viewerId !== 'string' || typeof p.userId !== 'string' || !ID.test(p.viewerId) || !ID.test(p.userId)) return no('malformed')
  const machines: PinsInstruction['machines'] = []
  const seen = new Set<string>()
  for (const m of p.machines) {
    if (!isObj(m) || typeof m.machineId !== 'string' || !ID.test(m.machineId) || seen.has(m.machineId) || !validKey(m.envelopeKey)) return no('malformed')
    if (m.label !== undefined && (typeof m.label !== 'string' || m.label.length > 80)) return no('malformed')
    seen.add(m.machineId)
    machines.push({ machineId: m.machineId, envelopeKey: m.envelopeKey as string, ...(typeof m.label === 'string' ? { label: m.label } : {}) })
  }
  if (p.viewerId !== v.viewerId) return no('wrong_viewer')
  if (p.userId !== v.userId) return no('wrong_person')
  const at = isoMs(p.at)
  if (!Number.isFinite(at) || !(at <= isoMs(env.createdAt) + ENVELOPE_SKEW_MS && at <= nowMs + ENVELOPE_SKEW_MS && at >= nowMs - ENVELOPE_FRESH_MS)) return no('stale')
  const pins: PinsInstruction = { t: 'viewer.pins', viewerId: p.viewerId, userId: p.userId, machines, at: p.at as string }
  if (v.current && isoMs(v.current.at) >= at) return { ok: true, outcome: 'unchanged', pins }
  return { ok: true, outcome: 'replaced', pins }
}
