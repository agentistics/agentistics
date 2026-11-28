/** The built-in browser rule in the briefing: present exactly where the `agentistics_browser_*` tools work. */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { BRIEFING_VERSION, briefingSkills } from '../briefing'
import { NAY_CLAUDE_MD } from '../chat-tty'
import { BROWSER_RULE_LINE, CONTEXT_TOOL_NAMES, contextBlock, contextText, type ContextInput } from './agentistics-context'
import { resolveContextBrowser } from './spawn-context'

const base: ContextInput = { sessionId: 'abc123', cwd: '/w/proj' }
const HARNESSES = ['claude', 'codex', 'gemini', 'opencode'] as const
const ROLES = ['leader', 'worker'] as const
const LANGS = ['en', 'pt'] as const
const ON = { capable: true, preference: async () => undefined, binFound: () => true }

describe('the rule line', () => {
  test('snapshot, en', () => {
    expect(BROWSER_RULE_LINE.en).toBe(
      '- Browser: for any page or URL the user asks you to open, visit, check, test, log into or screenshot, USE the agentistics built-in browser (`agentistics_browser_navigate`, then `agentistics_browser_snapshot`/`click`/`type`/`screenshot`); the user watches it live in this session\'s browser card. Never another browser for that (Playwright/Chrome MCP, Claude in Chrome, computer use, `xdg-open`/`open`, a headless browser) unless the user names it. `curl`/web fetch only to read text for your own research, never to check a page for the user. The padlock is the user\'s: wait (`agentistics_browser_wait_unlock`).',
    )
  })
  test('snapshot, pt', () => {
    expect(BROWSER_RULE_LINE.pt).toBe(
      '- Navegador: para qualquer página ou URL que o usuário pedir para abrir, visitar, conferir, testar, fazer login ou tirar print, USE o navegador integrado do agentistics (`agentistics_browser_navigate`, depois `agentistics_browser_snapshot`/`click`/`type`/`screenshot`); o usuário acompanha ao vivo no card do navegador desta sessão. Nunca outro navegador para isso (MCP de Playwright/Chrome, Claude in Chrome, computer use, `xdg-open`/`open`, navegador headless), a menos que o usuário o cite. `curl`/web fetch só para ler texto na sua própria pesquisa, nunca para conferir uma página para o usuário. O cadeado é do usuário: espere (`agentistics_browser_wait_unlock`).',
    )
  })
  test('every tool it names is a registered one', () => {
    for (const line of [BROWSER_RULE_LINE.en, BROWSER_RULE_LINE.pt]) {
      for (const [name] of line.matchAll(/agentistics_browser_[a-z_]*[a-z]/g)) expect(CONTEXT_TOOL_NAMES as readonly string[]).toContain(name)
    }
  })
})

describe('the briefing says it for every harness, leader and worker, pt and en', () => {
  for (const harness of HARNESSES) {
    for (const role of ROLES) {
      for (const lang of LANGS) {
        test(`${harness} ${role} ${lang}`, async () => {
          const on: ContextInput = { ...base, role, lang, ...(await resolveContextBrowser(harness, ON)) }
          expect(contextText(on).split('\n')).toContain(BROWSER_RULE_LINE[lang])
          expect(contextBlock(on)).toContain(BROWSER_RULE_LINE[lang])
          expect(contextText(on)).toContain('agentistics_browser_navigate')
          const off: ContextInput = { ...base, role, lang, ...(await resolveContextBrowser(harness, { ...ON, binFound: () => false })) }
          expect(contextText(off)).not.toContain('agentistics_browser_')
        })
      }
    }
  }
})

describe('omitted exactly where the tools would refuse', () => {
  test('exposure profile without host power', async () => {
    expect(await resolveContextBrowser('claude', { ...ON, capable: false })).toEqual({})
  })
  test('switched off in Settings; an explicit true or no answer stays on', async () => {
    expect(await resolveContextBrowser('claude', { ...ON, preference: async () => false })).toEqual({})
    expect(await resolveContextBrowser('claude', { ...ON, preference: async () => true })).toEqual({ browser: true })
    expect(await resolveContextBrowser('claude', ON)).toEqual({ browser: true })
  })
  test('no browser executable', async () => {
    expect(await resolveContextBrowser('claude', { ...ON, binFound: () => false })).toEqual({})
  })
  test('a harness that does not receive the browser tools (Hermes)', async () => {
    expect(await resolveContextBrowser('hermes', ON)).toEqual({})
  })
  test('a check that cannot answer promises nothing', async () => {
    expect(await resolveContextBrowser('claude', { ...ON, preference: async () => { throw new Error('unreadable') } })).toEqual({})
  })
  test('without the flag the context names no browser tool', () => {
    expect(contextText(base)).not.toContain('agentistics_browser_')
  })
})

test('every spawn door asks for it', () => {
  const read = (f: string) => readFileSync(join(import.meta.dir, f), 'utf8')
  for (const [file, doors] of [['cli-session.ts', 2], ['../cli-start.ts', 1]] as const) {
    const src = read(file)
    expect(src.match(/buildSpawnContext\(/g)).toHaveLength(doors)
    expect(src.match(/resolveContextBrowser\(/g)).toHaveLength(doors)
  }
})

test('the navigate tool description opens by saying it is THE browser', () => {
  const source = readFileSync(join(import.meta.dir, '../../../mcp/agentistics-mcp.ts'), 'utf8')
  const description = /name: "agentistics_browser_navigate",\s+description:\s+"([^"]*)"/.exec(source)?.[1] ?? ''
  expect(description.startsWith('The browser for any browsing the user asks for; shown live to the user.')).toBe(true)
})

test('the managed QA skill points at the built-in browser, conditionally, and is re-installed', () => {
  const body = briefingSkills().find(s => s.name === 'agentistics-qa-releases')!.body
  expect(body).toContain('agentistics_browser_navigate')
  expect(body).toContain('context lists')
  expect(BRIEFING_VERSION).toBeGreaterThanOrEqual(5)
})

test('Nay gets the same rule', () => {
  expect(NAY_CLAUDE_MD).toContain('agentistics_browser_navigate')
  expect(NAY_CLAUDE_MD).toContain('context lists')
})
