import { describe, expect, test } from 'bun:test'
import { startNaySession, type NaySpawnDeps } from './nay-web'
import { NAY_CHAT_DIR } from '../nay-chat'

function deps(over: Partial<NaySpawnDeps> = {}) {
  const calls: { spawned?: unknown; filed?: string } = {}
  const d: NaySpawnDeps = {
    ensureDir: async () => {},
    spawn: (async (_lang, body) => { calls.spawned = body; return { ok: true, message: 'started', id: 'm1' } }) as NaySpawnDeps['spawn'],
    launch: async () => ({ ok: true, harness: 'claude' }),
    keyOf: async id => `conv-of-${id}`,
    file: async key => { calls.filed = key },
    now: () => new Date(2026, 8, 29, 14, 5),
    ...over,
  }
  return { d, calls }
}

describe('startNaySession', () => {
  test('the server transport policy reaches the shared spawn without becoming a body field', async () => {
    let access: unknown
    const { d } = deps({ spawn: async (_lang, body, extra) => {
      access = extra
      expect(body).not.toHaveProperty('localShell')
      return { ok: false, message: 'fixture' }
    } })
    await startNaySession('en', d, {}, { localShell: false })
    expect(access).toMatchObject({ localShell: false })
  })
  test('starts claude in Nay\'s own directory and files it by its conversation key', async () => {
    const { d, calls } = deps()
    const out = await startNaySession('pt', d)
    expect(out).toMatchObject({ ok: true, id: 'm1' })
    expect(calls.spawned).toEqual({ harness: 'claude', cwd: NAY_CHAT_DIR, label: 'Nay · 29/09 14:05' })
    expect(calls.filed).toBe('conv-of-m1')
  })

  test('a question typed on the Home screen is the first message; a blank one is not sent', async () => {
    const { d, calls } = deps()
    await startNaySession('pt', d, {}, {}, '  Quanto gastei hoje?  ')
    expect(calls.spawned).toMatchObject({ prompt: 'Quanto gastei hoje?' })
    await startNaySession('pt', d, {}, {}, '   ')
    expect(calls.spawned).not.toHaveProperty('prompt')
  })

  test('a Nay start by a VERIFIED agent carries that identity to the spawn (never owner privileges)', async () => {
    const { d, calls } = deps()
    await startNaySession('en', d, {}, { callerVerified: true })
    expect(calls.spawned).toMatchObject({ callerVerified: true })
    const owner = deps()
    await startNaySession('en', owner.d, {}, { callerVerified: false })
    expect(owner.calls.spawned).not.toHaveProperty('callerVerified')
  })

  test('it starts with what the launch plan chose, and says so in the reply', async () => {
    const { d, calls } = deps({ launch: async () => ({ ok: true, harness: 'claude', model: 'claude-opus-5-5', effort: 'high' }) })
    const out = await startNaySession('en', d)
    expect(calls.spawned).toMatchObject({ harness: 'claude', model: 'claude-opus-5-5', effort: 'high' })
    expect(out).toMatchObject({ launch: { harness: 'claude', model: 'claude-opus-5-5', effort: 'high' } })
  })

  test('own-agent uses its folder and skips analytics initialization', async () => {
    const { d, calls } = deps({
      ensureDir: async () => { throw new Error('analytics files must not be initialized') },
      persona: async () => ({ responder: 'own-agent', cwd: '/tmp/project', label: 'Project agent', mcpEnabled: false }),
    })
    await startNaySession('en', d)
    expect(calls.spawned).toMatchObject({ cwd: '/tmp/project', label: 'Project agent' })
  })

  test('a refused launch plan starts nothing and says why', async () => {
    const { d, calls } = deps({ launch: async () => ({ ok: false, reason: 'unknown_effort', value: 'turbo' }) })
    const out = await startNaySession('en', d)
    expect(out.ok).toBe(false)
    expect(out.message).toContain('effort')
    expect(calls.spawned).toBeUndefined()
  })

  test('a refused start is returned as is and files nothing', async () => {
    const { d, calls } = deps({ spawn: (async () => ({ ok: false, message: 'no' })) as NaySpawnDeps['spawn'] })
    expect(await startNaySession('en', d)).toEqual({ ok: false, message: 'no' })
    expect(calls.filed).toBeUndefined()
  })

  test('a filing failure never turns a started session into a failure', async () => {
    const { d } = deps({ file: async () => { throw new Error('disk') } })
    expect((await startNaySession('en', d)).ok).toBe(true)
  })
})

describe('nayPlacementRows', () => {
  test('one entry per conversation, running when any of its rows runs; store-only and external rows skipped', async () => {
    const { nayPlacementRows } = await import('./nay-web')
    const nay = '/home/u/.agentistics/nay-chat'
    const rows = [
      { id: 'a1', conversationId: 'c1', cwd: nay, state: 'exited' as const },
      { id: 'a2', conversationId: 'c1', cwd: nay, state: 'waiting' as const },
      { id: 'b', conversationId: 'c2', cwd: nay, state: 'lost' as const },
      { id: 'closed:x', cwd: nay, state: 'closed' as const },
      { id: 'p', cwd: nay, state: 'unknown' as const },
      { id: 'w', conversationId: 'c3', cwd: '/home/u/work', state: 'waiting' as const },
    ]
    expect(nayPlacementRows(rows)).toEqual([{ key: 'c1', running: true }, { key: 'c2', running: false }])
  })
})
