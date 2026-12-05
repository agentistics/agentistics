import { describe, expect, test } from 'bun:test'
import { AUTH_COPY } from '../../lib/accountRelogin'
import { addErrorText, attemptIsOver } from './addAccountLogic'

describe('CONTAS.LOGIN-MAC copy', () => {
  test('a sign-in beaten by another authentication ends the attempt and says why, pt and en', () => {
    expect(attemptIsOver('auth_override')).toBe(true)
    expect(addErrorText({ error: 'auth_override' }, true)).toContain('tem precedência')
    expect(addErrorText({ error: 'auth_override' }, false)).toContain('takes precedence')
  })

  test('the Accounts screen names the keys and the action in both languages', () => {
    for (const pt of [true, false]) {
      const a = AUTH_COPY(pt)
      expect(a.overridden('X')).toContain(pt ? 'tem precedência' : 'takes precedence')
      expect(a.overriddenRoot('apiKeyHelper')).toContain('apiKeyHelper')
      expect(a.overriddenServer('ANTHROPIC_API_KEY')).toContain('ANTHROPIC_API_KEY')
      expect(a.clearOverride.length).toBeGreaterThan(0)
    }
  })
})
