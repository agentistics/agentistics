import { describe, expect, test } from 'bun:test'
import { b64urlBytes, b64urlEncode, deviceKind, hasPasskeyHere, holdsLocalPasskey, localFirst, passkeySupport, rememberLocalCredential } from './passkey'
import { PERSONAL_TEXT } from './personalText'

describe('the phone passkey, browser side', () => {
  test('WebAuthn needs a secure context, and the page says why in words', () => {
    expect(passkeySupport({ isSecureContext: false, PublicKeyCredential: class {} })).toBe('insecure')
    expect(passkeySupport({ isSecureContext: true })).toBe('unsupported')
    expect(passkeySupport({ isSecureContext: true, PublicKeyCredential: class {} })).toBe('ok')
    expect(PERSONAL_TEXT.phoneInsecure.pt).toContain('https')
    expect(PERSONAL_TEXT.phoneInsecure.pt).not.toMatch(/`/)
  })
  test('base64url round-trips arbitrary bytes', () => {
    const b = new Uint8Array([0, 1, 250, 251, 252, 253, 254, 255, 62, 63])
    expect(Array.from(b64urlBytes(b64urlEncode(b)))).toEqual(Array.from(b))
    expect(b64urlEncode(b)).not.toMatch(/[+/=]/)
  })
  test('a passkey answers only on its own host', () => {
    const s = { passkeys: [{ id: 'a', label: 'p', rpId: 'box.ts.net', createdAt: '' }], codeReveal: false, loopback: false }
    expect(hasPasskeyHere(s, 'box.ts.net', 'a')).toBe(true)
    expect(hasPasskeyHere(s, '192.168.0.10', 'a')).toBe(false)
    expect(hasPasskeyHere(null, 'box.ts.net', 'a')).toBe(false)
  })
  test('two devices on the same host: only the one that enrolled is "here"', () => {
    const s = { passkeys: [{ id: 'phone-cred', label: 'Celular', rpId: 'box.ts.net', createdAt: '' }], codeReveal: false, loopback: false }
    expect(hasPasskeyHere(s, 'box.ts.net', 'phone-cred')).toBe(true)
    // the Mac: same host, a passkey exists, but not its own
    expect(hasPasskeyHere(s, 'box.ts.net', null)).toBe(false)
    expect(hasPasskeyHere(s, 'box.ts.net', 'mac-cred')).toBe(false)
    const two = { ...s, passkeys: [...s.passkeys, { id: 'mac-cred', label: 'Mac', rpId: 'box.ts.net', createdAt: '' }] }
    expect(hasPasskeyHere(two, 'box.ts.net', 'mac-cred')).toBe(true)
    expect(holdsLocalPasskey(['x'], 'removed')).toBe(false)
  })
  test('unlock offers this browser\'s own credential first', () => {
    const allow = [{ id: 'phone' }, { id: 'mac' }, { id: 'pc' }]
    expect(localFirst(allow, 'mac').map(a => a.id)).toEqual(['mac', 'phone', 'pc'])
    expect(localFirst(allow, null).map(a => a.id)).toEqual(['phone', 'mac', 'pc'])
  })
  test('an old device without a local id becomes here after asserting a server-known credential', () => {
    const s = { passkeys: [{ id: 'old-phone', label: 'Phone', rpId: 'box.ts.net', createdAt: '' }], codeReveal: false, loopback: false }
    expect(hasPasskeyHere(s, 'box.ts.net', null)).toBe(false)
    const localId = rememberLocalCredential({ passkeyIds: ['old-phone'] }, 'old-phone', 'platform')
    expect(localId).toBe('old-phone')
    expect(hasPasskeyHere(s, 'box.ts.net', localId)).toBe(true)
    expect(rememberLocalCredential({ passkeyIds: ['old-phone'] }, 'another-device', 'platform')).toBeNull()
    expect(rememberLocalCredential({ passkeyIds: [] }, 'old-phone', 'platform')).toBeNull()
    expect(rememberLocalCredential({}, 'old-phone', 'platform')).toBeNull()
    expect(rememberLocalCredential({ passkeyIds: ['old-phone'] }, 'old-phone', 'cross-platform')).toBeNull()
    expect(rememberLocalCredential({ passkeyIds: ['old-phone'] }, 'old-phone', undefined)).toBeNull()
    expect(rememberLocalCredential({ passkeyIds: ['old-phone'] }, 'old-phone', null)).toBeNull()
  })
  test('device kind comes from the platform, not from loopback', () => {
    expect(deviceKind({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1' })).toBe('computer')
    expect(deviceKind({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148' })).toBe('phone')
    expect(deviceKind({ userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari/537.36' })).toBe('phone')
    expect(deviceKind({ userAgent: 'x', userAgentData: { mobile: true } })).toBe('phone')
    expect(deviceKind({ userAgent: 'iPhone', userAgentData: { mobile: false } })).toBe('computer')
  })
})
