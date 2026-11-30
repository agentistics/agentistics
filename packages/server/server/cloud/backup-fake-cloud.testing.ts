/**
 * A fake Agentistics Cloud for the backup destination's tests: the machine routes of contract 1.3.0 held
 * to the SPEC — every request body and every answer is checked against `machine-v1.yaml`'s schemas with
 * the same dependency-free checker the contract package uses — plus a blob host for the signed part URLs
 * (create-only, like the real one). It is a stand-in for the Cloud, nothing more: it never sees a key.
 * (The real service is exercised by the end-to-end run, which uses the private `services/cloud`.)
 */
import { expect } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PATHS } from '@agentistics/contract'
import { validate, type Schema } from '../../../contract/src/json-schema'

const spec = Bun.YAML.parse(readFileSync(join(import.meta.dir, '../../../contract/openapi/machine-v1.yaml'), 'utf8')) as any
export const conforms = (name: string, value: unknown) => expect(validate(spec, spec.components.schemas[name] as Schema, value, name)).toEqual([])

export interface FakeSnapshot {
  id: string
  machineId: string
  chunks: number
  totalBytes: number
  manifestBytes: number
  parts: Map<string, Uint8Array>
  state: 'pending' | 'committed'
  dekWrap?: unknown
  chunkDigests?: string[]
  createdAt: string
  committedAt?: string
  /** GET /backups/<id> answers 402 upgrade_required (the Free recovery window). */
  upgradeRequired?: boolean
}

export class FakeBackupCloud {
  readonly url = 'https://cloud.example.test'
  readonly blob = 'https://blob.example.test'
  machineId = randomUUID()
  workspaceId = randomUUID()
  now = Date.parse('2026-11-28T12:00:00Z')
  key: { publicKey: string; fingerprint: string; recoveryWrap: unknown; wrapVersion: number } | null = null
  certs = new Map<string, { v: 1; senderPublicKey: string; cert: string; revokedAt: string | null }>()
  snapshots = new Map<string, FakeSnapshot>()
  notices: { id: string; snapshotId: string; machineId: string; step: 'recovery' | 'deletion'; daysBefore: number; dueAt: string; createdAt: string }[] = []
  readNotices: string[] = []
  /** Every PUT body that reached the blob host, in order. */
  puts: { snapshotId: string; part: string; bytes: Uint8Array }[] = []
  /** Forced answers, consumed one per matching call. */
  forceStart: { status: number; body: unknown; headers?: Record<string, string> }[] = []
  failPutPart: string | null = null
  failGetPart: string | null = null
  /** Another machine's snapshot ids, to be listed as such. */
  readonly otherMachine = randomUUID()
  overQuota = false
  /** The Cloud no longer accepts this machine's credential (logout elsewhere, machine removed). */
  revoked = false
  /** `flows.backup` in GET /v1/machine. */
  flowBackup = true
  /** Snapshot ids a DELETE removed, in order. */
  deleted: string[] = []
  recoverable: { id: string; recoverableUntil: string }[] = []

  // ── recovery passkeys (contract 1.4) ──
  prfUserHandle: string | null = null
  ownerUserId = randomUUID()
  prfWraps = new Map<string, { credentialId: string; label: string; wrap: unknown; createdAt: string; state: 'pending' | 'active' }>()
  prfSessions = new Map<string, { purpose: 'register' | 'unlock'; ephemeralPublicKey: string; expiresAt: number; seal: unknown | null; state: 'waiting' | 'delivered' | 'consumed'; used: boolean; done: boolean; test?: boolean }>()
  prfDone: { sessionId: string; ok: boolean; credentialId?: string }[] = []
  prfDeleted: string[] = []

  /** What the keys page does: POST its seal to the relay. 204 / 404 / 409 / 410 as the contract says. */
  relay(sessionId: string, seal: unknown): number {
    conforms('RelaySeal', seal)
    const s = this.prfSessions.get(sessionId)
    if (!s) return 404
    if (s.expiresAt <= this.now) return 410
    if (s.seal) return 409
    s.seal = seal
    return 204
  }
  approve(credentialId: string): void { const w = this.prfWraps.get(credentialId); if (w) w.state = 'active' }

  readonly clock = () => this.now
  private iso = () => new Date(this.now).toISOString()

  private json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } })
  }

  revokeSender(senderPublicKey: string, at: string): void {
    const c = this.certs.get(senderPublicKey)
    if (c) c.revokedAt = at
  }

  committed(): FakeSnapshot[] {
    return [...this.snapshots.values()].filter(s => s.state === 'committed')
  }

  readonly fetch = async (req: Request): Promise<Response> => {
    expect(req.redirect).toBe('error')
    const url = new URL(req.url)
    const method = req.method
    if (url.origin === this.blob) return this.blobHost(req, url)
    expect(url.origin).toBe(this.url)
    const path = url.pathname

    if (path === PATHS.token) {
      if (this.revoked) return this.json(400, { error: 'invalid_grant' })
      return this.json(200, { access_token: 'access-token-for-tests', token_type: 'DPoP', expires_in: 900, machine_id: this.machineId, workspace_id: this.workspaceId, flows: { metrics: true, sessionTitles: true, sessionSync: true, remoteAccess: true, backup: true } })
    }
    expect(req.headers.get('authorization')).toBe('DPoP access-token-for-tests')
    expect(req.headers.get('dpop')).toBeTruthy()

    if (path === PATHS.machine && method === 'GET') {
      return this.json(200, { id: this.machineId, name: 'test machine', kind: 'device', os: 'linux', plan: { id: 'free', backup: { quotaBytes: 2147483648, usedBytes: 0 } }, ownerUserId: this.ownerUserId, signingFingerprint: 'aaaa', envelopeFingerprint: 'bbbb', flows: { metrics: true, sessionTitles: true, sessionSync: true, remoteAccess: true, backup: this.flowBackup }, pairedAt: this.iso(), lastRefreshAt: this.iso(), revokedAt: null, workspaceId: this.workspaceId })
    }

    if (path === PATHS.backupKey && method === 'GET') {
      if (!this.key) return this.json(404, { error: 'not_set' })
      const prfWraps = [...this.prfWraps.values()].filter(w => w.state === 'active').map(({ state: _s, ...w }) => w)
      const body = { ...this.key, senderCerts: [...this.certs.values()], prfUserHandle: this.prfUserHandle, prfWraps, retiredKeys: [] }
      conforms('BackupKey', body)
      return this.json(200, body)
    }
    if (path === PATHS.backupKey && method === 'PUT') {
      const body = await req.json()
      conforms('BackupKeyRequest', body)
      if (this.key) return this.json(409, { error: 'already_set', fingerprint: this.key.fingerprint, wrapVersion: this.key.wrapVersion })
      this.key = { publicKey: body.publicKey, fingerprint: body.fingerprint, recoveryWrap: body.recoveryWrap, wrapVersion: 1 }
      return this.json(201, { fingerprint: body.fingerprint, wrapVersion: 1 })
    }
    if (path === PATHS.prfSessions && method === 'POST') {
      const body = await req.json()
      conforms('PrfSessionRequest', body)
      if (!this.key) return this.json(404, { error: 'backup_key_not_set' })
      const active = [...this.prfWraps.values()]
      if (body.purpose === 'register' && active.length >= 5) return this.json(409, { error: 'too_many_prf_wraps' })
      if (body.purpose === 'unlock' && !active.some(w => w.state === 'active')) return this.json(409, { error: 'no_prf_wraps' })
      const sessionId = Buffer.from(randomUUID().replace(/-/g, ''), 'hex').toString('base64url')
      this.prfSessions.set(sessionId, { purpose: body.purpose, ephemeralPublicKey: body.ephemeralPublicKey, expiresAt: this.now + 600_000, seal: null, state: 'waiting', used: false, done: false, ...(body.test === undefined ? {} : { test: body.test }) })
      if (body.purpose === 'register') this.prfUserHandle ??= Buffer.from(randomUUID().replace(/-/g, ''), 'hex').toString('base64url')
      const out = { sessionId, expiresIn: 600, ...(body.purpose === 'register' ? { prfUserHandle: this.prfUserHandle } : {}) }
      conforms('PrfSessionOpened', out)
      return this.json(201, out)
    }
    const prfS = /^\/v1\/machine\/keys\/backup\/prf-sessions\/([^/]+)(\/done)?$/.exec(path)
    if (prfS) {
      const s = this.prfSessions.get(prfS[1]!)
      if (!s) return this.json(404, { error: 'prf_session_not_found' })
      if (prfS[2] && method === 'POST') {
        const body = await req.json()
        conforms('PrfSessionDone', body)
        if (s.purpose !== 'unlock') return this.json(404, { error: 'prf_session_not_found' })
        if (s.done) return this.json(409, { error: 'prf_session_finished' })
        s.done = true
        this.prfDone.push({ sessionId: prfS[1]!, ...body })
        return new Response(null, { status: 204 })
      }
      if (method === 'GET') {
        const w = Number(url.searchParams.get('wait') ?? 0)
        expect(w).toBeGreaterThanOrEqual(0); expect(w).toBeLessThanOrEqual(25)
        let out: Record<string, unknown>
        if (s.expiresAt <= this.now) out = { state: 'expired' }
        else if (s.seal && s.state === 'waiting') { s.state = 'consumed'; out = { state: 'delivered', seal: s.seal } }
        else out = { state: s.state }
        conforms('PrfSessionStatus', out)
        return this.json(200, out)
      }
    }
    const prfW = /^\/v1\/machine\/keys\/backup\/prf-wraps\/([^/]+)$/.exec(path)
    if (prfW && method === 'PUT') {
      const body = await req.json()
      conforms('PrfWrapRequest', body)
      conforms('PrfWrap', body.wrap)
      if (body.wrap.credentialId !== prfW[1]) return this.json(400, { error: 'invalid_body', field: 'wrap' })
      const s = this.prfSessions.get(body.sessionId)
      if (!s || s.purpose !== 'register') return this.json(404, { error: 'prf_session_not_found' })
      if (s.used) return this.json(409, { error: 'prf_session_used' })
      if (s.state !== 'consumed') return this.json(409, { error: 'prf_session_not_read' })
      if (this.prfWraps.has(prfW[1]!)) return this.json(409, { error: 'prf_wrap_exists' })
      s.used = true
      this.prfWraps.set(prfW[1]!, { credentialId: prfW[1]!, label: body.label, wrap: body.wrap, createdAt: this.iso(), state: 'pending' })
      const out = { state: 'pending', approveUrl: `${this.url}/keys/passkeys/approve/${prfW[1]}`, pendingUntil: new Date(this.now + 86_400_000).toISOString() }
      conforms('PrfWrapPending', out)
      return this.json(202, out)
    }
    if (prfW && method === 'DELETE') {
      if (!this.prfWraps.delete(prfW[1]!)) return this.json(404, { error: 'prf_wrap_not_found' })
      this.prfDeleted.push(prfW[1]!)
      return new Response(null, { status: 204 })
    }
    if (path === PATHS.senderCerts && method === 'PUT') {
      const body = await req.json()
      conforms('SenderCertRequest', body)
      if (!this.key) return this.json(404, { error: 'backup_key_not_set' })
      this.certs.set(body.senderCert.senderPublicKey, { ...body.senderCert, revokedAt: null })
      return new Response(null, { status: 204 })
    }

    if (path === PATHS.backups && method === 'POST') {
      const forced = this.forceStart.shift()
      if (forced) return this.json(forced.status, forced.body, forced.headers)
      const body = await req.json()
      conforms('BackupStart', body)
      let s = this.snapshots.get(body.snapshotId)
      if (s && s.state === 'committed') return this.json(409, { error: 'snapshot_exists' })
      const fresh = !s
      if (!s) {
        s = { id: body.snapshotId, machineId: this.machineId, chunks: body.chunks, totalBytes: body.totalBytes, manifestBytes: body.manifestBytes, parts: new Map(), state: 'pending', createdAt: this.iso() }
        this.snapshots.set(s.id, s)
      }
      const missing = ['manifest', ...Array.from({ length: s.chunks }, (_, i) => String(i))].filter(p => !s!.parts.has(p))
      const out = { snapshotId: s.id, upload: missing.map(part => ({ part, url: `${this.blob}/${s!.id}/${part}?sig=${this.now}`, headers: { 'x-upload-token': 'tok' }, expiresIn: 900 })) }
      conforms('BackupUpload', out)
      return this.json(fresh ? 201 : 200, out)
    }
    if (path === PATHS.backups && method === 'GET') {
      const machine = url.searchParams.get('machine')
      const mine = this.committed().filter(s => !s.upgradeRequired && (!machine || s.machineId === machine))
      const summary = (s: FakeSnapshot) => ({ id: s.id, machineId: s.machineId, state: 'committed', chunks: s.chunks, totalBytes: s.totalBytes, manifestBytes: s.manifestBytes, createdAt: s.createdAt, committedAt: s.committedAt, keyFingerprint: null, legacyKey: false })
      const out = {
        backups: mine.map(summary),
        recoverable: this.recoverable.map(r => ({ ...summary(this.snapshots.get(r.id)!), state: 'recoverable', recoverableUntil: r.recoverableUntil })),
        overQuota: this.overQuota,
      }
      conforms('BackupList', out)
      return this.json(200, out)
    }
    if (path === PATHS.backupNotices && method === 'GET') {
      const out = { notices: this.notices.filter(n => !this.readNotices.includes(n.id)), nextCursor: null }
      conforms('BackupNotices', out)
      return this.json(200, out)
    }
    const read = /^\/v1\/machine\/backups\/notices\/([^/]+)\/read$/.exec(path)
    if (read && method === 'POST') {
      if (!this.notices.some(n => n.id === read[1])) return this.json(404, { error: 'notice_not_found' })
      this.readNotices.push(read[1]!)
      return new Response(null, { status: 204 })
    }
    const commit = /^\/v1\/machine\/backups\/([^/]+)\/commit$/.exec(path)
    if (commit && method === 'PUT') {
      const body = await req.json()
      conforms('BackupCommit', body)
      const s = this.snapshots.get(commit[1]!)
      if (!s) return this.json(404, { error: 'backup_not_found' })
      const missing = ['manifest', ...Array.from({ length: s.chunks }, (_, i) => String(i))].filter(p => !s.parts.has(p))
      if (missing.length) return this.json(412, { error: 'missing_parts', missing })
      s.state = 'committed'
      s.dekWrap = body.dekWrap
      s.chunkDigests = body.chunkDigests
      s.committedAt = this.iso()
      const out = { id: s.id, state: 'committed', committedAt: s.committedAt }
      conforms('BackupCommitted', out)
      return this.json(200, out)
    }
    const one = /^\/v1\/machine\/backups\/([^/]+)$/.exec(path)
    if (one && method === 'DELETE') {
      if (!this.snapshots.get(one[1]!)) return this.json(404, { error: 'backup_not_found' })
      this.snapshots.delete(one[1]!)
      this.deleted.push(one[1]!)
      return new Response(null, { status: 204 })
    }
    if (one && method === 'GET') {
      const s = this.snapshots.get(one[1]!)
      if (!s || s.state !== 'committed') return this.json(404, { error: 'backup_not_found' })
      if (s.upgradeRequired) return this.json(402, { error: 'upgrade_required', reason: 'This backup is in the Free recovery window: upgrade to Pro to recover it.' })
      const out = {
        id: s.id, machineId: s.machineId, state: 'committed', chunks: s.chunks, totalBytes: s.totalBytes, manifestBytes: s.manifestBytes,
        createdAt: s.createdAt, committedAt: s.committedAt, keyFingerprint: null, legacyKey: false, dekWrap: s.dekWrap, chunkDigests: s.chunkDigests,
        download: ['manifest', ...Array.from({ length: s.chunks }, (_, i) => String(i))].map(part => ({ part, url: `${this.blob}/${s.id}/${part}?sig=${this.now}`, headers: { 'x-download-token': 'tok' }, expiresIn: 900 })),
      }
      conforms('BackupDetail', out)
      return this.json(200, out)
    }
    return this.json(404, { error: 'not_found' })
  }

  private async blobHost(req: Request, url: URL): Promise<Response> {
    const [, snapshotId, part] = url.pathname.split('/') as [string, string, string]
    const s = this.snapshots.get(snapshotId!)
    if (!s) return new Response(null, { status: 404 })
    if (req.method === 'PUT') {
      expect(req.headers.get('x-upload-token')).toBe('tok')
      if (this.failPutPart === part) { this.failPutPart = null; return new Response(null, { status: 500 }) }
      if (s.parts.has(part)) return new Response(null, { status: 412 })
      const bytes = new Uint8Array(await req.arrayBuffer())
      s.parts.set(part, bytes)
      this.puts.push({ snapshotId, part, bytes })
      return new Response(null, { status: 200 })
    }
    expect(req.headers.get('x-download-token')).toBe('tok')
    if (this.failGetPart === part) return new Response(null, { status: 500 })
    const bytes = s.parts.get(part)
    return bytes ? new Response(bytes as unknown as BodyInit, { status: 200 }) : new Response(null, { status: 404 })
  }
}
