import { describe, expect, test } from 'bun:test'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RUNNER_CERT } from '@agentistics/contract'
import { createCloudSession, exchangeLease, generateRunnerKeys, readLeaseFile, takeLeaseFile, type ExchangeInput } from './lease'
import { bunExec } from './exec'

const NOW = Date.parse('2026-12-23T12:00:00Z')
const b64u = (b: Uint8Array | string) => Buffer.from(b).toString('base64url')
const cloud = generateKeyPairSync('ed25519')
const spki = (cloud.publicKey.export({ type: 'spki', format: 'der' }) as Buffer)
const cloudKey = { kid: createHash('sha256').update(spki).digest('base64url'), alg: 'Ed25519' as const, publicKey: spki.toString('base64') }

function certFor(over: Record<string, string>, keys: { envelopePublic: string }) {
  const body = {
    personId: 'user_1', workspaceId: 'ws_1', runnerSessionId: 'rs_1', executionId: 'ex_1', machineId: 'm_1', x25519Pub: keys.envelopePublic,
    notBefore: new Date(NOW - 1000).toISOString(), notAfter: new Date(NOW + 3600_000).toISOString(), ...over,
  }
  const b = b64u(JSON.stringify(body))
  return { v: 1, alg: 'Ed25519', kid: cloudKey.kid, body: b, sig: b64u(sign(null, Buffer.from(RUNNER_CERT.domain + b), cloud.privateKey)) }
}

function hub(status: number, over: Record<string, string> = {}, keysOverride?: { envelopePublic: string }) {
  const calls: { url: string; headers: Record<string, string>; body: any }[] = []
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    calls.push({ url, headers: init.headers as Record<string, string>, body })
    if (status !== 201) return new Response('{}', { status })
    const cert = certFor({ machineId: 'm_1', ...over }, keysOverride ?? { envelopePublic: body.envelopeKey })
    return new Response(JSON.stringify({ machineId: 'm_1', accessToken: 'tok', tokenType: 'DPoP', expiresIn: 900, runnerCert: cert, cloudKey }), { status: 201 })
  }) as unknown as typeof fetch
  return { calls, fetchImpl }
}

const input = (h: ReturnType<typeof hub>, o: Partial<ExchangeInput> = {}): ExchangeInput => ({
  hubUrl: 'https://hub.test/', workspaceId: 'ws_1', executionId: 'ex_1', leaseToken: 'lease-secret', keys: generateRunnerKeys(), personId: 'user_1', fetch: h.fetchImpl, now: () => NOW, ...o,
})

describe('lease file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lease-'))
  test('a bare token, or JSON with leaseToken', () => {
    writeFileSync(join(dir, 'a'), 'abc123\n'); writeFileSync(join(dir, 'b'), JSON.stringify({ leaseToken: 't', workspaceId: 'w', personId: 'p' }))
    expect(readLeaseFile(join(dir, 'a'))).toEqual({ leaseToken: 'abc123' })
    expect(readLeaseFile(join(dir, 'b'))).toMatchObject({ leaseToken: 't', workspaceId: 'w', personId: 'p' })
  })
  test('missing, empty or malformed → null', () => {
    writeFileSync(join(dir, 'c'), ''); writeFileSync(join(dir, 'd'), '{"x":1}'); writeFileSync(join(dir, 'e'), 'two words')
    for (const f of ['nope', 'c', 'd', 'e']) expect(readLeaseFile(join(dir, f))).toBeNull()
  })
})

describe('takeLeaseFile — the lease does not stay on disk for the children', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lease-take-'))
  test('the token is held in memory and the file is gone; a child of the same uid cannot read it', async () => {
    const f = join(dir, 'lease'); writeFileSync(f, JSON.stringify({ leaseToken: 'lease-secret-xyz', tlsCert: 'CERT', tlsKey: 'KEY' }))
    const r = takeLeaseFile(f)
    expect(r).toMatchObject({ ok: true, lease: { leaseToken: 'lease-secret-xyz', tlsCert: 'CERT', tlsKey: 'KEY' } })
    expect(existsSync(f)).toBe(false)
    // a real child (what the harness, a test run or the host is): same uid, asked to read the path
    const child = await bunExec(['cat', f], { env: { PATH: process.env.PATH ?? '/usr/bin:/bin' } })
    expect(child.code).not.toBe(0)
    expect(new TextDecoder().decode(child.stdout)).not.toContain('lease-secret-xyz')
    expect(() => readFileSync(f)).toThrow()
  })
  test('a file that cannot be removed is refused, with the secret not in the answer', () => {
    const f = join(dir, 'ro'); writeFileSync(f, 'tok-ro')
    const r = takeLeaseFile(f, { remove: () => { throw new Error('read-only') } })
    expect(r.ok).toBe(false)
    expect(JSON.stringify(r)).not.toContain('tok-ro')
  })
  test('missing → named error', () => { expect(takeLeaseFile(join(dir, 'nope'))).toEqual({ ok: false, error: 'the lease file is missing or empty' }) })
})

describe('exchangeLease', () => {
  test('no refusal reason, and nothing returned, carries the lease token', async () => {
    const outcomes = [
      ...(await Promise.all([401, 403, 404, 500, 410].map(s => exchangeLease(input(hub(s)))))),
      await exchangeLease({ ...input(hub(201)), fetch: (async () => { throw new Error('down lease-secret') }) as unknown as typeof fetch }),
      await exchangeLease({ ...input(hub(201)), fetch: (async () => new Response('not json', { status: 201 })) as unknown as typeof fetch }),
      await exchangeLease(input(hub(201, { personId: 'user_2' }))),
    ]
    for (const o of outcomes) expect(JSON.stringify(o)).not.toContain('lease-secret')
  })
  test('trades the lease: Bearer lease, public keys in the body, no private key anywhere', async () => {
    const h = hub(201); const i = input(h)
    const r = await exchangeLease(i)
    expect(r.ok).toBe(true)
    expect(h.calls[0]!.url).toBe('https://hub.test/v1/runner/ws_1/executions/ex_1/identity')
    expect(h.calls[0]!.headers.authorization).toBe('Bearer lease-secret')
    expect(Object.keys(h.calls[0]!.body).sort()).toEqual(['envelopeKey', 'signingJwk'])
    expect(JSON.stringify(h.calls[0]!.body)).not.toContain('PRIVATE')
    if (r.ok) expect(r.identity.accessUntil).toBe(NOW + 900_000)
  })
  test('lease over (410) → lease_over, a clean end', async () => {
    expect(await exchangeLease(input(hub(410)))).toEqual({ ok: false, kind: 'lease_over' })
  })
  test('a certificate of ANOTHER person is refused', async () => {
    const r = await exchangeLease(input(hub(201, { personId: 'user_2' })))
    expect(r).toEqual({ ok: false, kind: 'refused', reason: 'cert_wrong_person' })
  })
  test('a certificate for another execution, or for other keys, is refused', async () => {
    expect(await exchangeLease(input(hub(201, { executionId: 'ex_9' })))).toEqual({ ok: false, kind: 'refused', reason: 'cert_not_mine' })
    expect(await exchangeLease(input(hub(201, {}, { envelopePublic: generateRunnerKeys().envelopePublic })))).toEqual({ ok: false, kind: 'refused', reason: 'cert_not_mine' })
  })
  test('an expired certificate, or one for another machine, is refused', async () => {
    expect(await exchangeLease(input(hub(201, { notBefore: new Date(NOW - 3600_000).toISOString(), notAfter: new Date(NOW - 5000).toISOString() })))).toMatchObject({ ok: false, reason: 'cert_expired' })
    expect(await exchangeLease(input(hub(201, { machineId: 'm_other' })))).toMatchObject({ ok: false, reason: 'cert_wrong_machine' })
  })
  test('unreachable hub → refused, never a throw', async () => {
    const f = (async () => { throw new Error('down') }) as unknown as typeof fetch
    expect(await exchangeLease({ ...input(hub(201)), fetch: f })).toEqual({ ok: false, kind: 'refused', reason: 'unreachable' })
  })
})

describe('exchangeLease — a hub that never answers', () => {
  test('is unreachable after the timeout, not a promise every caller waits on for ever', async () => {
    const silent = ((_u: string, init: RequestInit) => new Promise<Response>((_ok, fail) => { init.signal?.addEventListener('abort', () => fail(new Error('aborted'))) })) as unknown as typeof fetch
    expect(await exchangeLease({ ...input(hub(201)), fetch: silent, timeoutMs: 20 })).toEqual({ ok: false, kind: 'refused', reason: 'unreachable' })
  }, 2000)
})

describe('cloud session', () => {
  test('signs with DPoP and renews the token before it runs out', async () => {
    const h = hub(201); let now = NOW
    const i = input(h, { now: () => now })
    const s = createCloudSession({ exchange: () => exchangeLease(i), keys: i.keys, hubUrl: 'https://hub.test', now: () => now })
    const a = await s.signedHeaders('/v1/machine/tunnel')
    expect(a.authorization).toBe('DPoP tok'); expect(a.dpop!.split('.')).toHaveLength(3)
    await s.signedHeaders('/v1/machine/tunnel'); expect(h.calls).toHaveLength(1)
    now += 850_000 // 50 s left: renew
    await s.signedHeaders('/v1/machine/tunnel'); expect(h.calls).toHaveLength(2)
  })
  test('a lease that ended while renewing throws LeaseEndedError', async () => {
    let n = 0; const h = hub(201)
    const i = input(h)
    const s = createCloudSession({ exchange: async () => (n++ === 0 ? exchangeLease(i) : { ok: false, kind: 'lease_over' as const }), keys: i.keys, hubUrl: 'https://hub.test', now: () => NOW + (n > 0 ? 899_000 : 0) })
    await s.identity()
    await expect(s.identity()).rejects.toMatchObject({ name: 'LeaseEndedError', why: 'lease_over' })
  })
})
