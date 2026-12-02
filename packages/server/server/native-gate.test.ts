import { describe, expect, test } from 'bun:test'
import { NATIVE_HARNESS_ENABLED } from '@agentistics/core'
import { EXPERIMENTAL_SENTENCE, nativeExperimentalOn, nativeGateRefusal } from './native-gate'

describe('the native harness and providers are experimental (owner, 2026-10-03)', () => {
  test('the central harness switch and experimental flag both have to be on', () => {
    expect(nativeExperimentalOn({})).toBe(false)
    expect(NATIVE_HARNESS_ENABLED).toBe(false)
    expect(nativeExperimentalOn({ AGENTISTICS_PROVIDER: '1' })).toBe(false)
    expect(nativeExperimentalOn({ AGENTISTICS_PROVIDER: '0' })).toBe(false)
  })
  test('off: the native and provider routes are a 403 with an unavailable sentence; others pass', () => {
    for (const p of ['/api/runtime/sessions', '/api/runtime/sessions/ses_x/messages', '/api/provider', '/api/provider/anthropic/models']) {
      expect(nativeGateRefusal(p, false)).toMatchObject({ status: 403, body: { error: 'experimental' } })
    }
    expect(nativeGateRefusal('/api/runtime/metrics', false)).toBeNull()
    expect(nativeGateRefusal('/api/providers-other', false)).toBeNull()
    expect(nativeGateRefusal('/api/ingest', false)).toBeNull()
    expect(nativeGateRefusal('/api/provider', true)).toBeNull()
    for (const sentence of [EXPERIMENTAL_SENTENCE.en, EXPERIMENTAL_SENTENCE.pt]) {
      expect(sentence).not.toContain('Settings')
      expect(sentence).not.toContain('Configurações')
      expect(sentence).not.toContain('agentop')
    }
  })
})
