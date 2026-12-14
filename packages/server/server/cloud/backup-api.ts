/**
 * cloud/backup-api.ts — the machine's calls to the Cloud's backup routes (contract 1.3.0), nothing
 * else. Every method answers with the contract's own shapes, or throws a `BackupApiError` carrying
 * the status, the error code and the sentence a person is shown. Signed part URLs are not Cloud API
 * calls: they carry no DPoP and are sent through `fetchPart` (the headers the Cloud returned, exactly).
 *
 * A 429 is waited out (`Retry-After`, capped) and retried a few times; 402/413 are never retried.
 */
import {
  PATHS, type BackupCommit, type BackupCommitted, type BackupDetail, type BackupKey, type BackupKeyRequest, type BackupKeySet,
  type BackupList, type BackupNotices, type BackupStart, type BackupUpload, type SenderCert,
} from '@agentistics/contract'
import type { PrfWrap, RelaySeal } from '../../../vault/src/artifact/backup-passkey'
import { readCappedBytes, readCappedObject, readCappedObjectOrEmpty, CappedBodyError, SMALL_BODY_MAX } from './capped-body'
import { CloudError, PairingRequiredError, type MachineClient } from './client'

/** A Cloud JSON answer of the backup API (manifests, notice lists): bounded, never streamed. */
const BACKUP_JSON_MAX = 4 * 1024 * 1024
/** One sealed part: 4 MiB chunks plus framing, with room. */
const BACKUP_PART_MAX = 16 * 1024 * 1024

export class BackupApiError extends Error {
  override readonly name = 'BackupApiError'
  constructor(readonly status: number, readonly code: string, readonly sentence: string, readonly body: Record<string, unknown> = {}) {
    super(sentence)
  }
}

const MAX_RETRY_AFTER_S = 120
const MAX_429_RETRIES = 3

const gb = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) ? `${(n / 1024 ** 3).toFixed(2)} GiB` : '?')

/** The sentence for an answer the contract documents; an unknown code falls back to its status class. */
export function sentenceFor(status: number, body: Record<string, unknown>): string {
  const code = typeof body.error === 'string' ? body.error : ''
  const reason = typeof body.reason === 'string' ? body.reason.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').slice(0, 300) : ''
  switch (code) {
    case 'quota_exceeded':
      return `The Cloud has no room for this backup${reason ? ` (${reason})` : ''}: ${gb(body.usedBytes)} of ${gb(body.quotaBytes)} is used. Delete older backups or upgrade, then try again. Nothing was uploaded.`
    case 'upgrade_required':
      return reason || 'This backup is in the recovery window of the Free plan: upgrade to Pro to recover it.'
    case 'flow_disabled':
      return reason || 'Backup to the Cloud is switched off for this machine. Turn it on in the Cloud, then try again.'
    case 'already_set':
      return 'The Cloud already holds a backup key for you. Run `agentop cloud keys recover` and use your 24 recovery words or a recovery passkey.'
    case 'not_set':
      return 'You have no backup key in the Cloud yet. Run `agentop cloud keys setup` first.'
    case 'backup_key_not_set':
      return 'You have no backup key in the Cloud yet. Run `agentop cloud keys setup` first.'
    case 'backup_not_found':
      return 'The Cloud does not hold that backup (it may have been deleted).'
    case 'snapshot_exists':
      return 'The Cloud already holds a backup with that id. Try again.'
    case 'sender_cert_revoked':
      return 'This device\'s sender key was revoked in the Cloud. Remove this machine\'s cloud credential and pair again with `agentop cloud login`.'
    case 'too_many_prf_wraps':
      return 'You already have 5 recovery passkeys (approved or waiting). Remove one with `agentop cloud backup passkey remove <id>`, then try again.'
    case 'no_prf_wraps':
      return 'You have no approved recovery passkey. Use your 24 recovery words instead.'
    case 'prf_session_not_found':
      return 'That passkey ceremony is no longer open (it expired after ten minutes). Start again.'
    case 'prf_session_used':
      return 'That passkey ceremony was already used for a passkey. Start again.'
    case 'prf_session_not_read':
      return 'The Cloud never received the keys page\'s answer for that ceremony, so it cannot add the passkey from pasted text. Start again and let the page reach the Cloud (open it on a phone with a connection).'
    case 'prf_wrap_exists':
      return 'That passkey is already registered for your backup key.'
    case 'prf_wrap_not_found':
      return 'You have no recovery passkey with that id. `agentop cloud backup passkey list` shows them.'
    case 'prf_session_finished':
      return 'That passkey unlock was already reported.'
    case 'too_many_senders':
      return 'The Cloud holds too many device keys for your backup key. Remove one you no longer use, then try again.'
  }
  if (status === 401) return 'The Cloud no longer accepts this machine\'s credential. Run `agentop cloud login` to pair again.'
  if (status === 402) return reason || 'This needs a paid plan.'
  if (status === 413) return reason || 'The Cloud refused the size of this request.'
  if (status === 429) return 'The Cloud is asking this machine to slow down. Try again in a few minutes.'
  return `The Cloud refused the request (${code || `HTTP ${status}`}).`
}

export interface BackupApiDeps {
  client: MachineClient
  /** For signed part URLs. */
  fetchPart: (req: Request) => Promise<Response>
  sleep?: (ms: number) => Promise<unknown>
}

const json = (method: string, body: unknown): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

export class BackupApi {
  private readonly sleep: (ms: number) => Promise<unknown>

  constructor(private readonly deps: BackupApiDeps) {
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)))
  }

  /** One contract call; throws `BackupApiError` for any answer outside `ok`. */
  private async call<T>(path: string, init: RequestInit | undefined, ok: readonly number[]): Promise<{ status: number; data: T }> {
    for (let attempt = 0; ; attempt++) {
      let res: Response
      try {
        res = await this.deps.client.request(path, init)
      } catch (err) {
        if (err instanceof PairingRequiredError) throw new BackupApiError(401, 'pairing_required', sentenceFor(401, {}))
        if (err instanceof CloudError) throw new BackupApiError(err.status, err.code, sentenceFor(err.status, { error: err.code }))
        throw err
      }
      if (ok.includes(res.status)) {
        if (res.status === 204) return { status: 204, data: undefined as T }
        const data = (await readCappedObject(res, BACKUP_JSON_MAX).catch(() => null)) as T | null
        if (data === null || typeof data !== 'object') throw new BackupApiError(res.status, 'invalid_response', 'The Cloud answered something this version does not understand.')
        return { status: res.status, data }
      }
      const raw: unknown = await readCappedObjectOrEmpty(res, SMALL_BODY_MAX)
      const body = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
      if (res.status === 429 && attempt < MAX_429_RETRIES) {
        const after = Math.min(MAX_RETRY_AFTER_S, Math.max(1, Number(res.headers.get('retry-after')) || Number(body.retryAfterSec) || 5))
        await this.sleep(after * 1000)
        continue
      }
      throw new BackupApiError(res.status, typeof body.error === 'string' ? body.error : String(res.status), sentenceFor(res.status, body), body)
    }
  }

  async getBackupKey(): Promise<BackupKey | null> {
    try {
      return (await this.call<BackupKey>(PATHS.backupKey, undefined, [200])).data
    } catch (e) {
      if (e instanceof BackupApiError && e.status === 404) return null
      throw e
    }
  }

  async setBackupKey(body: BackupKeyRequest): Promise<BackupKeySet> {
    return (await this.call<BackupKeySet>(PATHS.backupKey, json('PUT', body), [201])).data
  }

  /** (1.4) Open a recovery-passkey ceremony. (1.7) `test`: an unlock that only proves the passkey works. */
  async openPrfSession(purpose: 'register' | 'unlock', ephemeralPublicKey: string, test = false): Promise<{ sessionId: string; expiresIn: number; prfUserHandle?: string }> {
    return (await this.call<{ sessionId: string; expiresIn: number; prfUserHandle?: string }>(PATHS.prfSessions, json('POST', { purpose, ephemeralPublicKey, ...(test ? { test: true } : {}) }), [201])).data
  }

  /** (1.4) Long-poll the ceremony (≤ 25 s): the seal comes once, with `delivered`. */
  async pollPrfSession(sessionId: string, waitS: number): Promise<{ state: 'waiting' | 'delivered' | 'consumed' | 'expired'; seal?: RelaySeal }> {
    const w = Math.max(0, Math.min(25, Math.floor(waitS)))
    return (await this.call<{ state: 'waiting' | 'delivered' | 'consumed' | 'expired'; seal?: RelaySeal }>(`${PATHS.prfSession.replace('{sessionId}', encodeURIComponent(sessionId))}?wait=${w}`, undefined, [200])).data
  }

  async finishPrfSession(sessionId: string, body: { ok: boolean; credentialId?: string }): Promise<void> {
    await this.call(PATHS.prfSessionDone.replace('{sessionId}', encodeURIComponent(sessionId)), json('POST', body), [204])
  }

  async putPrfWrap(credentialId: string, body: { sessionId: string; label: string; wrap: PrfWrap }): Promise<{ state: 'pending'; approveUrl: string; pendingUntil: string }> {
    return (await this.call<{ state: 'pending'; approveUrl: string; pendingUntil: string }>(PATHS.prfWrap.replace('{credentialId}', encodeURIComponent(credentialId)), json('PUT', body), [202])).data
  }

  /** Removing only reduces access: no step-up. */
  async deletePrfWrap(credentialId: string): Promise<void> {
    await this.call(PATHS.prfWrap.replace('{credentialId}', encodeURIComponent(credentialId)), { method: 'DELETE' }, [204])
  }

  async putSenderCert(senderCert: SenderCert): Promise<void> {
    await this.call(PATHS.senderCerts, json('PUT', { senderCert }), [204])
  }

  async startBackup(body: BackupStart): Promise<BackupUpload> {
    return (await this.call<BackupUpload>(PATHS.backups, json('POST', body), [200, 201])).data
  }

  async commitBackup(snapshotId: string, body: BackupCommit): Promise<BackupCommitted> {
    return (await this.call<BackupCommitted>(`${PATHS.backups}/${encodeURIComponent(snapshotId)}/commit`, json('PUT', body), [200])).data
  }

  async listBackups(machine?: string): Promise<BackupList> {
    return (await this.call<BackupList>(machine ? `${PATHS.backups}?machine=${encodeURIComponent(machine)}` : PATHS.backups, undefined, [200])).data
  }

  async getBackup(snapshotId: string): Promise<BackupDetail> {
    return (await this.call<BackupDetail>(`${PATHS.backups}/${encodeURIComponent(snapshotId)}`, undefined, [200])).data
  }

  /** Crypto-shred one snapshot (the Cloud destroys the wrapped key at once, the objects within 30 days). */
  async deleteBackup(snapshotId: string): Promise<void> {
    await this.call(`${PATHS.backups}/${encodeURIComponent(snapshotId)}`, { method: 'DELETE' }, [204])
  }

  /** `include: 'machine_paired'` (1.5) also returns the "new computer connected" notices. */
  async notices(limit = 100, cursor?: string, include?: 'machine_paired'): Promise<BackupNotices> {
    const q = new URLSearchParams({ limit: String(limit), ...(cursor ? { cursor } : {}), ...(include ? { include } : {}) })
    return (await this.call<BackupNotices>(`${PATHS.backupNotices}?${q}`, undefined, [200])).data
  }

  async readNotice(id: string): Promise<void> {
    await this.call(PATHS.backupNoticeRead.replace('{noticeId}', encodeURIComponent(id)), { method: 'POST' }, [204])
  }

  /** PUT one sealed part to its signed URL, with the headers the Cloud returned. */
  async putPart(url: string, headers: Record<string, string>, bytes: Uint8Array): Promise<number> {
    const res = await this.deps.fetchPart(new Request(url, { method: 'PUT', headers, body: bytes as unknown as BodyInit, redirect: 'error' }))
    await res.body?.cancel().catch(() => {})
    return res.status
  }

  async getPart(url: string, headers: Record<string, string>): Promise<Uint8Array> {
    const res = await this.deps.fetchPart(new Request(url, { method: 'GET', headers, redirect: 'error' }))
    if (!res.ok) throw new BackupApiError(res.status, 'download_failed', `The Cloud's storage refused a download (HTTP ${res.status}). The link may have expired: try again.`)
    try { return await readCappedBytes(res, BACKUP_PART_MAX) } catch (err) {
      if (err instanceof CappedBodyError) throw new BackupApiError(502, err.code, 'The Cloud\'s storage answered more than a backup part can be. Nothing was read.')
      throw err
    }
  }
}
