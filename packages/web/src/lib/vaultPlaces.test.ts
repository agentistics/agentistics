// COFRE.M3 — the organization and workspace places, driven by a FAKE Cloud (the browser routes of the design's §9).
import { describe, expect, test } from 'bun:test'
import {
  MODEL_PROVIDERS, NO_PLACES, cloudSource, needsProvider,filterRemote, remoteRowsShown, grantWithPlaces, groupOffer, keysInGroup, machineSource, mayCreate, placeOfRef, releasedTo, remoteOffers,
  type HeldRemote, type PersonalGrant, type RemoteKey, type VaultPlacesSource,
} from './vaultPlaces'

type Call = { method: string; path: string; body: any }
interface FakeOpts {
  permissions?: string[] | null
  orgKind?: string
  wsStatus?: number
  stepUpFirst?: boolean
  rotate?: boolean
}
/** A fake Cloud: answers the browser routes the screen reads, records every call. */
function fakeCloud(o: FakeOpts = {}) {
  const calls: Call[] = []
  let steppedUp = !o.stepUpFirst
  const json = (status: number, body: unknown) => new Response(body === null ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    calls.push({ method, path: url.pathname, body })
    const p = url.pathname
    if (method === 'GET' && p === '/v1/workspace/vault') {
      if (o.wsStatus && o.wsStatus !== 200) return json(o.wsStatus, { error: 'x' })
      return json(200, {
        workspaceId: 'w1', can: { create: true, use: true },
        released: [{ id: 'ok1', name: 'OPENAI', ref: 'vault://org.OPENAI', envKey: 'OPENAI', kind: 'model-api', version: 3, valueAt: 't', via: [{ type: 'group', groupId: 'g1', name: 'Models' }], expiresAt: '2027-01-01' }],
        keys: [
          { id: 'wk1', name: 'DB', ref: 'vault://ws.DB', kind: 'password', version: 1, canChange: true },
          { id: 'wk2', name: 'STRIPE', ref: 'vault://ws.STRIPE', kind: 'api-key', version: 2, canChange: false },
        ],
        uses: [], people: { u1: 'Ana' },
      })
    }
    if (method === 'GET' && p === '/v1/org') {
      if (o.permissions === null) return json(500, { error: 'boom' })
      return json(200, { id: 'o1', name: 'Acme', kind: o.orgKind ?? 'team', role: 'member', permissions: o.permissions ?? ['vault.use'] })
    }
    if (method === 'GET' && p === '/v1/org/vault') {
      if (!(o.permissions ?? []).includes('vault.org.read')) return json(403, { error: 'forbidden' })
      return json(200, {
        keys: [{ id: 'ok1', name: 'OPENAI', ref: 'vault://org.OPENAI', kind: 'model-api', version: 3, groupId: 'g1' }, { id: 'ok2', name: 'GH', ref: 'vault://org.GH', kind: 'api-key', version: 1, groupId: null }],
        groups: [{ id: 'g1', name: 'Models' }],
        releases: [{ id: 'r1', subject: { type: 'key', id: 'ok2' }, workspaceId: 'w2', expiresAt: null }],
        workspaces: [{ id: 'w1', name: 'Core', people: 3 }, { id: 'w2', name: 'Site', people: 2 }],
        joins: [], people: { u2: 'Bia' },
      })
    }
    if (method === 'GET' && p === '/v1/vault/rotate') {
      if (!o.rotate) return json(200, { items: [], dismissed: [], people: {} })
      return json(200, { items: [{ id: 'rt1', keyId: 'wk1', place: 'ws', workspaceId: 'w1', name: 'DB', ref: 'vault://ws.DB', version: 1, deleted: false, openedAt: 't', deliveredTo: [{ workspaceId: 'w1', userId: 'u3', machineId: 'm', machineName: 'laptop', reason: 'left', at: 't', deliveredAt: 't' }], canDismiss: false }], dismissed: [], people: { u3: 'Caio' } })
    }
    if (!steppedUp) { steppedUp = true; return json(403, { error: 'stepup_required' }) }
    if (method === 'POST' && p === '/v1/vault/grants') return json(201, { grant: { id: 'cg_1', sessionId: body.sessionId } })
    if (method === 'POST' && p === '/v1/org/vault/releases') return json(201, { release: { id: 'rx' } })
    return json(200, { ok: true })
  }) as typeof fetch
  return { calls, fetchImpl }
}

const OWNER = ['vault.use', 'vault.org.read', 'vault.org.manage', 'vault.org.release']

describe('cloud source — list three places', () => {
  test('merges workspace keys, released org keys and the org vault; reads role from GET /v1/org', async () => {
    const fc = fakeCloud({ permissions: OWNER, rotate: true })
    const v = await cloudSource({ base: 'https://cloud.test', machineId: 'm1', fetch: fc.fetchImpl }).load()
    expect(v.state).toBe('ready')
    expect(v.keys.map(k => `${k.place}:${k.id}`).sort()).toEqual(['org:ok1', 'org:ok2', 'ws:wk1', 'ws:wk2'])
    // The released key keeps its "via" (group) and validity, and gains the org-vault group.
    const ok1 = v.keys.find(k => k.id === 'ok1')!
    expect(ok1.via[0]).toEqual({ type: 'group', groupId: 'g1', name: 'Models' })
    expect(ok1.groupId).toBe('g1')
    expect(v.can).toEqual({ wsCreate: true, use: true, orgManage: true, orgRelease: true })
    expect(v.rotate?.length).toBe(1)
    expect(v.people.u3).toBe('Caio')
    expect(releasedTo(v.org, 'ok2')).toEqual(['w2'])
  })
  test('a member sees no org vault and the org writes are refused by role, not guessed', async () => {
    const fc = fakeCloud({ permissions: ['vault.use'] })
    const v = await cloudSource({ machineId: 'm1', base: 'https://c', fetch: fc.fetchImpl }).load()
    expect(v.org).toBeNull()
    expect(v.can.orgManage).toBe(false)
    const org = v.keys.find(k => k.place === 'org')!
    expect(remoteOffers(org, v.can, 'cloud').every(o => !o.enabled && o.why === 'owner-only')).toBe(true)
  })
  test('GET /v1/org failing → role is null → nothing is offered (no client-side guess)', async () => {
    const fc = fakeCloud({ permissions: null })
    const v = await cloudSource({ machineId: 'm1', base: 'https://c', fetch: fc.fetchImpl }).load()
    expect(v.can.orgManage).toBeNull()
    const org = v.keys.find(k => k.place === 'org')!
    expect(remoteOffers(org, v.can, 'cloud').every(o => !o.enabled && o.why === 'in-cloud')).toBe(true)
  })
  test('a personal organization (409 / kind personal) = no places: the page is as before', async () => {
    expect((await cloudSource({ machineId: 'm', base: 'https://c', fetch: fakeCloud({ wsStatus: 409 }).fetchImpl }).load()).state).toBe('none')
    expect((await cloudSource({ machineId: 'm', base: 'https://c', fetch: fakeCloud({ orgKind: 'personal' }).fetchImpl }).load()).state).toBe('none')
  })
})

describe('model providers (contract 1.32)', () => {
  test('the list is the contract’s own', async () => {
    const yaml = await Bun.file(new URL('../../../contract/openapi/machine-v1.yaml', import.meta.url)).text()
    const listed = /x-agentistics-runner-vault:\s*\n\s*providers: \[([^\]]+)\]/.exec(yaml)![1]!.split(',').map(s => s.trim())
    expect([...MODEL_PROVIDERS] as string[]).toEqual(listed)
  })
  test('a listed key without a provider reads as none; an org key seen only through a release says nothing', async () => {
    const member = await cloudSource({ machineId: 'm', base: 'https://c', fetch: fakeCloud({ permissions: ['vault.use'] }).fetchImpl }).load()
    expect(member.keys.find(k => k.id === 'wk1')!.provider).toBeNull()
    expect(member.keys.find(k => k.id === 'ok1')!.provider).toBeUndefined()
    expect(needsProvider(member.keys.find(k => k.id === 'ok1')!)).toBe(false)
    const owner = await cloudSource({ machineId: 'm', base: 'https://c', fetch: fakeCloud({ permissions: OWNER }).fetchImpl }).load()
    expect(needsProvider(owner.keys.find(k => k.id === 'ok1')!)).toBe(true)
  })
  test('a provider is sent for a model key only', async () => {
    const fc = fakeCloud({ permissions: OWNER })
    const src = cloudSource({ machineId: 'm', base: 'https://c', fetch: fc.fetchImpl })
    await src.createKey('org', { name: 'N', kind: 'api-key', value: 'v', provider: 'openai' })
    await src.createKey('org', { name: 'M', kind: 'model-api', value: 'v', provider: 'openai', groupId: 'g1' })
    await src.changeValue({ id: 'wk1', place: 'ws', name: 'DB', ref: 'vault://ws.DB', kind: 'password', version: 1, groupId: null, via: [], expiresAt: null, canChange: true }, 'v', 'openai')
    expect(fc.calls.map(c => c.body)).toEqual([
      { name: 'N', kind: 'api-key', value: 'v' },
      { name: 'M', kind: 'model-api', value: 'v', provider: 'openai', groupId: 'g1' },
      { value: 'v', expectedVersion: 1 },
    ])
  })
})

describe('row offers — always use only', () => {
  const key = (place: 'ws' | 'org', canChange: boolean | null = null): RemoteKey => ({ id: 'k', place, name: 'N', ref: `vault://${place}.N`, kind: 'api-key', version: 1, groupId: null, via: [], expiresAt: null, canChange })
  const can = { wsCreate: true, use: true, orgManage: true, orgRelease: true }
  test('no view / copy / versions / trash action exists for a remote row', () => {
    for (const k of [key('ws', true), key('org')]) {
      const actions = remoteOffers(k, can, 'cloud').map(o => o.action as string)
      for (const banned of ['view', 'copy', 'reveal', 'versions', 'trash', 'import']) expect(actions).not.toContain(banned)
    }
  })
  test('workspace key follows the Cloud canChange', () => {
    expect(remoteOffers(key('ws', true), can, 'cloud').every(o => o.enabled)).toBe(true)
    expect(remoteOffers(key('ws', false), can, 'cloud').every(o => !o.enabled && o.why === 'not-yours')).toBe(true)
    expect(remoteOffers(key('ws', null), can, 'cloud').every(o => !o.enabled && o.why === 'in-cloud')).toBe(true)
  })
  test('machine source: every write is "in the Cloud", even with a stated role', () => {
    expect(remoteOffers(key('org'), can, 'machine').every(o => !o.enabled && o.why === 'in-cloud')).toBe(true)
    expect(mayCreate('ws', can, 'machine')).toEqual({ action: 'change', enabled: false, why: 'in-cloud' })
  })
  test('create: owner-only for org, role for ws', () => {
    expect(mayCreate('org', { ...can, orgManage: false }, 'cloud').why).toBe('owner-only')
    expect(mayCreate('ws', { ...can, wsCreate: false }, 'cloud').why).toBe('role')
    expect(mayCreate('ws', can, 'cloud').enabled).toBe(true)
  })
})

describe('filter', () => {
  const keys: RemoteKey[] = [
    { id: 'a', place: 'org', name: 'Zed', ref: 'vault://org.Zed', kind: 'api-key', version: 1, groupId: null, via: [], expiresAt: null, canChange: null },
    { id: 'b', place: 'ws', name: 'Alpha', ref: 'vault://ws.Alpha', kind: 'env', version: 1, groupId: null, via: [], expiresAt: null, canChange: null },
  ]
  test('place filter and search', () => {
    expect(filterRemote(keys, { place: 'all', q: '', kind: 'all' }).map(k => k.id)).toEqual(['b', 'a'])
    expect(filterRemote(keys, { place: 'org', q: '', kind: 'all' }).map(k => k.id)).toEqual(['a'])
    expect(filterRemote(keys, { place: 'personal', q: '', kind: 'all' })).toEqual([])
    expect(filterRemote(keys, { place: 'all', q: 'alp', kind: 'all' }).map(k => k.id)).toEqual(['b'])
  })
  test('placeOfRef reads §4 prefixes', () => {
    expect(placeOfRef('vault://org.X')).toBe('org')
    expect(placeOfRef('vault://ws.X')).toBe('ws')
    expect(placeOfRef('vault://me.X')).toBe('personal')
    expect(placeOfRef('vault://X')).toBe('personal')
  })
})

describe('writes on the cloud source', () => {
  test('release: one POST per workspace, with the account step-up raised once', async () => {
    const fc = fakeCloud({ permissions: OWNER, stepUpFirst: true })
    let ups = 0
    const src = cloudSource({ machineId: 'm1', base: 'https://c', fetch: fc.fetchImpl, stepUp: async () => { ups++; return true } })
    const { withAccountStepUp } = await import('./vaultPlaces')
    const r = await withAccountStepUp(src, () => src.release({ subject: { type: 'key', id: 'ok1' }, workspaceIds: ['w1', 'w2'], expiresAt: null }))
    expect(r.ok).toBe(true)
    expect(ups).toBe(1)
    const posts = fc.calls.filter(c => c.method === 'POST' && c.path === '/v1/org/vault/releases')
    expect(posts.map(p => p.body.workspaceId)).toEqual(['w1', 'w1', 'w2'])
  })
  test('rotate dismiss and value change hit the contract routes', async () => {
    const fc = fakeCloud({ permissions: OWNER })
    const src = cloudSource({ machineId: 'm1', base: 'https://c', fetch: fc.fetchImpl })
    expect((await src.dismissRotate('rt1', 'rotated by hand')).ok).toBe(true)
    const k: RemoteKey = { id: 'wk1', place: 'ws', name: 'DB', ref: 'vault://ws.DB', kind: 'password', version: 4, groupId: null, via: [], expiresAt: null, canChange: true }
    expect((await src.changeValue(k, 'v')).ok).toBe(true)
    expect(fc.calls.find(c => c.path === '/v1/vault/rotate/rt1/dismiss')?.body).toEqual({ reason: 'rotated by hand' })
    expect(fc.calls.find(c => c.method === 'PUT')?.body).toEqual({ value: 'v', expectedVersion: 4 })
  })
})

describe('organization groups', () => {
  test('create, rename and delete hit the §9 group routes, with the account step-up raised once', async () => {
    const fc = fakeCloud({ permissions: OWNER, stepUpFirst: true })
    let ups = 0
    const src = cloudSource({ machineId: 'm1', base: 'https://c', fetch: fc.fetchImpl, stepUp: async () => { ups++; return true } })
    const { withAccountStepUp } = await import('./vaultPlaces')
    expect((await withAccountStepUp(src, () => src.createGroup('Payments'))).ok).toBe(true)
    expect((await src.renameGroup('g 1', 'Pay')).ok).toBe(true)
    expect((await src.deleteGroup('g1')).ok).toBe(true)
    expect(ups).toBe(1)
    const writes = fc.calls.filter(c => c.method !== 'GET').map(c => [c.method, c.path, c.body])
    expect(writes).toEqual([
      ['POST', '/v1/org/vault/groups', { name: 'Payments' }],
      ['POST', '/v1/org/vault/groups', { name: 'Payments' }],
      ['PATCH', '/v1/org/vault/groups/g%201', { name: 'Pay' }],
      ['DELETE', '/v1/org/vault/groups/g1', undefined],
    ])
  })
  test('release by group sends subject group, one per workspace', async () => {
    const fc = fakeCloud({ permissions: OWNER })
    const src = cloudSource({ machineId: 'm1', base: 'https://c', fetch: fc.fetchImpl })
    expect((await src.release({ subject: { type: 'group', id: 'g1' }, workspaceIds: ['w1', 'w2'], expiresAt: null })).ok).toBe(true)
    expect(fc.calls.filter(c => c.path === '/v1/org/vault/releases').map(c => c.body.subject)).toEqual([{ type: 'group', id: 'g1' }, { type: 'group', id: 'g1' }])
  })
  test('a Cloud 403 on a group write is said as the role, never as done', async () => {
    const src = cloudSource({ machineId: 'm1', base: 'https://c', fetch: (async () => new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 })) as unknown as typeof fetch })
    expect(await src.createGroup('x')).toEqual({ ok: false, code: 'forbidden', confirmUrl: null })
  })
  test('groupOffer reads the Cloud answer: manage for create/rename/delete, release for release; null offers nothing', () => {
    const owner = { wsCreate: true, use: true, orgManage: true, orgRelease: true }
    const admin = { wsCreate: true, use: true, orgManage: false, orgRelease: false }
    for (const a of ['create', 'rename', 'delete', 'release'] as const) {
      expect(groupOffer(a, owner, 'cloud').enabled).toBe(true)
      expect(groupOffer(a, admin, 'cloud')).toMatchObject({ enabled: false, why: 'owner-only' })
      expect(groupOffer(a, { ...owner, orgManage: null, orgRelease: null }, 'cloud')).toMatchObject({ enabled: false, why: 'in-cloud' })
      expect(groupOffer(a, owner, 'machine')).toMatchObject({ enabled: false, why: 'in-cloud' })
    }
    expect(groupOffer('release', { ...owner, orgRelease: false }, 'cloud').enabled).toBe(false)
    expect(groupOffer('create', { ...owner, orgRelease: false }, 'cloud').enabled).toBe(true)
  })
  test('the machine answers in_cloud for every group write', async () => {
    const src = machineSource(async () => ({ ok: true, state: 'cloud', cloudUrl: 'https://cloud.test', keys: [] }) as any)
    await src.load()
    for (const r of [await src.createGroup('a'), await src.renameGroup('g', 'b'), await src.deleteGroup('g')]) expect(r).toEqual({ ok: false, code: 'in_cloud', confirmUrl: 'https://cloud.test/app/vault' })
  })
  test('keysInGroup and releasedTo(group)', async () => {
    const src = cloudSource({ machineId: 'm1', base: 'https://c', fetch: fakeCloud({ permissions: OWNER }).fetchImpl })
    const v = await src.load()
    expect(keysInGroup(v.keys, 'g1')).toBe(1)
    expect(releasedTo({ groups: [], workspaces: [], releases: [{ id: 'r', subject: { type: 'group', id: 'g1' }, workspaceId: 'w1', expiresAt: null }] }, 'g1', 'group')).toEqual(['w1'])
    expect(releasedTo({ groups: [], workspaces: [], releases: [{ id: 'r', subject: { type: 'group', id: 'g1' }, workspaceId: 'w1', expiresAt: null }] }, 'g1')).toEqual([])
  })
})

describe('machine source', () => {
  test('lists names; every write answers in_cloud with the Cloud vault URL', async () => {
    const src = machineSource(async () => ({ ok: true, state: 'cloud', cloudUrl: 'https://cloud.test/', keys: [{ id: 'k1', place: 'org', name: 'X', ref: 'vault://org.X', kind: 'api-key' }] }) as any)
    const v = await src.load()
    expect(v.state).toBe('ready')
    expect(v.keys[0]!.canChange).toBeNull()
    const w = await src.createKey('ws', { name: 'a', kind: 'env', value: 'b' })
    expect(w).toEqual({ ok: false, code: 'in_cloud', confirmUrl: 'https://cloud.test/app/vault' })
    expect((await src.createGrant({ sessionId: 's', keyIds: ['k1'] })).ok).toBe(false)
  })
  test('unpaired → none (no-login = today)', async () => {
    const src = machineSource(async () => ({ ok: true, state: 'unpaired' }) as any)
    expect(await src.load()).toEqual(NO_PLACES)
  })
  test('locked (the Cloud login is sealed by the personal vault) → state locked, no keys, not "none" and not an error', async () => {
    const src = machineSource(async () => ({ ok: true, state: 'locked', keys: [] }) as any)
    expect(await src.load()).toEqual({ ...NO_PLACES, state: 'locked' })
  })
})

describe('grant §6 with B7', () => {
  const recorder = () => {
    const sent: { ids: string[]; grantId?: string }[] = []
    const personal: PersonalGrant = async (ids, gid) => { sent.push({ ids, grantId: gid }); return { ok: true } as any }
    return { sent, personal }
  }
  const cloud = (fc = fakeCloud({ permissions: OWNER })) => ({ fc, src: cloudSource({ machineId: 'm1', base: 'https://c', fetch: fc.fetchImpl }) })
  test('a remote pick creates the Cloud grant for the SAME local sessionId and records its grantId', async () => {
    const { fc, src } = cloud()
    const r = recorder()
    await grantWithPlaces({ sessionId: 'mgd-123', remote: [{ id: 'ok1', name: 'OPENAI', place: 'org', ref: 'vault://org.OPENAI' }], source: src, personal: r.personal, held: async () => null })
    const g = fc.calls.find(c => c.path === '/v1/vault/grants')!
    expect(g.body).toEqual({ sessionId: 'mgd-123', machineId: 'm1', keyIds: ['ok1'] })
    expect(r.sent).toEqual([{ ids: ['ok1'], grantId: 'cg_1' }])
  })
  test('B7: a personal-only grant RE-SENDS the held remote keys with the SAME grantId', async () => {
    const { fc, src } = cloud()
    const r = recorder()
    const held = async (): Promise<HeldRemote> => ({ grantId: 'cg_held', keyIds: ['ok1', 'wk1'] })
    await grantWithPlaces({ sessionId: 'mgd-123', remote: [], source: src, personal: r.personal, held })
    expect(r.sent).toEqual([{ ids: ['ok1', 'wk1'], grantId: 'cg_held' }])
    expect(fc.calls.some(c => c.path === '/v1/vault/grants')).toBe(false)
  })
  test('B7: picking the same remote keys again reuses the held grant (no second Cloud grant)', async () => {
    const { fc, src } = cloud()
    const r = recorder()
    await grantWithPlaces({ sessionId: 's', remote: [{ id: 'wk1', name: 'DB', place: 'ws', ref: 'vault://ws.DB' }, { id: 'ok1', name: 'O', place: 'org', ref: 'vault://org.O' }], source: src, personal: r.personal, held: async () => ({ grantId: 'cg_held', keyIds: ['ok1', 'wk1'] }) })
    expect(r.sent[0]!.grantId).toBe('cg_held')
    expect(fc.calls.some(c => c.path === '/v1/vault/grants')).toBe(false)
  })
  test('no remote held, nothing remote picked → plain personal grant', async () => {
    const { src } = cloud()
    const r = recorder()
    await grantWithPlaces({ sessionId: 's', remote: [], source: src, personal: r.personal, held: async () => null })
    expect(r.sent).toEqual([{ ids: [], grantId: undefined }])
  })
  test('machine source cannot create the Cloud grant: it says so and grants nothing', async () => {
    const r = recorder()
    const src: VaultPlacesSource = machineSource(async () => ({ ok: true, state: 'cloud', keys: [] }) as any)
    await src.load()
    const out = await grantWithPlaces({ sessionId: 's', remote: [{ id: 'k', name: 'K', place: 'ws', ref: 'vault://ws.K' }], source: src, personal: r.personal, held: async () => null })
    expect(out.ok).toBe(false)
    expect(r.sent).toEqual([])
  })
  test('in_cloud is said in words that name Agentistics Cloud (pt and en), never the generic line', async () => {
    for (const lang of ['en', 'pt'] as const) {
      const r = recorder()
      const src: VaultPlacesSource = machineSource(async () => ({ ok: true, state: 'cloud', keys: [] }) as any)
      await src.load()
      const out = await grantWithPlaces({ sessionId: 's', lang, remote: [{ id: 'k', name: 'K', place: 'org', ref: 'vault://org.K' }], source: src, personal: r.personal, held: async () => null })
      expect(out).toMatchObject({ ok: false, code: 'in_cloud', status: 409 })
      expect((out as { sentence: string }).sentence).toContain('Agentistics Cloud')
      expect((out as { sentence: string }).sentence).toContain(lang === 'pt' ? 'Nada foi concedido' : 'Nothing was granted')
    }
  })
})

describe('r4 · R8: the personal Tipo / Grupo filters take the remote rows out of the list (the decided behaviour)', () => {
  const k = (id: string, place: 'ws' | 'org'): RemoteKey => ({ id, place, name: `K${id}`, ref: `vault://${place}.k${id}`, kind: 'api-key', version: 1, groupId: null, via: [], expiresAt: null, canChange: null })
  const keys = [k('1', 'org'), k('2', 'ws')]
  const base = { place: 'all' as const, q: '', trash: false, kind: 'all', groupId: 'all' }
  test('no personal filter: every remote row is listed', () => {
    expect(remoteRowsShown(keys, base).map(x => x.id).sort()).toEqual(['1', '2'])
  })
  test('a personal Tipo filter hides them; so does a personal Grupo filter', () => {
    expect(remoteRowsShown(keys, { ...base, kind: 'api-key' })).toEqual([])
    expect(remoteRowsShown(keys, { ...base, groupId: 'g1' })).toEqual([])
    expect(remoteRowsShown(keys, { ...base, groupId: 'none' })).toEqual([])
  })
  test('with the place set to Org / Workspace the two controls are not drawn, so a stale value never narrows', () => {
    expect(remoteRowsShown(keys, { ...base, place: 'org', kind: 'api-key', groupId: 'g1' }).map(x => x.id)).toEqual(['1'])
    expect(remoteRowsShown(keys, { ...base, place: 'ws', kind: 'api-key' }).map(x => x.id)).toEqual(['2'])
  })
  test('the Personal place and the trash hide them too', () => {
    expect(remoteRowsShown(keys, { ...base, place: 'personal' })).toEqual([])
    expect(remoteRowsShown(keys, { ...base, trash: true })).toEqual([])
  })
})
