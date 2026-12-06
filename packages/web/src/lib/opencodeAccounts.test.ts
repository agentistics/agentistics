import { describe, expect, test } from 'bun:test'
import { firstModelOf, opencodeAccounts, providerOf, withOpencodeAccount } from './opencodeAccounts'
import { toWizardHarness, type HarnessAnswer } from './wizardSteps'

// What `opencode models` printed in a throwaway HOME whose auth.json held ONLY a fake DeepSeek key.
const IDS = [
  'opencode/big-pickle', 'opencode/deepseek-v4.1-flash-free', 'opencode/gpt-5-nano',
  'deepseek/deepseek-flash', 'deepseek/deepseek-v4-pro',
]
const opencode = (over: Partial<HarnessAnswer> = {}): HarnessAnswer => ({
  id: 'opencode', label: 'OpenCode', modelSuggestions: IDS, models: IDS.map(id => ({ id, label: id })),
  supportsModel: true, efforts: [], defaultModel: 'opencode/big-pickle', ...over,
})

describe('OPENCODE.PROVEDOR-COMO-CONTA', () => {
  test('a configured provider (DeepSeek) is a selectable account, ahead of the ones only listed by models', () => {
    const accounts = opencodeAccounts(opencode().models!, [{ id: 'deepseek', label: 'DeepSeek' }])
    expect(accounts).toEqual([
      { id: 'deepseek', label: 'DeepSeek', connected: true },
      { id: 'opencode', label: 'OpenCode Zen', connected: false },
    ])
  })

  test('picking it loads ONLY its models — never the free homonym on OpenCode\'s own provider', () => {
    const w = toWizardHarness(withOpencodeAccount(opencode(), 'deepseek'))
    expect(w.models.map(m => m.id)).toEqual(['deepseek/deepseek-flash', 'deepseek/deepseek-v4-pro'])
    expect(w.models.some(m => m.id === 'opencode/deepseek-v4.1-flash-free')).toBe(false)
  })

  test('the default of another provider is not offered as this account\'s default: a model is required and the first is picked', () => {
    const scoped = withOpencodeAccount(opencode(), 'deepseek')
    expect(scoped.defaultModel).toBeUndefined()
    expect(scoped.modelRequired).toBe(true)
    expect(firstModelOf(opencode(), 'deepseek')).toBe('deepseek/deepseek-flash')
  })

  test('an account whose models include the default keeps it and requires nothing', () => {
    const scoped = withOpencodeAccount(opencode(), 'opencode')
    expect(scoped.defaultModel).toBe('opencode/big-pickle')
    expect(scoped.modelRequired).toBeUndefined()
    expect(firstModelOf(opencode(), 'opencode')).toBe('')
  })

  test('a connected provider with no listed model is still offered, and its model is typed', () => {
    const accounts = opencodeAccounts(opencode().models!, [{ id: 'mistral', label: 'Mistral' }])
    expect(accounts[0]).toEqual({ id: 'mistral', label: 'Mistral', connected: true })
    const scoped = withOpencodeAccount(opencode(), 'mistral')
    expect(scoped.models).toEqual([])
    expect(scoped.modelFreeText).toBe(true)
  })

  test('"all providers" and other harnesses are untouched', () => {
    const h = opencode()
    expect(withOpencodeAccount(h, '')).toBe(h)
    const claude: HarnessAnswer = { ...h, id: 'claude' }
    expect(withOpencodeAccount(claude, 'deepseek')).toBe(claude)
    expect(opencodeAccounts([], null)).toEqual([])
    expect(providerOf('deepseek/deepseek-flash')).toBe('deepseek')
    expect(providerOf('bare')).toBe('')
  })
})
