/**
 * exposure.test.ts — unit tests for the pure profile/capability resolution.
 * No filesystem, no env mutation: every case is a plain input object.
 */
import { describe, expect, it, test } from 'bun:test'
import { resolveProfile, capabilitiesFor, type ExposureEnv } from './exposure'

const base: ExposureEnv = { exposure: undefined, allowLocalShell: false, tls: false }

describe('resolveProfile', () => {
  it('defaults to local for a solo machine', () => {
    expect(resolveProfile(base)).toBe('local')
  })

  it('honours an explicit AGENTISTICS_EXPOSURE=public', () => {
    expect(resolveProfile({ ...base, exposure: 'public' })).toBe('public')
  })

  it('rejects an unknown value by failing closed to public', () => {
    expect(resolveProfile({ ...base, exposure: 'banana' })).toBe('public')
  })

  it('treats an empty string as unset', () => {
    expect(resolveProfile({ ...base, exposure: '' })).toBe('local')
  })
})

describe('resolveProfile under the edge runtime', () => {
  it('is public when AGENTISTICS_EXPOSURE is unset', () => {
    expect(resolveProfile({ ...base, runtime: 'edge' })).toBe('public')
    expect(resolveProfile({ ...base, runtime: 'edge', exposure: '' })).toBe('public')
  })

  it('never widens, even for the explicit values the boot refuses', () => {
    expect(resolveProfile({ ...base, runtime: 'edge', exposure: 'local' })).toBe('public')
    expect(resolveProfile({ ...base, runtime: 'edge', exposure: 'lan' })).toBe('public')
  })

  it('changes nothing on the full runtime', () => {
    expect(resolveProfile({ ...base, runtime: 'full' })).toBe('local')
    expect(resolveProfile({ ...base, runtime: 'full', exposure: 'lan' })).toBe('lan')
  })
})

describe('capabilitiesFor', () => {
  it('grants every local capability on a local profile', () => {
    const caps = capabilitiesFor('local', base)
    expect(caps.localShell).toBe(true)
    expect(caps.localChat).toBe(true)
    expect(caps.localTranscripts).toBe(true)
    expect(caps.mcpAdmin).toBe(true)
  })

  it('keeps chat and revokes shell, transcripts, processes and mcp admin on public', () => {
    const caps = capabilitiesFor('public', { ...base, exposure: 'public' })
    expect(caps.localChat).toBe(true)
    expect(caps.localShell).toBe(false)
    expect(caps.localProcesses).toBe(false)
    expect(caps.localTranscripts).toBe(false)
    expect(caps.mcpAdmin).toBe(false)
  })

  it('never re-enables local shell on public even with the opt-in flag', () => {
    const caps = capabilitiesFor('public', {
      ...base,
      exposure: 'public',
      allowLocalShell: true,
    })
    expect(caps.localShell).toBe(false)
  })

  it('re-enables local shell on lan only with the explicit opt-in', () => {
    expect(capabilitiesFor('lan', { ...base }).localShell).toBe(false)
    expect(capabilitiesFor('lan', { ...base, allowLocalShell: true }).localShell).toBe(true)
  })

  it('requires secure cookies on public', () => {
    expect(capabilitiesFor('public', { ...base, exposure: 'public' }).requireSecureCookies).toBe(true)
  })

  it('leaves chat on lan behind the explicit opt-in', () => {
    expect(capabilitiesFor('lan', { ...base }).localChat).toBe(false)
    expect(capabilitiesFor('lan', { ...base, allowLocalShell: true }).localChat).toBe(true)
  })

  it('ties secure cookies to TLS on lan', () => {
    expect(capabilitiesFor('lan', { ...base }).requireSecureCookies).toBe(false)
    expect(capabilitiesFor('lan', { ...base, tls: true }).requireSecureCookies).toBe(true)
  })
})

test('reading the host process list follows the other local powers, never wider', () => {
  const env = { exposure: undefined, allowLocalShell: false, tls: false }
  // A solo workstation is the case live sessions exist for.
  expect(capabilitiesFor('local', env).localProcesses).toBe(true)
  // LAN process access is opt-in like every other host power.
  expect(capabilitiesFor('lan', env).localProcesses).toBe(false)
  expect(capabilitiesFor('lan', { ...env, allowLocalShell: true }).localProcesses).toBe(true)
  // Never on a published instance — a process cwd is usually a repository name.
  expect(capabilitiesFor('public', { ...env, allowLocalShell: true }).localProcesses).toBe(false)
})
