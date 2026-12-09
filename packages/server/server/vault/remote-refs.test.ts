/**
 * CLOUD.COFRE motor slice M.1 — grantSession over the three places (org. / ws. / me.), the remote names from a
 * FAKE Cloud, the collision-free variable rule, and the reserved prefix refused at the store. No network, no
 * ~/.agentistics: memory protector, temp dir, `__setVaultCloudForTests`.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { memoryProtector, type RemoteVaultName } from '@agentistics/vault'
import { __resetVaultForTests, becomeVaultHolder, ensureVaultOpen, lockVault, sealToFile } from './service'
import { __createLegacyItemForTests, __resetPersonalForTests, createItem, editItem, importCommit, importPreview, ReservedNameError, restoreVersion, revealField } from './personal'
import { __resetGrantsForTests, __setGrantMarkerDirForTests, __setVaultCloudForTests, authorizeUse, grantOf, grantSession, grantedRef, namesFromResponse, nativeVaultRefs, revokeGrant, type VaultNamesResult } from './grants'
import { handleVaultOp } from './ops'
import { rewriteVaultRefs } from './hook-rewrite'

const ORG: RemoteVaultName = { id: 'vk_example_org', place: 'org', name: 'Stripe Prod', ref: 'vault://org.stripe-prod', kind: 'api-key' }
const WS: RemoteVaultName = { id: 'vk_example_ws', place: 'ws', name: 'db', ref: 'vault://ws.db', kind: 'env' }
/** The grant the Cloud created for this session (`POST /v1/vault/grants`, browser + step-up): the machine only records it. */
const GID = `vgr_${'a'.repeat(32)}`
let cloudCalls = 0
const fakeCloud = (r: VaultNamesResult) => __setVaultCloudForTests({ async names() { cloudCalls++; return r } })
const ctx = { command: null, harness: 'test', sink: 'process' as const }

beforeEach(async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agentistics-remote-refs-'))
  const mem = memoryProtector()
  __resetVaultForTests({ dir: join(dir, 'vault'), lang: 'en', protectors: [mem], autoInit: { candidates: [mem] } })
  __resetPersonalForTests(); __resetGrantsForTests()
  __setGrantMarkerDirForTests(join(dir, 'run'))
  await sealToFile(join(dir, 'x.sealed'), 'github-backup', 'github-backup', new TextEncoder().encode('x'))
  expect(await ensureVaultOpen()).not.toBeNull()
  cloudCalls = 0
  // Default: a machine with no Cloud pairing — the vault must be exactly today's.
  fakeCloud({ ok: true, state: 'unpaired', keys: [] })
})
afterEach(() => { __setVaultCloudForTests(null) })

describe('no Cloud: the personal vault is exactly today', () => {
  test('a personal-only grant never asks the Cloud and keeps its references and variables', async () => {
    const a = (await createItem({ kind: 'api-key', name: 'OpenAI', fields: { value: 'sk-MARKER-1' } })).meta
    const r = await grantSession('s1', [a.id], [])
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(cloudCalls).toBe(0)
    expect(r.grant.refs.map(x => [x.ref, x.env])).toEqual([['vault://openai', 'VAULT_OPENAI']])
    expect(r.grant.remote).toEqual([])
    expect(await authorizeUse('s1', 'vault://openai', ctx)).toEqual({ ok: true, value: 'sk-MARKER-1' })
  })
  test('the explicit `vault://me.<key>` names the same personal item, and nothing else does', async () => {
    const a = (await createItem({ kind: 'api-key', name: 'OpenAI', fields: { value: 'sk-MARKER-2' } })).meta
    await grantSession('s1', [a.id], [])
    expect(await authorizeUse('s1', 'vault://me.openai', ctx)).toEqual({ ok: true, value: 'sk-MARKER-2' })
    expect(grantedRef('s1', 'vault://me.openai')?.itemId).toBe(a.id)
    expect((await authorizeUse('s1', 'vault://org.openai', ctx))).toEqual({ ok: false, code: 'not-granted' })
    await grantSession('native:n1', [a.id], [])
    expect(await nativeVaultRefs.use('n1', ['vault://me.openai'], { command: 'c', callId: '1' })).toEqual({ env: { VAULT_OPENAI: 'sk-MARKER-2' }, refused: [] })
  })
  test('a remote id with no Cloud pairing is simply unknown', async () => {
    expect(await grantSession('s1', [], [], ['vk_example_org'], GID)).toEqual({ ok: false, code: 'not-found' })
  })
})

describe('remote keys from the machine\'s workspace', () => {
  test('granted by id: the grant holds name, id and grantId only — never a value', async () => {
    fakeCloud({ ok: true, state: 'cloud', keys: [ORG, WS] })
    const p = (await createItem({ kind: 'api-key', name: 'Mine', fields: { value: 'sk-MARKER-3' } })).meta
    const r = await grantSession('s1', [p.id], [], ['vk_example_ws', 'vk_example_org'], GID)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.grant.remote).toEqual([
      { place: 'org', keyId: 'vk_example_org', ref: 'vault://org.stripe-prod', env: 'VAULT_ORG__STRIPE_PROD', name: 'Stripe Prod', kind: 'api-key', grantId: GID },
      { place: 'ws', keyId: 'vk_example_ws', ref: 'vault://ws.db', env: 'VAULT_WS__DB', name: 'db', kind: 'env', grantId: GID },
    ])
    expect(Object.keys(r.grant.remote[0]!).sort()).toEqual(['env', 'grantId', 'keyId', 'kind', 'name', 'place', 'ref'])
    // A Cloud client that cannot fetch (no `use`): unavailable, said — never faked.
    expect(await authorizeUse('s1', 'vault://org.stripe-prod', ctx)).toEqual({ ok: false, code: 'remote-unavailable' })
    // The personal half still works in the same grant.
    expect(await authorizeUse('s1', 'vault://mine', ctx)).toEqual({ ok: true, value: 'sk-MARKER-3' })
  })
  test('remote ids without the Cloud\'s grantId record nothing (only the Cloud creates a remote grant)', async () => {
    fakeCloud({ ok: true, state: 'cloud', keys: [WS] })
    for (const g of [undefined, null, 'vgr_short', `vgr_${'A'.repeat(32)}`]) {
      expect(await grantSession('s1', [], [], ['vk_example_ws'], g)).toEqual({ ok: false, code: 'remote-grant-required' })
    }
    expect(cloudCalls).toBe(0)
    expect(grantOf('s1')).toBeNull()
  })
  test('a remote-only grant is a grant', async () => {
    fakeCloud({ ok: true, state: 'cloud', keys: [WS] })
    const r = await grantSession('s1', [], [], ['vk_example_ws'], GID)
    expect(r.ok).toBe(true)
    expect(grantOf('s1')?.remote.map(x => x.ref)).toEqual(['vault://ws.db'])
  })
  test('an id the Cloud does not offer here is refused, nothing granted', async () => {
    fakeCloud({ ok: true, state: 'cloud', keys: [ORG] })
    expect(await grantSession('s1', [], [], ['vk_other'], GID)).toEqual({ ok: false, code: 'not-found' })
    expect(grantOf('s1')).toBeNull()
  })
  test('the Cloud unreadable: the remote grant is refused in its own words, the old grant untouched', async () => {
    const a = (await createItem({ kind: 'api-key', name: 'A', fields: { value: 'sk-MARKER-4' } })).meta
    await grantSession('s1', [a.id], [])
    fakeCloud({ ok: false, code: 'names-unavailable' })
    expect(await grantSession('s1', [a.id], [], ['vk_example_org'], GID)).toEqual({ ok: false, code: 'remote-unavailable' })
    expect(grantOf('s1')?.refs.map(x => x.ref)).toEqual(['vault://a'])
  })
  test('an UNGRANTED `vault://org.x` gets nothing: not authorised, not rewritten by the hook', async () => {
    const a = (await createItem({ kind: 'api-key', name: 'x', fields: { value: 'sk-MARKER-5' } })).meta
    await grantSession('s1', [a.id], [])
    expect(await authorizeUse('s1', 'vault://org.x', ctx)).toEqual({ ok: false, code: 'not-granted' })
    expect(await authorizeUse('s1', 'vault://ws.x', ctx)).toEqual({ ok: false, code: 'not-granted' })
    expect(rewriteVaultRefs('echo vault://org.x', ['vault://x', 'vault://me.x'], 'agentop')).toBeNull()
    expect(rewriteVaultRefs('echo vault://x', ['vault://x', 'vault://me.x'], 'agentop')).toBe(`echo "$(agentop vault ref 'vault://x')"`)
  })
})

describe('the variable rule inside a grant', () => {
  test('personal `org-x` and the org\'s `org.x` get different variables and both are granted', async () => {
    fakeCloud({ ok: true, state: 'cloud', keys: [{ id: 'vk_x', place: 'org', name: 'x', ref: 'vault://org.x', kind: 'env' }] })
    const p = (await createItem({ kind: 'api-key', name: 'org-x', fields: { value: 'sk-MARKER-6' } })).meta
    const r = await grantSession('s1', [p.id], [], ['vk_x'], GID)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.grant.refs[0]!.env).toBe('VAULT_ORG_X')
    expect(r.grant.remote[0]!.env).toBe('VAULT_ORG__X')
  })
  test('two remote keys that still land on one variable refuse the grant, naming both', async () => {
    fakeCloud({ ok: true, state: 'cloud', keys: [
      { id: 'vk_1', place: 'org', name: 'Stripe dot', ref: 'vault://org.stripe.prod', kind: 'env' },
      { id: 'vk_2', place: 'org', name: 'Stripe under', ref: 'vault://org.stripe_prod', kind: 'env' },
    ] })
    const r = await grantSession('s1', [], [], ['vk_1', 'vk_2'], GID)
    expect(r).toEqual({ ok: false, code: 'grant-env-clash', env: 'VAULT_ORG__STRIPE_PROD', names: ['Stripe dot', 'Stripe under'] })
    expect(grantOf('s1')).toBeNull()
  })
  test('the same name in org and ws never collides', async () => {
    fakeCloud({ ok: true, state: 'cloud', keys: [
      { id: 'vk_o', place: 'org', name: 'db', ref: 'vault://org.db', kind: 'env' },
      { id: 'vk_w', place: 'ws', name: 'db', ref: 'vault://ws.db', kind: 'env' },
    ] })
    const r = await grantSession('s1', [], [], ['vk_o', 'vk_w'], GID)
    expect(r.ok && r.grant.remote.map(x => x.env)).toEqual(['VAULT_ORG__DB', 'VAULT_WS__DB'])
  })
})

describe('reserved prefixes in the personal vault', () => {
  test('the store refuses to create one, whatever the case', async () => {
    for (const name of ['org.stripe', 'WS.db', 'Me.x']) {
      await expect(createItem({ kind: 'api-key', name, fields: { value: 'v' } })).rejects.toBeInstanceOf(ReservedNameError)
    }
    expect((await createItem({ kind: 'api-key', name: 'org-stripe', fields: { value: 'v' } })).ok).toBe(true)
  })
  test('renaming into one is refused; an item from before M.1 keeps its name and is reachable only as `me.`', async () => {
    const a = (await createItem({ kind: 'api-key', name: 'plain', fields: { value: 'v' } })).meta
    expect(await editItem(a.id, 1, { kind: 'api-key', name: 'ws.plain' })).toMatchObject({ ok: false, code: 'reserved-name' })
    const legacy = (await __createLegacyItemForTests({ kind: 'api-key', name: 'org.x', fields: { value: 'sk-MARKER-7' } })).meta
    // Editing it without renaming works as today…
    expect((await editItem(legacy.id, 1, { kind: 'api-key', name: 'org.x', notes: 'n' })).ok).toBe(true)
    // …renaming it to another reserved name does not.
    expect(await editItem(legacy.id, 2, { kind: 'api-key', name: 'org.y' })).toMatchObject({ ok: false, code: 'reserved-name' })
    const r = await grantSession('s1', [legacy.id], [])
    expect(r.ok && r.grant.refs.map(x => [x.ref, x.alias ?? null, x.env])).toEqual([['vault://me.org.x', null, 'VAULT_ORG_X']])
    expect(await authorizeUse('s1', 'vault://me.org.x', ctx)).toEqual({ ok: true, value: 'sk-MARKER-7' })
    expect(await authorizeUse('s1', 'vault://org.x', ctx)).toEqual({ ok: false, code: 'not-granted' })
  })
  test('the .env/JSON import marks reserved keys and refuses them, counting what it refused', async () => {
    const prev = await importPreview('org.TOKEN=a\nPLAIN=b\nme.X=c', 'sess')
    expect(prev.ok).toBe(true)
    if (!prev.ok) return
    expect(prev.keys.map(k => [k.key, k.reserved === true])).toEqual([['org.TOKEN', true], ['PLAIN', false], ['me.X', true]])
    const r = await importCommit(prev.token, 'sess', [
      { key: 'org.TOKEN', action: 'import' }, { key: 'PLAIN', action: 'import' }, { key: 'me.X', action: 'rename', name: 'ws.x' },
    ], null, [])
    expect(r).toEqual({ ok: true, created: 1, replaced: 0, skipped: 2, reserved: ['org.TOKEN', 'ws.x'] })
    const json = await importPreview('{"ws.KEY": "v"}', 'sess')
    expect(json.ok && json.keys[0]!.reserved).toBe(true)
  })
})

/** A Cloud whose answer waits until the test says so — what happens "during the call" is what is tested. */
function slowCloud(keys: RemoteVaultName[]): { asked: Promise<void>; answer: () => void } {
  let asked!: () => void, answer!: () => void
  const a = new Promise<void>(r => { asked = r }), b = new Promise<void>(r => { answer = r })
  __setVaultCloudForTests({ async names() { asked(); await b; return { ok: true, state: 'cloud', keys } } })
  return { asked: a, answer }
}

describe('a lock or a revoke while the Cloud is being asked wins', () => {
  test('lock during the call: refused, nothing stored, and reopening the vault finds no grant', async () => {
    const p = (await createItem({ kind: 'api-key', name: 'Mine', fields: { value: 'sk-MARKER-8' } })).meta
    const cloud = slowCloud([ORG])
    const pending = grantSession('s1', [p.id], [], ['vk_example_org'], GID)
    await cloud.asked
    lockVault('user')
    cloud.answer()
    expect(await pending).toEqual({ ok: false, code: 'grant-interrupted' })
    expect(await ensureVaultOpen()).not.toBeNull()
    expect(grantOf('s1')).toBeNull()
    expect(await authorizeUse('s1', 'vault://mine', ctx)).toEqual({ ok: false, code: 'not-granted' })
  })
  test('revoke during the call: the earlier grant does not come back, even on a first grant', async () => {
    const p = (await createItem({ kind: 'api-key', name: 'Mine', fields: { value: 'sk-MARKER-9' } })).meta
    for (const earlier of [true, false]) {
      if (earlier) await grantSession('s1', [p.id], [])
      const cloud = slowCloud([ORG])
      const pending = grantSession('s1', [p.id], [], ['vk_example_org'], GID)
      await cloud.asked
      expect(revokeGrant('s1')).toBe(earlier)
      cloud.answer()
      expect(await pending).toEqual({ ok: false, code: 'grant-interrupted' })
      expect(grantOf('s1')).toBeNull()
    }
  })
  test('revoking ANOTHER session does not interrupt, and a grant made after a revoke works', async () => {
    revokeGrant('s1')
    const cloud = slowCloud([ORG])
    const pending = grantSession('s1', [], [], ['vk_example_org'], GID)
    await cloud.asked
    revokeGrant('s2')
    cloud.answer()
    expect((await pending).ok).toBe(true)
  })
})

describe('what the hook is told', () => {
  test('`personal-refs` lists the personal references and, since M.2, the granted org/ws ones', async () => {
    becomeVaultHolder()
    fakeCloud({ ok: true, state: 'cloud', keys: [ORG, WS] })
    const p = (await createItem({ kind: 'api-key', name: 'Mine', fields: { value: 'sk-MARKER-10' } })).meta
    expect((await grantSession('s1', [p.id], [], ['vk_example_org', 'vk_example_ws'], GID)).ok).toBe(true)
    const r = await handleVaultOp({ header: { op: 'personal-refs', managedId: 's1' } as never, body: null, emit() {}, closed: new Promise(() => {}) })
    expect(r.reply).toEqual({ ok: true, refs: ['vault://mine', 'vault://me.mine', 'vault://org.stripe-prod', 'vault://ws.db'] })
  })
})

describe('a legacy item named `me.x` beside an item `x`', () => {
  test('`vault://me.x` names neither: x keeps `vault://x`, the old item is `vault://me.me.x`', async () => {
    const x = (await createItem({ kind: 'api-key', name: 'x', fields: { value: 'sk-MARKER-new' } })).meta
    const old = (await __createLegacyItemForTests({ kind: 'api-key', name: 'me.x', fields: { value: 'sk-MARKER-old' } })).meta
    // Whether or not the old item is in the grant.
    for (const ids of [[x.id], [x.id, old.id]]) {
      expect((await grantSession('s1', ids, [])).ok).toBe(true)
      expect(await authorizeUse('s1', 'vault://me.x', ctx)).toEqual({ ok: false, code: 'not-granted' })
      expect(await authorizeUse('s1', 'vault://x', ctx)).toEqual({ ok: true, value: 'sk-MARKER-new' })
    }
    expect(await authorizeUse('s1', 'vault://me.me.x', ctx)).toEqual({ ok: true, value: 'sk-MARKER-old' })
  })
  test('an item reachable only as `me.` takes `-2` rather than the old item\'s reference', async () => {
    const org = (await __createLegacyItemForTests({ kind: 'api-key', name: 'org.y', fields: { value: 'sk-MARKER-orgy' } })).meta
    await __createLegacyItemForTests({ kind: 'api-key', name: 'me.org.y', fields: { value: 'sk-MARKER-meorgy' } })
    const r = await grantSession('s1', [org.id], [])
    expect(r.ok && r.grant.refs.map(x => x.ref)).toEqual(['vault://me.org.y-2'])
    expect(await authorizeUse('s1', 'vault://me.org.y', ctx)).toEqual({ ok: false, code: 'not-granted' })
  })
})

describe('restoring a version of an item renamed out of a reserved prefix', () => {
  test('brings back the content under the current name; an item still reserved restores as before', async () => {
    const legacy = (await __createLegacyItemForTests({ kind: 'api-key', name: 'org.z', fields: { value: 'sk-MARKER-v1' } })).meta
    // Still under its reserved name: restoring is exactly today's.
    expect((await editItem(legacy.id, 1, { kind: 'api-key', name: 'org.z', fields: { value: 'sk-MARKER-v2' } })).ok).toBe(true)
    expect(await restoreVersion(legacy.id, 1, 2)).toMatchObject({ ok: true, meta: { name: 'org.z', version: 3 } })
    expect((await editItem(legacy.id, 3, { kind: 'api-key', name: 'plain', fields: { value: 'sk-MARKER-v4' } })).ok).toBe(true)
    expect(await restoreVersion(legacy.id, 1, 4)).toMatchObject({ ok: true, meta: { name: 'plain', version: 5 } })
    expect(await revealField(legacy.id, 'value')).toMatchObject({ ok: true, value: 'sk-MARKER-v1' })
  })
})

describe('GET /v1/vault/names outcomes', () => {
  test('a 401 is an empty list, not an error; a 200 is parsed strictly; anything else is unavailable', () => {
    expect(namesFromResponse(401, null)).toEqual({ ok: true, state: 'no-access', keys: [] })
    expect(namesFromResponse(200, { keys: [{ ...ORG, envKey: 'VAULT_ORG__STRIPE_PROD' }] })).toEqual({ ok: true, state: 'cloud', keys: [ORG] })
    for (const [s, b] of [[500, null], [429, null], [403, {}], [200, null], [200, { nope: 1 }], [200, 'x']] as const) expect(namesFromResponse(s, b)).toEqual({ ok: false, code: 'names-unavailable' })
  })
})
