// The envelope v2 construction held to ONE vector set by BOTH backends (WebCrypto and node:crypto):
// each must reproduce every sealed case byte for byte, open it, open the envelope sealed by the
// original node-only module, and refuse every negative case with the stated reason.
import { describe, expect, test } from 'bun:test'
import { createNodeBackend } from './backend-node.ts'
import { createWebCryptoBackend, generateViewerIdentity } from './backend-webcrypto.ts'
import {
  ENVELOPE_VERSION, X25519UnsupportedError, X25519_UNSUPPORTED_MESSAGE, cloudInstanceId,
  envelopeDigest, fingerprintOf, fromB64, open, seal, toB64, type EnvelopeBackend, type SealedEnvelope,
} from './envelope-crypto.ts'
import V from './envelope-v2-vectors.json'

type Keys = typeof V.keys
type KeyName = keyof Keys
const backends: Array<[string, () => Promise<EnvelopeBackend>]> = [
  ['node', async () => createNodeBackend()],
  ['webcrypto', () => createWebCryptoBackend()],
]
const caseOf = (name: string) => V.cases.find((c) => c.name === name)!

function flip(b64: string): string {
  const bytes = fromB64(b64)!
  bytes[0] = bytes[0]! ^ 0x01
  return toB64(bytes)
}

function openDefaults(instanceId: string) {
  return {
    recipient: 'recipient' as KeyName,
    pinnedSenderPublicKey: V.keys.sender.publicKey as string | null,
    expectedSenderMachineId: 'machine-a',
    expectedRecipientMachineId: 'viewer-b',
    expectedInstanceId: instanceId,
    now: V.now,
  }
}

for (const [name, make] of backends) {
  describe(`envelope v2 — ${name} backend`, () => {
    for (const c of V.cases) {
      test(`reproduces the sealed vector "${c.name}" byte for byte`, async () => {
        const b = await make()
        const env = await seal(b, {
          plaintext: c.input.plaintext,
          senderMachineId: c.input.senderMachineId,
          senderPrivateKey: V.keys.sender.privateKey,
          senderPublicKey: V.keys.sender.publicKey,
          recipientMachineId: c.input.recipientMachineId,
          recipientPublicKey: V.keys.recipient.publicKey,
          instanceId: c.input.instanceId,
          createdAt: c.input.createdAt,
          deterministic: { ephemeralPrivateKey: c.input.ephemeralPrivateKey, iv: c.input.iv },
        })
        expect(env).toEqual(c.expected)
      })

      test(`opens "${c.name}"`, async () => {
        const b = await make()
        const d = openDefaults(c.input.instanceId)
        const r = await open(b, { envelope: c.expected, recipientPrivateKey: V.keys.recipient.privateKey, pinnedSenderPublicKey: d.pinnedSenderPublicKey, expectedSenderMachineId: d.expectedSenderMachineId, expectedRecipientMachineId: d.expectedRecipientMachineId, expectedInstanceId: d.expectedInstanceId, now: new Date(V.now) })
        expect(r).toEqual({ ok: true, plaintext: c.input.plaintext })
      })
    }

    test('opens the envelope sealed by the ORIGINAL node-only module (nothing already sealed breaks)', async () => {
      const b = await make()
      const env = V.legacy.envelope
      const r = await open(b, {
        envelope: env, recipientPrivateKey: V.keys.recipient.privateKey, pinnedSenderPublicKey: V.keys.sender.publicKey,
        expectedSenderMachineId: env.senderMachineId, expectedRecipientMachineId: env.recipientMachineId,
        expectedInstanceId: env.instanceId, now: new Date(V.now),
      })
      expect(r).toEqual({ ok: true, plaintext: V.legacy.plaintext })
    })

    for (const n of V.negatives) {
      test(`refuses "${n.name}" → ${n.reason}`, async () => {
        const b = await make()
        const base = caseOf(n.base)
        const env: Record<string, unknown> = { ...base.expected }
        for (const [k, v] of Object.entries((n as { mutate?: Record<string, unknown> }).mutate ?? {})) {
          if (v === null) delete env[k]
          else if (v === 'flip') env[k] = flip(env[k] as string)
          else env[k] = v
        }
        const o = { ...openDefaults(base.input.instanceId), ...((n as { open?: Record<string, unknown> }).open ?? {}) } as ReturnType<typeof openDefaults>
        const r = await open(b, {
          envelope: env, recipientPrivateKey: V.keys[o.recipient].privateKey, recipientPublicKey: V.keys[o.recipient].publicKey,
          pinnedSenderPublicKey: o.pinnedSenderPublicKey, expectedSenderMachineId: o.expectedSenderMachineId,
          expectedRecipientMachineId: o.expectedRecipientMachineId, expectedInstanceId: o.expectedInstanceId, now: new Date(o.now),
        })
        expect(r).toEqual({ ok: false, reason: n.reason as never })
      })
    }

    test('a fresh seal is randomized (fresh ephemeral and IV per message) and round-trips', async () => {
      const b = await make()
      const input = {
        plaintext: 'x', senderMachineId: 'machine-a', senderPrivateKey: V.keys.sender.privateKey, senderPublicKey: V.keys.sender.publicKey,
        recipientMachineId: 'viewer-b', recipientPublicKey: V.keys.recipient.publicKey, instanceId: 'inst-1', createdAt: V.now,
      }
      const e1 = await seal(b, input)
      const e2 = await seal(b, input)
      expect(e1.ephemeralPublicKey).not.toBe(e2.ephemeralPublicKey)
      expect(e1.iv).not.toBe(e2.iv)
      expect(fromB64(e1.ephemeralPublicKey)!.length).toBe(44)
      const r = await open(b, { envelope: e2, recipientPrivateKey: V.keys.recipient.privateKey, pinnedSenderPublicKey: null, expectedSenderMachineId: 'machine-a', expectedRecipientMachineId: 'viewer-b', expectedInstanceId: 'inst-1', now: new Date(V.now) })
      expect(r).toEqual({ ok: true, plaintext: 'x' })
    })

    test('generated keypairs are SPKI 44 B / PKCS#8 48 B and fingerprint stably', async () => {
      const b = await make()
      const kp = await b.generateKeypair()
      expect(fromB64(kp.publicKey)!.length).toBe(44)
      expect(fromB64(kp.privateKey)!.length).toBe(48)
      expect(toB64(await b.publicSpkiOf(kp.privateKey))).toBe(kp.publicKey)
      expect(await fingerprintOf(b, kp.publicKey)).toMatch(/^([0-9a-f]{4} ){7}[0-9a-f]{4}$/)
      expect(await fingerprintOf(b, 'not base64')).toBe('')
    })
  })
}

describe('envelope v2 — across backends', () => {
  test('fingerprint and digest agree between backends', async () => {
    const [n, w] = [createNodeBackend(), await createWebCryptoBackend()]
    expect(await fingerprintOf(n, V.keys.sender.publicKey)).toBe(await fingerprintOf(w, V.keys.sender.publicKey))
    const e = caseOf('basic').expected
    expect(await envelopeDigest(n, e)).toBe(await envelopeDigest(w, e))
  })

  test('a viewer with a NON-EXTRACTABLE CryptoKey talks both ways with a node machine', async () => {
    const [node, web] = [createNodeBackend(), await createWebCryptoBackend()]
    const viewer = await generateViewerIdentity()
    expect(viewer.privateKey.extractable).toBe(false)
    const machine = await node.generateKeypair()
    const instanceId = cloudInstanceId('ws_42')
    const now = new Date()

    const toViewer = await seal(node, { plaintext: 'machine→viewer', senderMachineId: 'm1', senderPrivateKey: machine.privateKey, senderPublicKey: machine.publicKey, recipientMachineId: 'v1', recipientPublicKey: viewer.publicKey, instanceId })
    expect(await open(web, { envelope: toViewer, recipientPrivateKey: viewer.privateKey, recipientPublicKey: viewer.publicKey, pinnedSenderPublicKey: machine.publicKey, expectedSenderMachineId: 'm1', expectedRecipientMachineId: 'v1', expectedInstanceId: instanceId, now })).toEqual({ ok: true, plaintext: 'machine→viewer' })

    const toMachine = await seal(web, { plaintext: 'viewer→machine', senderMachineId: 'v1', senderPrivateKey: viewer.privateKey, senderPublicKey: viewer.publicKey, recipientMachineId: 'm1', recipientPublicKey: machine.publicKey, instanceId })
    expect(await open(node, { envelope: toMachine, recipientPrivateKey: machine.privateKey, pinnedSenderPublicKey: viewer.publicKey, expectedSenderMachineId: 'v1', expectedRecipientMachineId: 'm1', expectedInstanceId: instanceId, now })).toEqual({ ok: true, plaintext: 'viewer→machine' })
  })

  test('a CryptoKey recipient without its public key is a programmer error, said plainly', async () => {
    const web = await createWebCryptoBackend()
    const viewer = await generateViewerIdentity()
    const e = caseOf('basic').expected
    await expect(open(web, { envelope: e, recipientPrivateKey: viewer.privateKey, pinnedSenderPublicKey: null, expectedSenderMachineId: 'machine-a', expectedRecipientMachineId: 'viewer-b', expectedInstanceId: 'inst-1', now: new Date(V.now) })).rejects.toThrow(TypeError)
  })

  test('the node backend refuses a CryptoKey rather than guessing', async () => {
    const viewer = await generateViewerIdentity()
    await expect(createNodeBackend().x25519(viewer.privateKey, fromB64(V.keys.sender.publicKey)!)).rejects.toThrow(TypeError)
  })

  test('cloudInstanceId is the tunnel contract value', () => {
    expect(cloudInstanceId('ws_abc')).toBe('agentistics-cloud:ws_abc')
    expect(ENVELOPE_VERSION).toBe(2)
  })
})

describe('envelope v2 — a browser without X25519 (T1: no fallback)', () => {
  const sentence = 'Update your browser: Chrome 133+, Firefox 130+, Safari 17+'
  test('no crypto.subtle (insecure context) → X25519UnsupportedError', async () => {
    const err = await createWebCryptoBackend(null).catch((e) => e)
    expect(err).toBeInstanceOf(X25519UnsupportedError)
    expect(err.code).toBe('x25519_unsupported')
    expect(err.message).toBe(sentence)
  })

  test('a subtle that rejects X25519 → X25519UnsupportedError, typed', async () => {
    const fake = { generateKey: async () => { throw new DOMException('Unrecognized name.', 'NotSupportedError') } } as unknown as SubtleCrypto
    const err = await createWebCryptoBackend(fake).catch((e) => e)
    expect(err).toBeInstanceOf(X25519UnsupportedError)
    expect(err.detail).toContain('Unrecognized')
    await expect(generateViewerIdentity(fake)).rejects.toBeInstanceOf(X25519UnsupportedError)
  })

  test('the page sentence exists in both languages', () => {
    expect(X25519_UNSUPPORTED_MESSAGE.en).toBe(sentence)
    expect(X25519_UNSUPPORTED_MESSAGE.pt).toBe('Atualize o navegador: Chrome 133+, Firefox 130+, Safari 17+')
  })
})

describe('envelope v2 — the vector file', () => {
  test('is reproducible and covers the negatives the contract names', async () => {
    const names = V.negatives.map((n) => n.name)
    for (const must of ['pin-wrong', 'aad-sender-rewritten', 'instance-different', 'instance-rewritten']) expect(names).toContain(must)
    expect(V.legacy.envelope.v).toBe(ENVELOPE_VERSION)
    expect((V.cases[0]!.expected as SealedEnvelope).senderPublicKey).toBe(V.keys.sender.publicKey)
  })
})
