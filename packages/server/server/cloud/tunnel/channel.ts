/**
 * cloud/tunnel/channel.ts — the machine's end of the E2E channel (tunnel contract §4). No new crypto:
 * the handshake is two `envelope-crypto` envelopes (isomorphic, shared vectors), the data is AES-256-GCM
 * under keys derived from the two ephemerals and the transcript. The relay never holds a key.
 *
 *  hs1 (viewer→machine) is opened ONLY against the key in the approved-viewer set; no pin → `not_approved`,
 *  never a null pin (that would be trust-on-first-use, the hole E12 closes).
 *  keys = HKDF-SHA256(ikm = X25519(eV,eM), salt = sha256(digest(hs1) ‖ digest(hs2)) [raw 32-byte digests],
 *         info = "agentistics-tunnel-v1" ‖ ch) → 64 bytes = k_v2m ‖ k_m2v.
 */
import { cloudInstanceId, envelopeDigest, fromB64, open as openEnvelope, seal, toB64, type EnvelopeBackend } from '../../../../contract/src/envelope'
import type { ViewerStore } from './viewers'
import type { RefuseCode } from './wire'

export const PROTO = 'agentistics-tunnel/0.1'
export const KDF_LABEL = 'agentistics-tunnel-v1'
/** Rekey by a new channel at n = 2^20 or after one hour, whichever first (§4.2). */
export const REKEY_AT_N = 2 ** 20
export const REKEY_AFTER_MS = 60 * 60_000

const enc = new TextEncoder()
const unhex = (h: string) => Uint8Array.from(h.match(/../g)!.map((b) => parseInt(b, 16)))
const cat = (...p: Uint8Array[]) => { const o = new Uint8Array(p.reduce((a, b) => a + b.length, 0)); let i = 0; for (const x of p) { o.set(x, i); i += x.length } return o }

/** Digests of handshakes already accepted, kept for the freshness window so a replayed hs1 is refused (§4.1). */
export class ReplaySet {
  private seen = new Map<string, number>()
  constructor(private readonly ttlMs = 2 * 60 * 60_000, private readonly now: () => number = Date.now) {}
  /** True when new (and now remembered). */
  add(digest: string): boolean {
    const t = this.now()
    for (const [d, at] of this.seen) if (t - at > this.ttlMs) this.seen.delete(d)
    if (this.seen.has(digest)) return false
    this.seen.set(digest, t)
    return true
  }
  has(digest: string): boolean { return this.seen.has(digest) }
}

export class MachineChannel {
  private sendN = 0
  private lastRecv = -1
  private opening = false
  private readonly born: number
  constructor(
    readonly ch: string,
    private readonly backend: EnvelopeBackend,
    private readonly kV2M: Uint8Array,
    private readonly kM2V: Uint8Array,
    private readonly now: () => number = Date.now,
  ) { this.born = now() }

  private iv(n: number): Uint8Array {
    const iv = new Uint8Array(12)
    new DataView(iv.buffer).setBigUint64(4, BigInt(n))
    return iv
  }
  private aad(dir: 'v2m' | 'm2v', n: number) { return enc.encode(JSON.stringify([KDF_LABEL, this.ch, dir, n])) }

  /** True once this channel must be replaced by a new handshake. */
  get needsRekey(): boolean { return this.sendN >= REKEY_AT_N || this.lastRecv + 1 >= REKEY_AT_N || this.now() - this.born >= REKEY_AFTER_MS }

  async seal(plaintext: Uint8Array): Promise<{ n: number; box: string }> {
    const n = this.sendN++
    const { ciphertext, tag } = await this.backend.aesGcmEncrypt(this.kM2V, this.iv(n), this.aad('m2v', n), plaintext)
    return { n, box: toB64(cat(ciphertext, tag)) }
  }

  /** The plaintext, or null when the counter is not exactly the next or the box does not authenticate (→ `integrity`). */
  async receive(n: number, box: string): Promise<Uint8Array | null> {
    // A second open while one is in flight fails closed: the counter cannot be checked twice against one value.
    if (this.opening || n !== this.lastRecv + 1) return null
    const bytes = fromB64(box)
    if (!bytes || bytes.length < 16) return null
    this.opening = true
    try {
      const plain = await this.backend.aesGcmDecrypt(this.kV2M, this.iv(n), this.aad('v2m', n), bytes.slice(0, -16), bytes.slice(-16))
      this.lastRecv = n
      return plain
    } catch { return null } finally { this.opening = false }
  }
}

export interface HandshakeIdentity { machineId: string; workspaceId: string; envelopePublicKey: string; envelopePrivateKey: string }

export type HandshakeResult =
  | { ok: true; hs2: unknown; channel: MachineChannel; viewerId: string; userId: string; scope: 'read' | 'interact' }
  | { ok: false; refuse: RefuseCode }

/** Everything between a relayed `open` and the `accept`/`refuse` the machine answers (§4.1 steps 2–4). */
export async function acceptHandshake(deps: {
  backend: EnvelopeBackend
  identity: HandshakeIdentity
  viewers: ViewerStore
  /** The machine's owner (from the Cloud's own record of this machine). Another person's viewer is refused here too. */
  ownerUserId: string
  replay: ReplaySet
  now?: () => number
}, ch: string, from: { viewerId: string; userId: string }, hs: Record<string, unknown>): Promise<HandshakeResult> {
  const { backend, identity } = deps
  const no = (refuse: RefuseCode): HandshakeResult => ({ ok: false, refuse })
  const viewer = await deps.viewers.get(from.viewerId)
  // No pin → no handshake, whatever the relay says about who is asking.
  if (!viewer) return no('not_approved')
  if (viewer.userId !== from.userId) return no('not_approved')
  // Personal machine: only its owner (another person's machine needs that machine's own consent, E13, not in this version).
  if (viewer.userId !== deps.ownerUserId) return no('consent_required')

  const digest1 = await envelopeDigest(backend, hs as { ciphertext: string; tag: string }).catch(() => '')
  if (!digest1 || deps.replay.has(digest1)) return no('not_approved')
  const opened = await openEnvelope(backend, {
    envelope: hs,
    recipientPrivateKey: identity.envelopePrivateKey,
    recipientPublicKey: identity.envelopePublicKey,
    pinnedSenderPublicKey: viewer.publicKey,
    expectedSenderMachineId: viewer.viewerId,
    expectedRecipientMachineId: identity.machineId,
    expectedInstanceId: cloudInstanceId(identity.workspaceId),
    ...(deps.now ? { now: new Date(deps.now()) } : {}),
  })
  if (!opened.ok) return no('not_approved')
  let body: Record<string, unknown>
  try { body = JSON.parse(opened.plaintext) as Record<string, unknown> } catch { return no('not_approved') }
  if (body.t !== 'hs1') return no('not_approved')
  if (body.proto !== PROTO) return no('upgrade_required')
  if (body.ch !== ch || body.machineId !== identity.machineId || body.viewerId !== viewer.viewerId) return no('not_approved')
  const eV = typeof body.eV === 'string' ? fromB64(body.eV) : null
  if (!eV || eV.length !== 44) return no('not_approved')
  if (!deps.replay.add(digest1)) return no('not_approved')

  const eM = await backend.generateEphemeral()
  const hs2 = await seal(backend, {
    plaintext: JSON.stringify({ t: 'hs2', ch, eM: toB64(eM.publicSpki), h1: digest1 }),
    senderMachineId: identity.machineId,
    senderPrivateKey: identity.envelopePrivateKey,
    senderPublicKey: identity.envelopePublicKey,
    recipientMachineId: viewer.viewerId,
    recipientPublicKey: viewer.publicKey,
    instanceId: cloudInstanceId(identity.workspaceId),
  })
  let ikm: Uint8Array
  try { ikm = await backend.x25519(eM.privateKey, eV) } catch { return no('not_approved') }
  const digest2 = await envelopeDigest(backend, hs2)
  const keys = await channelKeys(backend, ikm, digest1, digest2, ch)
  return { ok: true, hs2, channel: new MachineChannel(ch, backend, keys.kV2M, keys.kM2V, deps.now), viewerId: viewer.viewerId, userId: viewer.userId, scope: viewer.scope }
}

/**
 * §4.1 step 4, the key schedule (fixtures/v1/tunnel-kdf.json): salt = sha256(d1 ‖ d2) over the 64 RAW
 * digest bytes — never their 128 hex characters — and info = "agentistics-tunnel-v1" ‖ ch.
 * `digest1`/`digest2` are the lowercase hex `envelopeDigest` returns.
 */
export async function channelKeys(backend: EnvelopeBackend, ikm: Uint8Array, digest1: string, digest2: string, ch: string): Promise<{ salt: Uint8Array; kV2M: Uint8Array; kM2V: Uint8Array }> {
  if (!/^[0-9a-f]{64}$/.test(digest1) || !/^[0-9a-f]{64}$/.test(digest2)) throw new Error('digest must be 64 lowercase hex characters')
  const salt = await backend.sha256(cat(unhex(digest1), unhex(digest2)))
  const keys = await backend.hkdfSha256(ikm, salt, enc.encode(KDF_LABEL + ch), 64)
  return { salt, kV2M: keys.slice(0, 32), kM2V: keys.slice(32) }
}
