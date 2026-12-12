// The supervisor (when the tunnel runs at all), its op and the CLI that prints it — against a fake Cloud
// that answers the token and `/v1/machine` routes, and a socket factory that records every dial.
import { describe, expect, test } from 'bun:test'
import { PATHS } from '@agentistics/contract'
import { runCloud } from '../../cli-cloud'
import { saveCredential } from '../identity'
import { memoryStore } from './core.testing'
import { handleTunnelOp, installTunnelSupervisor, TunnelSupervisor, type TunnelPrefs } from './service'
import type { SocketLike } from './client'

const CLOUD = 'https://cloud.example.test'
const REFRESH = 'REFRESH-TOKEN-SECRET-9b7f'
const ACCESS = 'ACCESS-TOKEN-SECRET-1c2d'

function fakeCloud(state: { remoteAccess: boolean; revoked?: boolean; down?: boolean }) {
  const seen: string[] = []
  const fetch = async (req: Request): Promise<Response> => {
    const path = new URL(req.url).pathname
    seen.push(`${req.method} ${path}`)
    if (state.down) throw new TypeError('connect failed')
    if (path === PATHS.token) {
      if (state.revoked) return Response.json({ error: 'invalid_grant' }, { status: 400 })
      return Response.json({ access_token: ACCESS, token_type: 'DPoP', expires_in: 900, machine_id: 'm-1', workspace_id: 'ws-1', flows: {} })
    }
    if (path === PATHS.machine) {
      return Response.json({ id: 'm-1', name: 'laptop', workspaceId: 'ws-1', ownerUserId: 'owner-1', flows: { metrics: false, sessionTitles: false, sessionSync: false, remoteAccess: state.remoteAccess, backup: false } })
    }
    return new Response('', { status: 404 })
  }
  return { fetch, seen }
}

/** Persisted preferences, as a restart would read them again: absent means off. */
function prefsFile(initial?: boolean) {
  const file: { remoteAccess?: boolean } = initial === undefined ? {} : { remoteAccess: initial }
  const prefs: TunnelPrefs = { enabled: async () => file.remoteAccess === true, set: async (on) => { file.remoteAccess = on } }
  return { file, prefs }
}

function dialer() {
  const dials: { url: string; headers: Record<string, string>; socket: SocketLike & { closed: number | null } }[] = []
  const connect = (url: string, headers: Record<string, string>) => {
    const socket = { closed: null as number | null, send() {}, close(c?: number) { socket.closed = c ?? 1000 }, onopen: null, onmessage: null, onclose: null, onerror: null } as SocketLike & { closed: number | null }
    dials.push({ url, headers, socket })
    return socket
  }
  return { dials, connect }
}

async function setup(o: { paired?: boolean; enabled?: boolean; remoteAccess?: boolean; revoked?: boolean; store?: ReturnType<typeof memoryStore> } = {}) {
  const store = o.store ?? memoryStore()
  if (o.paired !== false && !o.store) await saveCredential(store, { cloudUrl: CLOUD, machineId: 'm-1', workspaceId: 'ws-1', refreshToken: REFRESH })
  const cloud = fakeCloud({ remoteAccess: o.remoteAccess ?? true, revoked: o.revoked })
  const p = prefsFile(o.enabled)
  const d = dialer()
  const s = new TunnelSupervisor({
    store, prefs: p.prefs, fetch: cloud.fetch, connect: d.connect, agent: 'agentop/test', reconcileMs: 3_600_000,
    local: { async fetch() { return { status: 200, headers: {}, body: new Uint8Array() } } }, stream: () => () => {},
  })
  return { s, store, cloud, p, d }
}

const secretFree = (v: unknown) => {
  const text = JSON.stringify(v)
  for (const needle of [REFRESH, ACCESS, 'privateKey', 'PRIVATE', 'dpop', 'authorization']) expect(text).not.toContain(needle)
}

describe('QA: the supervisor runs the tunnel only when it should', () => {
  test('not paired: nothing dials, nothing asks the Cloud, and status says why', async () => {
    const { s, d, cloud } = await setup({ paired: false, enabled: true })
    await s.reconcile()
    expect(d.dials).toHaveLength(0)
    expect(cloud.seen).toHaveLength(0)
    expect(await s.summary()).toMatchObject({ running: false, why: 'not_paired', tunnel: null })
  })
  test('paired but never switched on (absent preference): OFF — no dial, no Cloud call', async () => {
    const { s, d, cloud } = await setup()
    await s.reconcile()
    expect(d.dials).toHaveLength(0)
    expect(cloud.seen).toHaveLength(0)
    expect(await s.summary()).toMatchObject({ enabled: false, paired: true, running: false, why: 'disabled' })
  })
  test('on here but off in the Cloud: no dial, status says flow_off', async () => {
    const { s, d } = await setup({ enabled: true, remoteAccess: false })
    await s.reconcile()
    expect(d.dials).toHaveLength(0)
    expect(await s.summary()).toMatchObject({ cloudFlow: false, why: 'flow_off' })
  })
  test('the Cloud unreachable on the first look: still reported as paired, not running, no dial', async () => {
    const store = memoryStore()
    await saveCredential(store, { cloudUrl: CLOUD, machineId: 'm-1', workspaceId: 'ws-1', refreshToken: REFRESH })
    const d = dialer()
    const s = new TunnelSupervisor({ store, prefs: prefsFile(true).prefs, fetch: fakeCloud({ remoteAccess: true, down: true }).fetch, connect: d.connect, agent: 't', reconcileMs: 3_600_000, local: { async fetch() { return { status: 200, headers: {}, body: new Uint8Array() } } }, stream: () => () => {} })
    await s.reconcile()
    expect(d.dials).toHaveLength(0)
    expect(await s.summary()).toMatchObject({ paired: true, running: false, tunnel: null })
  })
  test('a revoked credential: no dial, pairing_required', async () => {
    const { s, d } = await setup({ enabled: true, revoked: true })
    await s.reconcile()
    expect(d.dials).toHaveLength(0)
    expect(await s.summary()).toMatchObject({ why: 'pairing_required', running: false })
  })
  test('on → one dial to the tunnel path with a DPoP upgrade; off → the socket closes at once; the summary carries no secret', async () => {
    const { s, d, p } = await setup()
    const on = await s.setEnabled(true)
    await Bun.sleep(30)
    expect(p.file.remoteAccess).toBe(true)
    expect(d.dials).toHaveLength(1)
    expect(d.dials[0]!.url).toBe('wss://cloud.example.test/v1/machine/tunnel')
    expect(d.dials[0]!.headers.authorization).toBe(`DPoP ${ACCESS}`)
    expect(d.dials[0]!.headers['agentistics-tunnel']).toBe('1.1.0')
    expect(on).toMatchObject({ enabled: true, running: true, why: null })
    secretFree(on)
    // A second reconcile with nothing changed does not dial again.
    await s.reconcile()
    expect(d.dials).toHaveLength(1)
    const off = await s.setEnabled(false)
    expect(d.dials[0]!.socket.closed).toBe(1000)
    expect(off).toMatchObject({ enabled: false, running: false, why: 'disabled', tunnel: null })
    s.stop()
  })
  test('a restart reads the switch again: off stays off, on comes back on', async () => {
    const first = await setup()
    await first.s.setEnabled(true)
    await first.s.setEnabled(false)
    first.s.stop()
    // "Restart": a new supervisor over the same store and the same persisted preference.
    const d2 = dialer()
    const again = new TunnelSupervisor({ store: first.store, prefs: first.p.prefs, fetch: first.cloud.fetch, connect: d2.connect, agent: 't', reconcileMs: 3_600_000, local: { async fetch() { return { status: 200, headers: {}, body: new Uint8Array() } } }, stream: () => () => {} })
    await again.reconcile(); await Bun.sleep(30)
    expect(d2.dials).toHaveLength(0)
    await first.p.prefs.set(true)
    const d3 = dialer()
    const third = new TunnelSupervisor({ store: first.store, prefs: first.p.prefs, fetch: first.cloud.fetch, connect: d3.connect, agent: 't', reconcileMs: 3_600_000, local: { async fetch() { return { status: 200, headers: {}, body: new Uint8Array() } } }, stream: () => () => {} })
    await third.reconcile(); await Bun.sleep(30)
    expect(d3.dials).toHaveLength(1)
    third.stop()
  })
  test('the Cloud switching remote access off closes a running tunnel on the next reconcile', async () => {
    const store = memoryStore()
    await saveCredential(store, { cloudUrl: CLOUD, machineId: 'm-1', workspaceId: 'ws-1', refreshToken: REFRESH })
    const state = { remoteAccess: true }
    const cloud = fakeCloud(state)
    const d = dialer()
    const s = new TunnelSupervisor({ store, prefs: prefsFile(true).prefs, fetch: cloud.fetch, connect: d.connect, agent: 't', reconcileMs: 3_600_000, local: { async fetch() { return { status: 200, headers: {}, body: new Uint8Array() } } }, stream: () => () => {} })
    await s.reconcile(); await Bun.sleep(30)
    expect(d.dials).toHaveLength(1)
    state.remoteAccess = false
    await s.reconcile()
    expect(d.dials[0]!.socket.closed).toBe(1000)
    expect(await s.summary()).toMatchObject({ why: 'flow_off', running: false })
  })
})

describe('QA: the tunnel op and `agentop cloud tunnel`', () => {
  test('no supervisor in the service: the op says so instead of pretending', async () => {
    installTunnelSupervisor(null)
    expect(await handleTunnelOp({ verb: 'status' })).toMatchObject({ ok: false, code: 'tunnel_unavailable' })
  })
  test('the op turns it on and off and reports a summary without secrets; an unknown verb is refused', async () => {
    const { s, d } = await setup()
    installTunnelSupervisor(s)
    const on = await handleTunnelOp({ verb: 'on' })
    await Bun.sleep(30)
    expect(on).toMatchObject({ ok: true, enabled: true })
    expect(d.dials).toHaveLength(1)
    secretFree(on)
    expect(await handleTunnelOp({ verb: 'status' })).toMatchObject({ ok: true, enabled: true })
    expect(await handleTunnelOp({ verb: 'off' })).toMatchObject({ ok: true, enabled: false })
    expect(await handleTunnelOp({ verb: 'add-viewer' })).toMatchObject({ ok: false, code: 'bad-request' })
    installTunnelSupervisor(null)
  })

  const cli = (reply: unknown) => {
    const out: string[] = []
    const err: string[] = []
    const asked: unknown[] = []
    return {
      out, err, asked,
      deps: { prefs: async () => ({}), ask: async (r: unknown) => { asked.push(r); return reply }, serviceDown: 'SERVICE-DOWN', out: (l: string) => out.push(l), err: (l: string) => err.push(l) },
    }
  }
  test('status of a running tunnel prints states and counts only — never a field it was not meant to', async () => {
    const c = cli({ ok: true, enabled: true, cloudFlow: true, approvedViewers: 2, refreshToken: REFRESH, tunnel: { state: 'connected', viewers: 1, lastError: null, connectedSince: '2026-12-12T10:00:00.000Z', token: ACCESS } })
    expect(await runCloud(['tunnel', 'status'], c.deps)).toBe(0)
    expect(c.asked).toEqual([{ op: 'cloud-tunnel', verb: 'status' }])
    const text = c.out.join('\n')
    expect(text).toContain('remote access  on')
    expect(text).toContain('approved       2 viewer(s)')
    expect(text).toContain('tunnel         connected since 2026-12-12T10:00:00.000Z')
    expect(text).not.toContain(REFRESH)
    expect(text).not.toContain(ACCESS)
  })
  test('status when off says why and exits 1; terminal escapes from the service are not printed raw', async () => {
    const c = cli({ ok: true, enabled: false, cloudFlow: null, approvedViewers: 0, why: 'disabled', tunnel: null })
    expect(await runCloud(['tunnel', 'status'], c.deps)).toBe(1)
    expect(c.out.join('\n')).toContain('agentop cloud tunnel on')
    const e = cli({ ok: true, enabled: true, cloudFlow: true, approvedViewers: 0, tunnel: { state: 'backoff', viewers: 0, lastError: 'bad\u001b[2Jthing', lastErrorAt: null } })
    expect(await runCloud(['tunnel', 'status'], e.deps)).toBe(0)
    expect(e.out.join('\n')).not.toContain('\u001b')
  })
  test('on/off reach the op; the service down is one sentence and exit 1', async () => {
    const c = cli({ ok: true, enabled: true, cloudFlow: true, approvedViewers: 0, tunnel: null })
    expect(await runCloud(['tunnel', 'on'], c.deps)).toBe(0)
    expect(c.asked).toEqual([{ op: 'cloud-tunnel', verb: 'on' }])
    const down = cli(null)
    expect(await runCloud(['tunnel', 'off'], down.deps)).toBe(1)
    expect(down.err).toEqual(['SERVICE-DOWN'])
    const bad = cli({ ok: true })
    expect(await runCloud(['tunnel', 'nope'], bad.deps)).toBe(2)
    expect(bad.asked).toHaveLength(0)
  })
})
