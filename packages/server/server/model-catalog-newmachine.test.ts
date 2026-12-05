/**
 * A new machine, with no history: the picker still lists every current model. The CLIs here are FAKE
 * scripts, so the real `initialize` runner is exercised without this machine's accounts.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { modelsFor } from '@agentistics/core'
import { modelCatalog, peekModelCatalog, resetModelCatalogForTests, setCatalogClockForTests, setCliResolverForTests, warmModelCatalogs } from './model-catalog'
import { parseClaudeInitialize } from './model-catalog-parse'

let dir = ''
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'catalog-new-')) })
afterEach(() => { resetModelCatalogForTests(); rmSync(dir, { recursive: true, force: true }) })

const announced = (value: string, resolvedModel: string, displayName: string) => ({ value, resolvedModel, displayName })
const SIGNED_IN = [
  announced('default', 'claude-opus-9', 'Default (recommended)'),
  announced('opus', 'claude-opus-9', 'Opus 9'),
  announced('claude-opus-8', 'claude-opus-8', 'Opus 8'),
]
const SIGNED_OUT = [announced('default', 'claude-opus-9', 'Default (recommended)'), announced('opus', 'claude-opus-9', 'Opus')]

/** A fake `claude` that answers `initialize` only when asked for the given account root. */
function fakeClaude(models: unknown): string {
  const bin = join(dir, 'claude')
  const reply = JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: 'catalog', response: { models } } })
  writeFileSync(join(dir, 'reply.json'), reply + '\n')
  writeFileSync(bin, `#!/bin/sh\nread line\nprintf '%s' "$CLAUDE_CONFIG_DIR" > '${dir}/asked-root'\ncat '${dir}/reply.json'\n`)
  chmodSync(bin, 0o755)
  return bin
}

const emptyRoot = (name: string): string => { const r = join(dir, name); mkdirSync(r); return r }
const ids = (list: { id: string }[]) => list.map(m => m.id)

describe('a machine with no history', () => {
  test('claude: no CLI answer and no cache → the whole current table, typed id still open', async () => {
    setCliResolverForTests(() => null)
    const got = await modelCatalog('claude', emptyRoot('r'))
    expect(ids(got.models)).toEqual(ids(modelsFor('claude')))
    expect(got.models.length).toBe(17)
    expect(got.freeText).toBe(true)
  })

  test('claude: what the account announces is the list, asked with its own config dir', async () => {
    const bin = fakeClaude(SIGNED_IN)
    setCliResolverForTests(() => bin)
    const root = emptyRoot('account')
    const got = await modelCatalog('claude', root)
    expect(ids(got.models)).toEqual(['opus', 'claude-opus-9', 'claude-opus-8'])
    expect(got.models[0]?.label).toBe('Opus 9')
    expect(got.source).toBe('cli')
    expect(await Bun.file(join(dir, 'asked-root')).text()).toBe(root)
  })

  test('claude: a signed-out answer (aliases only) never shrinks the list', async () => {
    const bin = fakeClaude(SIGNED_OUT)
    setCliResolverForTests(() => bin)
    const got = await modelCatalog('claude', emptyRoot('r'))
    expect(ids(got.models)).toEqual(ids(modelsFor('claude')))
  })

  test('claude with history: a cached catalog stands in when the CLI says nothing', async () => {
    setCliResolverForTests(() => null)
    const root = emptyRoot('r')
    mkdirSync(join(root, 'cache', 'model-catalog'), { recursive: true })
    writeFileSync(join(root, 'cache', 'model-catalog', 'c.json'), JSON.stringify({ catalog: { config: { models: [{ id: 'claude-cached', name: 'Cached' }] } } }))
    expect(ids((await modelCatalog('claude', root)).models)).toEqual(['claude-cached'])
  })

  test('codex: no cache and no CLI → the current table', async () => {
    setCliResolverForTests(() => null)
    const got = await modelCatalog('codex', join(dir, 'missing'))
    expect(ids(got.models)).toEqual(ids(modelsFor('codex')))
    expect(got.models.length).toBe(6)
  })

  test('codex: no cache → the installed binary completes the table', async () => {
    const bin = join(dir, 'codex')
    writeFileSync(bin, `#!/bin/sh\n[ "$1 $2" = "debug models" ] && echo '{"models":[{"slug":"gpt-new","visibility":"list"},{"slug":"hidden","visibility":"hide"}]}'\n`)
    chmodSync(bin, 0o755)
    setCliResolverForTests(() => bin)
    const got = await modelCatalog('codex', emptyRoot('r'))
    expect(ids(got.models)).toEqual([...ids(modelsFor('codex')), 'gpt-new'])
    expect(got.freeText).toBe(true)
  })

  test('copilot and hermes are unchanged', async () => {
    expect(ids((await modelCatalog('copilot')).models)).toEqual(['auto'])
    expect((await modelCatalog('hermes')).models).toEqual([])
  })
})

describe('the claude spawn is bounded', () => {
  /** A fake `claude` that logs each start (pid) and then behaves as `body` says. */
  function counted(body: string): { bin: string; starts: () => Promise<string[]> } {
    const bin = join(dir, 'claude')
    const reply = JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: 'catalog', response: { models: SIGNED_IN } } })
    writeFileSync(join(dir, 'reply.json'), reply + '\n')
    writeFileSync(join(dir, 'starts'), '')
    writeFileSync(bin, `#!/bin/sh\necho $$ >> '${dir}/starts'\n${body.replace('REPLY', `cat '${dir}/reply.json'`)}\n`)
    chmodSync(bin, 0o755)
    return { bin, starts: async () => (await Bun.file(join(dir, 'starts')).text()).split('\n').filter(Boolean) }
  }

  test('boot never spawns it; asks inside 6 h reuse one answer; an expired one is asked again', async () => {
    const cli = counted('REPLY')
    setCliResolverForTests(name => (name === 'claude' ? cli.bin : null))
    let t = 1_000_000
    setCatalogClockForTests(() => t)
    warmModelCatalogs()
    await Bun.sleep(150)
    expect(await cli.starts()).toHaveLength(0)
    const root = emptyRoot('r')
    await modelCatalog('claude', root)
    t += 6 * 60 * 60_000 - 1
    await modelCatalog('claude', root)
    peekModelCatalog('claude', root)
    await Bun.sleep(100)
    expect(await cli.starts()).toHaveLength(1)
    t += 2
    await modelCatalog('claude', root)
    await Bun.sleep(300)
    expect(await cli.starts()).toHaveLength(2)
  })

  test('one spawn in flight per account, however many ask', async () => {
    const cli = counted('sleep 0.3; REPLY')
    setCliResolverForTests(() => cli.bin)
    const a = emptyRoot('a')
    const b = emptyRoot('b')
    await Promise.all([a, a, a, b, b].map(r => modelCatalog('claude', r)))
    expect(await cli.starts()).toHaveLength(2)
  })

  test('a CLI that never answers is killed within 8 s and the cache stands in, silently', async () => {
    const cli = counted('exec sleep 60')
    setCliResolverForTests(() => cli.bin)
    const root = emptyRoot('r')
    mkdirSync(join(root, 'cache', 'model-catalog'), { recursive: true })
    writeFileSync(join(root, 'cache', 'model-catalog', 'c.json'), JSON.stringify({ catalog: { config: { models: [{ id: 'claude-cached', name: 'Cached' }] } } }))
    expect(ids((await modelCatalog('claude', root)).models)).toEqual(ids(modelsFor('claude'))) // 2.5 s: the table
    await Bun.sleep(6_500)
    expect(ids(peekModelCatalog('claude', root).models)).toEqual(['claude-cached'])
    const [pid] = await cli.starts()
    expect(() => process.kill(Number(pid), 0)).toThrow()
  }, 20_000)
})

test('parseClaudeInitialize: junk is null, never a throw', () => {
  const p = { verifiedAt: '2026-12-04', source: 't' }
  expect(parseClaudeInitialize(undefined, p)).toBeNull()
  expect(parseClaudeInitialize([1, {}], p)).toBeNull()
})
