/**
 * RN.6c "copy to my workspace": the contract's vector byte for byte, the value buffer zeroed on every way out, and
 * the local route — the person on this computer and nobody else, the original untouched, nothing but the sealed
 * value leaving. Fake protectors and a fake Cloud; nothing leaves the process.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { createPrivateKey } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PATHS, VAULT_COPY } from '@agentistics/contract'
import { hpkeOpen, x25519PrivateFromRaw, type Protector, type ProtectorId, type UnwrapResult } from '@agentistics/vault'
import { __resetVaultForTests, __setVaultClockForTests, sealToFile } from './service'
import { __resetGateForTests } from './gate'
import { __resetGrantsForTests, __setSessionLiveForTests, __setVaultCloudForTests } from './grants'
import { __resetPersonalForTests, listItems } from './personal'
import { handleVaultHttp } from './http'
import { setCloudLaunchedForTests } from '../cloud/launch'
import type { CallerVerdict } from '../browser/browser-caller'
import { __resetCopyRefusalsForTests, copyAad, copyKind, copyField, refusalIsNew, REFUSAL_LINES_PER_MIN,sealCopy, sendCopy, copyState, type CopyMachine } from './cloud-copy'
import vector from '../../../contract/fixtures/v1/vault-copy.json'

const recipient = createPrivateKey({ key: Buffer.from(vector.recipient.privateKey, 'base64'), format: 'der', type: 'pkcs8' })
const open = (aad: Buffer, sealed: { enc: string; ct: string }) => hpkeOpen(recipient, Buffer.from(VAULT_COPY.hpke.info), aad, sealed).toString('utf8')

describe('the contract vector', () => {
  // The vector's fixed ephemeral keys are SHA-256 of "agentistics/test-vectors/vault-copy/<label>" (the fixture's description).
  const key = (label: string) => x25519PrivateFromRaw(new Bun.CryptoHasher('sha256').update(`agentistics/test-vectors/vault-copy/${label}`).digest())

  for (const [name, v, label] of [['with a provider', vector, 'ephemeral'], ['without one', vector.withoutProvider, 'ephemeral-2']] as const) {
    test(`reproduces the aad and the sealed bytes, ${name}`, () => {
      const b = v.binding as Parameters<typeof copyAad>[0] & { provider: string | null }
      const binding = { ...b, provider: b.provider ?? undefined }
      expect(copyAad(binding).toString('utf8')).toBe(v.aad)
      expect(sealCopy(vector.recipient.publicKey, binding, Buffer.from(v.value), key(label))).toEqual(v.sealed)
      expect(open(copyAad(binding), v.sealed)).toBe(v.value)
    })
  }

  test('field order is the contract’s and a changed order does not open', () => {
    const b = vector.binding
    const wrong = Buffer.from(JSON.stringify([b.workspaceId, b.intentId, b.machineId, b.name, b.kind, b.provider]))
    expect(() => open(wrong, vector.sealed)).toThrow()
  })

  test('an api key with a provider goes as model-api; no other kind takes one; a login sends its password', () => {
    expect(copyKind('api-key', 'anthropic')).toEqual({ kind: 'model-api', provider: 'anthropic' })
    expect(copyKind('api-key', undefined)).toEqual({ kind: 'api-key' })
    expect(copyKind('env', undefined)).toEqual({ kind: 'env' })
    for (const k of ['password', 'login', 'env', 'note'] as const) expect(copyKind(k, 'openai')).toBeNull()
    expect([copyField('login'), copyField('password'), copyField('api-key'), copyField('note')]).toEqual(['password', 'password', 'value', 'value'])
  })
})

interface Call { path: string; method: string; body: any }
type Answer = { status: number; body?: unknown } | Error
/** A machine paired with workspace `ws-example`, answering from the vector; `over` replaces one answer. */
function machine(over: { post?: Answer; put?: Answer; get?: Answer; self?: Answer; created?: Record<string, unknown>; exp?: string } = {}) {
  const exp = over.exp ?? vector.created.exp
  const calls: Call[] = []
  const answer = (a: Answer | undefined, fallback: () => Response) => {
    if (a instanceof Error) throw a
    return a ? Response.json(a.body ?? {}, { status: a.status }) : fallback()
  }
  const m: CopyMachine = {
    machineId: 'machine-example', workspaceId: 'ws-example', cloudUrl: 'https://cloud.example.com',
    async request(path, init) {
      const method = init?.method ?? 'GET'
      const body = init?.body ? JSON.parse(String(init.body)) : null
      calls.push({ path, method, body })
      if (method === 'POST') return answer(over.post, () => Response.json({ ...vector.created, intentId: body.intentId, exp, ...over.created }, { status: 201 }))
      if (method === 'PUT') return answer(over.put, () => Response.json({ ...vector.sent, exp }))
      if (path === PATHS.machine) return answer(over.self, () => Response.json({ id: 'machine-example' }))
      return answer(over.get, () => Response.json({ ...vector.states[2], exp }))
    },
  }
  return { m, calls }
}
const named = (name: string, status?: number) => Object.assign(new Error('x'), { name, ...(status ? { status } : {}) })

/** The moment the vector's request was made: ten minutes before its deadline. */
const NOW = Date.parse(vector.created.exp) - VAULT_COPY.ttlS * 1000
const now = () => NOW

describe('sendCopy', () => {
  const ask = { name: 'Anthropic pessoal', kind: 'model-api', provider: 'anthropic' } as const
  const run = async (over: Parameters<typeof machine>[0] = {}, value = 'example-value-not-a-secret') => {
    const { m, calls } = machine(over)
    const held = Buffer.from(value)
    const result = await sendCopy(ask, { machine: m, readValue: async () => held, uuid: () => vector.request.intentId, now })
    return { result, calls, held }
  }

  test('asks, seals to the answered key with the answered binding, sends, and links by id only', async () => {
    const { result, calls, held } = await run()
    expect(result).toEqual({ ok: true, intentId: vector.request.intentId, exp: vector.created.exp, link: vector.link })
    expect(calls.map(c => [c.method, c.path])).toEqual([['POST', PATHS.vaultCopy], ['PUT', PATHS.vaultCopyValue.replace('{intentId}', vector.request.intentId)]])
    expect(calls[0]!.body).toEqual(vector.request)
    expect(Object.keys(calls[1]!.body).sort()).toEqual(['ct', 'enc'])
    expect(open(Buffer.from(vector.aad), calls[1]!.body)).toBe('example-value-not-a-secret')
    expect(held.every(b => b === 0)).toBe(true)
  })

  test('the aad follows what the Cloud answered (workspace and machine are the pairing’s)', async () => {
    const { calls } = await run()
    expect(() => open(copyAad({ ...vector.binding, workspaceId: 'other' }), calls[1]!.body)).toThrow()
  })

  test('a provider is sent for a model key only', async () => {
    const { m, calls } = machine()
    await sendCopy({ name: 'n', kind: 'api-key', provider: 'openai' }, { machine: m, readValue: async () => Buffer.from('v'), now })
    expect(calls[0]!.body.provider).toBeUndefined()
  })

  test('an answer for another workspace or machine sends nothing', async () => {
    for (const created of [{ workspaceId: 'ws-other' }, { machineId: 'machine-other' }]) {
      const { result, calls, held } = await run({ created })
      expect(result).toEqual({ ok: false, code: 'wrong_destination' })
      expect(calls.length).toBe(1)
      expect(held.every(b => b === 0)).toBe(true)
    }
  })

  const outcomes: [string, Parameters<typeof machine>[0], string][] = [
    ...(['invalid_body', 'invalid_name', 'reserved_name', 'invalid_kind', 'invalid_provider'] as const).map(c => [c, { post: { status: 400, body: { error: c } } }, c] as [string, object, string]),
    ...(['cloud_runner', 'forbidden'] as const).map(c => [c, { post: { status: 403, body: { error: c } } }, c] as [string, object, string]),
    ...(['personal_workspace_required', 'own_personal_workspace_required', 'name_taken', 'intent_exists'] as const).map(c => [c, { post: { status: 409, body: { error: c } } }, c] as [string, object, string]),
    ['401', { post: { status: 401 } }, 'access_lost'], ['pairing refused', { post: named('PairingRequiredError') }, 'access_lost'],
    ['429', { post: { status: 429 } }, 'rate'], ['refresh 429', { post: named('CloudError', 429) }, 'rate'],
    ['503', { post: { status: 503, body: { error: 'vault_unavailable' } } }, 'vault_unavailable'],
    ['network', { post: new Error('boom') }, 'unreachable'], ['500', { post: { status: 500 } }, 'failed'],
    ['a 201 that says nothing', { post: { status: 201, body: {} } }, 'failed'],
    ['a key that is not one', { created: { publicKey: 'AAAA' } }, 'failed'],
    ['put already_sent', { put: { status: 409, body: { error: 'already_sent' } } }, 'already_sent'],
    ['put unknown', { put: { status: 404, body: { error: 'unknown_intent' } } }, 'unknown_intent'],
    ['put expired', { put: { status: 410 } }, 'expired'], ['put 400', { put: { status: 400, body: { error: 'invalid_body' } } }, 'invalid_body'],
    ['put 429', { put: { status: 429 } }, 'rate'], ['put 401', { put: { status: 401 } }, 'access_lost'], ['put network', { put: new Error('boom') }, 'unreachable'],
  ]
  for (const [name, over, code] of outcomes) {
    test(`${name} → ${code}, once, and the value is gone`, async () => {
      const { result, calls, held } = await run(over)
      expect(result).toEqual({ ok: false, code } as never)
      expect(calls.filter(c => c.method === 'POST').length).toBe(1)
      expect(calls.filter(c => c.method === 'PUT').length).toBeLessThanOrEqual(1)
      expect(held.every(b => b === 0)).toBe(true)
    })
  }

  test('an empty or oversized value never reaches the Cloud', async () => {
    for (const [value, code] of [['', 'empty_value'], ['x'.repeat(VAULT_COPY.maxValueBytes + 1), 'too_large']] as const) {
      const { result, calls, held } = await run({}, value)
      expect(result).toEqual({ ok: false, code })
      expect(calls).toEqual([])
      expect(held.every(b => b === 0)).toBe(true)
    }
    expect((await run({}, 'x'.repeat(VAULT_COPY.maxValueBytes))).result.ok).toBe(true)
  })

  test('the state: each of the contract’s, the ref only when there is one', async () => {
    for (const s of vector.states) {
      const { m } = machine({ get: { status: 200, body: s } })
      expect(await copyState(vector.request.intentId, m, now)).toEqual({ ok: true, ...s } as never)
    }
    const gone = machine({ get: { status: 404 } })
    expect(await copyState(vector.request.intentId, gone.m, now)).toEqual({ ok: false, code: 'unknown_intent' })
    const bad = machine()
    expect(await copyState('../../v1/machine', bad.m, now)).toEqual({ ok: false, code: 'unknown_intent' })
    expect(bad.calls).toEqual([])
  })

  // P3-3: a deadline is a date within the request's ten minutes, or the copy stops.
  const at = (ms: number) => new Date(NOW + ms).toISOString()
  for (const [what, exp] of [['not a date', 'soon'], ['past', at(-1)], ['now', at(0)], ['too far ahead', at(VAULT_COPY.ttlS * 1000 + 61_000)], ['years ahead', '2999-01-01T00:00:00.000Z']] as const) {
    test(`a 201 whose deadline is ${what} sends nothing`, async () => {
      const { result, calls, held } = await run({ exp })
      expect(result).toEqual({ ok: false, code: 'bad_deadline' })
      expect(calls.map(c => c.method)).toEqual(['POST'])
      expect(held.every(b => b === 0)).toBe(true)
    })
  }

  test('a state with an impossible deadline stops; an ended one may be read after it', async () => {
    const state = (state: string, exp: string) => copyState(vector.request.intentId, machine({ get: { status: 200, body: { state, exp } } }).m, now)
    for (const exp of ['soon', '2999-01-01T00:00:00.000Z', at(-120_000)]) expect(await state('waiting_person', exp)).toEqual({ ok: false, code: 'bad_deadline' })
    expect((await state('expired', at(-120_000))).ok).toBe(true)
    expect(await state('copied', '2999-01-01T00:00:00.000Z')).toEqual({ ok: false, code: 'bad_deadline' })
  })
})

// ── the local route ─────────────────────────────────────────────────────────────────────────

const STORE = new Map<string, Uint8Array>()
let gestures = 0, deny = false
function fake(id: ProtectorId): Protector {
  return {
    id, label: () => `${id} (fake)`,
    async probe() { return { ok: true as const } },
    async wrap(dek: Uint8Array, kid: string) { STORE.set(`${id}:${kid}`, new Uint8Array(dek)); return { ok: true as const, record: { type: id, createdAt: '2026-10-03T00:00:00.000Z' } } },
    async unwrap(_r: unknown, kid: string): Promise<UnwrapResult> {
      if (id === 'hello') { if (deny) return { ok: false, kind: 'denied', reason: 'presence-cancelled' }; gestures++ }
      const d = STORE.get(`${id}:${kid}`)
      return d ? { ok: true, dek: new Uint8Array(d) } : { ok: false, kind: 'missing', reason: 'presence-lost: credential-deleted' }
    },
    async remove(_r: unknown, kid: string) { STORE.delete(`${id}:${kid}`) },
    ...(id === 'hello' ? { async proveHuman() { if (deny) return { ok: false as const, reason: 'presence-cancelled' }; gestures++; return { ok: true as const } } } : {}),
  }
}

const PERSON = { kind: 'person' } as CallerVerdict
let dir = '', T = 1_800_000_000_000
type J = Record<string, any>
async function http(method: 'GET' | 'POST', path: string, body?: unknown, o: { caller?: CallerVerdict | null; peer?: string; host?: string } = {}): Promise<{ status: number; json: J; text: string }> {
  const host = o.host ?? 'localhost:47292'
  const headers: Record<string, string> = { host, 'sec-fetch-site': 'same-origin', ...(method === 'POST' ? { 'content-type': 'application/json', origin: `http://${host}` } : {}) }
  const req = new Request(`http://${host}${path}`, { method, headers, ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}) })
  const caller = o.caller === undefined ? PERSON : o.caller
  const res = await handleVaultHttp(req, new URL(req.url), { cors: {}, session: 'local', peer: o.peer ?? '127.0.0.1', ...(caller ? { caller: () => caller } : {}) })
  if (!res) return { status: 404, json: {}, text: '' }
  const text = await res.text()
  return { status: res.status, json: text.startsWith('{') ? JSON.parse(text) : {}, text }
}
const ROUTE = '/api/vault/personal/cloud-copy'
const SECRET = 'sk-ant-MARKER-never-in-the-clear'

async function create(item: J): Promise<string> {
  const r = await http('POST', '/api/vault/personal', { item })
  T += 30_000
  return r.json.meta.id
}
const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? files(join(d, e.name)) : [join(d, e.name)]))
const snapshot = () => files(join(dir, 'vault', 'personal')).sort().map(f => [f, readFileSync(f).toString('base64')])

let cloud: ReturnType<typeof machine>
/** The route reads the real clock, so the fake Cloud's deadline does too. */
const pair = (over: Parameters<typeof machine>[0] = {}) => {
  cloud = machine({ exp: new Date(Date.now() + 590_000).toISOString(), ...over })
  __setVaultCloudForTests({ names: async () => ({ ok: true, state: 'cloud', keys: [] }), machine: async () => cloud.m })
}

describe('POST /api/vault/personal/cloud-copy', () => {
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'agentistics-copy-'))
    STORE.clear(); deny = false; T = 1_800_000_000_000
    const dpapi = fake('dpapi')
    __resetVaultForTests({ dir: join(dir, 'vault'), lang: 'en', protectors: [dpapi, fake('hello')], autoInit: { candidates: [dpapi] } })
    __setVaultClockForTests(() => T); __resetGateForTests(() => T); __resetPersonalForTests(() => T); __resetGrantsForTests()
    await sealToFile(join(dir, 'gh.sealed'), 'github-backup', 'github-backup', new TextEncoder().encode('TEST-NOT-A-SECRET'))
    expect((await http('POST', '/api/vault/local-proof')).status).toBe(200)
    // A way to confirm "it is you" chosen, as every reveal needs one.
    expect((await http('POST', '/api/vault/presence/enroll', { protector: 'hello' })).status).toBe(200)
    const words = await http('POST', '/api/vault/recovery/begin', {})
    const typed = (words.json.positions as number[]).map(n => (words.json.words as string[])[n - 1]!)
    expect((await http('POST', '/api/vault/recovery/confirm', { typed })).status).toBe(200)
    T += 30_000
    gestures = 0
    setCloudLaunchedForTests(true)
    __resetCopyRefusalsForTests()
    pair()
  })
  afterEach(() => { setCloudLaunchedForTests(null); __setVaultCloudForTests(null); __setSessionLiveForTests(null) })
  afterAll(async () => { __resetVaultForTests({ dir: join(await mkdtemp(join(tmpdir(), 'agentistics-copy-done-')), 'vault') }) })

  const key = { kind: 'api-key', name: 'Anthropic pessoal', notes: 'NOTE-MARKER', fields: { value: SECRET }, useOnly: true }

  test('the person copies a use-only key as a model key: a fresh gesture, the original untouched, no note, no value back', async () => {
    const id = await create({ ...key, confirmEach: false })
    const before = snapshot()
    const asked = gestures
    const r = await http('POST', ROUTE, { id, provider: 'anthropic' })
    expect(r.json).toMatchObject({ ok: true, link: expect.stringContaining('/app/copiar#i=') })
    // "Always confirm" off does not spare the gesture: the value is leaving.
    expect(gestures).toBe(asked + 1)
    expect(cloud.calls[0]!.body).toEqual({ intentId: r.json.intentId, name: 'Anthropic pessoal', kind: 'model-api', provider: 'anthropic' })
    expect(JSON.stringify(cloud.calls)).not.toContain('NOTE-MARKER')
    expect(JSON.stringify(cloud.calls)).not.toContain(SECRET)
    expect(r.text).not.toContain(SECRET)
    expect(open(copyAad({ ...vector.binding, intentId: r.json.intentId }), cloud.calls[1]!.body)).toBe(SECRET)
    expect(snapshot()).toEqual(before)
    expect((await listItems()).map(m => [m.id, m.version, m.deletedAt])).toEqual([[id, 1, null]])
  })

  test('a login sends its password and not its user name', async () => {
    const id = await create({ kind: 'login', name: 'Banco', fields: { login: 'USER-MARKER', password: 'pw-1234' } })
    const r = await http('POST', ROUTE, { id })
    expect(r.json.ok).toBe(true)
    expect(open(copyAad({ ...vector.binding, intentId: r.json.intentId, name: 'Banco', kind: 'login', provider: undefined }), cloud.calls[1]!.body)).toBe('pw-1234')
  })

  const setReveal = async (reveal: 'none' | 'code') => {
    expect((await http('POST', '/api/vault/auth-policy', { policy: { reveal } })).json.ok).toBe(true)
    T += 30_000
  }
  const audit = () => files(join(dir, 'vault')).filter(f => f.endsWith('audit.jsonl')).map(f => readFileSync(f, 'utf8')).join('')
  const copyEvents = () => audit().split('\n').filter(l => l.includes('vault.personal-cloud-copy')).map(l => JSON.parse(l) as J)

  // P1: the person's choice for "view" never spares the gesture of a copy, on any item.
  for (const reveal of ['none', 'code'] as const) {
    for (const useOnly of [true, false]) {
      test(`reveal:'${reveal}', use only ${useOnly}: the copy still asks a fresh gesture, and a refused one sends nothing`, async () => {
        const id = await create({ ...key, useOnly, confirmEach: false })
        await setReveal(reveal)
        const asked = gestures
        deny = true
        expect((await http('POST', ROUTE, { id })).json.ok).toBe(false)
        expect(cloud.calls).toEqual([])
        deny = false
        expect((await http('POST', ROUTE, { id })).json.ok).toBe(true)
        expect(gestures).toBe(asked + 1)
      })
    }
  }

  test('with no way to confirm chosen, the copy is refused and says how to set one', async () => {
    __resetVaultForTests({ dir: join(await mkdtemp(join(tmpdir(), 'agentistics-copy-bare-')), 'vault'), lang: 'en', protectors: [fake('dpapi')], autoInit: { candidates: [fake('dpapi')] } })
    __resetPersonalForTests(() => T)
    await sealToFile(join(dir, 'bare.sealed'), 'github-backup', 'github-backup', new TextEncoder().encode('TEST-NOT-A-SECRET'))
    expect((await http('POST', '/api/vault/local-proof')).status).toBe(200)
    const words = await http('POST', '/api/vault/recovery/begin', {})
    const typed = (words.json.positions as number[]).map(n => (words.json.words as string[])[n - 1]!)
    expect((await http('POST', '/api/vault/recovery/confirm', { typed })).status).toBe(200)
    const id = await create(key)
    const r = await http('POST', ROUTE, { id })
    expect(r.json).toMatchObject({ ok: false, code: 'reveal-needs-setup' })
    expect(r.json.sentence).toContain('In the Vault, choose how it confirms it is you')
    expect(cloud.calls).toEqual([])
  })

  // P3-1: no proof of another action stands for a copy, and a copy leaves none behind.
  test('a proof made for viewing does not serve the copy, and a copy does not serve a view', async () => {
    const id = await create({ ...key, useOnly: false, confirmEach: true })
    const viewed = await http('POST', '/api/vault/personal/reveal', { id, field: 'value' })
    expect(viewed.json.ok).toBe(true)
    let asked = gestures
    for (const gestureToken of [viewed.json.gestureToken, viewed.json.freshToken, `${id}:value`]) {
      expect((await http('POST', ROUTE, { id, ...(gestureToken ? { gestureToken } : {}) })).json.ok).toBe(true)
      expect(gestures).toBe(++asked)
    }
    const copied = await http('POST', ROUTE, { id })
    expect(copied.json.gestureToken).toBeUndefined()
    expect(copied.json.freshToken).toBeUndefined()
    asked = gestures
    expect((await http('POST', '/api/vault/personal/reveal', { id, field: 'value' })).json.ok).toBe(true)
    expect(gestures).toBe(asked + 1)
  })

  test('a replayed POST asks the gesture again and is another request', async () => {
    const id = await create(key)
    const asked = gestures
    expect((await http('POST', ROUTE, { id })).json.ok).toBe(true)
    expect((await http('POST', ROUTE, { id })).json.ok).toBe(true)
    expect(gestures).toBe(asked + 2)
    expect(new Set(cloud.calls.filter(c => c.method === 'POST').map(c => c.body.intentId)).size).toBe(2)
  })

  test('cross-site and rebinding shapes are refused before the gesture', async () => {
    const id = await create(key)
    const asked = gestures
    const shapes: Record<string, string>[] = [
      { host: 'localhost:47292', 'content-type': 'application/json', origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' },
      { host: 'localhost:47292', 'content-type': 'text/plain', origin: 'http://localhost:47292' },
      { host: 'evil.example:47292', 'content-type': 'application/json', origin: 'http://evil.example:47292', 'sec-fetch-site': 'same-origin' },
      { host: 'localhost:47292', 'content-type': 'application/json', origin: 'http://localhost:47292', 'x-forwarded-for': '1.2.3.4' },
    ]
    for (const headers of shapes) {
      const req = new Request(`http://${headers.host}${ROUTE}`, { method: 'POST', headers, body: JSON.stringify({ id }) })
      const res = await handleVaultHttp(req, new URL(req.url), { cors: {}, session: 'local', peer: '127.0.0.1', caller: () => PERSON })
      expect((await res!.json() as J).ok).toBe(false)
    }
    expect(cloud.calls).toEqual([])
    expect(gestures).toBe(asked)
  })

  test('a Cloud answering another intent or an unusable key gets no value', async () => {
    const id = await create(key)
    pair({ created: { intentId: '3f2504e0-4f89-41d3-9a0c-0305e82c3399' } })
    expect((await http('POST', ROUTE, { id })).json.code).toBe('failed')
    expect(cloud.calls.filter(c => c.method === 'PUT')).toEqual([])
    pair({ created: { publicKey: 'not-a-key' } })
    expect((await http('POST', ROUTE, { id })).json.code).toBe('failed')
    expect(cloud.calls.filter(c => c.method === 'PUT')).toEqual([])
  })

  // P3-4
  test('the audit keeps sent, done, canceled and refused, with ids and codes only', async () => {
    const id = await create(key)
    const done = await http('POST', ROUTE, { id })
    deny = true
    await http('POST', ROUTE, { id })
    deny = false
    await http('POST', ROUTE, { id }, { caller: { kind: 'session' } as CallerVerdict })
    pair({ post: { status: 409, body: { error: 'name_taken' } } })
    await http('POST', ROUTE, { id })
    for (const state of ['canceled', 'refused', 'expired']) {
      pair({ get: { status: 200, body: { state, exp: new Date(Date.now() + 500_000).toISOString() } } })
      await http('GET', `${ROUTE}?id=${done.json.intentId}`)
    }
    const events = copyEvents().map(e => [e.type.replace('vault.personal-cloud-copy', ''), e.name, e.purpose])
    const intent = done.json.intentId
    expect(events).toEqual([
      ['-sent', `${id}:${intent}`, undefined], ['', id, undefined],
      ['-refused', id, expect.any(String)],
      ['-refused', undefined, expect.any(String)],
      ['-refused', id, 'name_taken'],
      ['-canceled', intent, undefined], ['-refused', intent, 'refused'], ['-refused', intent, 'expired'],
    ])
    expect(audit()).not.toContain(SECRET)
    expect(copyEvents().map(e => JSON.stringify(e)).join('')).not.toContain('Anthropic pessoal')
  })

  test('a refused gesture sends nothing', async () => {
    const id = await create(key)
    deny = true
    expect((await http('POST', ROUTE, { id })).json.ok).toBe(false)
    expect(cloud.calls).toEqual([])
  })

  test('a session, an unidentified caller, a missing verdict and a page elsewhere are refused before anything', async () => {
    const id = await create(key)
    const asked = gestures
    const refusals: Parameters<typeof http>[3][] = [
      { caller: { kind: 'session' } as CallerVerdict },
      { caller: { kind: 'unknown', reason: 'no-proc' } as CallerVerdict },
      { caller: null },
      { peer: '100.64.0.7', host: 'box.tail1234.ts.net' },
      { peer: '192.168.1.20', host: '192.168.1.10:47292' },
    ]
    for (const o of refusals) {
      for (const [method, path] of [['POST', ROUTE], ['GET', ROUTE], ['GET', `${ROUTE}?id=${vector.request.intentId}`]] as const) {
        const r = await http(method, path, { id }, o)
        expect(r.json.ok).toBe(false)
      }
    }
    expect(cloud.calls).toEqual([])
    expect(gestures).toBe(asked)
  })

  test('with the Cloud not launched the route does not exist', async () => {
    const id = await create(key)
    setCloudLaunchedForTests(false)
    expect((await http('POST', ROUTE, { id })).status).toBe(404)
    expect((await http('GET', ROUTE)).status).toBe(404)
    expect(cloud.calls).toEqual([])
  })

  test('not paired: says so and asks no gesture', async () => {
    const id = await create(key)
    __setVaultCloudForTests({ names: async () => ({ ok: true, state: 'unpaired', keys: [] }), machine: async () => null })
    const asked = gestures
    expect((await http('GET', ROUTE)).json).toMatchObject({ ok: true, available: false })
    expect((await http('POST', ROUTE, { id })).json.code).toBe('unpaired')
    expect(gestures).toBe(asked)
  })

  test('the Cloud’s refusal arrives with its own sentence', async () => {
    const id = await create(key)
    pair({ post: { status: 409, body: { error: 'own_personal_workspace_required' } } })
    const r = await http('POST', ROUTE, { id })
    expect(r.json.code).toBe('own_personal_workspace_required')
    expect(r.json.sentence).toContain('another person')
  })

  // 1.36 `personalOwn`: only a plain false withdraws the offer.
  for (const [said, self, offered] of [
    ['true', { status: 200, body: { personalOwn: true } }, true],
    ['false', { status: 200, body: { personalOwn: false } }, false],
    ['absent', { status: 200, body: {} }, true],
    ['not answered', new Error('down'), true],
    ['refused', { status: 503, body: {} }, true],
  ] as [string, Answer, boolean][]) {
    test(`personalOwn ${said}: the copy is ${offered ? 'offered' : 'not offered'}`, async () => {
      pair({ self })
      expect((await http('GET', ROUTE)).json).toMatchObject({ ok: true, available: offered })
      expect(cloud.calls.map(c => c.path)).toEqual([PATHS.machine])
    })
  }

  test('a 403 cloud_runner shows its sentence even where personalOwn was true', async () => {
    const id = await create(key)
    pair({ self: { status: 200, body: { personalOwn: true } }, post: { status: 403, body: { error: 'cloud_runner' } } })
    expect((await http('GET', ROUTE)).json.available).toBe(true)
    expect((await http('POST', ROUTE, { id })).json).toMatchObject({ ok: false, code: 'cloud_runner', sentence: 'A Cloud execution cannot copy keys.' })
  })

  const asSession = (pid: number, managedId: string | null) => ({ caller: { kind: 'session', pid, managedId } as CallerVerdict })

  test('a running session in a loop leaves one refusal line a minute, and each running session its own', async () => {
    __setSessionLiveForTests(id => id === 's-1' || id === 's-2')
    for (let i = 0; i < 20; i++) await http('GET', ROUTE, undefined, asSession(100 + i, 's-1'))
    await http('GET', ROUTE, undefined, asSession(7, 's-2'))
    expect(copyEvents().map(e => e.purpose)).toEqual(['session_cannot_write', 'session_cannot_write'])
  })

  test('made-up session ids are one caller: a new id per request adds no line', async () => {
    __setSessionLiveForTests(id => (id === 's-1' ? true : id === 'ended' ? false : undefined))
    for (let i = 0; i < 20; i++) await http('GET', ROUTE, undefined, asSession(i, `forged-${i}`))
    await http('GET', ROUTE, undefined, asSession(1, 'ended'))
    await http('GET', ROUTE, undefined, asSession(2, null))
    expect(copyEvents()).toHaveLength(1)
  })

  test('each intent has its own line, and all callers together stop at the ceiling', () => {
    expect(refusalIsNew('x', 'y', 'a', 0)).toBe(true)
    expect(refusalIsNew('x', 'y', 'a', 59_999)).toBe(false)
    expect(refusalIsNew('x', 'y', 'b', 59_999)).toBe(true)
    expect(refusalIsNew('x', 'z', 'a', 59_999)).toBe(true)
    __resetCopyRefusalsForTests()
    const lines = Array.from({ length: REFUSAL_LINES_PER_MIN * 3 }, (_, i) => refusalIsNew('x', 'y', `i-${i}`, 0)).filter(Boolean)
    expect(lines).toHaveLength(REFUSAL_LINES_PER_MIN)
    expect(refusalIsNew('other', 'someone', '', 59_999)).toBe(false)
    expect(refusalIsNew('x', 'y', 'later', 60_000)).toBe(true)
  })

  test('a provider on a non-key, an unknown id and a trashed secret are refused', async () => {
    const note = await create({ kind: 'note', name: 'N', fields: { value: 'x' } })
    expect((await http('POST', ROUTE, { id: note, provider: 'openai' })).json.code).toBe('invalid_provider')
    expect((await http('POST', ROUTE, { id: note, provider: 'nope' })).json.code).toBe('bad-request')
    expect((await http('POST', ROUTE, { id: 'it_nothing' })).json.ok).toBe(false)
    const gone = await create(key)
    await http('POST', '/api/vault/personal/trash', { id: gone, expectedVersion: 1 })
    expect((await http('POST', ROUTE, { id: gone })).json.ok).toBe(false)
    expect(cloud.calls).toEqual([])
  })

  test('the state is read through the same door', async () => {
    const r = await http('GET', `${ROUTE}?id=${vector.request.intentId}`)
    expect(r.json).toMatchObject({ ok: true, state: 'copied', ref: 'vault://ws.anthropic-pessoal' })
  })
})

describe('only the person’s screen reaches the copy', () => {
  test('nothing but personal-http imports it: no socket op, CLI verb or MCP tool', () => {
    const roots = [join(import.meta.dir, '..'), join(import.meta.dir, '..', '..', '..', 'mcp')]
    const found: string[] = []
    const walk = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (e.name === 'node_modules' || e.name === 'dist') continue
        const p = join(d, e.name)
        if (e.isDirectory()) walk(p)
        else if (/\.tsx?$/.test(e.name) && !/\.test\./.test(e.name) && e.name !== 'embedded-dist.generated.ts'
          && /from '[^']*\/cloud-copy'|import\('[^']*\/cloud-copy'\)|vaultCopy(Value|Intent)?\b|vault\/copy-intents|personal\/cloud-copy/.test(readFileSync(p, 'utf8'))) found.push(e.name)
      }
    }
    roots.forEach(walk)
    // grants.ts only hands out the paired client (a type import); the others are the route and the module.
    expect(found.sort()).toEqual(['cloud-copy.ts', 'grants.ts', 'personal-http.ts'])
  })
})
