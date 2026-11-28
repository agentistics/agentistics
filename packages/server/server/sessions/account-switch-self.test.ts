/**
 * A live session must never switch its OWN account: the switch ends the target process, so the command
 * that asked dies with it and whatever it was leading is left alone. The rule lives in
 * `switchSessionAccountImpl`; these tests drive it through every door (host call, CLI, HTTP/MCP).
 */
import { describe, expect, test } from 'bun:test'
import type { SwitchAccountRequest } from '@agentistics/tui/control'
import { switchSessionAccountImpl, type SwitchHostDeps } from './account-switch-host'
import { handleAccountSwitchRoute, type SwitchRouteDeps } from './account-switch-web'
import { switchAccount } from './cli-session'
import { withResumeLock } from './resume-lock'
import type { SpawnAccountRow } from './spawn-account'
import type { ManagedSession, SessionBackend } from './types'

const acc = (o: Partial<SpawnAccountRow> & { id: string }): SpawnAccountRow =>
  ({ harness: 'claude', root: null, bound: true, available: true, firstSeen: 1, ...o })

const mk = (id: string, conversationId: string): ManagedSession =>
  ({ id, harness: 'claude', cwd: '/w', createdAt: '2026-10-24T00:00:00Z', conversationId, accountId: 'acc_a', label: id })

function world() {
  const rows: ManagedSession[] = [mk('lead000001', 'conv-lead'), mk('other00002', 'conv-other')]
  const alive = new Set(rows.map(r => r.id))
  const killed: string[] = []
  const spawned: string[] = []
  const backend = {
    list: async () => [...alive].map(id => ({ id, alive: true })) as never,
    kill: async (id: string) => { alive.delete(id); killed.push(id); return true },
  }
  const deps: SwitchHostDeps = {
    lang: 'en',
    backend,
    withLock: withResumeLock,
    resume: async r => { const id = `new-${r.replaces}`; alive.add(id); return { ok: true, message: 'ok', id } },
    spawn: async () => { spawned.push('x'); alive.add('cross'); return { ok: true, message: 'ok', id: 'cross' } },
    io: {
      readRows: async () => rows.map(r => ({ ...r })),
      context: async () => ({ enabled: true, accounts: [acc({ id: 'acc_a' }), acc({ id: 'acc_b', root: '/r/b' }), acc({ id: 'acc_k', harness: 'codex', root: '/r/k' })] }),
      findFiles: async () => ({ transcript: '/home/u/.claude/projects/-w/conv.jsonl' }),
      copy: async () => {},
      limit: async () => null,
      killAndRetire: async (_id, kill) => kill(),
      hold: async () => ({ state: 'none' }),
      startable: async () => ['claude', 'codex'],
      turns: async () => ({ turns: [] }),
      role: async () => undefined,
      label: async () => undefined,
      link: async () => {},
    },
  }
  const host = { switchSessionAccount: (req: SwitchAccountRequest) => switchSessionAccountImpl(req, deps) }
  return { rows, deps, host, killed, spawned, backend }
}

describe('switchSessionAccountImpl: a session cannot switch itself', () => {
  test('the caller IS the target: refused, nothing ended, the way out is named', async () => {
    const w = world()
    const out = await switchSessionAccountImpl({ id: 'lead000001', accountId: 'acc_b', callerSessionId: 'lead000001' }, w.deps)
    expect(out).toMatchObject({ ok: false, code: 'self_switch', status: 409 })
    expect(out.message).toContain('agentop session claude --handoff --account acc_b --bg -p')
    expect(w.killed).toEqual([])
  })
  test('another harness is refused the same way, before anything is spawned', async () => {
    const w = world()
    const out = await switchSessionAccountImpl({ id: 'lead000001', accountId: 'acc_k', harness: 'codex', callerSessionId: 'lead000001' }, w.deps)
    expect(out).toMatchObject({ ok: false, code: 'self_switch' })
    expect(out.message).toContain('agentop session codex --handoff --account acc_k')
    expect(w.spawned).toEqual([])
    expect(w.killed).toEqual([])
  })
  test('an older row of the caller\'s own conversation is still the caller', async () => {
    const w = world()
    w.rows.push({ ...mk('older00003', 'conv-lead'), endedAt: '2026-10-24T01:00:00Z' })
    const out = await switchSessionAccountImpl({ id: 'older00003', accountId: 'acc_b', callerSessionId: 'lead000001' }, w.deps)
    expect(out.code).toBe('self_switch')
    expect(w.killed).toEqual([])
  })
  test('in Portuguese', async () => {
    const w = world()
    const out = await switchSessionAccountImpl({ id: 'lead000001', accountId: 'acc_b', callerSessionId: 'lead000001' }, { ...w.deps, lang: 'pt' })
    expect(out.message).toContain('não pode trocar a própria conta')
  })
  test('a session switching ANOTHER session still works', async () => {
    const w = world()
    const out = await switchSessionAccountImpl({ id: 'other00002', accountId: 'acc_b', callerSessionId: 'lead000001', callerVerified: true }, w.deps)
    expect(out.ok).toBe(true)
    expect(w.killed).toEqual(['other00002'])
  })
  test('the owner (UI) and the server\'s automatic switch carry no caller: unchanged', async () => {
    const w = world()
    const out = await switchSessionAccountImpl({ id: 'lead000001', accountId: 'acc_b', resendPending: true }, w.deps)
    expect(out.ok).toBe(true)
    expect(w.killed).toEqual(['lead000001'])
  })
})

describe('agentop session switch-account (CLI)', () => {
  const run = async (w: ReturnType<typeof world>, ref: string, env: string | undefined) => {
    const before = process.env.AGENTOP_MANAGED_ID
    const said: string[] = []
    const { log, error } = console
    console.log = console.error = (...a: unknown[]) => { said.push(a.join(' ')) }
    if (env) process.env.AGENTOP_MANAGED_ID = env
    else delete process.env.AGENTOP_MANAGED_ID
    const backend = {
      list: async () => w.rows.map(r => ({ id: r.id, alive: true, name: `agentop-${r.id}`, cwd: r.cwd })),
      listPanePids: async () => new Map<string, number>(),
    } as unknown as SessionBackend
    try {
      const code = await switchAccount({ ref, accountId: 'acc_b' }, backend, { readRows: async () => w.rows, host: async () => w.host })
      return { code, said: said.join('\n') }
    } finally {
      console.log = log
      console.error = error
      if (before === undefined) delete process.env.AGENTOP_MANAGED_ID
      else process.env.AGENTOP_MANAGED_ID = before
    }
  }
  test('run from inside the target: refused with the sentence, nothing ended', async () => {
    const w = world()
    const out = await run(w, 'lead000001', 'lead000001')
    expect(out.code).toBe(1)
    expect(out.said).toContain('--handoff --account acc_b')
    expect(w.killed).toEqual([])
  })
  test('run from inside another session: switches', async () => {
    const w = world()
    expect((await run(w, 'other00002', 'lead000001')).code).toBe(0)
    expect(w.killed).toEqual(['other00002'])
  })
  test('run from the owner\'s own terminal: switches', async () => {
    const w = world()
    expect((await run(w, 'lead000001', undefined)).code).toBe(0)
    expect(w.killed).toEqual(['lead000001'])
  })
})

describe('POST /api/fleet/switch-account (the MCP tool\'s door)', () => {
  const post = async (w: ReturnType<typeof world>, body: Record<string, unknown>) => {
    const deps: SwitchRouteDeps = {
      readRows: async () => w.rows,
      verify: async (id, token) => typeof id === 'string' && token === 'proof' ? id : null,
      host: async () => w.host,
      kick: () => {},
    }
    const url = new URL('http://localhost/api/fleet/switch-account')
    const res = (await handleAccountSwitchRoute(new Request(url, { method: 'POST', body: JSON.stringify(body) }), url, {}, deps))!
    return { status: res.status, out: await res.json() as { ok: boolean; code?: string; message: string } }
  }
  const me = { id: 'lead000001', token: 'proof' }
  test('the verified actor names itself: refused', async () => {
    const w = world()
    const r = await post(w, { id: 'lead000001', accountId: 'acc_b', session: me })
    expect(r.status).toBe(409)
    expect(r.out).toMatchObject({ ok: false, code: 'self_switch' })
    expect(w.killed).toEqual([])
  })
  test('by its conversation id: refused', async () => {
    const w = world()
    expect((await post(w, { id: 'conv-lead', accountId: 'acc_b', session: me })).out.code).toBe('self_switch')
    expect(w.killed).toEqual([])
  })
  test('with `ref` omitted: the target is the actor, so refused with the same words', async () => {
    const w = world()
    const r = await post(w, { accountId: 'acc_b', session: me })
    expect(r.out).toMatchObject({ ok: false, code: 'self_switch' })
    expect(r.out.message).toContain('--handoff')
    expect(w.killed).toEqual([])
  })
  test('a verified actor switching another session: switches', async () => {
    const w = world()
    expect((await post(w, { id: 'other00002', accountId: 'acc_b', session: me })).status).toBe(200)
    expect(w.killed).toEqual(['other00002'])
  })
  test('the browser (no session proof): switches', async () => {
    const w = world()
    expect((await post(w, { id: 'lead000001', accountId: 'acc_b' })).status).toBe(200)
    expect(w.killed).toEqual(['lead000001'])
  })
  test('a forged proof is no actor: an omitted ref stays a bad request', async () => {
    const w = world()
    expect((await post(w, { accountId: 'acc_b', session: { id: 'lead000001', token: 'nope' } })).status).toBe(400)
  })
})
