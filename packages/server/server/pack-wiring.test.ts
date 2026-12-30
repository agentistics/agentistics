/** One test per place the redaction is wired in: each fails when its call is taken out. */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChatTurn } from '@agentistics/core'
import { CANARY, fakeChecker, leaks, PACK_BODY } from './pack-redact.testing'
import { createSessionsPoller } from './sessions/sessions-host'
import { redactForViewer } from './pack-redact'

const quoted = `${CANARY}\n${PACK_BODY}`

describe('the viewers\' wrapper', () => {
  test('uses the given check and the reader\'s language', () => {
    const out = redactForViewer([{ content: `as the pack says: ${PACK_BODY}` }], fakeChecker(), new URL('http://x/?lang=pt'))
    expect(out).toEqual([{ content: '[pacote do agentistics · o conteúdo não é exibido]' }])
  })
})

describe('the fleet poll', () => {
  const turns: ChatTurn[] = [{ role: 'assistant', text: quoted, tools: [{ name: 'agentistics_x_pack_load', output: PACK_BODY }] }]
  const backend = {
    id: 'tmux', unavailable: async () => undefined, spawn: async () => {},
    list: async () => [{ id: 'a', createdMs: Date.now() - 1000, attached: false, alive: true, lastActivityMs: Date.now() }],
    capture: async () => ['❯ '], kill: async () => true, attachCommand: () => [], detachHint: async () => '',
    sendText: async () => true, sendTextRaw: async () => true, sendKey: async () => true, sendPaste: async () => true,
    titleOf: () => quoted,
  }
  const poll = async (extra: Record<string, unknown>) => {
    const p = createSessionsPoller({
      backend: backend as never,
      readRegistry: async () => [{ id: 'a', harness: 'claude', cwd: '/repo/a', createdAt: new Date().toISOString(), conversationId: 'c-a' }],
      scanProcesses: async () => ({ procs: [] }),
      ...extra,
    } as never)
    return (await p.poll()).sessions[0]!
  }
  const reader = { resolve: async () => '/nowhere/c-a.jsonl', read: async () => ({ turns, older: false }), readRecent: async () => turns }

  test('the tail read off the transcript', async () => {
    const row = await poll({ transcriptReader: () => reader })
    expect(row.chatTurns?.length).toBe(1)
    expect(leaks(row.chatTurns)).toBe(false)
  })
  test('the tail a chat channel fed', async () => {
    const feed = {
      sync() {}, reading: () => undefined, tail: () => turns, forceScreen() {}, takeForced: () => false, screenRead() {},
      lastScreen: () => undefined, setScreenApproval() {}, screenApproval: () => false, onChange: () => () => {}, followed: () => [],
    }
    const row = await poll({ adapterState: () => feed, transcriptReader: () => null })
    expect(row.chatTurns?.length).toBe(1)
    expect(leaks(row.chatTurns)).toBe(false)
  })
  test('a title the protocol generated', async () => {
    const row = await poll({ transcriptReader: () => null })
    expect(row.harnessName).toContain('its content is not shown')
    expect(leaks(row.harnessName)).toBe(false)
  })
})

describe('/api/data', () => {
  let dir = ''
  let out: any
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'pack-data-'))
    const env = { ...process.env, HOME: dir, CLAUDE_DIR: join(dir, '.claude'), CODEX_DIR: join(dir, '.codex'), GEMINI_DIR: join(dir, '.gemini'), KIMI_DIR: join(dir, '.kimi-code'), COPILOT_DIR: join(dir, '.copilot'), AGENTISTICS_DIR: join(dir, '.agentistics'), AGENTISTICS_DATA_DIR: join(dir, '.agentistics') }
    const run = async (...args: string[]) => {
      const child = Bun.spawn([process.execPath, join(import.meta.dir, 'pack-data.child.testing.ts'), ...args], { env, stdout: 'pipe', stderr: 'pipe' })
      const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])
      await child.exited
      const line = stdout.trim().split('\n').at(-1) ?? ''
      if (!line.startsWith('{')) throw new Error(`the data child printed nothing: ${stderr.slice(-2000)}`)
      return JSON.parse(line)
    }
    out = { ...(await run()), ...(await run('snapshot')) }
  }, 90_000)
  afterAll(async () => { if (dir) await rm(dir, { recursive: true, force: true }) })

  test('the quick payload', () => {
    expect(out.quick.partialReason).toBe('quick')
    expect(out.quick.sessions.length).toBe(1)
    expect(leaks(out.quick.sessions)).toBe(false)
  })
  test('the full build: labels, agent descriptions, workflows', () => {
    expect(out.full.sessions.length).toBe(1)
    expect(out.full.workflows.length).toBe(1)
    expect(leaks([out.full.sessions, out.full.workflows])).toBe(false)
  })
  test('the previous run\'s snapshot', () => {
    expect(out.snapshot.partialReason).toBe('snapshot')
    expect(out.snapshot.sessions.length).toBe(1)
    expect(leaks([out.snapshot.sessions, out.snapshot.workflows])).toBe(false)
  })
})

/** The routes live in `index.ts`, which only a whole server can call: their wiring is read off the source. */
describe('route wiring', () => {
  test('every transcript viewer and the Nay chat send through the wrapper', async () => {
    const src = await readFile(join(import.meta.dir, 'index.ts'), 'utf-8')
    const readers = /await (?:listClaudeSessions|listCodexSessions|listGeminiSessions|listCopilotSessions|getClaudeSessionMessages|getCodexSessionMessages|getGeminiSessionMessages|getCopilotSessionMessages|getNaySessionMessages)\(/g
    expect([...src.matchAll(readers)].length).toBe(9)
    const bodies = [...src.matchAll(/JSON\.stringify\((sessions|messages|msgs)\)/g)]
    expect(bodies.length).toBe(1) // the Nay list, redacted as it is read (below)
    expect([...src.matchAll(/JSON\.stringify\(withoutPackText\((?:sessions|messages|msgs|await getClaudeSessionPage)/g)].length).toBe(10)
    expect(src).toContain('const withoutPackText = <T>(v: T, url: URL): T => redactForViewer(v, engine()?.packs, url)')
    expect(src).toContain('listNaySessions(text => withoutPackText(text, url))')
    expect(src).toContain('JSON.stringify(withoutPackText({ text }, url))')
    expect(src).toContain('JSON.stringify(withoutPackText({ error: err }, url))')
  })
  test('the engine search is given the whole-turn rule', async () => {
    const src = await readFile(join(import.meta.dir, 'sessions', 'adapter-chat-web.ts'), 'utf-8')
    expect(src).toContain('hides: (turn, snippet) => packHidesHit(turn, snippet, engine()?.packs)')
  })
})
