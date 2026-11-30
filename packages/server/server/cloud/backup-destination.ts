/**
 * cloud/backup-destination.ts — the `cloud` destination of a backup, sibling of `syncBackupToGithub`.
 * Runs in whatever process took the backup (the CLI, or the daemon inside `agentop server`) and asks the
 * vault SERVICE to seal and send: only the service opens the sealed keys (see backup-ops.ts). It holds no
 * file or socket access of its own: the caller (cli-backup.ts) hands it `ask` and `files`.
 *
 * The same archive and manifest as the other destinations; nothing here touches the local copy.
 */
import { basename } from 'node:path'
import type { BackupLayer } from '../backup/backup-plan'
import type { CloudReply } from './ops'

/** One request to the service, or to this very process when it IS the service (the scheduled run). */
export type CloudAsk = (req: { op: string } & Record<string, unknown>, o?: { onLine?: (l: string) => void }) => Promise<CloudReply | null>

/** What of a finished backup is read before it is sent. */
export interface CloudSyncFiles {
  readManifest(path: string): Promise<
    | { ok: false; reason: string }
    | { ok: true; manifest: { createdAt: string; hostname: string; agentopVersion: string; layers: BackupLayer[]; harnesses: string[]; groups: { files: { rel: string }[] }[] } }
  >
  /** The vault bundle beside the archive, when there is one. */
  bundleBeside(path: string): Promise<string | undefined>
  /** Home-relative prefix of the consolidated sessions inside an archive. */
  sessionsPrefix: string
}

export interface CloudSyncOptions {
  ask: CloudAsk
  files: CloudSyncFiles
  log?: (line: string) => void
  scheduled?: boolean
  /** Called when the destination is not confirmed yet; resolves true once the person confirmed it. Absent (a scheduled run): refuse in words. */
  confirmFirst?: () => Promise<boolean>
  onOutcome?: (n: { phase: 'cloud-uploaded' | 'cloud-upload-failed' | 'cloud-full'; layers: BackupLayer[]; scheduled: boolean; reason?: string; tag?: string }) => void
}

export type CloudSyncResult = { ok: true; snapshotId: string } | { ok: false; reason: string }

export async function syncBackupToCloud(record: { path: string; layers: BackupLayer[] }, opts: CloudSyncOptions): Promise<CloudSyncResult> {
  const { ask } = opts
  const log = opts.log ?? (() => {})
  const scheduled = opts.scheduled ?? false
  const fail = (reason: string): CloudSyncResult => {
    log(`cloud backup FAILED: ${reason}`)
    log(`cloud backup: the local file is kept: ${record.path}`)
    opts.onOutcome?.({ phase: 'cloud-upload-failed', layers: record.layers, scheduled, reason })
    return { ok: false, reason }
  }

  const decoded = await opts.files.readManifest(record.path)
  if (!decoded.ok) return fail(`could not read this backup's own manifest before uploading it (${decoded.reason})`)
  const m = decoded.manifest
  const bundlePath = await opts.files.bundleBeside(record.path)
  const req = {
    op: 'cloud-backup-upload', path: record.path, ...(bundlePath ? { bundlePath } : {}),
    manifest: {
      createdAt: m.createdAt, hostname: m.hostname, name: basename(record.path), agentopVersion: m.agentopVersion,
      layers: m.layers, harnesses: m.harnesses,
      sessions: m.groups.flatMap(g => g.files).filter(f => f.rel.startsWith(opts.files.sessionsPrefix)).length,
    },
  }

  log(`cloud backup: sealing and uploading ${basename(record.path)}…`)
  let r = await ask(req, { onLine: log })
  if (r && !r.ok && (r.code === 'unconfirmed' || r.code === 'destination_changed') && opts.confirmFirst) {
    if (!(await opts.confirmFirst())) return fail('the destination was not confirmed, so nothing was sent')
    r = await ask(req, { onLine: log })
  }
  if (!r) return fail('the agentop service is not running, and it holds the keys that seal a Cloud backup. Start it with `agentop server`.')
  if (!r.ok) {
    if (r.code === 'quota_full') opts.onOutcome?.({ phase: 'cloud-full', layers: record.layers, scheduled, reason: 'This backup stayed on the disk only.' })
    return fail(String(r.sentence))
  }
  if (r.removedOldest) {
    log(`cloud backup: the Cloud was full: this computer's oldest backup (${String(r.removedOldest)}) was removed to fit this one.`)
    opts.onOutcome?.({ phase: 'cloud-full', layers: record.layers, scheduled, reason: '' })
  }
  const snapshotId = String(r.snapshotId)
  if (r.bundleNote) log(`cloud backup: ${String(r.bundleNote)}`)
  log(`cloud backup: uploaded ${snapshotId} (${r.bytes} bytes, sealed on this machine before it left)`)
  opts.onOutcome?.({ phase: 'cloud-uploaded', layers: record.layers, scheduled, tag: snapshotId })
  return { ok: true, snapshotId }
}

/**
 * The retention warnings the Cloud holds for this person, surfaced where backup warnings appear and
 * marked read once shown. A Cloud that cannot be asked (not connected, no key) is silent: this runs
 * after every backup and must never turn a good backup into a noisy one.
 */
export async function surfaceCloudNotices(opts: { ask: CloudAsk; log: (l: string) => void; notify?: (n: { daysBefore: number; step: 'recovery' | 'deletion'; snapshotId: string; dueAt: string }) => void }): Promise<number> {
  const { ask } = opts
  const r = await ask({ op: 'cloud-backup-notices', markRead: true }).catch(() => null)
  if (!r || !r.ok || !Array.isArray(r.notices)) return 0
  const list = r.notices as { step: 'recovery' | 'deletion'; daysBefore: number; snapshotId: string; dueAt: string }[]
  for (const n of list) {
    opts.log(n.step === 'recovery'
      ? `cloud backup WARNING: ${n.snapshotId} leaves your active backups on ${n.dueAt.slice(0, 10)} (in ${n.daysBefore} day(s) or less): after that it can only be recovered by upgrading.`
      : `cloud backup WARNING: ${n.snapshotId} will be destroyed on ${n.dueAt.slice(0, 10)} (in ${n.daysBefore} day(s) or less). Restore it before then if you still need it.`)
    opts.notify?.(n)
  }
  return list.length
}
