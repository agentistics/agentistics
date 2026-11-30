import { describe, expect, it } from 'bun:test'
import { backupPublicKeyOf, newBackupKeypair } from './backup-key'
import {
  PRF_SALT, bkFingerprint32, confirmationCode, keysUrl, openPrfWrap, openRelaySeal, parsePasteText, pasteTextOf, sealPrfWrap, sealRelay,
} from './backup-passkey'
import relay from './relay-seal-v1.json'
import prf from './prf-wrap-v1.json'

const hex = (s: string) => new Uint8Array(Buffer.from(s, 'hex'))
const toHex = (b: Uint8Array) => Buffer.from(b).toString('hex')
const fromB64u = (s: string) => new Uint8Array(Buffer.from(s, 'base64url'))

describe('RelaySeal — the keys page vectors (agentistics-pages packages/keys/vectors/relay-seal-v1.json)', () => {
  it('derives the documented PRF salt', () => {
    expect(toHex(PRF_SALT)).toBe(relay.algorithm.prfSalt.sha256Hex)
  })

  for (const c of relay.cases) {
    it(`opens ${c.name}`, () => {
      const priv = hex(c.machine.privateKeyHex)
      expect(Buffer.from(backupPublicKeyOf(priv)).toString('base64url')).toBe(c.machine.publicKey)
      const r = openRelaySeal(priv, c.sessionId, c.seal)
      const body = JSON.parse(c.plaintext)
      if (body.unsupported) expect(r).toEqual({ ok: true, kind: 'unsupported', reason: body.unsupported })
      else {
        expect(r.ok && r.kind === 'prf').toBe(true)
        if (r.ok && r.kind === 'prf') {
          expect(Buffer.from(r.credentialId).toString('base64url')).toBe(body.credentialId)
          expect(Buffer.from(r.prfFirst).toString('base64url')).toBe(body.prfFirst)
        }
      }
    })
    it(`reproduces ${c.name} byte for byte (page side), its paste text and its code`, () => {
      const body = JSON.parse(c.plaintext)
      const seal = sealRelay(fromB64u(c.machine.publicKey), c.sessionId,
        body.unsupported ? { unsupported: body.unsupported } : { credentialId: fromB64u(body.credentialId), prfFirst: fromB64u(body.prfFirst) },
        { ephemeralPrivateKey: hex(c.page.privateKeyHex), nonce: hex(c.nonceHex) })
      expect(seal).toEqual(c.seal as typeof seal)
      expect(JSON.stringify(seal)).toBe(c.sealJson)
      expect(pasteTextOf(seal)).toBe(c.pasteText)
      expect(parsePasteText(`  ${c.pasteText}\n`)).toEqual(seal)
      expect(confirmationCode(fromB64u(c.machine.publicKey))).toBe(c.confirmationCode)
    })
    it(`builds the fragment of ${c.name}`, () => {
      const f = new URLSearchParams(c.fragment.slice(1))
      const url = keysUrl({
        op: f.get('op') as 'register' | 'unlock', sessionId: c.sessionId, machinePublicKey: fromB64u(c.machine.publicKey),
        lang: f.get('l') as 'pt' | 'en', expiresAt: Number(f.get('x')),
        ...(f.get('op') === 'register' ? { userHandle: fromB64u(f.get('u')!), maskedEmail: f.get('n')! } : { credentialIds: f.get('c')!.split('.') }),
      })
      expect(url).toBe(`https://keys.agentistics.com.br/${c.fragment}`)
    })
  }

  for (const f of relay.mustFail) {
    it(`refuses ${f.name}`, () => {
      const c = relay.cases.find(x => x.name === f.case)!
      expect(openRelaySeal(hex(c.machine.privateKeyHex), f.sessionId, f.seal)).toEqual({ ok: false, code: 'wrong-session' })
    })
  }

  it('refuses junk and oversized seals as malformed', () => {
    const c = relay.cases[0]!
    const priv = hex(c.machine.privateKeyHex)
    expect(openRelaySeal(priv, c.sessionId, null)).toEqual({ ok: false, code: 'malformed' })
    expect(openRelaySeal(priv, c.sessionId, { ...c.seal, v: 2 })).toEqual({ ok: false, code: 'malformed' })
    expect(openRelaySeal(priv, c.sessionId, { ...c.seal, ct: 'A'.repeat(600) })).toEqual({ ok: false, code: 'malformed' })
    expect(parsePasteText('agk2.abc')).toBeNull()
    expect(parsePasteText('agk1.!!!')).toBeNull()
  })
})

describe('PrfWrap — vectors generated here (prf-wrap-v1.json)', () => {
  for (const c of prf.cases) {
    const binding = { userId: c.userId, bkFingerprint: hex(c.bkFingerprintHex) }
    it(`seals ${c.name} byte for byte`, () => {
      expect(toHex(bkFingerprint32(hex(c.backupPublicKeyHex)))).toBe(c.bkFingerprintHex)
      expect(sealPrfWrap(hex(c.backupPrivateKeyHex), hex(c.prfFirstHex), hex(c.credentialIdHex), binding, hex(c.nonceHex))).toEqual(c.wrap as never)
    })
    it(`opens ${c.name}`, () => {
      const r = openPrfWrap(c.wrap, hex(c.prfFirstHex), binding)
      expect(r.ok && toHex(r.privateKey)).toBe(c.backupPrivateKeyHex)
      expect(r.ok && toHex(r.publicKey)).toBe(c.backupPublicKeyHex)
    })
    it(`refuses ${c.name} under another passkey, person or key`, () => {
      expect(openPrfWrap(c.wrap, new Uint8Array(32).fill(7), binding)).toEqual({ ok: false, code: 'wrong-passkey' })
      expect(openPrfWrap(c.wrap, hex(c.prfFirstHex), { ...binding, userId: 'someone-else' })).toEqual({ ok: false, code: 'wrong-passkey' })
      expect(openPrfWrap(c.wrap, hex(c.prfFirstHex), { ...binding, bkFingerprint: new Uint8Array(32) })).toEqual({ ok: false, code: 'wrong-passkey' })
      const flipped = Buffer.from(c.wrap.ct, 'base64url'); flipped[0]! ^= 1
      expect(openPrfWrap({ ...c.wrap, ct: flipped.toString('base64url') }, hex(c.prfFirstHex), binding)).toEqual({ ok: false, code: 'wrong-passkey' })
      expect(openPrfWrap({ ...c.wrap, v: 2 }, hex(c.prfFirstHex), binding)).toEqual({ ok: false, code: 'malformed' })
    })
  }

  it('round-trips with fresh randomness and refuses a key the fingerprint does not name', () => {
    const bk = newBackupKeypair()
    const cred = new Uint8Array(32).fill(3), prfFirst = new Uint8Array(32).fill(9)
    const binding = { userId: 'u1', bkFingerprint: bkFingerprint32(bk.publicKey) }
    const w = sealPrfWrap(bk.privateKey, prfFirst, cred, binding)
    expect(w.ct.length).toBe(64)
    expect(w.nonce.length).toBe(16)
    expect(sealPrfWrap(bk.privateKey, prfFirst, cred, binding).nonce).not.toBe(w.nonce)
    const r = openPrfWrap(w, prfFirst, binding)
    expect(r.ok && toHex(r.publicKey)).toBe(toHex(bk.publicKey))
    expect(() => sealPrfWrap(bk.privateKey, prfFirst, cred, { ...binding, bkFingerprint: bkFingerprint32(newBackupKeypair().publicKey) })).toThrow()
  })
})
