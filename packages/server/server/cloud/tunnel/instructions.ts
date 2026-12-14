/**
 * cloud/tunnel/instructions.ts — the sealed `viewer.approve` / `viewer.revoke` a trusted device sends to each
 * of the person's machines (tunnel contract §5 step 5 and "Revocation"), relayed by the Cloud as a mailbox.
 *
 * Applying one is the ONLY way an approval made elsewhere reaches this machine's gate, so every check fails
 * closed:
 *  1. the sender named in the envelope must already be a TRUSTED device of this machine — one of the person's
 *     machines it paired with (T4) or one of its approved viewers — and the envelope is opened against THAT
 *     pin. No pin → refused; never opened with a null pin (no trust-on-first-use);
 *  2. addressed to this machine, under this workspace's instance id, inside envelope-crypto's freshness window;
 *  3. the instruction's person is the sender's person and this machine's owner (another person's viewer is
 *     E13 — not in this version);
 *  4. `at` is not in the future of the seal and not older than the window; a revocation leaves a tombstone,
 *     so a replayed older approval cannot bring the viewer back; replays of the same instruction are no-ops.
 * Nothing here reads the plaintext before the envelope authenticates.
 */
import {
  cloudInstanceId, ENVELOPE_FRESH_MS, ENVELOPE_SKEW_MS, fromB64, open as openEnvelope, peekEnvelope, seal,
  type EnvelopeBackend, type SealedEnvelope,
} from '../../../../contract/src/envelope'
import { ID, type ViewerStore } from './viewers'

export interface ApproveInstruction { t: 'viewer.approve'; viewerId: string; userId: string; envelopeKey: string; at: string; label?: string }
export interface RevokeInstruction { t: 'viewer.revoke'; viewerId: string; userId: string; at: string }
export type Instruction = ApproveInstruction | RevokeInstruction
/** §5.3: the whole set of machines T trusts at `at`, sealed by T to the new viewer V (a newer `at` replaces it). */
export interface PinsInstruction { t: 'viewer.pins'; viewerId: string; userId: string; machines: { machineId: string; envelopeKey: string; label?: string }[]; at: string }

export interface InstructionIdentity { machineId: string; workspaceId: string; envelopePublicKey: string; envelopePrivateKey: string }

/** `unsupported_type`: `viewer.pins` (addressed to a viewer, never to a machine) or `backupkey.share` (not in 1.x, §5.3). */
export type ApplyRefusal = 'malformed' | 'unknown_sender' | 'not_trusted' | 'stale' | 'wrong_person' | 'revoked' | 'owner_unknown' | 'unsupported_type'
export type ApplyResult =
  | { ok: true; t: Instruction['t']; viewerId: string; outcome: 'added' | 'replaced' | 'unchanged' | 'removed' | 'already_removed' | 'superseded' }
  | { ok: false; refuse: ApplyRefusal }

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const isoMs = (v: unknown) => (typeof v === 'string' && v.length <= 40 ? Date.parse(v) : NaN)

/** Seal one instruction from this machine (T) to one recipient it trusts. */
export function sealInstruction(backend: EnvelopeBackend, me: InstructionIdentity, to: { id: string; publicKey: string }, instr: Instruction | PinsInstruction): Promise<SealedEnvelope> {
  return seal(backend, {
    plaintext: JSON.stringify(instr),
    senderMachineId: me.machineId, senderPrivateKey: me.envelopePrivateKey, senderPublicKey: me.envelopePublicKey,
    recipientMachineId: to.id, recipientPublicKey: to.publicKey,
    instanceId: cloudInstanceId(me.workspaceId),
  })
}

/** One sealed copy per trusted machine of the person — recipients are the PINNED keys, never the Cloud's list. */
export async function sealForTrustedMachines(backend: EnvelopeBackend, me: InstructionIdentity, viewers: ViewerStore, instr: Instruction): Promise<{ to: string; envelope: SealedEnvelope }[]> {
  const out: { to: string; envelope: SealedEnvelope }[] = []
  for (const m of await viewers.trustedMachines()) {
    if (m.userId !== instr.userId || m.machineId === me.machineId) continue
    out.push({ to: m.machineId, envelope: await sealInstruction(backend, me, { id: m.machineId, publicKey: m.publicKey }, instr) })
  }
  return out
}

/** Types a machine knows of but never applies (§5.3): answered `unsupported_type`, still acknowledged. */
const NOT_FOR_A_MACHINE = new Set(['viewer.pins', 'backupkey.share'])

function readInstruction(text: string, senderUserId: string, createdAt: string): Instruction | 'unsupported_type' | null {
  let v: unknown
  try { v = JSON.parse(text) } catch { return null }
  if (!isObj(v)) return null
  if (typeof v.t === 'string' && NOT_FOR_A_MACHINE.has(v.t)) return 'unsupported_type'
  // Contract-today revoke has only viewerId. Defaults come from the authenticated envelope/pin,
  // never from Cloud metadata. Explicit (including null/invalid) fields must still validate.
  if (v.t === 'viewer.revoke') {
    if (v.userId === undefined) v.userId = senderUserId
    if (v.at === undefined) v.at = createdAt
  }
  if (typeof v.viewerId !== 'string' || !ID.test(v.viewerId) || typeof v.userId !== 'string' || !ID.test(v.userId)) return null
  if (!Number.isFinite(isoMs(v.at))) return null
  if (v.t === 'viewer.approve') {
    const key = typeof v.envelopeKey === 'string' && v.envelopeKey.length < 200 ? fromB64(v.envelopeKey) : null
    if (!key || key.length < 32) return null
    if (v.label !== undefined && (typeof v.label !== 'string' || v.label.length > 80)) return null
    return { t: 'viewer.approve', viewerId: v.viewerId, userId: v.userId, envelopeKey: v.envelopeKey as string, at: v.at as string, ...(typeof v.label === 'string' ? { label: v.label } : {}) }
  }
  if (v.t === 'viewer.revoke') return { t: 'viewer.revoke', viewerId: v.viewerId, userId: v.userId, at: v.at as string }
  return null
}

export async function applyInstruction(deps: {
  backend: EnvelopeBackend
  identity: InstructionIdentity
  viewers: ViewerStore
  /** The machine's owner, from the Cloud's record of this machine; null = not known yet → refused. */
  ownerUserId: string | null
  now?: () => number
  /** A viewer lost its pin: its open channels end at once. */
  onRemoved?: (viewerId: string) => Promise<void> | void
}, envelope: unknown): Promise<ApplyResult> {
  const no = (refuse: ApplyRefusal): ApplyResult => ({ ok: false, refuse })
  const env = peekEnvelope(envelope)
  if (!env || !ID.test(env.senderMachineId)) return no('malformed')
  if (!deps.ownerUserId) return no('owner_unknown')

  // 1. The pin: a machine this one paired with, else one of its approved viewers. Nothing else.
  const machine = await deps.viewers.trustedMachine(env.senderMachineId)
  const viewer = machine ? null : await deps.viewers.get(env.senderMachineId)
  const sender = machine ? { publicKey: machine.publicKey, userId: machine.userId } : viewer ? { publicKey: viewer.publicKey, userId: viewer.userId } : null
  if (!sender) return no('unknown_sender')

  const nowMs = (deps.now ?? Date.now)()
  const opened = await openEnvelope(deps.backend, {
    envelope, recipientPrivateKey: deps.identity.envelopePrivateKey, recipientPublicKey: deps.identity.envelopePublicKey,
    pinnedSenderPublicKey: sender.publicKey, expectedSenderMachineId: env.senderMachineId,
    expectedRecipientMachineId: deps.identity.machineId, expectedInstanceId: cloudInstanceId(deps.identity.workspaceId),
    now: new Date(nowMs),
  })
  if (!opened.ok) return no(opened.reason === 'stale' ? 'stale' : 'not_trusted')
  const instr = readInstruction(opened.plaintext, sender.userId, env.createdAt)
  if (!instr) return no('malformed')
  if (instr === 'unsupported_type') return no('unsupported_type')

  // 3. Whose: the sender's person, and this machine's owner.
  if (instr.userId !== sender.userId || instr.userId !== deps.ownerUserId) return no('wrong_person')

  // 4. When: never after the seal itself (plus skew), never older than the window.
  const at = isoMs(instr.at)
  const sealedAt = isoMs(env.createdAt)
  if (!(at <= sealedAt + ENVELOPE_SKEW_MS && at <= nowMs + ENVELOPE_SKEW_MS && at >= nowMs - ENVELOPE_FRESH_MS)) return no('stale')

  const tomb = await deps.viewers.tombstone(instr.viewerId)
  const existing = await deps.viewers.get(instr.viewerId)
  if (instr.t === 'viewer.revoke') {
    // `superseded`: the viewer was approved again AFTER this revoke's `at` (an old revoke replayed): it stays.
    const r = await deps.viewers.revoke(instr.viewerId, instr.at)
    if (r === 'removed') await deps.onRemoved?.(instr.viewerId)
    return { ok: true, t: instr.t, viewerId: instr.viewerId, outcome: r === 'removed' ? 'removed' : r === 'superseded' ? 'superseded' : 'already_removed' }
  }
  if (tomb && Date.parse(tomb.at) >= at) return no('revoked')
  if (existing?.sourceAt && Date.parse(existing.sourceAt) >= at) return { ok: true, t: instr.t, viewerId: instr.viewerId, outcome: 'unchanged' }
  await deps.viewers.add({
    viewerId: instr.viewerId, userId: instr.userId, publicKey: instr.envelopeKey, scope: 'interact',
    label: instr.label ?? '', approvedAt: new Date(nowMs).toISOString(), source: 'sealed', sourceAt: instr.at,
  })
  // A changed key replaces the pin: channels opened under the old one must not outlive it.
  if (existing && existing.publicKey !== instr.envelopeKey) await deps.onRemoved?.(instr.viewerId)
  return { ok: true, t: instr.t, viewerId: instr.viewerId, outcome: existing ? 'replaced' : 'added' }
}
