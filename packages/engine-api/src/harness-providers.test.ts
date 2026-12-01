import { describe, expect, test } from 'bun:test'
import { hpFieldVisible, hpIsVaultRef, hpMissingFields, hpRawSecretRefusal, hpTestSaysRefused, type HpField } from './harness-providers'

describe('harness-providers (1.32)', () => {
  test('an MCP caller may pass only vault references', () => {
    expect(hpRawSecretRefusal('mcp', [{ value: 'sk-test-0000' }])?.ok).toBe(false)
    const r = hpRawSecretRefusal('mcp', [{ value: 'sk-test-0000' }])
    expect(r && !r.ok ? r.code : null).toBe('raw-secret-from-mcp')
    // the refusal never echoes the value
    expect(JSON.stringify(r)).not.toContain('sk-test-0000')
    expect(hpRawSecretRefusal('mcp', [{ vaultRef: 'vault://openrouter' }, 'eu-west-1', undefined])).toBeNull()
    expect(hpRawSecretRefusal('ui', [{ value: 'sk-test-0000' }])).toBeNull()
    expect(hpRawSecretRefusal('cli', [{ value: 'sk-test-0000' }])).toBeNull()
    const bad = hpRawSecretRefusal('ui', [{ vaultRef: 'openrouter' }])
    expect(bad && !bad.ok ? bad.code : null).toBe('bad-vault-ref')
  })

  test('vault references', () => {
    expect(hpIsVaultRef('vault://a')).toBe(true)
    expect(hpIsVaultRef('vault://team/openrouter-key.v2')).toBe(true)
    expect(hpIsVaultRef('vault://')).toBe(false)
    expect(hpIsVaultRef('https://x')).toBe(false)
    expect(hpIsVaultRef('vault://a b')).toBe(false)
  })

  test('fields with `when` (github-copilot enterprise URL)', () => {
    const fields: HpField[] = [
      { key: 'deploymentType', kind: 'select', label: 'Type', secret: false, options: [{ label: 'GitHub.com', value: 'github.com' }, { label: 'Enterprise', value: 'enterprise' }] },
      { key: 'enterpriseUrl', kind: 'text', label: 'URL', secret: false, when: { key: 'deploymentType', op: 'eq', value: 'enterprise' } },
    ]
    expect(hpFieldVisible(fields[1]!, { deploymentType: 'github.com' })).toBe(false)
    expect(hpFieldVisible(fields[1]!, { deploymentType: 'enterprise' })).toBe(true)
    expect(hpFieldVisible({ when: { key: 'a', op: 'neq', value: 'x' } }, { a: 'y' })).toBe(true)
    expect(hpMissingFields(fields, { deploymentType: 'github.com' })).toEqual([])
    expect(hpMissingFields(fields, { deploymentType: 'enterprise' })).toEqual(['enterpriseUrl'])
    expect(hpMissingFields([{ key: 'k', kind: 'text', label: 'Key', secret: true }], { k: { vaultRef: 'vault://k' } })).toEqual([])
  })

  test('network down is never "the key is wrong"', () => {
    expect(hpTestSaysRefused({ state: 'unknown' })).toBe(false)
    expect(hpTestSaysRefused({ state: 'refused' })).toBe(true)
    expect(hpTestSaysRefused(null)).toBe(false)
  })
})
