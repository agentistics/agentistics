import { describe, expect, test } from 'bun:test'
import { NATIVE_HARNESS_ENABLED } from '@agentistics/core'
import { EXPERIMENTAL_SENTENCE, NATIVE_HOST_ROUTES, nativeExperimentalOn, nativeGateRefusal } from './native-gate'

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

describe('RE-QA r7 F1c: the HOST routes that serve native sessions are gated too', () => {
  test('off: notes and filings of native sessions are a 403; on: they pass', () => {
    for (const p of ['/api/fleet/native-notes', '/api/tasks/native-filing', '/api/tasks/native-filings']) {
      expect(nativeGateRefusal(p, false)).toMatchObject({ status: 403, body: { error: 'experimental' } })
      expect(nativeGateRefusal(p, true)).toBeNull()
    }
  })
  test('every /api route of index.ts that names "native" is in the list and its handler asks the gate', async () => {
    const src = await Bun.file(new URL('./index.ts', import.meta.url)).text()
    const routes = [...src.matchAll(/url\.pathname === '(\/api\/[^']*native[^']*)'/g)].map(m => m[1]!)
    expect(routes.length).toBeGreaterThan(0)
    for (const r of routes) {
      expect(NATIVE_HOST_ROUTES as readonly string[]).toContain(r)
      const at = src.indexOf(`url.pathname === '${r}'`)
      expect(src.slice(at, at + 400)).toContain('nativeGateRefusal(')
    }
  })
})
