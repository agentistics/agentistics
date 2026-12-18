/** Real vault/store/client; only the OS protector and Cloud network edge are fakes. No real HOME or keychain. */
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { initVault, passphraseProtector, type Protector, type UnwrapResult, type WrapperRecord } from '@agentistics/vault'
import { loadOrCreateIdentity, saveCredential, CREDENTIAL_FILE } from '../cloud/identity'
import { cloudMachineSealedName } from '../data-dir'
import { sealToFile } from './service'
import { createCloudMachineKeyOnDisk } from './machine-secrets'
import type { CloudKeyState, CloudMachineKey } from './cloud-machine-key'
import { realProtectorIo } from './io'
import { __resetVaultForTests, lockVault, unlockVault, vaultIsOpen } from './service'
import { __resetGateForTests } from './gate'
import { __resetPersonalForTests, createGroup, createItem } from './personal'
import { handlePersonalHttp } from './personal-http'
import { cloudSealedStore } from './ops'
import {
  __resetGrantsForTests, __setGrantMarkerDirForTests, __setVaultCloudForTests,
  grantOf, grantSession, machineVaultCloud,
} from './grants'

const PASS = 'a long test passphrase'
const FAST = { N: 2 ** 10, r: 8, p: 1 }
const GID = `vgr_${'c'.repeat(32)}`
const ORG = { id: 'vk_org_example', place: 'org', name: 'Example', ref: 'vault://org.example', kind: 'api-key', envKey: 'VAULT_ORG__EXAMPLE' }
const PRIVATE = 'PERSONAL-VALUE-MUST-NOT-LEAVE'
const DIAGNOSTIC = '/home/private/keychain rt_PRIVATE-MARKER'
let root = '', mk: CloudMachineKey | undefined
let personalId = '', groupId = ''
let calls: string[] = []
let duringNames: (() => void) | undefined

/** `legacyOnly`: the credential answers only from the copy sealed by the vault (migration pending / newer legacy). */
async function setup(state: Exclude<CloudKeyState, 'unsettled'>, locked: boolean, legacyOnly = false) {
  root = await mkdtemp(join(tmpdir(), 'agentistics-cloud-places-'))
  const vault = join(root, 'vault'), data = join(root, 'data'), mkDir = join(root, 'cloud-machine')
  await mkdir(data)
  __resetVaultForTests({ dir: vault, scrypt: FAST, lang: 'en' })
  expect((await initVault(realProtectorIo(), vault, passphraseProtector({ io: realProtectorIo(), vaultDir: vault, passphrase: PASS, params: FAST }))).ok).toBe(true)
  __resetVaultForTests({ dir: vault, scrypt: FAST, lang: 'en' })
  __resetPersonalForTests(); __resetGateForTests(); __resetGrantsForTests()
  __setGrantMarkerDirForTests(join(root, 'run'))
  expect((await unlockVault(PASS)).ok).toBe(true)
  groupId = (await createGroup('Personal group')).group.id
  personalId = (await createItem({ kind: 'api-key', name: 'Personal', groupId, fields: { value: PRIVATE } })).meta.id
  const held = new Map<string, Uint8Array>()
  let failure: 'unavailable' | 'denied' | 'missing' | null = null
  const protector: Protector = {
    id: 'libsecret', label: () => 'fake keychain',
    probe: async () => state === 'none' ? { ok: false, reason: DIAGNOSTIC } : { ok: true },
    wrap: async (key: Uint8Array, kid: string) => {
      held.set(kid, new Uint8Array(key))
      return { ok: true, record: { type: 'libsecret', createdAt: 'now', params: {} } as WrapperRecord }
    },
    unwrap: async (_record: WrapperRecord, kid: string): Promise<UnwrapResult> => {
      if (failure) return { ok: false, kind: failure, reason: DIAGNOSTIC }
      const key = held.get(kid)
      return key ? { ok: true, dek: new Uint8Array(key) } : { ok: false, kind: 'missing', reason: DIAGNOSTIC }
    },
    remove: async () => { throw new Error('a read must never remove the protector') },
  } as Protector
  const makeKey = () => createCloudMachineKeyOnDisk({ dir: mkDir, protectors: () => [protector], retryMs: [] })
  mk = makeKey()
  await mk.ready() // pairing gesture, before simulating a later process/keychain failure
  expect(mk.status().state).toBe(state === 'none' ? 'none' : 'os')
  const store = cloudSealedStore(data, () => mk!, mkDir)
  await loadOrCreateIdentity(store)
  const machineId = crypto.randomUUID(), workspaceId = crypto.randomUUID()
  await saveCredential(store, { cloudUrl: 'https://cloud.example.test', machineId, workspaceId, refreshToken: 'rt_TEST-NOT-A-SECRET' })
  if (legacyOnly) {
    const plain = await store.read(CREDENTIAL_FILE, 'cloud-credential')
    await sealToFile(join(data, CREDENTIAL_FILE), 'cloud-credential', 'cloud-credential', plain!)
    await rm(join(data, cloudMachineSealedName('credential')), { force: true })
  }
  mk.dispose()
  failure = state === 'lost' ? 'missing' : state === 'unavailable' || state === 'denied' ? state : null
  mk = makeKey() // no cached key: the next read really reaches the protector
  calls = []; duringNames = undefined
  const fetch = async (req: Request) => {
    const path = new URL(req.url).pathname
    calls.push(path)
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
    if (path === '/oauth/token') return json({ access_token: 'at_test', token_type: 'DPoP', expires_in: 900, machine_id: machineId, workspace_id: workspaceId, flows: { metrics: false, sessionTitles: false, sessionSync: false } })
    if (path === '/v1/vault/names') { duringNames?.(); return json({ keys: [ORG] }) }
    return new Response('{}', { status: 404 })
  }
  __setVaultCloudForTests(machineVaultCloud({ store, fetch, machineKey: () => mk! }))
  if (locked) lockVault('user')
  expect(vaultIsOpen()).toBe(!locked)
}

async function http(path: string, body?: unknown): Promise<Record<string, any>> {
  const req = new Request(`http://localhost${path}`, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const response = await handlePersonalHttp({ req, path, url: new URL(req.url), session: 'local', grant: null, loopback: true, reply: r => Response.json(r) })
  expect(response).not.toBeNull()
  const text = await response!.text()
  expect(text).not.toContain(PRIVATE)
  expect(text).not.toContain(DIAGNOSTIC)
  expect(text).not.toContain('rt_TEST-NOT-A-SECRET')
  return JSON.parse(text)
}

afterEach(async () => {
  __resetGrantsForTests(); __setVaultCloudForTests(null); __resetGateForTests()
  mk?.dispose(); mk = undefined
  if (root) {
    __resetVaultForTests({ dir: join(root, 'vault'), scrypt: FAST, lang: 'en' })
    await rm(root, { recursive: true, force: true }); root = ''
  }
})

describe('places and remote-names: protector × personal vault matrix', () => {
  for (const route of ['places', 'remote-names']) for (const state of ['os', 'none', 'unavailable', 'denied', 'lost'] as const) for (const locked of [false, true]) {
    test(`${route}: ${state} × ${locked ? 'locked' : 'unlocked'}`, async () => {
      await setup(state, locked)
      const expected = state === 'os' || (state === 'none' && !locked) ? 'cloud'
        : state === 'none' ? 'locked' : state === 'lost' ? 'reconnect' : 'keyring-waiting'
      const r = await http(`/api/vault/personal/${route}`)
      expect(r).toMatchObject({ ok: true, state: expected })
      expect(r.keys).toEqual(expected === 'cloud' ? [{ id: ORG.id, place: ORG.place, name: ORG.name, ref: ORG.ref, kind: ORG.kind }] : [])
      if (expected === 'cloud') expect(calls).toContain('/v1/vault/names')
      else expect(calls).toEqual([])
      expect(vaultIsOpen()).toBe(!locked)
      if (state !== 'none') expect(mk!.status().state).toBe(state)
      // No new UI sentences here: the launch-gated web layer owns the keychain explanations/actions.
      expect(r).not.toHaveProperty('sentence')
    })
  }
})

describe('locked grant registration', () => {
  test('grantSession remote-only locked succeeds with a real personal index on disk', async () => {
    await setup('os', true)
    const r = await grantSession('remote-only', [], [], [ORG.id], GID)
    expect(r.ok).toBe(true)
    expect(grantOf('remote-only')).toMatchObject({ refs: [], groups: [], remote: [{ keyId: ORG.id, grantId: GID }] })
    expect(vaultIsOpen()).toBe(false)
  })

  test('mixed grant passes locked mutant: grantSession refuses an item plus remote grant', async () => {
    await setup('os', true)
    expect(await grantSession('mixed', [personalId], [], [ORG.id], GID)).toEqual({ ok: false, code: 'grant-interrupted' })
    expect(grantOf('mixed')).toBeNull()
    expect(calls).toEqual([])
  })

  test('grantSession refuses a personal group plus remote grant while locked', async () => {
    await setup('os', true)
    expect(await grantSession('mixed-group', [], [groupId], [ORG.id], GID)).toEqual({ ok: false, code: 'grant-interrupted' })
    expect(grantOf('mixed-group')).toBeNull()
    expect(calls).toEqual([])
  })

  test('grantSession personal-only locked is refused', async () => {
    await setup('os', true)
    expect(await grantSession('personal', [personalId], [])).toEqual({ ok: false, code: 'grant-interrupted' })
    expect(grantOf('personal')).toBeNull()
  })

  test('remote-only HTTP grant locked succeeds; mixed and personal-only HTTP grants are refused', async () => {
    await setup('os', true)
    const path = '/api/vault/personal/grants'
    expect((await http(path, { sessionId: 'http-remote', remoteKeyIds: [ORG.id], remoteGrantId: GID })).ok).toBe(true)
    for (const personal of [{ itemIds: [personalId] }, { groupIds: [groupId] }]) {
      expect((await http(path, { sessionId: 'http-mixed', ...personal, remoteKeyIds: [ORG.id], remoteGrantId: GID })).ok).toBe(false)
      expect(grantOf('http-mixed')).toBeNull()
      expect((await http(path, { sessionId: 'http-personal', ...personal })).ok).toBe(false)
      expect(grantOf('http-personal')).toBeNull()
    }
    expect(vaultIsOpen()).toBe(false)
  })

  test('remote-only locked still requires the Cloud grant id', async () => {
    await setup('os', true)
    expect(await grantSession('no-grant', [], [], [ORG.id])).toEqual({ ok: false, code: 'remote-grant-required' })
    expect(grantOf('no-grant')).toBeNull()
    expect(calls).toEqual([])
  })

  for (const state of ['none', 'unavailable', 'denied', 'lost'] as const) test(`remote-only locked cannot register when ${state}`, async () => {
    await setup(state, true)
    expect(await grantSession('refused', [], [], [ORG.id], GID)).toEqual({ ok: false, code: state === 'none' ? 'remote-locked' : 'remote-unavailable' })
    expect(grantOf('refused')).toBeNull()
    expect(calls).toEqual([])
  })

  test('a lock during remote names still interrupts an in-flight remote-only registration', async () => {
    await setup('os', false)
    duringNames = () => lockVault('user')
    expect(await grantSession('remote-race', [], [], [ORG.id], GID)).toEqual({ ok: false, code: 'grant-interrupted' })
    expect(grantOf('remote-race')).toBeNull()
    expect(vaultIsOpen()).toBe(false)
  })

  test('a lock during remote names interrupts the whole mixed grant', async () => {
    await setup('os', false)
    duringNames = () => lockVault('user')
    expect(await grantSession('mixed-race', [personalId], [], [ORG.id], GID)).toEqual({ ok: false, code: 'grant-interrupted' })
    expect(grantOf('mixed-race')).toBeNull()
  })

  test('an EMPTY group requested while a lock lands during the personal index read is interrupted', async () => {
    await setup('os', false)
    const empty = (await createGroup('Empty group')).group.id
    const pending = grantSession('empty-race', [], [empty])
    lockVault('user') // the guard has passed and listItems is in flight: the personal half still counts
    expect(await pending).toEqual({ ok: false, code: 'grant-interrupted' })
    expect(grantOf('empty-race')).toBeNull()
  })

  test('P1: credential only in the vault-sealed copy (migration pending) × locked answers locked, not unavailable', async () => {
    await setup('os', true, true)
    for (const route of ['places', 'remote-names']) {
      const r = await http(`/api/vault/personal/${route}`)
      expect(r).toMatchObject({ ok: true, state: 'locked', keys: [] })
    }
    expect(await grantSession('legacy-only', [], [], [ORG.id], GID)).toEqual({ ok: false, code: 'remote-locked' })
    expect(grantOf('legacy-only')).toBeNull()
    expect(calls).toEqual([])
  })

  test('P1: the same legacy-only credential answers the Cloud once the vault is unlocked', async () => {
    await setup('os', false, true)
    expect(await http('/api/vault/personal/places')).toMatchObject({ ok: true, state: 'cloud' })
  })
})
