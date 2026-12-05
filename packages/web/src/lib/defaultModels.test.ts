import { expect, test } from 'bun:test'
import { offeredDefaultModel, parseDefaultModels } from './defaultModels'

test('default model preferences ignore malformed documents and entries', () => {
  for (const raw of [null, [], 'claude', 42]) expect(parseDefaultModels(raw)).toEqual({})
  expect(parseDefaultModels({ claude: 'opus', codex: 'gpt-6', gemini: '', kimi: 42,
    hermes: '-flag', copilot: 'bad model', opencode: 'provider/model', invalid: 'x'.repeat(257),
    'bad harness': 'ok', constructor: 'ok', '__proto__': 'bad' })).toEqual({
    claude: 'opus', codex: 'gpt-6', opencode: 'provider/model', constructor: 'ok',
  })
})

test('defaults are scoped to the assistant and must still be offered', () => {
  const defaults = parseDefaultModels({ claude: 'opus', codex: 'gpt-6', opencode: 'provider/model' })
  expect(offeredDefaultModel(defaults, 'claude', [{ id: 'opus' }])).toBe('opus')
  expect(offeredDefaultModel(defaults, 'claude', [{ id: 'sonnet' }])).toBe('')
  expect(offeredDefaultModel(defaults, 'codex', [{ id: 'gpt-6' }])).toBe('gpt-6')
  expect(offeredDefaultModel(defaults, 'gemini', [{ id: 'opus' }])).toBe('')
})
