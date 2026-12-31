import { expect, test } from 'bun:test'
import { countAccounts } from './useAccountCounts'

test('counts live, identified accounts per assistant', () => {
  expect(countAccounts([
    { harness: 'claude', id: 'a' }, { harness: 'claude', id: 'b' }, { harness: 'claude', id: 'c', retired: true },
    { harness: 'codex', id: 'x' }, { harness: 'codex', id: '' },
  ])).toEqual({ claude: 2, codex: 1 })
  expect(countAccounts([])).toEqual({})
})
