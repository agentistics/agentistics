/**
 * backend-webcrypto.ts — the envelope's WebCrypto backend: the viewer's browser (and Bun/Node, which
 * implement the same API, so the vector set exercises this file outside a browser too).
 *
 * T1 (02-tunnel.md §1): X25519 only, no P-256 fallback. `createWebCryptoBackend` PROBES for it and
 * throws `X25519UnsupportedError` — typed, so the viewer page renders "Update your browser: Chrome
 * 133+, Firefox 130+, Safari 17+" instead of a generic failure. A private key may be a
 * NON-EXTRACTABLE `CryptoKey` (the viewer's identity, kept in IndexedDB); bytes are accepted too.
 */
import { X25519UnsupportedError, fromB64, toB64, type EnvelopeBackend, type EnvelopePrivateKey } from './envelope-crypto.ts'

const X25519 = { name: 'X25519' } as const

/** `BufferSource` without the `ArrayBufferLike` widening TS 5.7+ applies to `Uint8Array`. */
const bs = (u: Uint8Array): Uint8Array<ArrayBuffer> => (u.buffer instanceof ArrayBuffer && u.byteOffset === 0 && u.byteLength === u.buffer.byteLength ? u as Uint8Array<ArrayBuffer> : new Uint8Array(u))

/** SPKI DER prefix of an X25519 public key (RFC 8410): SEQUENCE { AlgorithmIdentifier 1.3.101.110, BIT STRING }. */
const SPKI_PREFIX = new Uint8Array([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x03, 0x21, 0x00])

function b64uToBytes(s: string): Uint8Array {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)
  const bin = atob(b64)
  return Uint8Array.from(bin, (c) => c.charCodeAt(0))
}

/**
 * The browser's `crypto.subtle`, or `X25519UnsupportedError` when it cannot do X25519 (or does not
 * exist — an insecure context has no `subtle`). Probes with a real key generation: a feature that
 * is merely PRESENT in the API surface but throws on use is unsupported for this purpose.
 */
export async function createWebCryptoBackend(subtle: SubtleCrypto | null | undefined = globalThis.crypto?.subtle): Promise<EnvelopeBackend> {
  if (!subtle) throw new X25519UnsupportedError('crypto.subtle is unavailable (insecure context?)')
  try {
    await subtle.generateKey(X25519, false, ['deriveBits'])
  } catch (err) {
    throw new X25519UnsupportedError(err instanceof Error ? err.message : String(err))
  }
  const rng = globalThis.crypto

  const importPriv = async (k: EnvelopePrivateKey): Promise<CryptoKey> => {
    if (typeof k !== 'string') return k
    const der = fromB64(k)
    if (!der) throw new Error('invalid private key')
    return subtle.importKey('pkcs8', bs(der), X25519, false, ['deriveBits'])
  }

  return {
    name: 'webcrypto',
    async generateEphemeral() {
      const kp = await subtle.generateKey(X25519, false, ['deriveBits']) as CryptoKeyPair
      return { privateKey: kp.privateKey, publicSpki: new Uint8Array(await subtle.exportKey('spki', kp.publicKey)) }
    },
    async x25519(privateKey, peerSpki) {
      const priv = await importPriv(privateKey)
      const pub = await subtle.importKey('spki', bs(peerSpki), X25519, false, [])
      return new Uint8Array(await subtle.deriveBits({ name: 'X25519', public: pub }, priv, 256))
    },
    async publicSpkiOf(pkcs8B64) {
      const der = fromB64(pkcs8B64)
      if (!der) throw new Error('invalid private key')
      // Extractable only for this one read of the public half (`x`); the key object is dropped.
      const priv = await subtle.importKey('pkcs8', bs(der), X25519, true, ['deriveBits'])
      const jwk = await subtle.exportKey('jwk', priv)
      if (typeof jwk.x !== 'string') throw new Error('private key carries no public half')
      const x = b64uToBytes(jwk.x)
      const out = new Uint8Array(SPKI_PREFIX.length + x.length)
      out.set(SPKI_PREFIX); out.set(x, SPKI_PREFIX.length)
      return out
    },
    async hkdfSha256(ikm, salt, info, length) {
      const key = await subtle.importKey('raw', bs(ikm), 'HKDF', false, ['deriveBits'])
      return new Uint8Array(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: bs(salt), info: bs(info) }, key, length * 8))
    },
    async aesGcmEncrypt(key, iv, aad, plaintext) {
      const k = await subtle.importKey('raw', bs(key), 'AES-GCM', false, ['encrypt'])
      const out = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv: bs(iv), additionalData: bs(aad), tagLength: 128 }, k, bs(plaintext)))
      return { ciphertext: out.slice(0, out.length - 16), tag: out.slice(out.length - 16) }
    },
    async aesGcmDecrypt(key, iv, aad, ciphertext, tag) {
      const k = await subtle.importKey('raw', bs(key), 'AES-GCM', false, ['decrypt'])
      const joined = new Uint8Array(ciphertext.length + tag.length)
      joined.set(ciphertext); joined.set(tag, ciphertext.length)
      return new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: bs(iv), additionalData: bs(aad), tagLength: 128 }, k, joined))
    },
    randomBytes(n) {
      return rng.getRandomValues(new Uint8Array(n))
    },
    async sha256(data) {
      return new Uint8Array(await subtle.digest('SHA-256', bs(data)))
    },
    async generateKeypair() {
      const kp = await subtle.generateKey(X25519, true, ['deriveBits']) as CryptoKeyPair
      return {
        publicKey: toB64(new Uint8Array(await subtle.exportKey('spki', kp.publicKey))),
        privateKey: toB64(new Uint8Array(await subtle.exportKey('pkcs8', kp.privateKey))),
      }
    },
  }
}

/**
 * The VIEWER's long-term identity: a NON-EXTRACTABLE private key (store the `CryptoKey` in
 * IndexedDB; it never leaves the profile) plus its public half as base64 SPKI to register.
 */
export async function generateViewerIdentity(subtle: SubtleCrypto | null | undefined = globalThis.crypto?.subtle): Promise<{ privateKey: CryptoKey; publicKey: string }> {
  await createWebCryptoBackend(subtle) // refuses a browser without X25519, typed
  const kp = await subtle!.generateKey(X25519, false, ['deriveBits']) as CryptoKeyPair
  return { privateKey: kp.privateKey, publicKey: toB64(new Uint8Array(await subtle!.exportKey('spki', kp.publicKey))) }
}
