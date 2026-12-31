// Real server-side gates: a shell can invent the candidate, SAS and Origin, but cannot approve itself.
import { afterAll, afterEach, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Protector } from '@agentistics/vault'
import { PATHS } from '@agentistics/contract'
import { remoteViewersDeps } from '../../backup-routes'
import { runCloud } from '../../cli-cloud'
import { handleRemoteViewersRoute } from '../../remote-viewers-routes'
import { __resetGateForTests, requireVaultStepUp } from '../../vault/gate'
import { handleVaultOp, installVaultOps } from '../../vault/ops'
import { __resetVaultForTests, ensureVaultOpen } from '../../vault/service'
import { saveCredential } from '../identity'
import { backend, memoryStore } from './core.testing'
import { installTunnelSupervisor, TunnelSupervisor } from './service'

afterEach(() => installTunnelSupervisor(null))

const dirs: string[] = []
const dropDirs = async () => { for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true }) }
afterEach(dropDirs)
afterAll(dropDirs)

test('no presence: forged-Origin curl, CLI and socket cannot finish begin → reveal → confirm', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'e12-presence-'))
  dirs.push(dir)
  const keys = new Map<string, Uint8Array>()
  const silent: Protector = {
    id: 'dpapi', label: () => 'Silent test protector', probe: async () => ({ ok: true }),
    async wrap(dek, kid) { keys.set(kid, new Uint8Array(dek)); return { ok: true, record: { type: 'dpapi', createdAt: new Date().toISOString() } } },
    async unwrap(_record, kid) { const dek = keys.get(kid); return dek ? { ok: true, dek: new Uint8Array(dek) } : { ok: false, kind: 'missing', reason: 'missing' } },
    async remove(_record, kid) { keys.delete(kid) },
  }
  __resetVaultForTests({ dir: join(dir, 'vault'), lang: 'en', protectors: [silent], autoInit: { candidates: [silent] } })
  __resetGateForTests()
  expect(await ensureVaultOpen({ create: true, migrate: false })).not.toBeNull()
  installVaultOps()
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
  const ask = async (header: Record<string, unknown>) => (await handleVaultOp({ header, body: null, emit() {}, closed: new Promise(() => {}) })).reply
  const key = await backend.generateKeypair()
  const nX = new Uint8Array(16).fill(7)
  const request = { kind: 'viewer', id: 'shell-viewer', userId: 'owner-1', publicKey: key.publicKey, commitment: createHash('sha256').update(nX).digest('hex'), label: 'shell' }
  const digitsFor = (b: Record<string, unknown>) => String(createHash('sha256').update('agentistics-sas-v1')
    .update(Buffer.from(key.publicKey, 'base64')).update(Buffer.from(b.publicKey as string, 'base64'))
    .update(nX).update(Buffer.from(b.nonce as string, 'base64'))
    .update(JSON.stringify([request.kind, request.id, request.userId])).digest().readUInt32BE(0) % 1_000_000).padStart(6, '0')
  try {
    // The exact socket dispatcher/gate used by the CLI; neither a SAS nor an old vault code is presence.
    const b = await ask({ op: 'cloud-tunnel', verb: 'pair-begin', request })
    expect(b.ok).toBe(true)
    expect((await ask({ op: 'cloud-tunnel', verb: 'pair-reveal', pairingId: b.pairingId, nonce: Buffer.from(nX).toString('base64') })).ok).toBe(true)
    const digits = digitsFor(b)
    expect(await ask({ op: 'cloud-tunnel', verb: 'pair-confirm', pairingId: b.pairingId, digits, code: '123456' })).toMatchObject({ ok: false, code: 'no-presence' })
    const lines: string[] = []
    expect(await runCloud(['viewers', 'confirm', String(b.pairingId), digits], { prefs: async () => ({}), ask, serviceDown: 'down', out: l => lines.push(l), err: l => lines.push(l) })).toBe(1)
    expect(lines.join('\n')).toContain('Turn on Windows Hello, Touch ID or a passkey')

    const deps = await remoteViewersDeps()
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req, server) {
      return await handleRemoteViewersRoute(req, new URL(req.url), { cors: {}, peer: server.requestIP(req)?.address ?? null }, deps) ?? new Response('', { status: 404 })
    } })
    try {
      const curl = async (path: string, body: unknown) => {
        const p = Bun.spawn(['curl', '--silent', '--show-error', '--fail-with-body', '-H', `Origin: ${server.url.origin}`, '-H', 'Content-Type: application/json', '--data', JSON.stringify(body), new URL(`/api/remote-viewers/${path}`, server.url).href], { stdout: 'pipe', stderr: 'pipe' })
        const reply = JSON.parse(await new Response(p.stdout).text())
        await p.exited
        return reply
      }
      const h = await curl('pair', { request })
      expect(h.ok).toBe(true)
      expect((await curl('pair/reveal', { pairingId: h.pairingId, nonce: Buffer.from(nX).toString('base64') })).ok).toBe(true)
      expect(await curl('pair/confirm', { pairingId: h.pairingId, digits: digitsFor(h) })).toMatchObject({ ok: false, code: 'no-presence' })
    } finally { await server.stop(true) }
    expect(await s.viewers.list()).toEqual([])
    for (const ctx of [{ session: 'socket' }, { session: 'http:local', loopback: true }, { session: 'remote' }]) {
      expect(await requireVaultStepUp('cloud-viewer-approve', ctx)).toMatchObject({ ok: false, code: 'no-presence' })
    }
  } finally {
    __resetGateForTests()
    __resetVaultForTests({ dir: join(dir, 'finished') })
  }
})
