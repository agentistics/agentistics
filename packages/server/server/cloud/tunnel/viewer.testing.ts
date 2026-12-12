/**
 * A test viewer: the other end of channel.ts, written independently from the contract (§4.1–4.2) so a
 * test proves the two halves agree, and so a hostile relay can be played against the machine.
 * Not used by the product (the real viewer is the browser's, V1V.7).
 */
import { cloudInstanceId, envelopeDigest, fromB64, open, seal, toB64, type EnvelopeBackend } from '../../../../contract/src/envelope'
import { KDF_LABEL, PROTO } from './channel'

const enc = new TextEncoder()
const unhex = (h: string) => Uint8Array.from(h.match(/../g)!.map((b) => parseInt(b, 16)))
const cat = (...p: Uint8Array[]) => { const o = new Uint8Array(p.reduce((a, b) => a + b.length, 0)); let i = 0; for (const x of p) { o.set(x, i); i += x.length } return o }

export class TestViewer {
  n = 0
  recvN = -1
  keys: { v2m: Uint8Array; m2v: Uint8Array } | null = null
  constructor(
    readonly backend: EnvelopeBackend,
    readonly viewerId: string,
    readonly userId: string,
    readonly key: { publicKey: string; privateKey: string },
    readonly machine: { id: string; envelopePublicKey: string; workspaceId: string },
  ) {}

  static async create(backend: EnvelopeBackend, viewerId: string, userId: string, machine: TestViewer['machine']) {
    return new TestViewer(backend, viewerId, userId, await backend.generateKeypair(), machine)
  }

  private eV: { privateKey: string | CryptoKey; publicSpki: Uint8Array } | null = null
  hs1Digest = ''

  /** hs1 for `ch`; `overrides` lets a test forge fields (proto, ch, machineId …). */
  async hs1(ch: string, overrides: Record<string, unknown> = {}, sealOver: Partial<{ senderMachineId: string; instanceId: string }> = {}) {
    this.eV = await this.backend.generateEphemeral()
    const env = await seal(this.backend, {
      plaintext: JSON.stringify({ t: 'hs1', proto: PROTO, ch, machineId: this.machine.id, viewerId: this.viewerId, eV: toB64(this.eV.publicSpki), at: new Date().toISOString(), ...overrides }),
      senderMachineId: sealOver.senderMachineId ?? this.viewerId,
      senderPrivateKey: this.key.privateKey, senderPublicKey: this.key.publicKey,
      recipientMachineId: this.machine.id, recipientPublicKey: this.machine.envelopePublicKey,
      instanceId: sealOver.instanceId ?? cloudInstanceId(this.machine.workspaceId),
    })
    this.hs1Digest = await envelopeDigest(this.backend, env)
    return env
  }

  /** Opens hs2 against the machine's pinned key and derives the keys. false = the machine's answer did not verify. */
  async finish(ch: string, hs2: unknown): Promise<boolean> {
    const r = await open(this.backend, {
      envelope: hs2, recipientPrivateKey: this.key.privateKey, recipientPublicKey: this.key.publicKey,
      pinnedSenderPublicKey: this.machine.envelopePublicKey, expectedSenderMachineId: this.machine.id,
      expectedRecipientMachineId: this.viewerId, expectedInstanceId: cloudInstanceId(this.machine.workspaceId),
    })
    if (!r.ok) return false
    const b = JSON.parse(r.plaintext) as { t: string; ch: string; eM: string; h1: string }
    if (b.t !== 'hs2' || b.ch !== ch || b.h1 !== this.hs1Digest) return false
    const ikm = await this.backend.x25519(this.eV!.privateKey, fromB64(b.eM)!)
    const salt = await this.backend.sha256(cat(unhex(this.hs1Digest), unhex(await envelopeDigest(this.backend, hs2 as { ciphertext: string; tag: string }))))
    const k = await this.backend.hkdfSha256(ikm, salt, enc.encode(KDF_LABEL + ch), 64)
    this.keys = { v2m: k.slice(0, 32), m2v: k.slice(32) }
    this.n = 0; this.recvN = -1
    return true
  }

  private iv(n: number) { const iv = new Uint8Array(12); new DataView(iv.buffer).setBigUint64(4, BigInt(n)); return iv }
  private aad(ch: string, dir: string, n: number) { return enc.encode(JSON.stringify([KDF_LABEL, ch, dir, n])) }

  async seal(ch: string, message: unknown, n = this.n++): Promise<{ n: number; box: string }> {
    const { ciphertext, tag } = await this.backend.aesGcmEncrypt(this.keys!.v2m, this.iv(n), this.aad(ch, 'v2m', n), enc.encode(JSON.stringify(message)))
    return { n, box: toB64(cat(ciphertext, tag)) }
  }

  async openBox(ch: string, n: number, box: string): Promise<Record<string, unknown> | null> {
    if (n !== this.recvN + 1) return null
    const bytes = fromB64(box)!
    try {
      const p = await this.backend.aesGcmDecrypt(this.keys!.m2v, this.iv(n), this.aad(ch, 'm2v', n), bytes.slice(0, -16), bytes.slice(-16))
      this.recvN = n
      return JSON.parse(new TextDecoder().decode(p)) as Record<string, unknown>
    } catch { return null }
  }
}
