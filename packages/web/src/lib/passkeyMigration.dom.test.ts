import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { b64urlEncode, hasPasskeyHere, phoneGesture, readLocalPasskeyId, recoverLocalPasskey, writeLocalPasskeyId } from './passkey'
import { enrolPasskey, registeredHere, unlockWithPasskey } from './phoneVault'

beforeAll(() => GlobalRegistrator.register({ url: 'https://vault.test' }))
afterAll(async () => GlobalRegistrator.unregister())
let originalFetch: typeof fetch
let credentialsDescriptor: PropertyDescriptor | undefined
beforeEach(() => {
  originalFetch = globalThis.fetch
  credentialsDescriptor = Object.getOwnPropertyDescriptor(navigator, 'credentials')
  writeLocalPasskeyId(null)
})
afterEach(() => {
  globalThis.fetch = originalFetch
  if (credentialsDescriptor) Object.defineProperty(navigator, 'credentials', credentialsDescriptor)
  else Reflect.deleteProperty(navigator, 'credentials')
  writeLocalPasskeyId(null)
})

const rawId = new Uint8Array([1, 2, 3]).buffer
const id = b64urlEncode(rawId)
const mobile = { passkeys: [{ id, label: 'Old phone', rpId: 'vault.test', createdAt: '' }], codeReveal: false, loopback: false }
const assertion = (attachment: string | undefined = 'platform') => ({
  rawId,
  authenticatorAttachment: attachment,
  response: { clientDataJSON: new ArrayBuffer(1), authenticatorData: new ArrayBuffer(1), signature: new ArrayBuffer(1) },
  getClientExtensionResults: () => ({ prf: { results: { first: new ArrayBuffer(32) } } }),
})
function credentials(get: (options?: CredentialRequestOptions) => Promise<unknown>) {
  Object.defineProperty(navigator, 'credentials', { configurable: true, value: { get } })
}

test('successful vault unlock migrates an old browser with no local credential id', async () => {
  expect(hasPasskeyHere(mobile, 'vault.test')).toBe(false)
  credentials(async () => assertion())
  const calls: string[] = []
  globalThis.fetch = (async (path: string) => {
    calls.push(path)
    return Response.json(path.endsWith('/begin')
      ? { ok: true, challengeId: 'unlock', challenge: 'AA', rpId: 'vault.test', allow: [{ id, salt: b64urlEncode(new ArrayBuffer(32)) }] }
      : { ok: true, state: 'open' })
  }) as typeof fetch
  expect((await unlockWithPasskey()).ok).toBe(true)
  expect(calls).toEqual(['/api/vault/phone/unlock/begin', '/api/vault/phone/unlock'])
  expect(readLocalPasskeyId()).toBe(id)
  expect(hasPasskeyHere(mobile, 'vault.test')).toBe(true)
  expect(registeredHere({ passkeys: 1, passkeyIds: [id] }, readLocalPasskeyId())).toBe(true)
})

test('successful action and SessionChat gestures migrate an old browser through the shared phoneGesture', async () => {
  credentials(async () => assertion())
  const actions: string[] = []
  globalThis.fetch = (async (path: string, init?: RequestInit) => {
    if (path.endsWith('/begin')) actions.push(JSON.parse(String(init?.body)).action)
    return Response.json(path.endsWith('/begin')
      ? { ok: true, challengeId: 'gesture', challenge: 'AA', rpId: 'vault.test', allowCredentials: [id] }
      : { ok: true, gestureToken: 'test-gesture' })
  }) as typeof fetch
  for (const action of ['extend-open', 'personal-grant']) {
    writeLocalPasskeyId(null)
    expect((await phoneGesture(action, 'test-target')).ok).toBe(true)
    expect(hasPasskeyHere(mobile, 'vault.test')).toBe(true)
  }
  expect(actions).toEqual(['extend-open', 'personal-grant'])
})

// The Mac without its own passkey that reaches the PHONE's credential (QR / "use a phone") must not
// become "this device": only a platform authenticator proves it. Missing attachment fails safe.
const notPlatform: [string, string | undefined][] = [['cross-platform', 'cross-platform'], ['missing', undefined]]
for (const [name, attachment] of notPlatform) {
  const answer = () => ({ ...assertion('x'), authenticatorAttachment: attachment })
  test(`unlock with a ${name} assertion succeeds but is not remembered`, async () => {
    credentials(async () => answer())
    globalThis.fetch = (async (path: string) => Response.json(path.endsWith('/begin')
      ? { ok: true, challengeId: 'unlock', challenge: 'AA', rpId: 'vault.test', allow: [{ id, salt: b64urlEncode(new ArrayBuffer(32)) }] }
      : { ok: true, state: 'open' })) as typeof fetch
    expect((await unlockWithPasskey()).ok).toBe(true)
    expect(readLocalPasskeyId()).toBeNull()
    expect(hasPasskeyHere(mobile, 'vault.test')).toBe(false)
  })
  test(`phoneGesture with a ${name} assertion succeeds but is not remembered`, async () => {
    credentials(async () => answer())
    globalThis.fetch = (async (path: string) => Response.json(path.endsWith('/begin')
      ? { ok: true, challengeId: 'gesture', challenge: 'AA', rpId: 'vault.test', allowCredentials: [id] }
      : { ok: true, gestureToken: 'test-gesture' })) as typeof fetch
    expect((await phoneGesture('extend-open', 'test-target')).ok).toBe(true)
    expect(readLocalPasskeyId()).toBeNull()
  })
  test(`the enrol probe treats a ${name} answer as absent, so enrolment continues`, async () => {
    credentials(async () => answer())
    expect(await recoverLocalPasskey({ passkeyIds: [id] }, 'vault.test')).toBe('absent')
    expect(readLocalPasskeyId()).toBeNull()
  })
}

test('the enrol probe asks for this device\'s own authenticator', async () => {
  let hints: unknown
  credentials(async options => { hints = (options?.publicKey as { hints?: unknown })?.hints; return assertion() })
  await recoverLocalPasskey({ passkeyIds: [id] }, 'vault.test')
  expect(hints).toEqual(['client-device'])
})

test('failed server verification never migrates either assertion path', async () => {
  credentials(async () => assertion())
  globalThis.fetch = (async (path: string) => Response.json(path.endsWith('/begin')
    ? { ok: true, challengeId: 'test', challenge: 'AA', rpId: 'vault.test', allowCredentials: [id], allow: [{ id, salt: b64urlEncode(new ArrayBuffer(32)) }] }
    : { ok: false, code: 'invalid-signature', sentence: 'Rejected.' }, { status: path.endsWith('/begin') ? 200 : 403 })) as typeof fetch
  expect((await unlockWithPasskey()).ok).toBe(false)
  expect(readLocalPasskeyId()).toBeNull()
  expect((await phoneGesture('personal-grant', 'test-target')).ok).toBe(false)
  expect(readLocalPasskeyId()).toBeNull()
})

test('successful server responses cannot remember credentials outside the server allow list', async () => {
  credentials(async () => assertion())
  globalThis.fetch = (async (path: string) => Response.json(path.endsWith('/begin')
    ? { ok: true, challengeId: 'test', challenge: 'AA', rpId: 'vault.test', allowCredentials: ['BAUG'], allow: [{ id: 'BAUG', salt: b64urlEncode(new ArrayBuffer(32)) }] }
    : { ok: true, state: 'open', gestureToken: 'test-gesture' })) as typeof fetch
  await unlockWithPasskey()
  expect(readLocalPasskeyId()).toBeNull()
  await phoneGesture('personal-grant', 'test-target')
  expect(readLocalPasskeyId()).toBeNull()
})

test('enrolment recovery offers only known ids and remembers the matching assertion', async () => {
  credentials(async options => {
    expect(options?.publicKey?.rpId).toBe('vault.test')
    expect(options?.publicKey?.userVerification).toBe('required')
    expect(options?.publicKey?.allowCredentials?.map(c => b64urlEncode(c.id as ArrayBuffer))).toEqual([id])
    return assertion()
  })
  expect(await recoverLocalPasskey({ passkeyIds: [id] }, 'vault.test')).toBe('remembered')
  expect(hasPasskeyHere(mobile, 'vault.test')).toBe(true)
})

test('an empty list or a null result allows enrolment to continue', async () => {
  let gets = 0
  credentials(async () => { gets++; return null })
  expect(await recoverLocalPasskey({ passkeyIds: [] }, 'vault.test')).toBe('absent')
  expect(gets).toBe(0)
  expect(await recoverLocalPasskey({ passkeyIds: [id] }, 'vault.test')).toBe('absent')
  expect(gets).toBe(1)
  expect(readLocalPasskeyId()).toBeNull()
})

test('explicit aborts, security errors and unexpected credentials stop the probe', async () => {
  for (const name of ['AbortError', 'SecurityError']) {
    credentials(async () => { throw new DOMException('Test refusal', name) })
    expect(await recoverLocalPasskey({ passkeyIds: [id] }, 'vault.test')).toBe('cancelled')
    expect(readLocalPasskeyId()).toBeNull()
  }
  credentials(async () => assertion())
  expect(await recoverLocalPasskey({ passkeyIds: ['BAUG'] }, 'vault.test')).toBe('cancelled')
  expect(readLocalPasskeyId()).toBeNull()
})

const registrationOptions = {
  challengeId: 'registration', challenge: 'AA', rp: { id: 'vault.test', name: 'Agentistics' },
  user: { id: 'AA', name: 'vault', displayName: 'Vault' }, pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
  excludeCredentials: [{ type: 'public-key', id }, { type: 'public-key', id: 'BAUG' }],
}

test('a new Mac with NotAllowedError on get reaches create with every server exclusion', async () => {
  const calls: string[] = []
  let creates = 0
  const creationOptions: CredentialCreationOptions[] = []
  Object.defineProperty(navigator, 'credentials', { configurable: true, value: {
    get: async () => { throw new DOMException('No credential on this Mac', 'NotAllowedError') },
    create: async (options: CredentialCreationOptions) => {
      creates++
      creationOptions.push(options)
      return null // cancel the separate creation confirmation
    },
  } })
  globalThis.fetch = (async (path: string) => {
    calls.push(path)
    return Response.json({ ok: true, options: registrationOptions })
  }) as typeof fetch
  expect(await recoverLocalPasskey({ passkeyIds: [id] }, 'vault.test')).toBe('absent')
  const result = await enrolPasskey('approved-request')
  expect(result.ok).toBe(false)
  expect(creates).toBe(1)
  expect(creationOptions[0]?.publicKey?.excludeCredentials?.map(c => b64urlEncode(c.id as ArrayBuffer))).toEqual([id, 'BAUG'])
  expect(calls).toEqual(['/api/vault/personal/mobile/register/begin'])
  expect(readLocalPasskeyId()).toBeNull()
})

for (const failure of ['InvalidStateError', 'NotAllowedError', 'null']) {
  test(`creation ${failure} never finishes registration or writes a local id`, async () => {
    const rows = [id]
    const calls: string[] = []
    const creationOptions: CredentialCreationOptions[] = []
    Object.defineProperty(navigator, 'credentials', { configurable: true, value: {
      create: async (options: CredentialCreationOptions) => {
        creationOptions.push(options)
        if (failure === 'null') return null
        throw new DOMException('Creation refused', failure)
      },
    } })
    globalThis.fetch = (async (path: string) => {
      calls.push(path)
      if (path.endsWith('/finish')) rows.push('duplicate')
      return Response.json({ ok: true, options: registrationOptions })
    }) as typeof fetch
    const result = await enrolPasskey('approved-request')
    expect(result).toMatchObject({ ok: false, code: failure === 'InvalidStateError' ? 'passkey-already-registered' : 'passkey-cancelled' })
    expect(creationOptions[0]?.publicKey?.excludeCredentials?.map(c => b64urlEncode(c.id as ArrayBuffer))).toEqual([id, 'BAUG'])
    expect(calls).toEqual(['/api/vault/personal/mobile/register/begin'])
    expect(rows).toEqual([id])
    expect(readLocalPasskeyId()).toBeNull()
  })
}

for (const attachment of ['platform', 'cross-platform', undefined] as const) {
  test(`enrol answered by attachment ${String(attachment)} ${attachment === 'platform' ? 'remembers' : 'never remembers'} this device, row still created`, async () => {
    const calls: string[] = []
    const creationOptions: CredentialCreationOptions[] = []
    const created = { rawId: new Uint8Array([9, 9]).buffer, authenticatorAttachment: attachment, response: {
      clientDataJSON: new ArrayBuffer(1), getAuthenticatorData: () => new ArrayBuffer(1), getPublicKey: () => new ArrayBuffer(1), getPublicKeyAlgorithm: () => -7,
    } }
    Object.defineProperty(navigator, 'credentials', { configurable: true, value: {
      create: async (options: CredentialCreationOptions) => { creationOptions.push(options); return created },
      get: async () => assertion(attachment),
    } })
    globalThis.fetch = (async (path: string) => {
      calls.push(path)
      if (path.endsWith('/begin')) return Response.json({ ok: true, options: registrationOptions })
      if (path.endsWith('/finish')) return Response.json({ ok: true, id: 'NEWID', prf: { challengeId: 'c', challenge: 'AA', salt: b64urlEncode(new ArrayBuffer(32)) } })
      return Response.json({ ok: true, unlockable: true })
    }) as typeof fetch
    const result = await enrolPasskey('approved-request')
    expect(result.ok).toBe(true)
    expect(calls).toContain('/api/vault/personal/mobile/register/finish')
    expect(readLocalPasskeyId()).toBe(attachment === 'platform' ? 'NEWID' : null)
    const pk = creationOptions[0]?.publicKey as PublicKeyCredentialCreationOptions & { hints?: string[] }
    expect(pk.authenticatorSelection?.authenticatorAttachment).toBe('platform')
    expect(pk.hints).toEqual(['client-device'])
  })
}
