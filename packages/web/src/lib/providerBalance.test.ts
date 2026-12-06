import { describe, expect, test } from 'bun:test'
import { balanceView, balancesFrom, sessionBalance, type ProviderBalance } from './providerBalance'

const DS: ProviderBalance = {
  provider: 'deepseek', label: 'DeepSeek', available: true, at: 1,
  amounts: [{ currency: 'USD', total: 110, granted: 10, toppedUp: 100 }],
}

describe('provider balance view', () => {
  test('a funded DeepSeek shows its total and what it is made of', () => {
    const v = balanceView(DS, false)
    expect(v.amount).toBe('$110.00')
    expect(v.detail).toBe('$100.00 topped up + $10.00 granted')
    expect(v.empty).toBe(false)
  })

  test('out of credit is said, and in red', () => {
    const v = balanceView({ ...DS, available: false, amounts: [{ currency: 'USD', total: 0, granted: 0, toppedUp: 0 }] }, true)
    expect(v.empty).toBe(true)
    expect(v.detail).toContain('Sem saldo')
  })

  test('an error is a sentence and NO figure — never a confident zero', () => {
    const v = balanceView({ ...DS, amounts: [], error: 'unauthorized' }, true)
    expect(v.amount).toBeNull()
    expect(v.detail).toContain('recusada')
  })

  test('the session meter picks the balance of the provider its model runs on', () => {
    expect(sessionBalance([DS], 'deepseek/deepseek-v4-pro')).toBe(DS)
    expect(sessionBalance([DS], 'opencode/deepseek-v4.1-flash-free')).toBeNull()
    expect(sessionBalance([DS], undefined)).toBeNull()
  })

  test('a malformed reply reads as no rows', () => {
    expect(balancesFrom(null)).toEqual([])
    expect(balancesFrom({ balances: [{ nope: 1 }, DS] })).toEqual([DS])
  })
})
