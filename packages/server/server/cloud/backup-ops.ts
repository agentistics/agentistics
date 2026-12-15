/**
 * cloud/backup-ops.ts — what the SERVICE does for `agentop cloud keys …`, `agentop backup --to cloud`
 * and `agentop restore cloud` (vault/ops.ts dispatches the `cloud-keys-*` and `cloud-backup-*` ops here).
 * Only the service opens the sealed keys and credential, so sealing, upload, unwrap and download all run
 * here; a reply carries only what a person is shown — never a word, a key, a DEK or a token. The two
 * things that DO pass through are the typed recovery words (in, once, to open the wrap) and the NEW words
 * of a setup (out, once, to be written down), exactly as `recovery-begin` does for the vault.
 *
 * ## The confirmation (known limit of PV.4b: vault.sock is reachable by any same-user process)
 * Opening the socket is not consent to send a copy of everything the backup holds to a server. The
 * FIRST upload, and every upload after the destination changes (another Cloud, workspace or backup key),
 * needs `cloud-backup-confirm` — the vault's own step-up (`requireVaultStepUp`: authenticator code +
 * presence gesture, fresh) — and records what was confirmed inside the sealed state. A scheduled run
 * works under that standing choice and, when the destination moved, refuses in words instead of asking.
 */
import { cloudFetch } from './capped-body'
import { hostname } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { MachineClient, PairingRequiredError, type CloudFetch } from './client'
import { BackupApi, BackupApiError } from './backup-api'
import {
  autoSetup, backupKeyOf, beginSetup, commitSetup, wordsBegin, wordsConfirm, describeKeysError, keysStatus, readBackupState, recoverKeys, senderOf, writeBackupState,
  type BackupState,
} from './backup-keys'
import { downloadSnapshot, pinsFrom, snapshotKindOf, unwrapSnapshot, uploadSnapshot, type SnapshotFiles, type SnapshotManifest } from './backup-snapshot'
import { oldestToRemove, wordsNotice, type OwnSnapshot } from './backup-mode'
import { loadCredential, type SealedStore } from './identity'
import { passkeyBegin, passkeyList, passkeyPaste, passkeyPoll, passkeyRemove, type PasskeyDeps } from './backup-keys'
import type { CloudReply } from './ops'

export const CLOUD_BACKUP_OPS = [
  'cloud-keys-status', 'cloud-keys-setup-begin', 'cloud-keys-setup-commit', 'cloud-keys-recover',
  'cloud-backup-confirm', 'cloud-backup-upload', 'cloud-backup-list', 'cloud-backup-download', 'cloud-backup-notices',
  // PV.9c: the key born at sign-in, its words, and the bookkeeping of the unsaved-words toast.
  'cloud-keys-auto', 'cloud-keys-words-begin', 'cloud-keys-words-confirm', 'cloud-keys-words-toasted',
  // PV.7b: the recovery passkey (register / unlock / test, list, remove).
  'cloud-passkey-begin', 'cloud-passkey-poll', 'cloud-passkey-paste', 'cloud-passkey-list', 'cloud-passkey-remove',
] as const
export type CloudBackupOp = (typeof CLOUD_BACKUP_OPS)[number]
export const isCloudBackupOp = (op: unknown): op is CloudBackupOp => (CLOUD_BACKUP_OPS as readonly unknown[]).includes(op)

export interface CloudBackupDeps {
  store: SealedStore
  files: SnapshotFiles
  fetch?: CloudFetch
  now?: () => number
  sleep?: (ms: number) => Promise<unknown>
  log?: (line: string) => void
  /** Downloads may only be written under this directory (the service is reachable by any same-user process). */
  destRoot?: string
  /** The vault's step-up for `cloud-backup-confirm`; absent = refuse (fail closed). */
  confirm?: (header: Record<string, unknown>) => Promise<{ ok: true } | { ok: false; code: string; sentence: string }>
}

const refuse = (code: string, sentence: string): CloudReply => ({ ok: false, code, sentence })
const NOT_PAIRED = 'This machine is not connected to Agentistics Cloud. Run `agentop cloud login` first.'
const NO_LOCAL_KEY = 'This machine does not have your backup key. Run `agentop cloud keys setup` (first device) or `agentop cloud keys recover` (you already have one).'
const str = (v: unknown, max = 4096): v is string => typeof v === 'string' && v.length > 0 && v.length <= max

/** What the person confirms: the Cloud, the workspace and the backup key that will hold their backups. */
export const destinationOf = (cloudUrl: string, workspaceId: string, fingerprint: string): string => `${cloudUrl}|${workspaceId}|${fingerprint}`

export async function handleCloudBackupOp(op: CloudBackupOp, header: Record<string, unknown>, deps: CloudBackupDeps): Promise<CloudReply> {
  const { store } = deps
  const log = deps.log ?? (() => {})
  const credential = await loadCredential(store).catch(() => null)
  if (!credential) return refuse('not_paired', NOT_PAIRED)
  const fetchImpl = deps.fetch ?? cloudFetch
  const client = new MachineClient({ cloudUrl: credential.cloudUrl, store, fetch: fetchImpl, ...(deps.now ? { now: deps.now } : {}) })
  const api = new BackupApi({ client, fetchPart: fetchImpl, ...(deps.sleep ? { sleep: deps.sleep } : {}) })
  const failure = (e: unknown): CloudReply => describeKeysError(e) ?? refuse('unreachable', `The Cloud at ${credential.cloudUrl} could not be reached.`)

  try {
    switch (op) {
      case 'cloud-keys-status': return await status(store, api, client, credential)
      case 'cloud-keys-auto': return await autoSetup(store, api, { cloudUrl: credential.cloudUrl, workspaceId: credential.workspaceId }, deps.now?.())
      case 'cloud-keys-words-begin': {
        // The words are the equivalent of the key: they leave the vault only behind the vault's own gesture.
        if (!deps.confirm) return refuse('refused', 'The vault service cannot ask for your confirmation here.')
        const g = await deps.confirm(header)
        if (!g.ok) return g
        return await wordsBegin(store, deps.now?.())
      }
      case 'cloud-keys-words-confirm': {
        if (!str(header.handle, 64) || !Array.isArray(header.typed) || header.typed.length !== 3 || !header.typed.every((w) => str(w, 32))) return refuse('bad-request', 'bad request')
        return await wordsConfirm(store, header.handle, header.typed as string[], deps.now?.())
      }
      case 'cloud-keys-words-toasted': {
        const st = await readBackupState(store)
        if (st?.pendingWords) await writeBackupState(store, { ...st, wordsToastAt: new Date((deps.now ?? Date.now)()).toISOString() })
        return { ok: true }
      }
      case 'cloud-passkey-begin':
      case 'cloud-passkey-poll':
      case 'cloud-passkey-paste':
      case 'cloud-passkey-list':
      case 'cloud-passkey-remove': {
        const now = deps.now ?? Date.now
        const pd: PasskeyDeps = {
          store, api, client, now, where: { cloudUrl: credential.cloudUrl, workspaceId: credential.workspaceId },
          ...(deps.confirm ? { confirm: deps.confirm } : {}),
          // An external key opened by a passkey: the same standing choice as one opened by the words.
          onAdopted: async (st) => { if (deps.confirm) await writeBackupState(store, { ...st, confirmed: { destination: destinationOf(credential.cloudUrl, credential.workspaceId, st.backupKey.fingerprint), at: new Date(now()).toISOString() } }) },
        }
        if (op === 'cloud-passkey-begin') return await passkeyBegin(header, pd)
        if (op === 'cloud-passkey-poll') return await passkeyPoll(header, pd)
        if (op === 'cloud-passkey-paste') return await passkeyPaste(header, pd)
        if (op === 'cloud-passkey-list') return await passkeyList(pd)
        return await passkeyRemove(header, pd)
      }
      case 'cloud-keys-setup-begin': return await beginSetup(store, api, deps.now?.())
      case 'cloud-keys-setup-commit': {
        if (!str(header.handle, 64) || !Array.isArray(header.typed) || header.typed.length !== 3 || !header.typed.every((w) => str(w, 32))) return refuse('bad-request', 'bad request')
        return await commitSetup(store, api, header.handle, header.typed as string[], deps.now?.())
      }
      case 'cloud-keys-recover': {
        const w = header.words
        if (!(str(w, 1024) || (Array.isArray(w) && w.length <= 48 && w.every((x) => str(x, 32))))) return refuse('bad-request', 'bad request')
        // An external key: from here on the person's data goes to a key that did not originate on this machine, so the
        // vault's gesture is asked in THIS step (one moment of attention, not two). Absent only in tests that stub it.
        if (deps.confirm) {
          const g = await deps.confirm(header)
          if (!g.ok) return g
        }
        const r = await recoverKeys(store, api, w as string | string[])
        if (r.ok && deps.confirm) {
          const st = await readBackupState(store)
          if (st) await writeBackupState(store, { ...st, confirmed: { destination: destinationOf(credential.cloudUrl, credential.workspaceId, st.backupKey.fingerprint), at: new Date((deps.now ?? Date.now)()).toISOString() } })
        }
        return r
      }
    }

    // Listing and warnings need only the login, not the key: a machine that lost the others can see what is there first.
    if (op === 'cloud-backup-list') return await list(header, api, client)
    if (op === 'cloud-backup-notices') return await notices(header, api)

    const state = await readBackupState(store)
    if (!state) return refuse('no_local_key', NO_LOCAL_KEY)
    const dest = destinationOf(credential.cloudUrl, credential.workspaceId, state.backupKey.fingerprint)

    switch (op) {
      case 'cloud-backup-confirm': {
        if (!deps.confirm) return refuse('refused', 'The vault service cannot ask for your confirmation here.')
        const g = await deps.confirm(header)
        if (!g.ok) return g
        const next: BackupState = { ...state, confirmed: { destination: dest, at: new Date((deps.now ?? Date.now)()).toISOString() } }
        await writeBackupState(store, next)
        return { ok: true, destination: credential.cloudUrl, workspaceId: credential.workspaceId, fingerprint: state.backupKey.fingerprint }
      }
      case 'cloud-backup-upload': return await upload(header, state, dest, credential.cloudUrl, api, client, deps, log)
      case 'cloud-backup-download': {
        if (deps.destRoot && str(header.destDir, 4096)) {
          const rel = relative(resolve(deps.destRoot), resolve(header.destDir))
          if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return refuse('bad-request', 'A Cloud backup is only restored into the agentop backups folder.')
        }
        return await download(header, state, api, deps.files, log)
      }
    }
  } catch (e) {
    return failure(e)
  }
}

async function upload(
  h: Record<string, unknown>, state: BackupState, dest: string, cloudUrl: string, api: BackupApi, client: MachineClient, deps: CloudBackupDeps, log: (l: string) => void,
): Promise<CloudReply> {
  if (!str(h.path, 4096) || (h.bundlePath !== undefined && !str(h.bundlePath, 4096))) return refuse('bad-request', 'bad request')
  const m = (h.manifest ?? {}) as Record<string, unknown>
  if (state.confirmed?.destination !== dest) {
    return refuse(state.confirmed ? 'destination_changed' : 'unconfirmed', state.confirmed
      ? `Your backups were confirmed for another destination than ${cloudUrl}. Run \`agentop backup --to cloud --confirm\` to confirm this one.`
      : `Backups have not been confirmed to leave this machine for ${cloudUrl} yet. Run \`agentop backup --to cloud --confirm\`.`)
  }
  const sender = senderOf(state)
  const common = { files: deps.files, api, sender, backupPublicKey: backupKeyOf(state).publicKey, log, ...(deps.now ? { now: deps.now } : {}), ...(deps.sleep ? { sleep: deps.sleep } : {}) }

  // The vault bundle first, so the archive's manifest can name it; a failed bundle is said and never fails the backup.
  let vaultBundle: string | null = null
  let bundleNote: string | undefined
  if (typeof h.bundlePath === 'string') {
    const b = await uploadSnapshot(common, { kind: 'vb', path: h.bundlePath, manifest: { kind: 'vault-bundle', createdAt: String(m.createdAt ?? new Date().toISOString()), hostname: String(m.hostname ?? hostname()), name: 'vault-bundle.json' } })
    if (b.ok) vaultBundle = b.snapshotId
    else bundleNote = `the vault bundle was not uploaded: ${b.reason}`
  }
  const manifest: Omit<SnapshotManifest, 'v' | 'bytes' | 'sha256' | 'name'> & { name?: string } = {
    kind: 'agentop-backup',
    createdAt: String(m.createdAt ?? new Date().toISOString()),
    hostname: String(m.hostname ?? hostname()),
    ...(typeof m.name === 'string' && m.name ? { name: m.name } : {}),
    ...(typeof m.agentopVersion === 'string' ? { agentopVersion: m.agentopVersion } : {}),
    ...(Array.isArray(m.layers) ? { layers: m.layers.map(String) } : {}),
    ...(Array.isArray(m.harnesses) ? { harnesses: m.harnesses.map(String) } : {}),
    ...(typeof m.sessions === 'number' ? { sessions: m.sessions } : {}),
    vaultBundle,
  }
  let r = await uploadSnapshot(common, { kind: 'ab', path: h.path, manifest })
  let freed: string | null = null
  if (!r.ok && r.status === 413 && r.code === 'quota_exceeded') {
    // L9: "up to 15 days or 2 GB, whichever comes first". Remove THIS machine's oldest snapshot (never below three of
    // its own) and try ONCE more; if it still does not fit, the backup stays on the disk and the person is told.
    freed = await freeOldest(api, client, log)
    if (freed) r = await uploadSnapshot(common, { kind: 'ab', path: h.path, manifest })
  }
  if (!r.ok) {
    if (r.status === 413 && r.code === 'quota_exceeded') return { ...refuse('quota_full', `${r.reason}${freed ? ' This computer\'s oldest backup was removed and it still did not fit.' : ''} It stays on this disk only.`), ...(freed ? { removed: freed } : {}) }
    return refuse(r.retryable ? 'upload_failed' : 'refused', r.reason)
  }
  return { ok: true, snapshotId: r.snapshotId, bytes: r.bytes, sealedBytes: r.sealedBytes, vaultBundle, ...(freed ? { removedOldest: freed } : {}), ...(bundleNote ? { bundleNote } : {}) }
}

/** The oldest of this machine's own snapshots goes (never below the floor). Returns its id, or null when nothing may go. */
async function freeOldest(api: BackupApi, client: MachineClient, log: (l: string) => void): Promise<string | null> {
  const [res, self] = await Promise.all([api.listBackups(), client.getMachine()])
  const own: OwnSnapshot[] = res.backups.filter(b => b.machineId === self.id && snapshotKindOf(b.id) === 'ab').map(b => ({ id: b.id, committedAt: b.committedAt }))
  const victim = oldestToRemove(own)
  if (!victim) { log('cloud backup: the Cloud is full and this computer has no more than its three newest backups there: nothing was removed.'); return null }
  await api.deleteBackup(victim.id)
  log(`cloud backup: the Cloud is full: removed this computer's oldest backup (${victim.id}) to make room.`)
  return victim.id
}

/** Everything the CLI/daemon/UI need to decide where a backup goes and what to say about the words. Never a secret. */
async function status(store: SealedStore, api: BackupApi, client: MachineClient, credential: { cloudUrl: string; workspaceId: string }): Promise<CloudReply> {
  const k = await keysStatus(store, api)
  // The Cloud no longer accepts this machine's credential (logout elsewhere, machine removed, invalid_grant).
  if (!k.ok && k.code === 'pairing_required') return { ok: true, connected: false, cloudUrl: credential.cloudUrl, local: false, cloud: false, fingerprint: null, confirmedDestination: null }
  if (!k.ok) return k
  let flowBackup = true
  let plan: unknown = null
  try {
    const m = await client.getMachine()
    flowBackup = m.flows?.backup !== false
    plan = m.plan ?? null
  } catch (e) {
    // The Cloud no longer accepts this machine's credential (logout elsewhere, machine removed, invalid_grant).
    if (e instanceof PairingRequiredError) return { ok: true, connected: false, cloudUrl: credential.cloudUrl, local: k.local, cloud: false, fingerprint: null, confirmedDestination: null }
    // Unreachable: the Cloud is not told it is off; the caller keeps what it knew.
  }
  const st = await readBackupState(store).catch(() => null)
  const pending = !!st?.pendingWords
  return {
    ...k, connected: true, cloudUrl: credential.cloudUrl, workspaceId: credential.workspaceId, flowBackup, plan,
    origin: st?.origin ?? null,
    waitingForKey: !k.local && k.cloud,
    wordsPending: pending,
    wordsSince: st?.pendingWords?.createdAt ?? null,
    wordsToastAt: st?.wordsToastAt ?? null,
    wordsNotice: wordsNotice({ pending, passkey: st?.recoveryPasskey }),
  }
}

async function list(h: Record<string, unknown>, api: BackupApi, client: MachineClient): Promise<CloudReply> {
  const machine = str(h.machine, 128) ? h.machine : undefined
  const [res, self] = await Promise.all([api.listBackups(machine), client.getMachine()])
  const mine = (s: { id: string }) => snapshotKindOf(s.id) === 'ab'
  return {
    ok: true,
    machineId: self.id,
    backups: res.backups.filter(mine),
    recoverable: res.recoverable.filter(mine),
    overQuota: res.overQuota,
  }
}

async function download(h: Record<string, unknown>, state: BackupState, api: BackupApi, files: SnapshotFiles, log: (l: string) => void): Promise<CloudReply> {
  if (!str(h.snapshotId, 64) || !str(h.destDir, 4096)) return refuse('bad-request', 'bad request')
  const snapshotId = h.snapshotId
  if (snapshotKindOf(snapshotId) !== 'ab') return refuse('bad-request', 'That is not a backup this version restores.')
  const key = await api.getBackupKey()
  if (!key) return refuse('not_set', 'You have no backup key in the Cloud.')
  if (key.fingerprint !== state.backupKey.fingerprint) return refuse('key_mismatch', 'The backup key in the Cloud is not the one this machine holds. Run `agentop cloud keys recover` again after removing the local copy.')
  const bk = backupKeyOf(state)
  const pins = pinsFrom(key, bk.privateKey)

  const unlockSnapshot = async (id: string) => {
    const detail = await api.getBackup(id) // 402 upgrade_required = the Free recovery window, said in the Cloud's own sentence
    const dek = unwrapSnapshot(detail, bk.privateKey, pins)
    return { detail, dek }
  }
  const main = await unlockSnapshot(snapshotId)
  if (!main.dek.ok) return refuse('foreign_sender', main.dek.reason)
  try {
    const got = await downloadSnapshot(files, api, main.detail, main.dek.dek, h.destDir, log)
    const warnings = main.dek.warning ? [main.dek.warning] : []
    let bundlePath: string | null = null
    if (got.manifest.vaultBundle) {
      try {
        const vb = await unlockSnapshot(got.manifest.vaultBundle)
        if (!vb.dek.ok) warnings.push(`the vault bundle was not restored: ${vb.dek.reason}`)
        else {
          try {
            const b = await downloadSnapshot(files, api, vb.detail, vb.dek.dek, join(h.destDir, '.bundle'), log)
            // The restore finds the bundle beside the archive, under this exact name.
            bundlePath = `${got.path}.vault-bundle.json`
            await files.moveInto(b.path, bundlePath)
            if (vb.dek.warning) warnings.push(vb.dek.warning)
          } finally { vb.dek.dek.fill(0) }
        }
      } catch (e) {
        warnings.push(`the vault bundle was not restored: ${e instanceof BackupApiError ? e.sentence : 'it could not be downloaded'}`)
      }
    }
    return { ok: true, path: got.path, bundlePath, manifest: { createdAt: got.manifest.createdAt, hostname: got.manifest.hostname, layers: got.manifest.layers ?? [], harnesses: got.manifest.harnesses ?? [], sessions: got.manifest.sessions ?? 0, bytes: got.manifest.bytes }, warnings }
  } finally { main.dek.dek.fill(0) }
}

async function notices(h: Record<string, unknown>, api: BackupApi): Promise<CloudReply> {
  const all = []
  let cursor: string | undefined
  for (let page = 0; page < 5; page++) {
    const r = await api.notices(100, cursor, h.include === 'machine_paired' ? 'machine_paired' : undefined)
    all.push(...r.notices)
    if (!r.nextCursor) break
    cursor = r.nextCursor
  }
  if (h.markRead === true && h.include === undefined) for (const n of all) await api.readNotice(n.id).catch(() => {})
  return { ok: true, notices: all }
}

