/**
 * VAULT.PERSONAL P1 — every gate row server-side, versions, trash, tamper, key rotation, the `.env`
 * import, and THE LINT: a value never leaves except through `reveal`. Fake protectors and a fake clock;
 * nothing is spawned and nothing under ~/.agentistics is touched.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync, renameSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type Protector, type ProtectorId, type UnwrapResult } from '@agentistics/vault'
import { __resetVaultForTests, __setVaultClockForTests, sealToFile, vaultDir } from './service'
import { __resetGateForTests } from './gate'
import { __resetGrantsForTests } from './grants'
import { __resetGrantRequestsForTests } from './grant-requests'
import { __resetPersonalForTests, personalRoot } from './personal'
import { handleVaultHttp } from './http'

const STORE = new Map<string, Uint8Array>()
type Fake = Protector & { gestures: number; deny: boolean }
function fake(id: ProtectorId): Fake {
  const self: Fake = {
    id, gestures: 0, deny: false,
    label: () => `${id} (fake)`,
    async probe() { return { ok: true as const } },
    async wrap(dek: Uint8Array, kid: string) { STORE.set(`${id}:${kid}`, new Uint8Array(dek)); return { ok: true as const, record: { type: id, createdAt: '2026-10-03T00:00:00.000Z' } } },
    async unwrap(_r: unknown, kid: string): Promise<UnwrapResult> {
      if (id === 'hello') { if (self.deny) return { ok: false, kind: 'denied', reason: 'presence-cancelled' }; self.gestures++ }
      const d = STORE.get(`${id}:${kid}`)
      return d ? { ok: true, dek: new Uint8Array(d) } : { ok: false, kind: 'missing', reason: 'presence-lost: credential-deleted' }
    },
    async remove(_r: unknown, kid: string) { STORE.delete(`${id}:${kid}`) },
    ...(id === 'hello' ? { async proveHuman() { return { ok: true as const } } } : {}),
  }
  return self
}

let T = 1_800_000_000_000
const clock = () => T
// COFRE.DESBLOQUEIO (2026-11-07): no authenticator. A code a test still sends is ignored by the gate.
const codeAt = () => '123456'
const next = () => { T += 30_000 }
let dir = ''
let dpapi = fake('dpapi'), hello = fake('hello')
let grant: string | undefined
const BODIES: { path: string; text: string }[] = []

type J = Record<string, any>
async function http(method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ status: number; json: J }> {
  const headers: Record<string, string> = { host: 'localhost:47292', 'sec-fetch-site': 'same-origin', ...(grant ? { 'x-vault-grant': grant } : {}), ...(method === 'POST' ? { 'content-type': 'application/json', origin: 'http://localhost:47292' } : {}) }
  const req = new Request(`http://localhost:47292${path}`, { method, headers, ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}) })
  const res = await handleVaultHttp(req, new URL(req.url), { cors: {}, session: 'local', peer: '127.0.0.1' })
  if (!res) return { status: 404, json: {} }
  const text = await res.text()
  BODIES.push({ path, text })
  const json = text.startsWith('{') ? JSON.parse(text) : {}
  if (typeof json.grant === 'string') grant = json.grant
  return { status: res.status, json }
}

async function fresh(withPresence = true): Promise<void> {
  dir = await mkdtemp(join(tmpdir(), 'agentistics-personal-'))
  STORE.clear(); BODIES.length = 0; grant = undefined
  dpapi = fake('dpapi'); hello = fake('hello')
  T = 1_800_000_000_000
  __resetVaultForTests({ dir: join(dir, 'vault'), lang: 'en', protectors: withPresence ? [dpapi, hello] : [dpapi], autoInit: { candidates: [dpapi] } })
  __setVaultClockForTests(clock); __resetGateForTests(clock); __resetPersonalForTests(clock)
  await sealToFile(join(dir, 'gh.sealed'), 'github-backup', 'github-backup', new TextEncoder().encode('TEST-NOT-A-SECRET'))
  // The first-enrolment proof: one gesture on this loopback page, or the terminal's setup code.
  if (withPresence) expect((await http('POST', '/api/vault/local-proof')).status).toBe(200)
  else expect((await http('POST', '/api/vault/setup-code', { setupCode: (await import('./gate')).mintSetupCode().code })).status).toBe(200)
  // The authenticator is gone: its routes refuse, on every vault.
  expect((await http('POST', '/api/vault/authenticator/begin', {})).json.code).toBe('authenticator-retired')
  next()
}
async function presenceOn(): Promise<void> {
  expect((await http('POST', '/api/vault/presence/enroll', { protector: 'hello', code: codeAt() })).status).toBe(200)
  next()
  const r = await http('POST', '/api/vault/recovery/begin', {})
  const typed = (r.json.positions as number[]).map(p => (r.json.words as string[])[p - 1]!)
  expect((await http('POST', '/api/vault/recovery/confirm', { typed })).status).toBe(200)
  next()
}
const login = { kind: 'login', name: 'Banco Exemplo', tags: ['pessoal'], notes: 'conta corrente', url: 'https://banco.example', fields: { login: 'eu@example.com', password: 'MARKER-hunter2-Δ' } }

afterAll(async () => { __resetVaultForTests({ dir: join(await mkdtemp(join(tmpdir(), 'agentistics-personal-done-')), 'vault') }) })
beforeEach(async () => { __resetGrantsForTests(); await fresh() })

describe('gate rows (spec §3)', () => {
  test('list and create ask nothing more of an OPEN vault (owner 2026-10-04); the list carries metadata only', async () => {
    grant = undefined
    expect((await http('GET', '/api/vault/personal')).status).toBe(200)
    const c = await http('POST', '/api/vault/personal', { item: login, code: codeAt() })
    expect(c.status).toBe(200)
    expect(c.json.meta).toMatchObject({ kind: 'login', name: 'Banco Exemplo', fields: ['login', 'password'], version: 1 })
    const l = await http('GET', '/api/vault/personal')
    expect(l.status).toBe(200)
    expect(l.json.items).toHaveLength(1)
    expect(JSON.stringify(l.json)).not.toContain('MARKER')
    expect(JSON.stringify(l.json)).not.toContain('eu@example.com')
  })
  test('reveal asks the gesture EVERY time, never a grant; with presence on the code per policy (daily → none)', async () => {
    await presenceOn()
    const c = await http('POST', '/api/vault/personal', { item: login, code: codeAt() })
    const id = c.json.meta.id
    const g0 = hello.gestures
    const r1 = await http('POST', '/api/vault/personal/reveal', { id, field: 'password' })
    expect(r1.json).toMatchObject({ ok: true, value: 'MARKER-hunter2-Δ' })
    await http('POST', '/api/vault/personal/reveal', { id, field: 'login' })
    expect(hello.gestures).toBe(g0 + 2)
    hello.deny = true
    const no = await http('POST', '/api/vault/personal/reveal', { id, field: 'password' })
    expect(no.json.ok).toBe(false)
    expect(no.json.value).toBeUndefined()
  })
  test('with no way to confirm chosen yet, reveal is refused — a code never stands for it (COFRE.DESBLOQUEIO)', async () => {
    await fresh(false)
    const id = (await http('POST', '/api/vault/personal', { item: login, code: codeAt() })).json.meta.id
    for (const body of [{ id, field: 'password' }, { id, field: 'password', code: codeAt() }]) {
      const r = await http('POST', '/api/vault/personal/reveal', body)
      expect(r.json.code).toBe('reveal-needs-setup')
      expect(r.json.value).toBeUndefined()
      expect(JSON.stringify(r.json)).not.toMatch(/authenticator|autenticador/i)
    }
  })
  test('edit and trash ask the gesture FRESH (owner rule); a denied gesture changes nothing', async () => {
    await presenceOn()
    const m = (await http('POST', '/api/vault/personal', { item: login, code: codeAt() })).json.meta
    hello.deny = true
    expect((await http('POST', '/api/vault/personal/edit', { id: m.id, expectedVersion: 1, item: { ...login, name: 'X' } })).json.ok).toBe(false)
    expect((await http('POST', '/api/vault/personal/trash', { id: m.id, expectedVersion: 1 })).json.ok).toBe(false)
    hello.deny = false
    const g0 = hello.gestures
    const e = await http('POST', '/api/vault/personal/edit', { id: m.id, expectedVersion: 1, item: { kind: 'login', name: 'Banco Novo' } })
    expect(e.json.meta).toMatchObject({ version: 2, name: 'Banco Novo', fields: ['login', 'password'] }) // fields carried forward
    expect(hello.gestures).toBe(g0 + 1)
  })
  test('trash-batch asks the proof ONCE for N secrets, then trashes each and reports each on its own', async () => {
    await presenceOn()
    const ids: string[] = []
    for (const n of ['A', 'B', 'C']) ids.push((await http('POST', '/api/vault/personal', { item: { ...login, name: n }, code: codeAt() })).json.meta.id)
    const g0 = hello.gestures
    const r = await http('POST', '/api/vault/personal/trash-batch', { items: [
      { id: ids[0], expectedVersion: 1 }, { id: ids[1], expectedVersion: 1 }, { id: ids[2], expectedVersion: 99 }, // C: stale version
    ] })
    expect(r.json.ok).toBe(true)
    expect(hello.gestures).toBe(g0 + 1) // ONE Windows Hello for the whole batch
    const res = r.json.results as { id: string; ok: boolean; meta?: { deletedAt: string | null }; code?: string }[]
    expect(res.map(x => x.ok)).toEqual([true, true, false])
    expect(res[0]!.meta!.deletedAt).not.toBeNull()
    expect(res[2]!.code).toBe('version-conflict')
    const l = (await http('GET', '/api/vault/personal')).json.items as { id: string; deletedAt: string | null }[]
    expect(l.filter(x => x.deletedAt).map(x => x.id).sort()).toEqual([ids[0]!, ids[1]!].sort())
  })
  test('trash-batch: a denied proof trashes nothing; bad bodies are refused', async () => {
    await presenceOn()
    const id = (await http('POST', '/api/vault/personal', { item: login, code: codeAt() })).json.meta.id
    hello.deny = true
    expect((await http('POST', '/api/vault/personal/trash-batch', { items: [{ id, expectedVersion: 1 }] })).json.ok).toBe(false)
    hello.deny = false
    expect((await http('GET', '/api/vault/personal')).json.items[0].deletedAt).toBeNull()
    expect((await http('POST', '/api/vault/personal/trash-batch', { items: [] })).json.code).toBe('bad-request')
    expect((await http('POST', '/api/vault/personal/trash-batch', { items: [{ id, expectedVersion: 1 }, { id, expectedVersion: 1 }] })).json.code).toBe('bad-request')
  })
  test('import: each row is stored as the kind chosen (default env); api-key rows are use-only; password lands in its field', async () => {
    const prev = await http('POST', '/api/vault/personal/import/preview', { text: 'OPENAI_KEY=sk-aaa\nPLAIN=bbb\nPASS=ccc\nSKIPPED=ddd' })
    expect(prev.json.ok).toBe(true)
    const r = await http('POST', '/api/vault/personal/import/commit', { token: prev.json.token, groupId: null, choices: [
      { key: 'OPENAI_KEY', action: 'import', kind: 'api-key' }, { key: 'PLAIN', action: 'import' },
      { key: 'PASS', action: 'import', kind: 'password' }, { key: 'SKIPPED', action: 'skip', kind: 'bogus' },
    ] })
    expect(r.json).toMatchObject({ ok: true, created: 3, skipped: 1 })
    const items = (await http('GET', '/api/vault/personal')).json.items as { name: string; kind: string; useOnly?: boolean; fields: string[] }[]
    const by = (n: string) => items.find(i => i.name === n)!
    expect(by('OPENAI_KEY')).toMatchObject({ kind: 'api-key', useOnly: true, fields: ['value'] })
    expect(by('PLAIN')).toMatchObject({ kind: 'env', fields: ['value'] })
    expect(by('PLAIN').useOnly).toBeUndefined()
    expect(by('PASS')).toMatchObject({ kind: 'password', fields: ['password'] })
  })
  test('a custom type label rides the record (base kind unchanged), survives edits, clears on null, and is validated', async () => {
    const m = (await http('POST', '/api/vault/personal', { item: { ...login, typeId: 'kt_mongo1' }, code: codeAt() })).json.meta
    expect(m).toMatchObject({ kind: 'login', typeId: 'kt_mongo1' })
    expect((await http('POST', '/api/vault/personal', { item: { ...login, typeId: 'bad id' }, code: codeAt() })).json.ok).toBe(false)
    next()
    const kept = await http('POST', '/api/vault/personal/edit', { id: m.id, expectedVersion: 1, item: { kind: 'login', name: 'Renomeado' }, code: codeAt() })
    expect(kept.json.meta).toMatchObject({ name: 'Renomeado', typeId: 'kt_mongo1' }) // absent keeps the label
    const cleared = await http('POST', '/api/vault/personal/edit', { id: m.id, expectedVersion: 2, item: { kind: 'login', name: 'Renomeado', typeId: null }, code: codeAt() })
    expect(cleared.json.meta.typeId).toBeUndefined()
    const prev = await http('POST', '/api/vault/personal/import/preview', { text: 'MONGO_URI=mongodb://x' })
    await http('POST', '/api/vault/personal/import/commit', { token: prev.json.token, groupId: null, choices: [{ key: 'MONGO_URI', action: 'import', kind: 'api-key', typeId: 'kt_mongo1' }] })
    const it = ((await http('GET', '/api/vault/personal')).json.items as { name: string; kind: string; typeId?: string; useOnly?: boolean }[]).find(i => i.name === 'MONGO_URI')!
    expect(it).toMatchObject({ kind: 'api-key', typeId: 'kt_mongo1', useOnly: true })
  })
  test('the batch binding is pinned (the web page computes the same string)', async () => {
    const { batchBinding } = await import('./personal-http')
    expect(batchBinding(['b', 'a'])).toBe(batchBinding(['a', 'b']))
    expect(batchBinding(['a', 'b'])).toBe('batch:2:e6169119046025e6')
  })
  test('restore-version and purge ask the proof FRESH even with a live grant — a code changes nothing', async () => {
    await presenceOn()
    const m = (await http('POST', '/api/vault/personal', { item: login, code: codeAt() })).json.meta
    await http('POST', '/api/vault/personal/edit', { id: m.id, expectedVersion: 1, item: { ...login, fields: { password: 'second' } } })
    hello.deny = true
    expect((await http('POST', '/api/vault/personal/restore-version', { id: m.id, version: 1, expectedVersion: 2, code: codeAt() })).json.ok).toBe(false)
    hello.deny = false
    const g0 = hello.gestures
    const r = await http('POST', '/api/vault/personal/restore-version', { id: m.id, version: 1, expectedVersion: 2 })
    expect(r.json.meta.version).toBe(3)
    expect(hello.gestures).toBe(g0 + 1)
    expect((await http('POST', '/api/vault/personal/reveal', { id: m.id, field: 'password' })).json.value).toBe('MARKER-hunter2-Δ')
    hello.deny = true
    expect((await http('POST', '/api/vault/personal/purge', { id: m.id, code: codeAt() })).json.ok).toBe(false)
    hello.deny = false
    expect((await http('POST', '/api/vault/personal/purge', { id: m.id })).json.ok).toBe(true)
    expect((await http('GET', '/api/vault/personal')).json.items).toHaveLength(0)
  })
  test('the table carries every personal row, so the page draws its icons from the server', async () => {
    const v = await http('GET', '/api/vault')
    for (const k of ['personal-list', 'personal-reveal', 'personal-edit', 'personal-trash', 'personal-purge', 'personal-restore-version']) expect(v.json.gates[k]).toBeDefined()
  })
})

describe('versions, CAS, trash, tamper, rotation', () => {
  test('11 edits keep the newest 10 versions; a stale expectedVersion is a conflict', async () => {
    const m = (await http('POST', '/api/vault/personal', { item: { kind: 'password', name: 'p', fields: { password: 'v1' } }, code: codeAt() })).json.meta
    for (let v = 1; v <= 11; v++) expect((await http('POST', '/api/vault/personal/edit', { id: m.id, expectedVersion: v, item: { kind: 'password', name: 'p', fields: { password: `v${v + 1}` } } })).json.ok).toBe(true)
    const files = readdirSync(join(personalRoot(), 'items', m.id)).filter(f => f.endsWith('.meta.sealed'))
    expect(files).toHaveLength(10)
    const c = await http('POST', '/api/vault/personal/edit', { id: m.id, expectedVersion: 5, item: { kind: 'password', name: 'p' } })
    expect(c.json).toMatchObject({ ok: false, code: 'version-conflict', version: 12 })
    expect((await http('GET', `/api/vault/personal/versions?id=${m.id}`)).json.versions).toHaveLength(10)
  })
  test('trash keeps 30 days, restore brings it back, and after 30 days it is gone from disk', async () => {
    const m = (await http('POST', '/api/vault/personal', { item: login, code: codeAt() })).json.meta
    const t = await http('POST', '/api/vault/personal/trash', { id: m.id, expectedVersion: 1 })
    expect(t.json.meta.deletedAt).not.toBeNull()
    const r = await http('POST', '/api/vault/personal/restore', { id: m.id, expectedVersion: 2 })
    expect(r.json.meta.deletedAt).toBeNull()
    await http('POST', '/api/vault/personal/trash', { id: m.id, expectedVersion: 3 })
    T += 31 * 24 * 60 * 60_000
    grant = undefined
    expect((await http('GET', '/api/vault/personal', undefined)).status).toBe(200)
    const l = await http('GET', `/api/vault/personal`)
    void l
    // a fresh code (the grant expired with the month)
    const { requireVaultStepUp } = await import('./gate')
    expect((await requireVaultStepUp('personal-list', { session: 'http:local', code: codeAt() })).ok).toBe(true)
    const { listItems } = await import('./personal')
    expect(await listItems()).toHaveLength(0)
    expect(readdirSync(join(personalRoot(), 'items'))).not.toContain(m.id)
  })
  test('a file swapped between two items does not open (the sealed name binds id + version)', async () => {
    const a = (await http('POST', '/api/vault/personal', { item: { kind: 'note', name: 'A', fields: { value: 'aaa' } }, code: codeAt() })).json.meta
    const b = (await http('POST', '/api/vault/personal', { item: { kind: 'note', name: 'B', fields: { value: 'bbb' } } })).json.meta
    renameSync(join(personalRoot(), 'items', b.id, 'v000001.value.sealed'), join(personalRoot(), 'items', a.id, 'v000001.value.sealed'))
    const { revealField } = await import('./personal')
    expect((await revealField(a.id, 'value')).ok).toBe(false)
  })
  test('presence enrolment ROTATES the data key and personal records survive it', async () => {
    const m = (await http('POST', '/api/vault/personal', { item: login, code: codeAt() })).json.meta
    const kidBefore = JSON.parse(readFileSync(join(vaultDir(), 'vault.json'), 'utf8')).kid
    await presenceOn()
    const kidAfter = JSON.parse(readFileSync(join(vaultDir(), 'vault.json'), 'utf8')).kid
    expect(kidAfter).not.toBe(kidBefore)
    expect((await http('POST', '/api/vault/personal/reveal', { id: m.id, field: 'password' })).json.value).toBe('MARKER-hunter2-Δ')
  })
})

describe('groups', () => {
  test('create, move in/out, rename; deleting a group moves its items out, never deletes them', async () => {
    const g = (await http('POST', '/api/vault/personal/groups', { name: 'pelvie', code: codeAt() })).json.group
    const m = (await http('POST', '/api/vault/personal', { item: { ...login, groupId: g.id } })).json.meta
    expect(m.groupId).toBe(g.id)
    const out = await http('POST', '/api/vault/personal/move', { id: m.id, expectedVersion: 1, groupId: null })
    expect(out.json.meta.groupId).toBeNull()
    await http('POST', '/api/vault/personal/move', { id: m.id, expectedVersion: 2, groupId: g.id })
    expect((await http('POST', '/api/vault/personal/groups/rename', { id: g.id, expectedVersion: 1, name: 'Pelvie' })).json.group.name).toBe('Pelvie')
    const d = await http('POST', '/api/vault/personal/groups/delete', { id: g.id })
    expect(d.json).toMatchObject({ ok: true, moved: 1 })
    const l = await http('GET', '/api/vault/personal')
    expect(l.json.groups).toHaveLength(0)
    expect(l.json.items[0].groupId).toBeNull()
  })
})

describe('.env import', () => {
  test('preview answers keys and clashes, never a value; commit imports, skips, renames and replaces', async () => {
    await http('POST', '/api/vault/personal', { item: { kind: 'env', name: 'API_KEY', fields: { value: 'old' } }, code: codeAt() })
    const p = await http('POST', '/api/vault/personal/import/preview', { text: 'export API_KEY=MARKER-new\nDB_URL="postgres://u:MARKER-pw@h/db"\nOTHER=1\n# c\n' })
    expect(p.json.keys.map((k: J) => k.key)).toEqual(['API_KEY', 'DB_URL', 'OTHER'])
    expect(p.json.keys[0].clash).not.toBeNull()
    expect(JSON.stringify(p.json)).not.toContain('MARKER')
    const c = await http('POST', '/api/vault/personal/import/commit', {
      token: p.json.token,
      choices: [{ key: 'API_KEY', action: 'replace' }, { key: 'DB_URL', action: 'rename', name: 'PROD_DB_URL' }, { key: 'OTHER', action: 'skip' }],
    })
    expect(c.json).toMatchObject({ ok: true, created: 1, replaced: 1, skipped: 1 })
    const items = (await http('GET', '/api/vault/personal')).json.items as J[]
    expect(items.map(i => i.name).sort()).toEqual(['API_KEY', 'PROD_DB_URL'])
    expect(items.find(i => i.name === 'API_KEY')!.version).toBe(2)
    // the token is single use
    expect((await http('POST', '/api/vault/personal/import/commit', { token: p.json.token, choices: [] })).json.code).toBe('no-import')
  })
  test('a clash left as "import" is never overwritten', async () => {
    await http('POST', '/api/vault/personal', { item: { kind: 'env', name: 'K', fields: { value: 'keep' } }, code: codeAt() })
    const p = await http('POST', '/api/vault/personal/import/preview', { text: 'K=new' })
    const c = await http('POST', '/api/vault/personal/import/commit', { token: p.json.token, choices: [{ key: 'K', action: 'import' }] })
    expect(c.json).toMatchObject({ created: 0, skipped: 1 })
  })
})

/**
 * THE LINT (spec §5): a marker value is sealed, every route is driven, and the marker appears ONLY in
 * the body of `/api/vault/personal/reveal` — never in another body, never in audit.jsonl (which also
 * never carries the secret's NAME), never on stdout/stderr.
 */
describe('no value leaves except through reveal', () => {
  test('marker in bodies, audit and console', async () => {
    const out: string[] = []
    const ow = process.stdout.write.bind(process.stdout), ew = process.stderr.write.bind(process.stderr)
    process.stdout.write = ((s: string | Uint8Array) => { out.push(String(s)); return true }) as typeof process.stdout.write
    process.stderr.write = ((s: string | Uint8Array) => { out.push(String(s)); return true }) as typeof process.stderr.write
    try {
      await presenceOn()
      BODIES.length = 0
      const g = (await http('POST', '/api/vault/personal/groups', { name: 'grp', code: codeAt() })).json.group
      const m = (await http('POST', '/api/vault/personal', { item: { ...login, groupId: g.id } })).json.meta
      await http('GET', '/api/vault/personal')
      await http('GET', `/api/vault/personal/versions?id=${m.id}`)
      await http('POST', '/api/vault/personal/reveal', { id: m.id, field: 'password' })
      await http('POST', '/api/vault/personal/edit', { id: m.id, expectedVersion: 1, item: { kind: 'login', name: 'Banco Exemplo', notes: 'n2' } })
      await http('POST', '/api/vault/personal/move', { id: m.id, expectedVersion: 2, groupId: null })
      await http('POST', '/api/vault/personal/trash', { id: m.id, expectedVersion: 3 })
      await http('POST', '/api/vault/personal/restore', { id: m.id, expectedVersion: 4 })
      next()
      await http('POST', '/api/vault/personal/restore-version', { id: m.id, version: 1, expectedVersion: 5, code: codeAt() })
      const p = await http('POST', '/api/vault/personal/import/preview', { text: 'K=MARKER-hunter2-Δ' })
      await http('POST', '/api/vault/personal/import/commit', { token: p.json.token, choices: [{ key: 'K', action: 'import' }] })
      await http('GET', '/api/vault')
      await http('GET', '/api/vault/credentials')
      next()
      await http('POST', '/api/vault/personal/purge', { id: m.id, code: codeAt() })
    } finally { process.stdout.write = ow; process.stderr.write = ew }
    const leaks = BODIES.filter(b => b.text.includes('MARKER') && b.path !== '/api/vault/personal/reveal').map(b => b.path)
    expect(leaks).toEqual([])
    expect(BODIES.some(b => b.path === '/api/vault/personal/reveal' && b.text.includes('MARKER'))).toBe(true)
    const audit = readFileSync(join(vaultDir(), 'audit.jsonl'), 'utf8')
    expect(audit).not.toContain('MARKER')
    expect(audit).not.toContain('Banco Exemplo')
    expect(audit).toContain('vault.personal-reveal')
    expect(out.join('')).not.toContain('MARKER')
    // and nothing on disk holds it in the clear
    const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)])
    for (const f of walk(dir)) expect(readFileSync(f).includes(Buffer.from('MARKER')), f).toBe(false)
  })
})

describe('"Sempre confirmar" — the per-secret flag (owner, 2026-10-04)', () => {
  const edit = (m: J, item: J) => http('POST', '/api/vault/personal/edit', { id: m.id, expectedVersion: m.version, item })

  test('default ON: a new secret asks Hello on every reveal, never the code', async () => {
    await presenceOn()
    const m = (await http('POST', '/api/vault/personal', { item: login, code: codeAt() })).json.meta
    expect(m.confirmEach).toBe(true)
    const g0 = hello.gestures
    expect((await http('POST', '/api/vault/personal/reveal', { id: m.id, field: 'password' })).json.ok).toBe(true)
    expect((await http('POST', '/api/vault/personal/reveal', { id: m.id, field: 'password' })).json.ok).toBe(true)
    expect(hello.gestures - g0).toBe(2)
    hello.deny = true
    expect((await http('POST', '/api/vault/personal/reveal', { id: m.id, field: 'password' })).json.ok).toBe(false)
    hello.deny = false
  })

  test('turning it OFF is an edit and asks Hello; then reveal and send go without a prompt', async () => {
    await presenceOn()
    const m = (await http('POST', '/api/vault/personal', { item: login, code: codeAt() })).json.meta
    hello.deny = true
    expect((await edit(m, { ...login, confirmEach: false })).json.ok).toBe(false)
    hello.deny = false
    const e = await edit(m, { ...login, confirmEach: false })
    expect(e.json.ok).toBe(true)
    expect(e.json.meta.confirmEach).toBe(false)
    const g0 = hello.gestures
    expect((await http('POST', '/api/vault/personal/reveal', { id: m.id, field: 'password' })).json.ok).toBe(true)
    expect((await http('POST', '/api/vault/personal/grants', { sessionId: 'abc123', itemIds: [m.id] })).json.ok).toBe(true)
    expect(hello.gestures - g0).toBe(0)
  })

  test('a secret that keeps it ON among the chosen ones makes the whole send ask Hello', async () => {
    await presenceOn()
    const a = (await http('POST', '/api/vault/personal', { item: login, code: codeAt() })).json.meta
    next()
    const b = (await http('POST', '/api/vault/personal', { item: { ...login, name: 'Outro' }, code: codeAt() })).json.meta
    const off = await edit(a, { ...login, confirmEach: false })
    expect(off.json.ok).toBe(true)
    const g0 = hello.gestures
    expect((await http('POST', '/api/vault/personal/grants', { sessionId: 'abc123', itemIds: [a.id, b.id] })).json.ok).toBe(true)
    expect(hello.gestures - g0).toBe(1)
  })
})

describe('§8 grants over HTTP', () => {
  test('granting asks the gesture fresh; the answer carries references and a briefing, never a value', async () => {
    await presenceOn()
    const m = (await http('POST', '/api/vault/personal', { item: login, code: codeAt() })).json.meta
    hello.deny = true
    expect((await http('POST', '/api/vault/personal/grants', { sessionId: 'abc123', itemIds: [m.id] })).json.ok).toBe(false)
    hello.deny = false
    const g0 = hello.gestures
    const r = await http('POST', '/api/vault/personal/grants', { sessionId: 'abc123', itemIds: [m.id] })
    expect(r.json.ok).toBe(true)
    expect(hello.gestures).toBe(g0 + 1)
    expect(r.json.refs.map((x: J) => x.ref)).toEqual(['vault://banco-exemplo/login', 'vault://banco-exemplo/password'])
    expect(JSON.stringify(r.json)).not.toContain('MARKER')
    expect(JSON.stringify(r.json)).not.toContain('eu@example.com')
    const l = await http('GET', '/api/vault/personal/grants')
    expect(l.json.grants[0].sessionId).toBe('abc123')
    expect((await http('POST', '/api/vault/personal/grants/revoke', { sessionId: 'abc123' })).json.revoked).toBe(true)
  })
})

describe('JSON import — the same flow as .env, over a flat object', () => {
  test('a flat {"key":"value"} object previews keys only (clash marked), commits like a .env, replace is an edit', async () => {
    await http('POST', '/api/vault/personal', { item: { kind: 'env', name: 'API_KEY', fields: { value: 'old' } }, code: codeAt() })
    const p = await http('POST', '/api/vault/personal/import/preview', { text: '{"API_KEY":"MARKER-new","DB_URL":"postgres://u:MARKER-pw@h/db","OTHER":"1"}' })
    expect(p.json.ok).toBe(true)
    expect(p.json.keys.map((k: J) => k.key)).toEqual(['API_KEY', 'DB_URL', 'OTHER'])
    expect(p.json.keys[0].clash).not.toBeNull()
    expect(JSON.stringify(p.json)).not.toContain('MARKER')
    const c = await http('POST', '/api/vault/personal/import/commit', {
      token: p.json.token,
      choices: [{ key: 'API_KEY', action: 'replace' }, { key: 'DB_URL', action: 'import' }, { key: 'OTHER', action: 'skip' }],
    })
    expect(c.json).toMatchObject({ ok: true, created: 1, replaced: 1, skipped: 1 })
    const items = (await http('GET', '/api/vault/personal')).json.items as J[]
    expect(items.map(i => i.name).sort()).toEqual(['API_KEY', 'DB_URL'])
    expect(items.find(i => i.name === 'API_KEY')!.version).toBe(2)
  })
  test('a JSON with nested objects or lists is refused in plain words, and nothing is held for commit', async () => {
    const p = await http('POST', '/api/vault/personal/import/preview', { text: '{"A":"1","db":{"url":"x"}}' })
    expect(p.json.ok).toBe(false)
    expect(p.json.code).toBe('import-format')
    expect(p.json.sentence).toMatch(/flat|simples|one level|um nível/i)
    expect(p.json.token).toBeUndefined()
  })
  test('JSON that cannot be read says so, and a .env still works', async () => {
    const bad = await http('POST', '/api/vault/personal/import/preview', { text: '{"A": "1",}' })
    expect(bad.json).toMatchObject({ ok: false, code: 'import-format' })
    const env = await http('POST', '/api/vault/personal/import/preview', { text: 'X=1' })
    expect(env.json.ok).toBe(true)
  })
})

describe('opening /vault while the vault is already unlocked asks nothing', () => {
  test('the page\'s own requests (state, list, phone facts) cost no code and raise no Hello — even with presence on', async () => {
    await presenceOn()
    grant = undefined
    const g0 = hello.gestures
    const state = await http('GET', '/api/vault')
    expect(state.json.state).toBe('open')
    const list = await http('GET', '/api/vault/personal')
    expect(list.status).toBe(200)
    expect(list.json.ok).toBe(true)
    expect(list.json.code).toBeUndefined()
    expect((await http('GET', '/api/vault/personal/mobile')).status).toBe(200)
    expect(hello.gestures).toBe(g0)
  })
})

describe('"Só uso" — write-only secrets (VAULT.UX-R2 item 11, owner-approved 2026-10-05)', () => {
  const key = { kind: 'api-key', name: 'OpenAI', fields: { value: 'MARKER-sk-use-only' } }
  const edit = (m: J, item: J) => http('POST', '/api/vault/personal/edit', { id: m.id, expectedVersion: m.version, item })

  test('reveal is refused for every version, before any gesture, and audited as a refused attempt', async () => {
    await presenceOn()
    const m = (await http('POST', '/api/vault/personal', { item: { ...key, useOnly: true }, code: codeAt() })).json.meta
    expect(m.useOnly).toBe(true)
    const g0 = hello.gestures
    const r = await http('POST', '/api/vault/personal/reveal', { id: m.id, field: 'value' })
    expect(r.status).toBe(403)
    expect(r.json.code).toBe('use-only')
    expect(String(r.json.sentence)).toContain('use only')
    expect((await http('POST', '/api/vault/personal/reveal', { id: m.id, field: 'value', version: 1 })).json.code).toBe('use-only')
    expect(hello.gestures).toBe(g0) // refused before asking anybody to confirm anything
    expect(BODIES.some(b => b.text.includes('MARKER-sk-use-only'))).toBe(false)
    expect(readFileSync(join(vaultDir(), 'audit.jsonl'), 'utf8')).toContain('vault.personal-reveal-refused')
  })

  test('irreversible: an edit sending useOnly:false keeps it sealed; "replace value" works without reading the old one', async () => {
    await presenceOn()
    const m = (await http('POST', '/api/vault/personal', { item: { ...key, useOnly: true }, code: codeAt() })).json.meta
    const e = await edit(m, { ...key, fields: { value: 'MARKER-sk-replaced' }, useOnly: false })
    expect(e.json.ok).toBe(true)
    expect(e.json.meta.useOnly).toBe(true)
    expect(e.json.meta.version).toBe(2)
    expect((await http('POST', '/api/vault/personal/reveal', { id: m.id, field: 'value' })).json.code).toBe('use-only')
  })

  test('sealing an existing secret also seals its history: restoring the pre-seal version stays sealed', async () => {
    await presenceOn()
    const m = (await http('POST', '/api/vault/personal', { item: key, code: codeAt() })).json.meta
    expect(m.useOnly).toBeUndefined()
    expect((await http('POST', '/api/vault/personal/reveal', { id: m.id, field: 'value' })).json.value).toBe('MARKER-sk-use-only')
    const sealed = (await edit(m, { ...key, fields: {}, useOnly: true })).json.meta
    expect(sealed.useOnly).toBe(true)
    const back = await http('POST', '/api/vault/personal/restore-version', { id: m.id, version: 1, expectedVersion: sealed.version, code: codeAt() })
    expect(back.json.ok).toBe(true)
    expect(back.json.meta.useOnly).toBe(true)
    expect((await http('POST', '/api/vault/personal/reveal', { id: m.id, field: 'value' })).json.code).toBe('use-only')
  })

  test('a session granted the secret still USES the value (env + vault ref) — the seal is on seeing, not on using', async () => {
    await presenceOn()
    const m = (await http('POST', '/api/vault/personal', { item: { ...key, useOnly: true }, code: codeAt() })).json.meta
    expect((await http('POST', '/api/vault/personal/grants', { sessionId: 'abc123', itemIds: [m.id] })).json.ok).toBe(true)
    const { grantOf, useRef } = await import('./grants')
    expect(await Promise.all((grantOf('abc123')?.refs ?? []).map(async r => { const v = await useRef('abc123', r.ref); return v.ok ? v.value : '' }))).toContain('MARKER-sk-use-only')
    expect(await useRef('abc123', 'vault://openai')).toEqual({ ok: true, value: 'MARKER-sk-use-only' })
  })

  test('absent reads as OFF: an ordinary secret reveals exactly as before; a non-boolean flag is refused', async () => {
    await presenceOn()
    const m = (await http('POST', '/api/vault/personal', { item: key, code: codeAt() })).json.meta
    expect((await http('POST', '/api/vault/personal/reveal', { id: m.id, field: 'value' })).json.ok).toBe(true)
    expect((await http('POST', '/api/vault/personal', { item: { ...key, useOnly: 'yes' }, code: codeAt() })).json.ok).toBe(false)
  })
})

describe('CLOUD.COFRE M.1 — reserved prefixes and remote keys over REST', () => {
  const key = { kind: 'api-key', name: 'Plain', fields: { value: 'sk-MARKER-rest-1' } }
  afterEach(async () => { (await import('./grants')).__setVaultCloudForTests(null) })

  test('create and rename into `org.`/`ws.`/`me.` are refused with the sentence — create before any gesture', async () => {
    await presenceOn()
    const g0 = hello.gestures
    for (const name of ['org.stripe', 'WS.db', 'me.x']) {
      const r = await http('POST', '/api/vault/personal', { item: { ...key, name }, code: codeAt() })
      expect(r.json).toMatchObject({ ok: false, code: 'reserved-name', field: 'name' })
      expect(r.json.sentence).toContain('"org."')
    }
    expect(hello.gestures - g0).toBe(0)
    const m = (await http('POST', '/api/vault/personal', { item: key, code: codeAt() })).json.meta
    next()
    const e = await http('POST', '/api/vault/personal/edit', { id: m.id, expectedVersion: 1, item: { ...key, name: 'ws.plain' }, code: codeAt() })
    expect(e.json).toMatchObject({ ok: false, code: 'reserved-name' })
  })

  test('the import says which names it refused', async () => {
    const prev = await http('POST', '/api/vault/personal/import/preview', { text: 'org.A=1\nB=2' })
    expect(prev.json.keys).toEqual([{ key: 'org.A', clash: null, empty: false, reserved: true }, { key: 'B', clash: null, empty: false }])
    const r = await http('POST', '/api/vault/personal/import/commit', { token: prev.json.token, groupId: null, choices: [{ key: 'org.A', action: 'import' }, { key: 'B', action: 'import' }] })
    expect(r.json).toMatchObject({ ok: true, created: 1, skipped: 1, reserved: ['org.A'] })
    expect(r.json.sentence).toContain('reserved')
  })

  test('remote names: none without a Cloud, the workspace keys with one, nothing (not an error) on a 401', async () => {
    const rn = await import('./grants')
    rn.__setVaultCloudForTests({ async names() { return { ok: true, state: 'unpaired', keys: [] } } })
    expect((await http('GET', '/api/vault/personal/remote-names')).json).toMatchObject({ ok: true, state: 'unpaired', keys: [] })
    rn.__setVaultCloudForTests({ async names() { return rn.namesFromResponse(401, null) } })
    expect((await http('GET', '/api/vault/personal/remote-names')).json).toMatchObject({ ok: true, state: 'no-access', keys: [] })
    rn.__setVaultCloudForTests({ async names() { return { ok: false, code: 'names-unavailable' } } })
    expect((await http('GET', '/api/vault/personal/remote-names')).json).toMatchObject({ ok: true, state: 'unavailable', keys: [] })
    rn.__setVaultCloudForTests({ async names() { return rn.namesFromResponse(200, { keys: [{ id: 'vk_o', place: 'org', name: 'Stripe', ref: 'vault://org.stripe', envKey: 'VAULT_ORG__STRIPE', kind: 'api-key' }] }) } })
    expect((await http('GET', '/api/vault/personal/remote-names')).json).toMatchObject({ ok: true, state: 'cloud', keys: [{ id: 'vk_o', place: 'org', name: 'Stripe', ref: 'vault://org.stripe', kind: 'api-key' }] })
  })

  test('remote keys need the Cloud\'s grantId (its account step-up is the gesture); without it nothing is granted', async () => {
    await presenceOn()
    const rn = await import('./grants')
    rn.__setVaultCloudForTests({ async names() { return { ok: true, state: 'cloud', keys: [{ id: 'vk_a', place: 'org', name: 'A', ref: 'vault://org.a', kind: 'env' }] } } })
    const m = (await http('POST', '/api/vault/personal', { item: key, code: codeAt() })).json.meta
    next()
    expect((await http('POST', '/api/vault/personal/edit', { id: m.id, expectedVersion: 1, item: { ...key, confirmEach: false } })).json.ok).toBe(true)
    for (const body of [{ sessionId: 'abc123', itemIds: [m.id], remoteKeyIds: ['vk_a'] }, { sessionId: 'abc123', remoteKeyIds: ['vk_a'] }]) {
      for (const remoteGrantId of [undefined, 'vgr_nope', `DELETE /v1/vault/grants/vgr_${'1'.repeat(32)}`]) {
        expect((await http('POST', '/api/vault/personal/grants', { ...body, remoteGrantId })).json).toMatchObject({ ok: false, code: 'remote-grant-required' })
        expect(rn.grantOf('abc123')).toBeNull()
      }
      const g0 = hello.gestures
      expect((await http('POST', '/api/vault/personal/grants', { ...body, remoteGrantId: `vgr_${'1'.repeat(32)}` })).json.ok).toBe(true)
      // The remote half asks no local gesture: the Cloud grant already took the account's step-up.
      expect(hello.gestures - g0).toBe(0)
      expect(rn.grantOf('abc123')?.remote[0]?.grantId).toBe(`vgr_${'1'.repeat(32)}`)
      rn.revokeGrant('abc123')
    }
  })

  test('a grant with remote keys answers their references and variables; a clash is refused naming both', async () => {
    await presenceOn()
    const rn = await import('./grants')
    rn.__setVaultCloudForTests({ async names() { return { ok: true, state: 'cloud', keys: [
      { id: 'vk_a', place: 'org', name: 'A dot', ref: 'vault://org.a.b', kind: 'env' },
      { id: 'vk_b', place: 'org', name: 'A under', ref: 'vault://org.a_b', kind: 'env' },
    ] } } })
    const m = (await http('POST', '/api/vault/personal', { item: key, code: codeAt() })).json.meta
    next()
    const ok = await http('POST', '/api/vault/personal/grants', { sessionId: 'abc123', itemIds: [m.id], remoteKeyIds: ['vk_a'], remoteGrantId: `vgr_${'2'.repeat(32)}` })
    expect(ok.json).toMatchObject({ ok: true, refs: [{ ref: 'vault://plain', env: 'VAULT_PLAIN' }], remote: [{ ref: 'vault://org.a.b', env: 'VAULT_ORG__A_B', place: 'org', keyId: 'vk_a' }] })
    expect(JSON.stringify(ok.json)).not.toContain('MARKER')
    next()
    const clash = await http('POST', '/api/vault/personal/grants', { sessionId: 'abc123', remoteKeyIds: ['vk_a', 'vk_b'], remoteGrantId: `vgr_${'3'.repeat(32)}` })
    expect(clash.json).toMatchObject({ ok: false, code: 'grant-env-clash', env: 'VAULT_ORG__A_B', names: ['A dot', 'A under'] })
    const listed = await http('GET', '/api/vault/personal/grants')
    expect(listed.json.grants[0].remote).toEqual([{ ref: 'vault://org.a.b', env: 'VAULT_ORG__A_B', name: 'A dot', place: 'org', keyId: 'vk_a', grantId: `vgr_${'2'.repeat(32)}` }])
  })
})

describe('COFRE.M3 — places, remote-only grants while locked, and B7', () => {
  const key = { kind: 'api-key', name: 'Plain', fields: { value: 'sk-MARKER-m3-1' } }
  const G1 = 'vgr_' + '4'.repeat(32)
  const ended: string[] = []
  const cloudWith = (keys: { id: string; place: 'org' | 'ws'; name: string; ref: string; kind: string }[]) => ({
    async names() { return { ok: true as const, state: 'cloud' as const, keys, cloudUrl: 'https://cloud.test' } },
    async end(id: string) { ended.push(id); return 'ended' as const },
  })
  beforeEach(() => { ended.length = 0 })
  afterEach(async () => { (await import('./grants')).__setVaultCloudForTests(null) })

  test('a Cloud grant id never substitutes for the personal gesture in an unlocked mixed grant', async () => {
    await presenceOn()
    const rn = await import('./grants')
    rn.__setVaultCloudForTests(cloudWith([{ id: 'vk_o', place: 'org', name: 'Organization', ref: 'vault://org.example', kind: 'api-key' }]))
    const m = (await http('POST', '/api/vault/personal', { item: key })).json.meta
    next()
    hello.deny = true
    expect((await http('POST', '/api/vault/personal/grants', {
      sessionId: 'mixed-gesture', itemIds: [m.id], remoteKeyIds: ['vk_o'], remoteGrantId: G1,
    })).json.ok).toBe(false)
    expect(rn.grantOf('mixed-gesture')).toBeNull()
    hello.deny = false
    next()
    expect((await http('POST', '/api/vault/personal/grants', {
      sessionId: 'mixed-gesture', itemIds: [m.id], remoteKeyIds: ['vk_o'], remoteGrantId: G1,
    })).json.ok).toBe(true)
    expect(rn.grantOf('mixed-gesture')).toMatchObject({ refs: [{ itemId: m.id }], remote: [{ keyId: 'vk_o', grantId: G1 }] })
  })

  // r3 (decision 13/12): ON THIS COMPUTER the Cloud pairing credential is SEALED by the personal vault, so org/ws keys
  // need it unlocked. These tests use the REAL sealed credential (cloudSealedStore + the real machine client) — no
  // `__setVaultCloudForTests` fake — and a counting fake Cloud at the network edge only.
  async function realCloud() {
    const rn = await import('./grants')
    const { cloudSealedStore } = await import('./ops')
    const { saveCredential } = await import('../cloud/identity')
    const store = cloudSealedStore(join(dir, 'cloud'))
    await saveCredential(store, { cloudUrl: 'https://cloud.test', machineId: 'mach-1', workspaceId: 'ws-1', refreshToken: 'rt-TEST-NOT-A-SECRET' })
    const calls: string[] = []
    const fetch = async (req: Request): Promise<Response> => {
      const p = new URL(req.url).pathname
      calls.push(`${req.method} ${p}`)
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } })
      if (p === '/oauth/token') return json({ access_token: 'at_test', token_type: 'DPoP', expires_in: 900, machine_id: 'mach-1', workspace_id: 'ws-1', flows: { metrics: false, sessionTitles: false, sessionSync: false, remoteAccess: false, backup: false } })
      if (p === '/v1/vault/names') return json({ keys: [{ id: 'vk_o', place: 'org', name: 'Stripe', ref: 'vault://org.stripe', envKey: 'VAULT_ORG__STRIPE', kind: 'api-key' }] })
      return new Response('{}', { status: 404 })
    }
    rn.__setVaultCloudForTests(rn.machineVaultCloud({ store, fetch }))
    return { rn, calls }
  }

  test('the places route with the REAL sealed credential: unlocked lists; locked says so, asks the Cloud nothing and grants nothing', async () => {
    await presenceOn()
    const { rn, calls } = await realCloud()
    const open = await http('GET', '/api/vault/personal/places')
    expect(open.json).toMatchObject({ ok: true, state: 'cloud', keys: [{ id: 'vk_o', place: 'org', ref: 'vault://org.stripe' }], cloudUrl: 'https://cloud.test' })
    expect(calls).toContain('GET /v1/vault/names')
    expect((await http('POST', '/api/vault/lock', {})).status).toBe(200)
    grant = undefined
    calls.length = 0
    const g0 = hello.gestures
    const locked = await http('GET', '/api/vault/personal/places')
    expect(locked.json).toMatchObject({ ok: true, state: 'locked', keys: [] })
    expect(JSON.stringify(locked.json)).not.toContain('Stripe')
    expect(calls).toEqual([])
    // A remote-only grant while locked is refused in words that name the unlock — and nothing is granted or asked.
    const r = await http('POST', '/api/vault/personal/grants', { sessionId: 'mgd1', remoteKeyIds: ['vk_o'], remoteGrantId: G1 })
    expect(r.json).toMatchObject({ ok: false, code: 'locked', action: 'unlock' })
    expect(rn.grantOf('mgd1')).toBeNull()
    expect(calls).toEqual([])
    expect(hello.gestures - g0).toBe(0)
  })

  test('with the credential sealed but the vault unlocked AGAIN, the list and a remote-only grant come back', async () => {
    await presenceOn()
    const { rn } = await realCloud()
    expect((await http('POST', '/api/vault/lock', {})).status).toBe(200)
    grant = undefined
    expect((await http('GET', '/api/vault/personal/places')).json.state).toBe('locked')
    expect((await http('POST', '/api/vault/unlock', {})).status).toBe(200)
    grant = undefined
    expect((await http('GET', '/api/vault/personal/places')).json).toMatchObject({ state: 'cloud', keys: [{ id: 'vk_o' }] })
    const r = await http('POST', '/api/vault/personal/grants', { sessionId: 'mgd1', remoteKeyIds: ['vk_o'], remoteGrantId: G1 })
    expect(r.json.ok).toBe(true)
    expect(rn.grantOf('mgd1')?.remote.map(x => x.grantId)).toEqual([G1])
  })

  test('no Cloud login stays `unpaired` locked or not (no sealed credential file: nothing to unlock for)', async () => {
    await presenceOn()
    const rn = await import('./grants')
    const { cloudSealedStore } = await import('./ops')
    rn.__setVaultCloudForTests(rn.machineVaultCloud({ store: cloudSealedStore(join(dir, 'cloud-none')), fetch: async () => { throw new Error('no network') } }))
    expect((await http('GET', '/api/vault/personal/places')).json).toMatchObject({ ok: true, state: 'unpaired', keys: [] })
    expect((await http('POST', '/api/vault/lock', {})).status).toBe(200)
    grant = undefined
    expect((await http('GET', '/api/vault/personal/places')).json).toMatchObject({ ok: true, state: 'unpaired', keys: [] })
  })

  test('B7: a personal-only grant to a session holding a remote grant KEEPS it (same grantId, never ended)', async () => {
    const rn = await import('./grants')
    rn.__setVaultCloudForTests(cloudWith([{ id: 'vk_a', place: 'org', name: 'A', ref: 'vault://org.a', kind: 'env' }]) as any)
    await presenceOn()
    const m = (await http('POST', '/api/vault/personal', { item: key, code: codeAt() })).json.meta
    next()
    expect((await http('POST', '/api/vault/personal/edit', { id: m.id, expectedVersion: 1, item: { ...key, confirmEach: false } })).json.ok).toBe(true)
    next()
    expect((await http('POST', '/api/vault/personal/grants', { sessionId: 'mgd2', remoteKeyIds: ['vk_a'], remoteGrantId: G1 })).json.ok).toBe(true)
    next()
    // Personal keys only, as a caller that does not re-send the remote half would send them.
    const p = await http('POST', '/api/vault/personal/grants', { sessionId: 'mgd2', itemIds: [m.id] })
    expect(p.json.ok).toBe(true)
    const g = rn.grantOf('mgd2')!
    expect(g.remote.map(x => [x.keyId, x.grantId])).toEqual([['vk_a', G1]])
    expect(ended).toEqual([])
    next()
    // And the client that DOES re-send them with the same grantId gets the same result.
    const q = await http('POST', '/api/vault/personal/grants', { sessionId: 'mgd2', itemIds: [m.id], remoteKeyIds: ['vk_a'], remoteGrantId: G1 })
    expect(q.json.ok).toBe(true)
    expect(rn.grantOf('mgd2')!.remote.map(x => x.grantId)).toEqual([G1])
    expect(ended).toEqual([])
  })

  test('an agent ask needs a verified session identity; a forged token is refused and nothing is queued', async () => {
    __resetGrantRequestsForTests()
    const r = await http('POST', '/api/vault/personal/grant-requests', { sessionId: 'mgd3', sessionToken: 'forged', refs: ['vault://org.a'], reason: 'x' })
    expect(r.json).toMatchObject({ ok: false, code: 'unverified-session' })
    expect((await http('GET', '/api/vault/personal/grant-requests')).json).toMatchObject({ ok: true, requests: [] })
  })
})
