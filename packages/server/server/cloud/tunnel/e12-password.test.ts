// V1V.8: a vault whose presence is its PASSWORD must be able to approve a remote viewer through
// POST /api/remote-viewers/pair/confirm (the route reads x-vault-password, like /api/cloud/*), and the approval must seal
// under the `cloud-viewers` purpose (HOST_PURPOSES) instead of failing with a 500.
import { afterAll, afterEach, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Protector } from '@agentistics/vault'
import { PATHS } from '@agentistics/contract'
import { remoteViewersDeps } from '../../backup-routes'
import { handleRemoteViewersRoute } from '../../remote-viewers-routes'
import { __resetGateForTests, mintSetupCode } from '../../vault/gate'
import { handleVaultHttp } from '../../vault/http'
import { installVaultOps } from '../../vault/ops'
import { __resetVaultForTests, ensureVaultOpen } from '../../vault/service'
import { saveCredential } from '../identity'
import { backend, memoryStore } from './core.testing'
import { installTunnelSupervisor, TunnelSupervisor } from './service'

afterEach(() => installTunnelSupervisor(null))

const dirs: string[] = []
const dropDirs = async () => { for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true }) }
afterEach(dropDirs)
afterAll(dropDirs)

const GOOD_PW = 'Test-Only!Pw9' // a test value, not a secret

async function rig(password = true) {
  const dir = await mkdtemp(join(tmpdir(), 'e12-password-'))
  dirs.push(dir)
  const keys = new Map<string, Uint8Array>()
  const dpapi: Protector = {
    id: 'dpapi', label: () => 'Silent test protector', probe: async () => ({ ok: true }),
    async wrap(dek, kid) { keys.set(kid, new Uint8Array(dek)); return { ok: true, record: { type: 'dpapi', createdAt: new Date().toISOString() } } },
    async unwrap(_record, kid) { const dek = keys.get(kid); return dek ? { ok: true, dek: new Uint8Array(dek) } : { ok: false, kind: 'missing', reason: 'missing' } },
    async remove(_record, kid) { keys.delete(kid) },
  }
  __resetVaultForTests({ dir: join(dir, 'vault'), lang: 'en', protectors: [dpapi], autoInit: { candidates: [dpapi] }, scrypt: { N: 2 ** 10, r: 8, p: 1 } })
  __resetGateForTests()
  expect(await ensureVaultOpen({ create: true, migrate: false })).not.toBeNull()
  installVaultOps()
  // Enrol the vault PASSWORD as the presence (the page's own route).
  const vhttp = async (path: string, body: unknown, password?: string) => {
    const req = new Request(`http://localhost:47292${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', host: 'localhost:47292', origin: 'http://localhost:47292', ...(password ? { 'x-vault-password': password } : {}) }, body: JSON.stringify(body) })
    const res = await handleVaultHttp(req, new URL(req.url), { cors: {}, session: 'session-A', peer: '127.0.0.1' })
    return JSON.parse(await res!.text()) as Record<string, unknown>
  }
  if (password) {
    expect((await vhttp('/api/vault/setup-code', { setupCode: mintSetupCode().code })).ok).toBe(true)
    expect((await vhttp('/api/vault/presence/enroll', { protector: 'password' }, GOOD_PW)).ok).toBe(true)
    // The recovery words are asked LAST; the presence only stands once they are confirmed.
    const rec = await vhttp('/api/vault/recovery/begin', {})
    const typed = (rec.positions as number[]).map(p => (rec.words as string[])[p - 1]!)
    expect((await vhttp('/api/vault/recovery/confirm', { typed })).ok).toBe(true)
  }

  const store = memoryStore()
  await saveCredential(store, { cloudUrl: 'https://cloud.example.test', machineId: 'm-1', workspaceId: 'ws-1', refreshToken: 'TEST' })
  const s = new TunnelSupervisor({
    store, prefs: { enabled: async () => false, set: async () => {} }, agent: 'test',
    fetch: async req => {
      const path = new URL(req.url).pathname
      if (path === PATHS.token) return Response.json({ access_token: 'TEST', token_type: 'DPoP', expires_in: 900, machine_id: 'm-1', workspace_id: 'ws-1', flows: {} })
      if (path === PATHS.machine) return Response.json({ id: 'm-1', name: 'test laptop', workspaceId: 'ws-1', ownerUserId: 'owner-1', flows: { metrics: false, sessionTitles: false, sessionSync: false, remoteAccess: true, backup: false } })
      throw new Error('unexpected fake Cloud request')
    },
    connect: () => { throw new Error('remote access must stay off') },
    local: { fetch: async () => ({ status: 200, headers: {}, body: new Uint8Array() }) }, stream: () => () => {},
  })
  installTunnelSupervisor(s)
  const key = await backend.generateKeypair()
  const nX = new Uint8Array(16).fill(7)
  const request = { kind: 'viewer', id: 'pw-viewer', userId: 'owner-1', publicKey: key.publicKey, commitment: createHash('sha256').update(nX).digest('hex'), label: 'pw' }
  const digitsFor = (b: Record<string, unknown>) => String(createHash('sha256').update('agentistics-sas-v1')
    .update(Buffer.from(key.publicKey, 'base64')).update(Buffer.from(b.publicKey as string, 'base64'))
    .update(nX).update(Buffer.from(b.nonce as string, 'base64'))
    .update(JSON.stringify([request.kind, request.id, request.userId])).digest().readUInt32BE(0) % 1_000_000).padStart(6, '0')
  const deps = await remoteViewersDeps()
  const call = async (path: string, body: unknown, password?: string, options: { peer?: string; origin?: string | null } = {}) => {
    const origin = options.origin === undefined ? 'http://localhost:47292' : options.origin
    const req = new Request(`http://localhost:47292/api/remote-viewers/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', host: 'localhost:47292', ...(origin ? { origin } : {}), ...(password ? { 'x-vault-password': password } : {}) }, body: JSON.stringify(body) })
    const res = await handleRemoteViewersRoute(req, new URL(req.url), { cors: {}, peer: options.peer ?? '127.0.0.1' }, deps)
    const text = await res!.text()
    return { status: res!.status, text, json: JSON.parse(text) as Record<string, unknown> }
  }
  const begin = async () => {
    const h = (await call('pair', { request })).json
    expect(h.ok).toBe(true)
    expect((await call('pair/reveal', { pairingId: h.pairingId, nonce: Buffer.from(nX).toString('base64') })).json.ok).toBe(true)
    return { pairingId: h.pairingId, digits: digitsFor(h) }
  }
  const finish = () => {
    __resetGateForTests()
    __resetVaultForTests({ dir: join(dir, 'finished') })
  }
  return { s, call, begin, finish }
}

test('password-presence vault: approve works with the right x-vault-password, is refused without or with a wrong one, and the password is never echoed', async () => {
  const r = await rig()
  const { s, call } = r
  try {
    const { pairingId, digits } = await r.begin()
    const none = await call('pair/confirm', { pairingId, digits })
    expect(none.json.ok).toBe(false)
    expect(none.json.code).toBe('password-required')
    const wrong = await call('pair/confirm', { pairingId, digits }, 'Wrong-Pass!9')
    expect(wrong.json.ok).toBe(false)
    expect(wrong.text).not.toContain('Wrong-Pass!9')
    expect(await s.viewers.list()).toEqual([])
    const ok = await call('pair/confirm', { pairingId, digits }, GOOD_PW)
    expect(ok.status).toBe(200)
    expect(ok.json.ok).toBe(true)
    expect(ok.text).not.toContain(GOOD_PW)
    expect((await s.viewers.list()).map(v => v.viewerId)).toEqual(['pw-viewer'])
  } finally {
    r.finish()
  }
})

test('V1V.8: fifth wrong password pauses approval, including a subsequent correct password', async () => {
  const r = await rig()
  try {
    const pairing = await r.begin()
    for (let attempt = 1; attempt <= 6; attempt++) {
      const wrong = await r.call('pair/confirm', pairing, 'Wrong-Pass!9')
      expect(wrong.json.ok).toBe(false)
      if (attempt < 5) expect(wrong.json.code).not.toBe('password-paused')
      else expect(wrong.json.code).toBe('password-paused')
    }
    const right = await r.call('pair/confirm', pairing, GOOD_PW)
    expect(right.json.ok).toBe(false)
    expect(right.json.code).toBe('password-paused')
    expect(await r.s.viewers.list()).toEqual([])
  } finally { r.finish() }
})

test('V1V.8: a silent-only vault refuses approval with no-presence even with a password', async () => {
  const r = await rig(false)
  try {
    const refused = await r.call('pair/confirm', await r.begin(), GOOD_PW)
    expect(refused.status).toBe(409)
    expect(refused.json.ok).toBe(false)
    expect(refused.json.code).toBe('no-presence')
    expect(await r.s.viewers.list()).toEqual([])
  } finally { r.finish() }
})

for (const [name, options, status, code] of [
  ['non-loopback peer', { peer: '192.168.1.50' }, 403, 'local_only'],
  ['foreign Origin', { origin: 'https://evil.example' }, 403, 'local_only'],
  ['NO Origin with the right password', { origin: null }, 409, 'mobile-gesture-required'],
] as const) {
  test(`V1V.8: ${name} cannot approve a viewer`, async () => {
    const r = await rig()
    try {
      const pairing = await r.begin()
      const refused = await r.call('pair/confirm', pairing, GOOD_PW, options)
      expect(refused.status).toBe(status)
      expect(refused.json.ok).toBe(false)
      expect(refused.json.code).toBe(code)
      expect(await r.s.viewers.list()).toEqual([])
      // A refusal must not consume the pairing or pause the legitimate password.
      const approved = await r.call('pair/confirm', pairing, GOOD_PW)
      expect(approved.status).toBe(200)
      expect(approved.json.ok).toBe(true)
      expect((await r.s.viewers.list()).map(v => v.viewerId)).toEqual(['pw-viewer'])
    } finally { r.finish() }
  })
}
