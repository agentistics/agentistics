/**
 * The dev server's Host rule (devHostGate.ts): the same rule the server applies, owning only the
 * dev server's port. Pure; the real-Vite behaviour is in vite-dev-gate.test.ts.
 */
import { describe, expect, test } from 'bun:test'
import { devHostVerdict, type DevHostFacts } from './devHostGate'

const facts = (over: Partial<DevHostFacts> = {}): DevHostFacts => ({
  hostname: 'devbox',
  interfaceAddresses: ['127.0.0.1', '192.168.1.20', '100.64.0.7', '::1'],
  allowedOrigins: [],
  secureOrigin: null,
  magicDnsNames: [],
  ...over,
})

describe('devHostVerdict', () => {
  test('loopback names and this machine’s own addresses pass on the dev port', () => {
    for (const h of ['localhost:5173', '127.0.0.1:5173', '[::1]:5173', '192.168.1.20:5173', '100.64.0.7:5173', 'devbox:5173', 'devbox.local:5173']) {
      expect(devHostVerdict(h, facts(), 5173).ok).toBe(true)
    }
  })

  test('a name this machine does not answer to is refused, whatever the Origin would say', () => {
    const v = devHostVerdict('qa-rebind.example:5173', facts(), 5173)
    expect(v).toEqual({ ok: false, reason: 'foreign-host', host: 'qa-rebind.example:5173' })
    expect(devHostVerdict('a.localhost:5173', facts(), 5173).ok).toBe(false)
  })

  test('only the dev server’s own port counts', () => {
    expect(devHostVerdict('localhost:6000', facts(), 5173)).toMatchObject({ ok: false, reason: 'foreign-port' })
    expect(devHostVerdict('localhost', facts(), 5173)).toMatchObject({ ok: false, reason: 'foreign-port' })
  })

  test('missing or malformed Host is refused', () => {
    expect(devHostVerdict(null, facts(), 5173)).toMatchObject({ ok: false, reason: 'missing' })
    expect(devHostVerdict('a b:5173', facts(), 5173)).toMatchObject({ ok: false, reason: 'malformed' })
  })

  test('a configured origin passes exactly (host and port)', () => {
    const f = facts({ allowedOrigins: ['http://dev-lan.example:5173'] })
    expect(devHostVerdict('dev-lan.example:5173', f, 5173).ok).toBe(true)
    expect(devHostVerdict('dev-lan.example:5174', f, 5173).ok).toBe(false)
  })

  test('the tailnet names and the tailscale serve origin pass', () => {
    const f = facts({ magicDnsNames: ['devbox-wsl.tail1.ts.net', 'devbox-wsl'], secureOrigin: 'https://devbox-wsl.tail1.ts.net' })
    expect(devHostVerdict('devbox-wsl.tail1.ts.net:5173', f, 5173).ok).toBe(true)
    expect(devHostVerdict('devbox-wsl:5173', f, 5173).ok).toBe(true)
    expect(devHostVerdict('devbox-wsl.tail1.ts.net', f, 5173).ok).toBe(true)
    expect(devHostVerdict('other.tail1.ts.net:5173', f, 5173).ok).toBe(false)
  })
})
