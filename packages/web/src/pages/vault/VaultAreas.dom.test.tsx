import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { DevicesArea } from './VaultAreas'
import { PhoneEnrol } from '../../components/vault/VaultUnlock'
import { b64urlEncode, hasPasskeyHere, readLocalPasskeyId, writeLocalPasskeyId } from '../../lib/passkey'

beforeAll(() => {
  GlobalRegistrator.register({ url: 'https://vault.test', width: 390, height: 844 })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  ;Object.defineProperty(Element.prototype, 'animate', { value: undefined, configurable: true, writable: true })
})
afterAll(async () => {
  await GlobalRegistrator.unregister()
  delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT
})
let host: HTMLDivElement
let root: Root
let originalFetch: typeof fetch
let descriptors: Record<string, PropertyDescriptor | undefined>
beforeEach(async () => {
  originalFetch = globalThis.fetch
  descriptors = Object.fromEntries(['userAgent', 'userAgentData', 'credentials'].map(k => [k, Object.getOwnPropertyDescriptor(navigator, k)]))
  writeLocalPasskeyId(null)
  host = document.createElement('div'); document.body.append(host)
  const { createRoot } = await import('react-dom/client')
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  globalThis.fetch = originalFetch
  for (const [key, descriptor] of Object.entries(descriptors)) {
    if (descriptor) Object.defineProperty(navigator, key, descriptor)
    else Reflect.deleteProperty(navigator, key)
  }
  writeLocalPasskeyId(null)
})
const tick = () => new Promise(resolve => setTimeout(resolve, 0))
const rawId = new Uint8Array([1, 2, 3]).buffer
const id = b64urlEncode(rawId)
const mobile = { passkeys: [{ id, label: 'Old phone', rpId: 'vault.test', createdAt: '' }], codeReveal: false, loopback: false }

test('DevicesArea uses the Mac platform for its label and icon even when isPhone is true', async () => {
  Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1' })
  Object.defineProperty(navigator, 'userAgentData', { configurable: true, value: undefined })
  writeLocalPasskeyId(id)
  await act(async () => root.render(<DevicesArea lang="en" isMobile={false} mobile={mobile} isPhone host="vault.test" gated={async run => run()} onChanged={() => {}} />))
  const row = host.querySelector('[data-vault-row="this-phone"]')!
  expect(row).not.toBeNull()
  expect(row.textContent).toContain('This device')
  expect(row.textContent).not.toContain('This phone')
  expect(row.querySelector('svg.lucide-laptop')).not.toBeNull()
  expect(row.querySelector('svg.lucide-smartphone')).toBeNull()
})

test('DevicesArea keeps the phone platform label and icon', async () => {
  Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148' })
  Object.defineProperty(navigator, 'userAgentData', { configurable: true, value: undefined })
  writeLocalPasskeyId(id)
  await act(async () => root.render(<DevicesArea lang="en" isMobile mobile={mobile} isPhone host="vault.test" gated={async run => run()} onChanged={() => {}} />))
  const row = host.querySelector('[data-vault-row="this-phone"]')!
  expect(row.textContent).toContain('This phone')
  expect(row.querySelector('svg.lucide-smartphone')).not.toBeNull()
  expect(row.querySelector('svg.lucide-laptop')).toBeNull()
})

test('the existing enrol button recovers an old credential without requesting approval or calling create', async () => {
  let creates = 0, gets = 0, completed = 0
  const calls: string[] = []
  Object.defineProperty(navigator, 'credentials', { configurable: true, value: {
    get: async () => { gets++; return { rawId, authenticatorAttachment: 'platform' } },
    create: async () => { creates++; return null },
  } })
  globalThis.fetch = (async (path: string) => {
    calls.push(path)
    return Response.json({ ok: true, state: 'open', secure: true, loopback: false, passkeys: 1, passkeyIds: [id], devices: [], stale: 0, enrolKinds: ['passkey'] })
  }) as typeof fetch
  await act(async () => { root.render(<PhoneEnrol lang="en" isMobile onDone={() => { completed++ }} />); await tick() })
  expect(hasPasskeyHere(mobile, 'vault.test')).toBe(false)
  await act(async () => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); await tick() })
  expect(gets).toBe(1)
  expect(creates).toBe(0)
  expect(calls).toEqual(['/api/vault/phone'])
  expect(readLocalPasskeyId()).toBe(id)
  expect(hasPasskeyHere(mobile, 'vault.test')).toBe(true)
  expect(completed).toBe(1)
  expect(host.querySelector('form')).toBeNull()
  expect(host.textContent).toContain('This device is recognised here.')
  expect(host.textContent).not.toContain('can now open the vault')
})

test('an explicit abort from the enrol button stops without creating or requesting approval', async () => {
  let creates = 0, completed = 0
  const calls: string[] = []
  Object.defineProperty(navigator, 'credentials', { configurable: true, value: {
    get: async () => { throw new DOMException('Aborted', 'AbortError') },
    create: async () => { creates++; return null },
  } })
  globalThis.fetch = (async (path: string) => {
    calls.push(path)
    return Response.json({ ok: true, state: 'open', secure: true, loopback: false, passkeys: 1, passkeyIds: [id], devices: [], stale: 0, enrolKinds: ['passkey'] })
  }) as typeof fetch
  await act(async () => { root.render(<PhoneEnrol lang="en" isMobile onDone={() => { completed++ }} />); await tick() })
  await act(async () => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); await tick() })
  expect(creates).toBe(0)
  expect(calls).toEqual(['/api/vault/phone'])
  expect(readLocalPasskeyId()).toBeNull()
  expect(completed).toBe(0)
  expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false)
})

for (const scenario of ['empty', 'null', 'NotAllowedError']) {
  const knownIds = scenario === 'empty' ? [] : [id]
  test(`the enrol button continues the existing approval flow with ${scenario}`, async () => {
    let gets = 0
    const calls: string[] = []
    Object.defineProperty(navigator, 'credentials', { configurable: true, value: {
      get: async () => { gets++; if (scenario === 'NotAllowedError') throw new DOMException('No match or cancelled', 'NotAllowedError'); return null },
    } })
    globalThis.fetch = (async (path: string) => {
      calls.push(path)
      return Response.json(path === '/api/vault/phone'
        ? { ok: true, state: 'open', secure: true, loopback: false, passkeys: knownIds.length, passkeyIds: knownIds, devices: [], stale: 0, enrolKinds: ['passkey'] }
        // Stop at the approval boundary, without starting the real polling timers.
        : { ok: false, code: 'test-stop', sentence: 'Approval requested.' })
    }) as typeof fetch
    await act(async () => { root.render(<PhoneEnrol lang="en" isMobile />); await tick() })
    await act(async () => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); await tick() })
    expect(gets).toBe(knownIds.length ? 1 : 0)
    expect(calls).toEqual(['/api/vault/phone', '/api/vault/phone/enrol/request'])
    expect(readLocalPasskeyId()).toBeNull()
    expect(host.textContent).toContain('Approval requested.')
  })
}

for (const failure of ['InvalidStateError', 'NotAllowedError', 'null']) {
  test(`the enrol component handles create ${failure} after a new Mac probe and approval without adding a row`, async () => {
    const calls: string[] = []
    const creationOptions: CredentialCreationOptions[] = []
    const polls: (() => void)[] = []
    let completed = 0
    const originalTimeout = globalThis.setTimeout
    // Capture only this component's first approval poll; React and tick keep real timers.
    globalThis.setTimeout = ((callback: () => void, delay?: number) => {
      if (delay === 1500) { polls.push(callback); return originalTimeout(() => {}, 0) }
      return originalTimeout(callback, delay)
    }) as typeof setTimeout
    Object.defineProperty(navigator, 'credentials', { configurable: true, value: {
      get: async () => { throw new DOMException('No matching credential', 'NotAllowedError') },
      create: async (options: CredentialCreationOptions) => {
        creationOptions.push(options)
        if (failure === 'null') return null
        throw new DOMException('Creation refused', failure)
      },
    } })
    globalThis.fetch = (async (path: string) => {
      calls.push(path)
      if (path === '/api/vault/phone') return Response.json({ ok: true, state: 'open', secure: true, loopback: false, passkeys: 1, passkeyIds: [id], devices: [], stale: 0, enrolKinds: ['passkey'] })
      if (path.endsWith('/request')) return Response.json({ ok: true, id: 'request', match: '12 34', expiresInMs: 60_000 })
      if (path.includes('/status?')) return Response.json({ ok: true, status: 'approved' })
      return Response.json({ ok: true, options: {
        challengeId: 'registration', challenge: 'AA', rp: { id: 'vault.test', name: 'Agentistics' },
        user: { id: 'AA', name: 'vault', displayName: 'Vault' }, pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
        excludeCredentials: [{ type: 'public-key', id }],
      } })
    }) as typeof fetch
    try {
      await act(async () => { root.render(<PhoneEnrol lang="en" isMobile onDone={() => { completed++ }} />); await tick() })
      await act(async () => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); await tick() })
      expect(polls).toHaveLength(1)
      await act(async () => { polls[0]!(); await tick(); await tick() })
      expect(creationOptions).toHaveLength(1)
      expect(creationOptions[0]?.publicKey?.excludeCredentials?.map(c => b64urlEncode(c.id as ArrayBuffer))).toEqual([id])
      expect(calls).toEqual(['/api/vault/phone', '/api/vault/phone/enrol/request', '/api/vault/phone/enrol/status?id=request', '/api/vault/personal/mobile/register/begin'])
      expect(readLocalPasskeyId()).toBeNull()
      expect(completed).toBe(0)
      expect(host.querySelector('form')).not.toBeNull()
      if (failure === 'InvalidStateError') {
        expect(host.textContent).toContain('This device is already registered. Tap again and confirm with your fingerprint or face')
      } else {
        expect(host.textContent).not.toContain('already registered')
      }
    } finally { globalThis.setTimeout = originalTimeout }
  })
}
