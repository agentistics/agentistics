/**
 * No model picker draws one name twice: at 390 px the id is not drawn, so an alias beside the id it
 * points at read as two identical rows. The fold is of what is DRAWN; both ids stay accepted.
 */
import { describe, expect, test } from 'bun:test'
import { findModel, foldAliases, modelsFor, type ModelOption } from '@agentistics/core'
import { catalogFields } from './model-catalog-fields'
import { parseClaudeInitialize, parseCodexModelsCache, parseOpencodeModels, resolveChatModel } from './model-catalog-parse'

const p = { verifiedAt: '2026-12-04', source: 't' }
const repeated = (list: { label: string }[]) => list.map(m => m.label).filter((l, i, all) => all.indexOf(l) !== i)
const drawn = (harness: string, models: ModelOption[], keep?: string) =>
  catalogFields([], { models, source: 'cli', freeText: false }, { harness, ...(keep ? { keep } : {}) }).models

const announced = parseClaudeInitialize([
  { value: 'default', resolvedModel: 'claude-opus-9', displayName: 'Default (recommended)' },
  { value: 'opus', resolvedModel: 'claude-opus-9', displayName: 'Opus 9' },
  { value: 'claude-opus-8', resolvedModel: 'claude-opus-8', displayName: 'Opus 8' },
], p)!

describe('one row per model', () => {
  test('no name is repeated in any list', () => {
    const lists: [string, ModelOption[]][] = [
      ['claude', modelsFor('claude')],
      ['claude', announced],
      ['codex', modelsFor('codex')],
      ['codex', parseCodexModelsCache('{"models":[{"slug":"a","display_name":"A","visibility":"list"}]}', p)!],
      ['opencode', parseOpencodeModels('openai/gpt-5\nopenrouter/gpt-5\n', p)!],
      ['copilot', modelsFor('copilot')],
    ]
    for (const [harness, list] of lists) expect(repeated(drawn(harness, list))).toEqual([])
  })

  test('claude: the full id is the row, the alias still resolves to it', () => {
    const rows = drawn('claude', modelsFor('claude'))
    expect(rows.map(m => m.id).slice(0, 4)).toEqual(['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'])
    expect(rows).toHaveLength(13)
    expect(findModel(rows, 'opus')?.id).toBe('claude-opus-5-5')
  })

  test('claude: the alias is the row when it is the configured default', () => {
    const rows = drawn('claude', modelsFor('claude'), 'opus')
    expect(rows.map(m => m.id).slice(0, 4)).toEqual(['claude-fable-5-2', 'opus', 'claude-sonnet-5-5', 'claude-haiku-5-5'])
    expect(findModel(rows, 'claude-opus-5-5')?.id).toBe('opus')
  })

  test('only the drawn list is folded: the catalog still accepts the alias', () => {
    const catalog = { models: announced, freeText: false }
    foldAliases('claude', catalog.models)
    expect(resolveChatModel('opus', catalog, '')).toBe('opus')
  })
})
