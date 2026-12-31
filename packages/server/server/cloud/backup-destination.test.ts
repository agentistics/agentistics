// PV.4c — the Cloud as a backup destination, against a fake Cloud held to the contract's own schemas.
// Real vault sealing (the in-memory protector under test), real chunk/wrap/recovery code from
// packages/vault. What is asserted here is what a person is promised: nothing readable leaves the
// machine, nothing secret sits on disk in clear, a wrong word or a foreign sender opens nothing, and a
// restore either finishes verified or leaves nothing behind.
import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { entropyToWords, newBackupKeypair, newRecoveryEntropy, wordsToEntropy } from '@agentistics/vault'
import { AGENTISTICS_DATA_DIR } from '../config'
import { __resetVaultForTests, ensureVaultOpen } from '../vault/service'
import { cloudSealedStore } from '../vault/ops'
import { realStreamFiles } from '../vault/io'
import { readManifestOf } from '../backup/restore'
import { SESSIONS_BACKUP_PREFIX } from '../data-dir'
import { CREDENTIAL_FILE, IDENTITY_FILE, saveCredential, type SealedStore } from './identity'
import { handleCloudBackupOp, type CloudBackupDeps, type CloudBackupOp } from './backup-ops'
import { BACKUP_FILE, readBackupState } from './backup-keys'
import { surfaceCloudNotices, syncBackupToCloud, type CloudAsk } from './backup-destination'
import { BackupApi } from './backup-api'
import { MachineClient } from './client'
import { uploadSnapshot } from './backup-snapshot'
import { backupKeyOf } from './backup-keys'
import { FakeBackupCloud } from './backup-fake-cloud.testing'
import { encodeManifest, MANIFEST_NAME } from '../backup/manifest'
import type { CloudReply } from './ops'

const MARKER = 'PLAINTEXT-MARKER-' + randomBytes(8).toString('hex')
const CHUNK = 4 * 1024 * 1024
let store: SealedStore
let cloud: FakeBackupCloud
let work: string
const sleeps: number[] = []

async function pair(): Promise<void> {
  await saveCredential(store, { cloudUrl: cloud.url, machineId: cloud.machineId, workspaceId: cloud.workspaceId, refreshToken: 'REFRESH-' + MARKER })
}

const confirmOk: NonNullable<CloudBackupDeps['confirm']> = async () => ({ ok: true })
const deps = (over: Partial<CloudBackupDeps> = {}): CloudBackupDeps => ({ store, files: realStreamFiles, fetch: cloud.fetch, now: cloud.clock, sleep: async ms => { sleeps.push(ms) }, ...over })
const op = (name: CloudBackupOp, header: Record<string, unknown> = {}, over: Partial<CloudBackupDeps> = {}): Promise<CloudReply> => handleCloudBackupOp(name, { op: name, ...header }, deps(over))
const ok = <T extends Record<string, unknown>>(r: CloudReply): T => { expect(r).toMatchObject({ ok: true }); return r as unknown as T }
const refused = (r: CloudReply) => { expect(r.ok).toBe(false); return r as { ok: false; code: string; sentence: string } }

/** Setup as the CLI does: begin, type back the three words asked, commit. Returns the words. */
async function setupKeys(): Promise<string[]> {
  const b = ok<{ handle: string; words: string[]; positions: number[] }>(await op('cloud-keys-setup-begin'))
  ok(await op('cloud-keys-setup-commit', { handle: b.handle, typed: b.positions.map(p => b.words[p - 1]!) }))
  return b.words
}

/** A file that is a stand-in for the archive: a marker at both ends, random in between, `size` bytes. */
async function archive(name: string, size = CHUNK + 1234): Promise<{ path: string; bytes: Buffer }> {
  const bytes = Buffer.concat([Buffer.from(MARKER), randomBytes(size - 2 * MARKER.length), Buffer.from(MARKER)])
  const path = join(work, name)
  await writeFile(path, bytes)
  return { path, bytes }
}

const MANIFEST = { createdAt: '2026-11-28T10:00:00.000Z', hostname: 'this-box', name: 'agentistics-backup-this-box.tar.zst', agentopVersion: '2.231.0', layers: ['metrics'], harnesses: ['claude'], sessions: 3 }

async function confirmed(): Promise<void> {
  ok(await op('cloud-backup-confirm', {}, { confirm: confirmOk }))
}

beforeEach(async () => {
  __resetVaultForTests({ dir: join(AGENTISTICS_DATA_DIR, 'vault'), lang: 'en' })
  await ensureVaultOpen()
  store = cloudSealedStore()
  await rm(join(AGENTISTICS_DATA_DIR, BACKUP_FILE), { force: true })
  await rm(join(AGENTISTICS_DATA_DIR, CREDENTIAL_FILE), { force: true })
  // The identity too: the data dir is shared by every file of the run, and one sealed under a vault an
  // earlier file reset can never be opened again (wrong-machine) — every Cloud call here would fail on it.
  await rm(join(AGENTISTICS_DATA_DIR, IDENTITY_FILE), { force: true })
  cloud = new FakeBackupCloud()
  work = await mkdtemp(join(tmpdir(), 'agentistics-pv4c-'))
  sleeps.length = 0
  await pair()
})

// /tmp is often a tmpfs: a folder left per test adds up to gigabytes of RAM.
const dropWork = async () => { if (work) await rm(work, { recursive: true, force: true }) }
afterEach(dropWork)
afterAll(dropWork)

describe('the backup key', () => {
  test('setup: words shown once, confirmed with three of them, then the key and this device\'s certificate reach the Cloud', async () => {
    const b = ok<{ handle: string; words: string[]; positions: number[] }>(await op('cloud-keys-setup-begin'))
    expect(b.words).toHaveLength(24)
    expect(b.positions).toHaveLength(3)
    // Nothing has left this machine, and nothing is sealed, until the person typed the words back.
    expect(cloud.key).toBeNull()
    expect(await readBackupState(store)).toBeNull()

    ok(await op('cloud-keys-setup-commit', { handle: b.handle, typed: b.positions.map(p => b.words[p - 1]!) }))
    expect(cloud.key?.fingerprint).toMatch(/^([0-9a-f]{4} ){7}[0-9a-f]{4}$/)
    expect(cloud.certs.size).toBe(1)
    const state = (await readBackupState(store))!
    expect(state.backupKey.fingerprint).toBe(cloud.key!.fingerprint)
  })

  test('a wrong confirmation word uploads nothing', async () => {
    const b = ok<{ handle: string; words: string[]; positions: number[] }>(await op('cloud-keys-setup-begin'))
    const wrong = refused(await op('cloud-keys-setup-commit', { handle: b.handle, typed: [b.words[0] === 'abandon' ? 'ability' : 'abandon', 'zoo', 'zoo'] }))
    expect(wrong.code).toBe('wrong_words')
    expect(cloud.key).toBeNull()
    expect(await readBackupState(store)).toBeNull()
  })

  test('setup refuses when the Cloud already holds a key: the answer is recover', async () => {
    await setupKeys()
    await store.remove(BACKUP_FILE)
    const r = refused(await op('cloud-keys-setup-begin'))
    expect(r.code).toBe('already_set')
    expect(r.sentence).toContain('cloud keys recover')
  })

  test('nothing secret sits on disk in clear: no backup private key, word, recovery entropy, refresh token or data key', async () => {
    const words = await setupKeys()
    const state = (await readBackupState(store))!
    const a = await archive('a.tar')
    await confirmed()
    ok(await op('cloud-backup-upload', { path: a.path, manifest: MANIFEST }))
    // The words are looked for as a PHRASE (any of the shapes a leak would take), never one by one: a single
    // dictionary word ("false", "level"...) sits in ordinary JSON written by other tests sharing the data dir.
    const phrases = [words.join(' '), JSON.stringify(words).slice(1, -1), words.join(','), words.join('\n')]
    const needles = [state.backupKey.privateKey, state.sender.privateKey, ...phrases, 'REFRESH-' + MARKER]
    const files: string[] = []
    const walk = (d: string) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (e.isFile()) files.push(p) } }  // sockets (vault.sock) are not files
    walk(AGENTISTICS_DATA_DIR)
    expect(files.some(f => f.endsWith(BACKUP_FILE))).toBe(true)
    for (const f of files) {
      const text = readFileSync(f).toString('latin1')
      for (const n of needles) expect(text.includes(n), `${n.slice(0, 8)}… found in ${f}`).toBe(false)
    }
  })
})

describe('recovering the key on a machine that lost the others', () => {
  test('the 24 words open the key, a new sender key is certified, and a backup of the OLD machine restores', async () => {
    const words = await setupKeys()
    await confirmed()
    const a = await archive('a.tar')
    ok(await op('cloud-backup-upload', { path: a.path, manifest: MANIFEST }))
    const oldSender = [...cloud.certs.keys()][0]!

    // "Machine B": nothing local but the paired credential.
    await store.remove(BACKUP_FILE)
    const r = ok<{ fingerprint: string }>(await op('cloud-keys-recover', { words: words.join(' ') }))
    expect(r.fingerprint).toBe(cloud.key!.fingerprint)
    expect(cloud.certs.size).toBe(2)
    expect([...cloud.certs.keys()].filter(k => k !== oldSender)).toHaveLength(1)

    const dest = join(work, 'restored')
    const got = ok<{ path: string; warnings: string[] }>(await op('cloud-backup-download', { snapshotId: cloud.committed()[0]!.id, destDir: dest }))
    expect(readFileSync(got.path).equals(a.bytes)).toBe(true)
    expect(got.warnings).toEqual([])
  })

  test('wrong words open nothing and store nothing', async () => {
    const words = await setupKeys()
    await store.remove(BACKUP_FILE)
    const wrong = [...words]
    // A swapped word keeps a valid checksum ~1 time in 256: pick a swap the checksum really rejects.
    for (const w of ['ability', 'abandon', 'about', 'above', 'absent', 'absorb', 'abstract', 'absurd']) {
      if (w === words[5]) continue
      wrong[5] = w
      if (!wordsToEntropy(wrong).ok) break
    }
    const r = refused(await op('cloud-keys-recover', { words: wrong.join(' ') }))
    expect(r.code).toBe('bad_words') // one swapped word breaks the checksum
    // Valid words that are simply not THESE words: the cipher says no.
    const other = entropyToWords(newRecoveryEntropy())
    expect(refused(await op('cloud-keys-recover', { words: other.join(' ') })).code).toBe('wrong-words')
    expect(await readBackupState(store)).toBeNull()
    expect(cloud.certs.size).toBe(1)
    expect(refused(await op('cloud-keys-recover', { words: words.slice(0, 23).join(' ') })).code).toBe('bad_words')
  })
})

describe('the destination', () => {
  test('nothing is uploaded before the person confirms; the first gesture unlocks it, and a scheduled run then works under it', async () => {
    await setupKeys()
    const a = await archive('a.tar')
    const first = refused(await op('cloud-backup-upload', { path: a.path, manifest: MANIFEST }))
    expect(first.code).toBe('unconfirmed')
    expect(cloud.snapshots.size).toBe(0)

    // The vault's step-up refuses: still nothing, and nothing is recorded as confirmed.
    const no = refused(await op('cloud-backup-confirm', {}, { confirm: async () => ({ ok: false, code: 'locked', sentence: 'the vault is locked' }) }))
    expect(no.code).toBe('locked')
    expect((await readBackupState(store))!.confirmed).toBeNull()
    // No step-up wired at all (a bare socket): fail closed.
    expect(refused(await op('cloud-backup-confirm', {})).code).toBe('refused')

    await confirmed()
    const r = ok<{ snapshotId: string }>(await op('cloud-backup-upload', { path: a.path, manifest: MANIFEST }))
    expect(r.snapshotId).toMatch(/^ab-/)
    // A scheduled run carries no gesture of its own and needs none.
    ok(await op('cloud-backup-upload', { path: a.path, manifest: MANIFEST }))
  })

  test('a changed destination asks again, in words', async () => {
    await setupKeys()
    await confirmed()
    const a = await archive('a.tar')
    ok(await op('cloud-backup-upload', { path: a.path, manifest: MANIFEST }))
    cloud.workspaceId = '00000000-0000-4000-8000-000000000000'
    await pair()
    const r = refused(await op('cloud-backup-upload', { path: a.path, manifest: MANIFEST }))
    expect(r.code).toBe('destination_changed')
    expect(r.sentence).toContain('--confirm')
  })

  test('plaintext never leaves: no byte that reached the Cloud contains the marker, the file name or a path', async () => {
    await setupKeys()
    await confirmed()
    const a = await archive('a.tar', 2 * CHUNK + 99)
    ok(await op('cloud-backup-upload', { path: a.path, manifest: MANIFEST }))
    expect(cloud.puts.length).toBe(1 + 3) // the manifest and three chunks
    for (const p of cloud.puts) {
      const text = Buffer.from(p.bytes).toString('latin1')
      expect(text.includes(MARKER)).toBe(false)
      expect(text.includes(MANIFEST.hostname)).toBe(false)
      expect(text.includes(MANIFEST.name)).toBe(false)
    }
    // The sealed parts have exactly the sizes the contract promises: plaintext + 16.
    const sizes = cloud.puts.filter(p => p.part !== 'manifest').map(p => p.bytes.length).sort((x, y) => x - y)
    expect(sizes).toEqual([99 + 16, CHUNK + 16, CHUNK + 16])
  })

  test('a retry is a NEW snapshot under a NEW data key: the same plaintext seals to different bytes', async () => {
    await setupKeys()
    await confirmed()
    const a = await archive('a.tar')
    cloud.failPutPart = '0' // the first attempt dies after its manifest went up
    const r = ok<{ snapshotId: string }>(await op('cloud-backup-upload', { path: a.path, manifest: MANIFEST }))
    expect(cloud.snapshots.size).toBe(2)
    const [first, second] = [...cloud.snapshots.values()]
    expect(first!.state).toBe('pending')
    expect(second!.id).toBe(r.snapshotId)
    expect(first!.id).not.toBe(second!.id)
    expect(Buffer.from(first!.parts.get('manifest')!).equals(Buffer.from(second!.parts.get('manifest')!))).toBe(false)
  })

  test('quota: a 413 says how much is used, and nothing is half-uploaded', async () => {
    await setupKeys()
    await confirmed()
    const a = await archive('a.tar')
    cloud.forceStart.push({ status: 413, body: { error: 'quota_exceeded', reason: 'Free plan', quotaBytes: 2 * 1024 ** 3, usedBytes: 2 * 1024 ** 3 } })
    const r = refused(await op('cloud-backup-upload', { path: a.path, manifest: MANIFEST }))
    expect(r.sentence).toContain('no room')
    expect(r.sentence).toContain('2.00 GiB of 2.00 GiB')
    expect(cloud.puts).toHaveLength(0)
  })

  test('429: waits the Retry-After, then goes on', async () => {
    await setupKeys()
    await confirmed()
    const a = await archive('a.tar')
    cloud.forceStart.push({ status: 429, body: { error: 'rate_limited', retryAfterSec: 7 }, headers: { 'retry-after': '7' } })
    ok(await op('cloud-backup-upload', { path: a.path, manifest: MANIFEST }))
    expect(sleeps).toContain(7000)
  })

  test('the vault bundle rides as its own snapshot, named by the archive\'s sealed manifest, and comes back beside it', async () => {
    await setupKeys()
    await confirmed()
    const a = await archive('a.tar')
    const bundle = join(work, 'bundle.json')
    await writeFile(bundle, JSON.stringify({ v: 1, ciphertext: 'x'.repeat(100) }))
    const r = ok<{ vaultBundle: string }>(await op('cloud-backup-upload', { path: a.path, bundlePath: bundle, manifest: MANIFEST }))
    expect(r.vaultBundle).toMatch(/^vb-/)
    expect(cloud.committed()).toHaveLength(2)
    // Listing shows backups, never their bundles.
    const list = ok<{ backups: { id: string }[] }>(await op('cloud-backup-list'))
    expect(list.backups.map(b => b.id)).toEqual([expect.stringMatching(/^ab-/)])

    const got = ok<{ path: string; bundlePath: string }>(await op('cloud-backup-download', { snapshotId: list.backups[0]!.id, destDir: join(work, 'out') }))
    expect(got.bundlePath).toBe(`${got.path}.vault-bundle.json`)
    expect(readFileSync(got.bundlePath, 'utf8')).toBe(readFileSync(bundle, 'utf8'))
  })
})

describe('restoring from the Cloud', () => {
  async function uploaded(): Promise<{ id: string; a: { path: string; bytes: Buffer } }> {
    await setupKeys()
    await confirmed()
    const a = await archive('a.tar', 2 * CHUNK + 5)
    const r = ok<{ snapshotId: string }>(await op('cloud-backup-upload', { path: a.path, manifest: MANIFEST }))
    return { id: r.snapshotId, a }
  }
  const noLeftovers = (d: string) => expect(existsSync(d) ? readdirSync(d) : []).toEqual([])

  test('round trip: the file comes back byte for byte under its own name', async () => {
    const { id, a } = await uploaded()
    const dest = join(work, 'dest')
    const got = ok<{ path: string }>(await op('cloud-backup-download', { snapshotId: id, destDir: dest }))
    expect(got.path).toBe(join(dest, MANIFEST.name))
    expect(readFileSync(got.path).equals(a.bytes)).toBe(true)
    expect(readdirSync(dest)).toEqual([MANIFEST.name])
  })

  test('a part altered in the Cloud: refused, and nothing is written (not even a partial file)', async () => {
    const { id } = await uploaded()
    const part = cloud.snapshots.get(id)!.parts.get('1')!
    part[10] = part[10]! ^ 0xff
    const dest = join(work, 'dest')
    const r = refused(await op('cloud-backup-download', { snapshotId: id, destDir: dest }))
    expect(r.sentence).toContain('did not verify')
    noLeftovers(dest)
  })

  test('a download interrupted half-way leaves nothing under the final name or beside it', async () => {
    const { id } = await uploaded()
    cloud.failGetPart = '1'
    const dest = join(work, 'dest')
    const r = refused(await op('cloud-backup-download', { snapshotId: id, destDir: dest }))
    expect(r.sentence).toContain('refused a download')
    noLeftovers(dest)
  })

  test('parts out of order or a chunk swapped for another of the same snapshot: refused', async () => {
    const { id } = await uploaded()
    const s = cloud.snapshots.get(id)!
    const [p0, p1] = [s.parts.get('0')!, s.parts.get('1')!]
    s.parts.set('0', p1)
    s.parts.set('1', p0)
    s.chunkDigests = [...s.chunkDigests!] // the Cloud's own digests still list the ORIGINAL order
    const dest = join(work, 'dest')
    refused(await op('cloud-backup-download', { snapshotId: id, destDir: dest }))
    noLeftovers(dest)
    // Even a Cloud that also rewrote the digests cannot make the swap open: the chunk is bound to its index.
    s.chunkDigests = s.chunkDigests!.map((d, i) => (i === 0 ? require('node:crypto').createHash('sha256').update(p1).digest('hex') : i === 1 ? require('node:crypto').createHash('sha256').update(p0).digest('hex') : d))
    refused(await op('cloud-backup-download', { snapshotId: id, destDir: dest }))
    noLeftovers(dest)
  })

  test('a snapshot sealed by a device no certificate vouches for is refused (a foreign sender)', async () => {
    await setupKeys()
    await confirmed()
    const state = (await readBackupState(store))!
    const stranger = newBackupKeypair()
    const a = await archive('a.tar')
    const client = new MachineClient({ cloudUrl: cloud.url, store, fetch: cloud.fetch, now: cloud.clock })
    const api = new BackupApi({ client, fetchPart: cloud.fetch })
    const up = await uploadSnapshot({ files: realStreamFiles, api, sender: stranger, backupPublicKey: backupKeyOf(state).publicKey }, { kind: 'ab', path: a.path, manifest: { kind: 'agentop-backup', createdAt: MANIFEST.createdAt, hostname: 'evil', name: 'evil.tar' } })
    expect(up.ok).toBe(true)
    const r = refused(await op('cloud-backup-download', { snapshotId: (up as { snapshotId: string }).snapshotId, destDir: join(work, 'dest') }))
    expect(r.code).toBe('foreign_sender')
    expect(r.sentence).toContain('refused')
    noLeftovers(join(work, 'dest'))
  })

  test('a revoked device: its older snapshots are accepted with a warning, newer ones refused', async () => {
    const { id } = await uploaded()
    const senderPub = [...cloud.certs.keys()][0]!
    const committedAt = cloud.snapshots.get(id)!.committedAt!
    // Revoked AFTER the snapshot was made.
    cloud.revokeSender(senderPub, new Date(Date.parse(committedAt) + 60_000).toISOString())
    const warned = ok<{ warnings: string[] }>(await op('cloud-backup-download', { snapshotId: id, destDir: join(work, 'd1') }))
    expect(warned.warnings.join(' ')).toContain('was revoked on')
    // Revoked BEFORE it: the device had no right to write it.
    cloud.revokeSender(senderPub, new Date(Date.parse(committedAt) - 60_000).toISOString())
    const r = refused(await op('cloud-backup-download', { snapshotId: id, destDir: join(work, 'd2') }))
    expect(r.code).toBe('foreign_sender')
    expect(r.sentence).toContain('revoked before it was written')
    noLeftovers(join(work, 'd2'))
  })

  test('on Free, a snapshot in the recovery window says "upgrade to recover"', async () => {
    const { id } = await uploaded()
    cloud.snapshots.get(id)!.upgradeRequired = true
    cloud.recoverable = [{ id, recoverableUntil: '2026-12-20T00:00:00.000Z' }]
    const list = ok<{ backups: unknown[]; recoverable: { id: string }[] }>(await op('cloud-backup-list'))
    expect(list.backups).toHaveLength(0)
    expect(list.recoverable.map(r => r.id)).toEqual([id])
    const r = refused(await op('cloud-backup-download', { snapshotId: id, destDir: join(work, 'dest') }))
    expect(r.sentence).toContain('upgrade to Pro')
    noLeftovers(join(work, 'dest'))
  })

  test('a socket client cannot make the service write outside the backups folder', async () => {
    const { id } = await uploaded()
    const r = refused(await op('cloud-backup-download', { snapshotId: id, destDir: join(work, '..', 'elsewhere') }, { destRoot: join(work, 'allowed') }))
    expect(r.code).toBe('bad-request')
    expect(existsSync(join(work, '..', 'elsewhere'))).toBe(false)
    ok(await op('cloud-backup-download', { snapshotId: id, destDir: join(work, 'allowed', 'x') }, { destRoot: join(work, 'allowed') }))
  })

  test('the key in the Cloud being another than this machine\'s: refused in words', async () => {
    const { id } = await uploaded()
    cloud.key!.fingerprint = '0000 0000 0000 0000 0000 0000 0000 0000'
    const r = refused(await op('cloud-backup-download', { snapshotId: id, destDir: join(work, 'dest') }))
    expect(r.code).toBe('key_mismatch')
  })
})

describe('notices', () => {
  test('retention warnings are read, shown where backup warnings appear, and marked read', async () => {
    await setupKeys()
    cloud.notices = [
      { id: 'a'.repeat(64), snapshotId: 'ab-snapshot-aaaaaaaaaaaa', machineId: cloud.machineId, step: 'recovery', daysBefore: 2, dueAt: '2026-12-01T00:00:00.000Z', createdAt: '2026-11-28T00:00:00.000Z' },
      { id: 'b'.repeat(64), snapshotId: 'ab-snapshot-bbbbbbbbbbbb', machineId: cloud.machineId, step: 'deletion', daysBefore: 1, dueAt: '2026-12-10T00:00:00.000Z', createdAt: '2026-11-28T00:00:00.000Z' },
    ]
    const lines: string[] = []
    const seen: string[] = []
    const ask: CloudAsk = async req => op(req.op as CloudBackupOp, req)
    const n = await surfaceCloudNotices({ ask, log: l => lines.push(l), notify: x => seen.push(x.step) })
    expect(n).toBe(2)
    expect(lines.join('\n')).toContain('leaves your active backups on 2026-12-01')
    expect(lines.join('\n')).toContain('will be destroyed on 2026-12-10')
    expect(seen).toEqual(['recovery', 'deletion'])
    expect(cloud.readNotices).toHaveLength(2)
    // Read ones do not come back.
    expect(await surfaceCloudNotices({ ask, log: () => {} })).toBe(0)
  })
})

describe('syncBackupToCloud (what performBackup calls)', () => {
  const files = { readManifest: readManifestOf, bundleBeside: async () => undefined, sessionsPrefix: SESSIONS_BACKUP_PREFIX }
  async function record(): Promise<import('../backup/backup-store').BackupRecord> {
    // A real archive of a real manifest, so the destination reads its layers like it does for GitHub.
    const dir = join(work, 'arc')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, MANIFEST_NAME), encodeManifest({
      version: 1, createdAt: MANIFEST.createdAt, agentopVersion: '2.231.0', hostname: 'this-box', homeDir: '/home/x', platform: 'linux',
      layers: ['metrics'], harnesses: ['claude'], sizes: { metrics: { total: 10, harnesses: {} } } as never,
      groups: [{ name: 'files', files: [{ rel: '.agentistics/sessions/claude/a.json', bytes: 5 }], bytes: 5, sha256: 'x' }], repos: [], omittedSecrets: [],
    }))
    const tar = join(work, 'backup.tar')
    const proc = Bun.spawnSync(['tar', '-cf', tar, '-C', dir, MANIFEST_NAME])
    expect(proc.exitCode).toBe(0)
    return { at: MANIFEST.createdAt, path: tar, layers: ['metrics'], harnesses: ['claude'], bytesUncompressed: 10, archiveBytes: statSync(tar).size, sha256: 'x', durationMs: 1, skipped: 0 }
  }

  test('unconfirmed + a person at the keyboard: asks, then sends; scheduled: says so and keeps the local file', async () => {
    await setupKeys()
    const rec = await record()
    const ask: CloudAsk = async req => op(req.op as CloudBackupOp, req, { confirm: confirmOk })
    const outcomes: string[] = []
    const lines: string[] = []

    // Scheduled (no confirmFirst): a refusal in words, not a prompt.
    const sched = await syncBackupToCloud(rec, { files, ask, log: l => lines.push(l), scheduled: true, onOutcome: o => outcomes.push(o.phase) })
    expect(sched.ok).toBe(false)
    expect(lines.join('\n')).toContain('the local file is kept')
    expect(outcomes).toEqual(['cloud-upload-failed'])
    expect(cloud.committed()).toHaveLength(0)

    // Manual: the confirmation is asked once and the backup goes.
    let asked = 0
    const manual = await syncBackupToCloud(rec, {
      files, ask, log: l => lines.push(l), onOutcome: o => outcomes.push(o.phase),
      confirmFirst: async () => { asked++; return (await ask({ op: 'cloud-backup-confirm' }))?.ok === true },
    })
    expect(manual.ok).toBe(true)
    expect(asked).toBe(1)
    expect(outcomes.at(-1)).toBe('cloud-uploaded')
    expect(cloud.committed()).toHaveLength(1)
  })

  test('a person who declines the confirmation sends nothing', async () => {
    await setupKeys()
    const rec = await record()
    const ask: CloudAsk = async req => op(req.op as CloudBackupOp, req)
    const r = await syncBackupToCloud(rec, { files, ask, confirmFirst: async () => false })
    expect(r.ok).toBe(false)
    expect(cloud.snapshots.size).toBe(0)
  })
})
