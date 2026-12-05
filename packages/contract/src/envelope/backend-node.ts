/**
 * backend-node.ts — the envelope's `node:crypto` backend: the machine (agentop under Bun or Node).
 * Never imported by the browser path (`./envelope` exports only the WebCrypto backend). Keys are
 * base64 DER strings, exactly as the machine stores them (SPKI public / PKCS#8 private, 0600).
 */
import {
  createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey,
  diffieHellman, generateKeyPairSync, hkdfSync, randomBytes,
} from 'node:crypto'
import { fromB64, toB64, type EnvelopeBackend, type EnvelopePrivateKey } from './envelope-crypto.ts'

function privOf(k: EnvelopePrivateKey) {
  if (typeof k !== 'string') throw new TypeError('the node backend takes a base64 PKCS#8 private key, not a CryptoKey')
  const der = fromB64(k)
  if (!der) throw new Error('invalid private key')
  return createPrivateKey({ key: Buffer.from(der), format: 'der', type: 'pkcs8' })
}

export function createNodeBackend(): EnvelopeBackend {
  return {
    name: 'node',
    async generateEphemeral() {
      const e = generateKeyPairSync('x25519')
      return {
        privateKey: toB64(new Uint8Array(e.privateKey.export({ type: 'pkcs8', format: 'der' }))),
        publicSpki: new Uint8Array(e.publicKey.export({ type: 'spki', format: 'der' })),
      }
    },
    async x25519(privateKey, peerSpki) {
      const pub = createPublicKey({ key: Buffer.from(peerSpki), format: 'der', type: 'spki' })
      return new Uint8Array(diffieHellman({ privateKey: privOf(privateKey), publicKey: pub }))
    },
    async publicSpkiOf(pkcs8B64) {
      return new Uint8Array(createPublicKey(privOf(pkcs8B64)).export({ type: 'spki', format: 'der' }))
    },
    async hkdfSha256(ikm, salt, info, length) {
      return new Uint8Array(hkdfSync('sha256', ikm, salt, info, length))
    },
    async aesGcmEncrypt(key, iv, aad, plaintext) {
      const c = createCipheriv('aes-256-gcm', key, iv)
      c.setAAD(aad)
      const ct = Buffer.concat([c.update(plaintext), c.final()])
      return { ciphertext: new Uint8Array(ct), tag: new Uint8Array(c.getAuthTag()) }
    },
    async aesGcmDecrypt(key, iv, aad, ciphertext, tag) {
      const d = createDecipheriv('aes-256-gcm', key, iv)
      d.setAAD(aad)
      d.setAuthTag(tag)
      return new Uint8Array(Buffer.concat([d.update(ciphertext), d.final()]))
    },
    randomBytes(n) {
      return new Uint8Array(randomBytes(n))
    },
    async sha256(data) {
      return new Uint8Array(createHash('sha256').update(data).digest())
    },
    async generateKeypair() {
      const { publicKey, privateKey } = generateKeyPairSync('x25519')
      return {
        publicKey: toB64(new Uint8Array(publicKey.export({ type: 'spki', format: 'der' }))),
        privateKey: toB64(new Uint8Array(privateKey.export({ type: 'pkcs8', format: 'der' }))),
      }
    },
  }
}
