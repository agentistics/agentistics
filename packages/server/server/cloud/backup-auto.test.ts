// PV.9c — the service side of "backup on after sign-in", against the fake Cloud held to the contract's schemas.
import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AGENTISTICS_DATA_DIR } from '../config'
import { __resetVaultForTests, ensureVaultOpen } from '../vault/service'
import { cloudSealedStore } from '../vault/ops'
import { CREDENTIAL_FILE, IDENTITY_FILE, saveCredential, type SealedStore } from './identity'
import { handleCloudBackupOp, type CloudBackupDeps, type CloudBackupOp } from './backup-ops'
import { BACKUP_FILE, readBackupState } from './backup-keys'
import type { CloudAsk } from './backup-destination'
import { resolveDestinations } from '../cli-backup'
import { FakeBackupCloud } from './backup-fake-cloud.testing'
import { realStreamFiles } from '../vault/io'
import type { CloudReply } from './ops'

let store: SealedStore
let cloud: FakeBackupCloud
let work: string

const pair = () => saveCredential(store, { cloudUrl: cloud.url, machineId: cloud.machineId, workspaceId: cloud.workspaceId, refreshToken: 'REFRESH-x' })
const gestureOk: NonNullable<CloudBackupDeps['confirm']> = async () => ({ ok: true })
const gestureNo: NonNullable<CloudBackupDeps['confirm']> = async () => ({ ok: false, code: 'locked', sentence: 'the vault is locked' })
const deps = (over: Partial<CloudBackupDeps> = {}): CloudBackupDeps => ({ store, files: realStreamFiles, fetch: cloud.fetch, now: cloud.clock, sleep: async () => {}, ...over })
const op = (name: CloudBackupOp, header: Record<string, unknown> = {}, over: Partial<CloudBackupDeps> = {}): Promise<CloudReply> => handleCloudBackupOp(name, { op: name, ...header }, deps(over))
const ok = <T extends Record<string, unknown>>(r: CloudReply): T => { expect(r).toMatchObject({ ok: true }); return r as unknown as T }
const refused = (r: CloudReply) => { expect(r.ok).toBe(false); return r as { ok: false; code: string; sentence: string } }
const MANIFEST = { createdAt: '2026-11-28T10:00:00.000Z', hostname: 'this-box', name: 'a.tar.zst', agentopVersion: '2.231.0', layers: ['metrics'], harnesses: ['claude'], sessions: 1 }

async function archive(name: string): Promise<string> {
  const p = join(work, name)
  await writeFile(p, randomBytes(5000))
  return p
}

beforeEach(async () => {
  __resetVaultForTests({ dir: join(AGENTISTICS_DATA_DIR, 'vault'), lang: 'en' })
  await ensureVaultOpen()
  store = cloudSealedStore()
  await rm(join(AGENTISTICS_DATA_DIR, BACKUP_FILE), { force: true })
  await rm(join(AGENTISTICS_DATA_DIR, CREDENTIAL_FILE), { force: true })
  // The identity too: one sealed under a vault an earlier file reset cannot be opened here (wrong-machine).
  await rm(join(AGENTISTICS_DATA_DIR, IDENTITY_FILE), { force: true })
  cloud = new FakeBackupCloud()
  work = await mkdtemp(join(tmpdir(), 'agentistics-pv9c-'))
  await pair()
})
const dropWork = async () => { if (work) await rm(work, { recursive: true, force: true }) }
afterEach(dropWork)
afterAll(dropWork)
// These files live in the SHARED default data dir, and CI runs every file in one process: left behind, a later file's
// vault-open runs the registered machine-key migrator over them and audits a `cloud.mk-skipped` into that file's vault.
afterAll(async () => {
  for (const f of [BACKUP_FILE, CREDENTIAL_FILE, IDENTITY_FILE]) await rm(join(AGENTISTICS_DATA_DIR, f), { force: true })
})

describe('first computer: the key is born at sign-in', () => {
  test('the Cloud gets the key and the wrap, the state records the destination, and the FIRST upload needs no gesture', async () => {
    const r = ok<{ outcome: string; fingerprint: string }>(await op('cloud-keys-auto'))
    expect(r.outcome).toBe('created')
    expect(cloud.key?.fingerprint).toBe(r.fingerprint)
    expect(cloud.certs.size).toBe(1)
    const st = (await readBackupState(store))!
    expect(st.origin).toBe('born-here')
    expect(st.confirmed?.destination).toBe(`${cloud.url}|${cloud.workspaceId}|${r.fingerprint}`)
    expect(st.pendingWords?.words).toHaveLength(24)
    const up = ok<{ snapshotId: string }>(await op('cloud-backup-upload', { path: await archive('a'), manifest: MANIFEST }))
    expect(up.snapshotId).toMatch(/^ab-/)
  })

  test('signing in again on the same machine does nothing new', async () => {
    ok(await op('cloud-keys-auto'))
    expect(ok<{ outcome: string }>(await op('cloud-keys-auto')).outcome).toBe('already_local')
  })

  test('the status says the words are pending until three are typed back; the words never come out without the gesture', async () => {
    ok(await op('cloud-keys-auto'))
    const s1 = ok<{ wordsPending: boolean; wordsNotice: string; origin: string; flowBackup: boolean }>(await op('cloud-keys-status'))
    expect(s1).toMatchObject({ wordsPending: true, wordsNotice: 'persistent', origin: 'born-here', flowBackup: true })

    expect(refused(await op('cloud-keys-words-begin')).code).toBe('refused') // no gesture wired: fail closed
    expect(refused(await op('cloud-keys-words-begin', {}, { confirm: gestureNo })).code).toBe('locked')

    const b = ok<{ handle: string; words: string[]; positions: number[] }>(await op('cloud-keys-words-begin', {}, { confirm: gestureOk }))
    expect(b.words).toHaveLength(24)
    expect(refused(await op('cloud-keys-words-confirm', { handle: b.handle, typed: ['x', 'y', 'z'] })).code).toBe('wrong_words')
    expect((await readBackupState(store))!.pendingWords).toBeDefined()
    ok(await op('cloud-keys-words-confirm', { handle: b.handle, typed: b.positions.map(p => b.words[p - 1]!) }))
    const st = (await readBackupState(store))!
    expect(st.pendingWords).toBeUndefined()
    expect(st.wordsSavedAt).toBeDefined()
    expect(ok<{ wordsPending: boolean; wordsNotice: string }>(await op('cloud-keys-status'))).toMatchObject({ wordsPending: false, wordsNotice: 'none' })
  })

  test('a tested, active recovery passkey relaxes the notice to monthly (read from the state)', async () => {
    ok(await op('cloud-keys-auto'))
    const st = (await readBackupState(store))!
    const { writeBackupState } = await import('./backup-keys')
    await writeBackupState(store, { ...st, recoveryPasskey: { active: true, tested: true } })
    expect(ok<{ wordsNotice: string }>(await op('cloud-keys-status')).wordsNotice).toBe('monthly')
  })
})

describe('second computer', () => {
  test('the account already has a key: waiting for it, and nothing leaves this machine', async () => {
    ok(await op('cloud-keys-auto'))
    await store.remove(BACKUP_FILE) // "machine B": paired, no local key
    expect(ok(await op('cloud-keys-auto'))).toMatchObject({ outcome: 'waiting_for_key', passkeys: 0 })
    cloud.prfWraps.set('c'.repeat(43), { credentialId: 'c'.repeat(43), label: 'iPhone', wrap: { v: 1, credentialId: 'c'.repeat(43), nonce: 'n'.repeat(16), ct: 't'.repeat(64) }, createdAt: new Date(0).toISOString(), state: 'active' })
    expect(ok(await op('cloud-keys-auto'))).toMatchObject({ outcome: 'waiting_for_key', passkeys: 1 })
    expect(await readBackupState(store)).toBeNull()
    const s = ok<{ waitingForKey: boolean }>(await op('cloud-keys-status'))
    expect(s.waitingForKey).toBe(true)
    expect(refused(await op('cloud-backup-upload', { path: await archive('b'), manifest: MANIFEST })).code).toBe('no_local_key')
    expect(cloud.snapshots.size).toBe(0)
  })

  test('opening an EXTERNAL key asks the gesture in the same step and records the destination: the next upload needs no second one', async () => {
    const first = ok<{ outcome: string }>(await op('cloud-keys-auto'))
    expect(first.outcome).toBe('created')
    const words = (await readBackupState(store))!.pendingWords!.words
    await store.remove(BACKUP_FILE)

    // The gesture is refused: nothing is stored.
    expect(refused(await op('cloud-keys-recover', { words: words.join(' ') }, { confirm: gestureNo })).code).toBe('locked')
    expect(await readBackupState(store)).toBeNull()

    ok(await op('cloud-keys-recover', { words: words.join(' ') }, { confirm: gestureOk }))
    const st = (await readBackupState(store))!
    expect(st.origin).toBe('external')
    expect(st.confirmed?.destination).toContain(cloud.workspaceId)
    ok(await op('cloud-backup-upload', { path: await archive('c'), manifest: MANIFEST }))
  })

  test('an external key WITHOUT its gesture is still refused at upload (legacy recover path)', async () => {
    ok(await op('cloud-keys-auto'))
    const words = (await readBackupState(store))!.pendingWords!.words
    await store.remove(BACKUP_FILE)
    ok(await op('cloud-keys-recover', { words: words.join(' ') })) // no gesture dependency: the old path
    expect(refused(await op('cloud-backup-upload', { path: await archive('d'), manifest: MANIFEST })).code).toBe('unconfirmed')
  })
})

describe('consent for a changed destination still needs the gesture', () => {
  test('another workspace: destination_changed until confirmed', async () => {
    ok(await op('cloud-keys-auto'))
    ok(await op('cloud-backup-upload', { path: await archive('e'), manifest: MANIFEST }))
    cloud.workspaceId = '00000000-0000-4000-8000-000000000000'
    await pair()
    expect(refused(await op('cloud-backup-upload', { path: await archive('e2'), manifest: MANIFEST })).code).toBe('destination_changed')
    ok(await op('cloud-backup-confirm', {}, { confirm: gestureOk }))
    ok(await op('cloud-backup-upload', { path: await archive('e3'), manifest: MANIFEST }))
  })
})

describe('413 quota_exceeded: the oldest of this machine goes, once, never below three', () => {
  const full = { status: 413, body: { error: 'quota_exceeded', usedBytes: 2147483000, quotaBytes: 2147483648 } }
  const seed = (n: number) => {
    for (let i = 0; i < n; i++) {
      cloud.snapshots.set(`ab-seedsnapshot-${i}-aaaaaaaa`, { id: `ab-seedsnapshot-${i}-aaaaaaaa`, machineId: cloud.machineId, chunks: 1, totalBytes: 10, manifestBytes: 10, parts: new Map(), state: 'committed', createdAt: `2026-11-1${i}T10:00:00.000Z`, committedAt: `2026-11-1${i}T10:00:00.000Z` })
    }
  }

  test('with more than three: removes the oldest, retries once and it fits', async () => {
    ok(await op('cloud-keys-auto'))
    seed(4)
    cloud.forceStart.push(full)
    const r = ok<{ removedOldest: string }>(await op('cloud-backup-upload', { path: await archive('f'), manifest: MANIFEST }))
    expect(r.removedOldest).toBe('ab-seedsnapshot-0-aaaaaaaa')
    expect(cloud.deleted).toEqual(['ab-seedsnapshot-0-aaaaaaaa'])
  })

  test('with three or fewer: nothing is removed, the backup stays on the disk and the sentence says so', async () => {
    ok(await op('cloud-keys-auto'))
    seed(3)
    cloud.forceStart.push(full)
    const r = refused(await op('cloud-backup-upload', { path: await archive('g'), manifest: MANIFEST }))
    expect(r.code).toBe('quota_full')
    expect(r.sentence).toContain('disk only')
    expect(cloud.deleted).toEqual([])
  })

  test('removed one and it STILL does not fit: tried once, no loop, only one snapshot was removed', async () => {
    ok(await op('cloud-keys-auto'))
    seed(5)
    cloud.forceStart.push(full, full)
    const r = refused(await op('cloud-backup-upload', { path: await archive('h'), manifest: MANIFEST }))
    expect(r.code).toBe('quota_full')
    expect(r.sentence).toContain('oldest backup was removed')
    expect(cloud.deleted).toEqual(['ab-seedsnapshot-0-aaaaaaaa'])
  })
})

describe('signed out: the destination falls back', () => {
  test('a Cloud that does not know this machine (no credential) is "logged-out" and GitHub is allowed again', async () => {
    const ask: CloudAsk = async () => ({ ok: false, code: 'not_paired', sentence: 'This machine is not connected to Agentistics Cloud.' })
    const d = await resolveDestinations({ toCloud: 'auto' }, ask)
    expect(d).toMatchObject({ cloud: false, reason: 'logged-out' })
  })
  test('a service that is down is the same (the daemon is the service, so this is the CLI without it)', async () => {
    expect(await resolveDestinations({ toCloud: 'auto' }, async () => null)).toMatchObject({ cloud: false, reason: 'logged-out' })
  })
  test('turned off never asks the Cloud', async () => {
    let asked = 0
    const d = await resolveDestinations({ toCloud: 'off' }, async () => { asked++; return null })
    expect(d).toMatchObject({ cloud: false, reason: 'off' })
    expect(asked).toBe(0)
  })
  test('a live credential with the key here is Cloud; a missing local key is "waiting-for-key"', async () => {
    const live = (local: boolean): CloudAsk => async () => ({ ok: true, connected: true, flowBackup: true, local, cloud: true })
    expect(await resolveDestinations({ toCloud: 'auto' }, live(true))).toMatchObject({ cloud: true, github: false })
    expect(await resolveDestinations({ toCloud: 'auto' }, live(false))).toMatchObject({ cloud: false, reason: 'waiting-for-key', github: false })
  })
  test('the Cloud revoked this machine: status says connected:false and the fallback follows', async () => {
    ok(await op('cloud-keys-auto'))
    cloud.revoked = true
    expect(await op('cloud-keys-status')).toMatchObject({ ok: true, connected: false })
    cloud.revoked = false
    cloud.flowBackup = false
    expect(await op('cloud-keys-status')).toMatchObject({ ok: true, connected: true, flowBackup: false })
  })
})
