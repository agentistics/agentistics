import { describe, expect, test } from 'bun:test'
import { readLeaseFile } from './lease'
import { isAllowedProxyUrl, parseEnv } from './main'

const lease = { leaseToken: 'lease-secret' }
const took = (l: typeof lease | null) => (_p: string) => (l ? { ok: true as const, lease: l } : { ok: false as const, error: 'the lease file is missing or empty' })
const E = { AGX_HUB_URL: 'https://hub.test', AGX_WORKSPACE_ID: 'ws', AGX_EXECUTION_ID: 'ex', AGX_SESSION_ID: 'rs', AGX_PROXY_URL: 'https://proxy', AGX_REPO: 'acme/app' }

describe('parseEnv', () => {
  test('reads the lease from the FILE named by a variable; the token is not an environment value', () => {
    const r = parseEnv({ ...E, AGX_LEASE_FILE: '/run/secrets/x' }, took(lease))
    expect(r.ok && r.lease.leaseToken).toBe('lease-secret')
    expect(JSON.stringify(r.ok && r.env)).not.toContain('lease-secret')
  })
  test('AGX_LEASE_TOKEN is never read: with no lease file there is no run, and with one the token is the file\'s (RN.4c)', () => {
    expect(parseEnv({ ...E, AGX_LEASE_TOKEN: 'from-env' }, took(null))).toEqual({ ok: false, error: 'the lease file is missing or empty' })
    const r = parseEnv({ ...E, AGX_LEASE_TOKEN: 'from-env' }, took(lease))
    expect(r.ok && r.lease.leaseToken).toBe('lease-secret')
    expect(JSON.stringify(r)).not.toContain('from-env')
  })
  test('the lease file is the JSON the Cloud writes: {leaseToken, workspaceId, executionId, personId, hubUrl, tlsCert, tlsKey}', () => {
    const doc = { leaseToken: 'lt', workspaceId: 'w', executionId: 'e', personId: 'p', hubUrl: 'https://h', tlsCert: '-----BEGIN CERTIFICATE-----x', tlsKey: '-----BEGIN PRIVATE KEY-----y' }
    expect(readLeaseFile('/run/secrets/lease', () => JSON.stringify(doc))).toEqual(doc)
    expect(readLeaseFile('/run/secrets/lease', () => JSON.stringify({ ...doc, leaseToken: '' }))).toBeNull()
  })
  test('defaults the file to /run/secrets/lease', () => {
    let asked = ''
    parseEnv(E, p => { asked = p; return { ok: true, lease } })
    expect(asked).toBe('/run/secrets/lease')
  })
  test('no lease, or a missing variable, is a named error', () => {
    expect(parseEnv(E, took(null))).toEqual({ ok: false, error: 'the lease file is missing or empty' })
    const { AGX_REPO: _, ...rest } = E
    expect(parseEnv(rest, took(lease))).toEqual({ ok: false, error: 'missing: AGX_REPO' })
  })
  test('the lease file may carry the hub, workspace and execution', () => {
    const r = parseEnv({ AGX_SESSION_ID: 'rs', AGX_PROXY_URL: 'https://p', AGX_REPO: 'a/b' }, took({ leaseToken: 't', hubUrl: 'https://h', workspaceId: 'w', executionId: 'e' } as typeof lease))
    expect(r).toMatchObject({ ok: true, env: { hubUrl: 'https://h', workspaceId: 'w', executionId: 'e', resume: false, localPort: 47291, harness: 'claude' } })
  })
  test('a plain-http proxy off loopback is refused before the lease is taken', () => {
    let taken = 0
    const spy = (_p: string) => { taken++; return { ok: true as const, lease } }
    for (const url of ['http://proxy.runner-system.svc', 'proxy:3128', 'HTTPS://proxy']) {
      const r = parseEnv({ ...E, AGX_PROXY_URL: url }, spy, () => lease)
      expect([url, r.ok, !r.ok && r.error.includes('must be an https://')]).toEqual([url, false, true])
    }
    expect(taken).toBe(0)
  })
  test('no variable, whatever its name, opens plain http to another host', () => {
    // every variable the launcher did not set answers '1', so an escape hatch under any name would be on
    const env = new Proxy({ ...E, AGX_PROXY_URL: 'http://proxy' } as Record<string, string>, { get: (t, k: string) => t[k] ?? '1' })
    let taken = 0
    const r = parseEnv(env, () => { taken++; return { ok: true as const, lease } }, () => lease)
    expect([r.ok, taken]).toEqual([false, 0])
  })
  test('plain http is accepted on a loopback literal only', () => {
    for (const url of [
      'http://127.0.0.1', 'http://127.0.0.1:3128', 'http://127.0.0.1:3128/', 'http://127.1.2.3/base', 'http://127.255.255.255',
      'http://localhost', 'http://LocalHost:8080', 'http://[::1]', 'http://[::1]:65535', 'https://proxy', 'https://127.0.0.1:1',
    ]) expect([url, isAllowedProxyUrl(url)]).toEqual([url, true])
  })
  test.each([
    'http://127.0.0.1.evil.com', 'http://127.evil.com', 'http://localhost.evil.com', 'http://localhost.', 'http://evil.localhost',
    'http://localhost@evil.com', 'http://127.0.0.1@evil.com', 'http://localhost:80@evil.com', 'http://evil.com@127.0.0.1', 'http://user:pw@localhost',
    'http://evil.com\\@127.0.0.1', 'http://127.0.0.1\\@evil.com', 'http://evil.com#@127.0.0.1', 'http://evil.com?@127.0.0.1', 'http://evil.com/http://127.0.0.1',
    'http://[::1].x', 'http://[::1].evil.com', 'http://[::1]@evil.com', 'http://::1', 'http://[::2]', 'http://[0:0:0:0:0:0:0:1]', 'http://[::]',
    'http://[::ffff:8.8.8.8]', 'http://[::ffff:808:808]', 'http://[::ffff:127.0.0.1]',
    'http://2130706433', 'http://134744072', 'http://0177.0.0.1', 'http://0x7f.0.0.1', 'http://127.1', 'http://127.0.0.01', 'http://127.0.0.256', 'http://128.0.0.1', 'http://0.0.0.0',
    'http://%6cocalhost', 'http://ⓛocalhost', 'http://127。0。0。1', 'http://127.0.0.1:', 'http://127.0.0.1:65536', 'http://127.0.0.1:80x',
    'HTTP://127.0.0.1', ' http://127.0.0.1', 'http://127.0.0.1 ', 'http://127.0.0.1\n', 'http://127.0.0.1\nhttp://evil.com', 'http:127.0.0.1', 'http:////127.0.0.1', '//127.0.0.1', '127.0.0.1:3128', 'ftp://127.0.0.1',
  ])('refuses %j', url => {
    expect(isAllowedProxyUrl(url)).toBe(false)
    expect(parseEnv({ ...E, AGX_PROXY_URL: url }, took(lease), () => lease).ok).toBe(false)
  })
  test('the WHOLE environment is validated before the lease file is taken: a bad launcher does not burn the lease', () => {
    let taken = 0
    const spy = (_p: string) => { taken++; return { ok: true as const, lease } }
    const { AGX_REPO: _r, ...noRepo } = E
    expect(parseEnv(noRepo, spy, () => lease)).toEqual({ ok: false, error: 'missing: AGX_REPO' })
    // what the FILE is meant to carry is checked on a peek, too
    const { AGX_HUB_URL: _h, ...noHub } = E
    expect(parseEnv(noHub, spy, () => lease)).toEqual({ ok: false, error: 'missing: AGX_HUB_URL' })
    expect(taken).toBe(0)
    const carried = { leaseToken: 't', hubUrl: 'https://h' }
    expect(parseEnv(noHub, () => { taken++; return { ok: true as const, lease: carried } }, () => carried).ok).toBe(true)
    expect(taken).toBe(1)
  })
})
