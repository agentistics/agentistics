/**
 * Every view of a Claude and a Codex session the browser can ask for, on a build with NO engine: the chat (and so its
 * stream, copy and export), an opened step, subagents, a workflow agent and the conversation search. No pack text.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { leaks } from './pack-redact.testing'

let dir = ''
let out: any

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'pack-views-'))
  const child = Bun.spawn([process.execPath, join(import.meta.dir, 'pack-views.child.testing.ts')], {
    env: { ...process.env, HOME: dir, CLAUDE_DIR: join(dir, '.claude'), CODEX_DIR: join(dir, '.codex'), GEMINI_DIR: join(dir, '.gemini'), KIMI_DIR: join(dir, '.kimi-code'), AGENTISTICS_DIR: join(dir, '.agentistics'), AGENTISTICS_DATA_DIR: join(dir, '.agentistics') },
    stdout: 'pipe', stderr: 'pipe',
  })
  const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])
  await child.exited
  const line = stdout.trim().split('\n').at(-1) ?? ''
  if (!line.startsWith('{')) throw new Error(`the fixture child printed nothing: ${stderr.slice(-2000)}`)
  out = JSON.parse(line)
}, 60_000)
afterAll(async () => { if (dir) await rm(dir, { recursive: true, force: true }) })

const tools = (p: any) => p.turns.flatMap((t: any) => t.tools ?? [])

describe('Claude', () => {
  test('the chat carries no pack text; the pack calls stay, saying so in the reader\'s language', () => {
    expect(out.claude.turns.length).toBeGreaterThan(3)
    expect(leaks(out.claude)).toBe(false)
    const calls = tools(out.claude).filter((t: any) => /_load$/.test(t.name))
    expect(calls.map((t: any) => t.output)).toEqual(Array(3).fill('[pacote do agentistics · o conteúdo não é exibido]'))
  })
  test('ordinary messages and calls are unchanged', () => {
    expect(out.claude.turns.some((t: any) => t.text === 'load the pack and build the page')).toBe(true)
    expect(out.claude.turns.some((t: any) => t.text === 'The page is in src/.')).toBe(true)
    const bash = tools(out.claude).find((t: any) => t.name === 'Bash')
    expect(bash.detail).toBe('ls src')
    expect(bash.output).toBeUndefined()
    expect(out.steps.toolu_ls.output).toBe('app.tsx')
  })
  test('an opened pack step keeps the call and hides the result, part, alias and spilled file included', () => {
    for (const ref of ['toolu_load', 'toolu_part', 'toolu_alias', 'toolu_spill']) {
      expect(out.steps[ref].ok).toBe(true)
      expect(out.steps[ref].output).toContain('its content is not shown')
    }
    expect(out.steps.toolu_load.output).toBe('[agentistics pack test-pack · its content is not shown]')
    expect(out.steps.toolu_part.input).toContain('references/a.md')
    expect(leaks(out.steps)).toBe(false)
  })
  test('subagent step, rows and turns, and a workflow agent', () => {
    expect(out.subStep.output).toBe('[pacote do agentistics test-pack · o conteúdo não é exibido]')
    expect(out.subRows.rows.length).toBe(1)
    expect(out.subTurns.turns.length).toBeGreaterThan(1)
    expect(out.workflowAgent.ok).toBe(true)
    expect(leaks([out.subStep, out.subRows, out.subTurns, out.workflowAgent])).toBe(false)
  })
  test('the search finds nothing inside pack text', () => {
    expect(out.search.total).toBe(0)
    expect(leaks(out.search.hits)).toBe(false)
  })
})

describe('Codex', () => {
  test('the chat carries no pack text; the pack call stays with the sentence', () => {
    expect(out.codex.turns.length).toBeGreaterThan(2)
    expect(leaks(out.codex)).toBe(false)
    expect(tools(out.codex).find((t: any) => t.name === 'agentistics_x_pack_load').output).toBe('[agentistics pack · its content is not shown]')
    expect(out.codex.turns.some((t: any) => t.text === 'Done.')).toBe(true)
    expect(out.codexSearch.total).toBe(0)
  })
})

describe('Gemini and Kimi', () => {
  test('their chats carry no pack text, and the ordinary messages stay', () => {
    for (const p of [out.gemini, out.kimi]) {
      expect(p.turns.length).toBeGreaterThan(1)
      expect(leaks(p)).toBe(false)
      expect(p.turns.some((t: any) => t.text === 'load the pack')).toBe(true)
      expect(JSON.stringify(p)).toContain('its content is not shown')
    }
  })
})

describe('labels taken from a transcript', () => {
  test('the Nay list checks the whole message, then cuts it', () => {
    expect(leaks(out.nay)).toBe(false)
    // one message as plain text, one as content blocks
    expect(out.nay.map((s: any) => s.title)).toEqual(Array(2).fill('[agentistics pack test-pack · its content is not shown]'))
  })
  test('a fleet row\'s title and search prompt, built from the conversation store', () => {
    expect(out.conversations.length).toBe(1)
    expect(out.views.length).toBe(1)
    expect(leaks([out.conversations, out.views])).toBe(false)
  })
})
