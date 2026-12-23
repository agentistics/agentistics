import { describe, expect, test } from 'bun:test'
import {
  HARNESS_IDENTITY, accountAt, normalizeBillingProvider, resolveBillingContext,
  type AccountSegment, type IdentityEvidenceKind,
} from './pricing-identity'
import { canonicalModelId, NATIVE_HARNESS_ID, SURFACE_HARNESS_ORDER, type SurfaceHarnessId } from './types'

const GATEWAY_ID = 'openrouter/anthropic/claude-opus-4.8'
const SEGMENTS: AccountSegment[] = [
  { accountKey: 'acct-A', from: '2026-12-01T00:00:00Z', until: '2026-12-10T00:00:00Z' },
  { accountKey: 'acct-B', from: '2026-12-10T00:00:00Z' },
]

describe('HARNESS_IDENTITY matrix', () => {
  test('exhaustive: one row per surface harness, native included, nothing else', () => {
    expect(Object.keys(HARNESS_IDENTITY).sort()).toEqual([...SURFACE_HARNESS_ORDER].sort())
    expect(HARNESS_IDENTITY[NATIVE_HARNESS_ID]).toBeDefined()
    for (const h of SURFACE_HARNESS_ORDER) expect(HARNESS_IDENTITY[h].unavailableReason.length).toBeGreaterThan(20)
  })
  test('the declared sources are the ones the spec names', () => {
    expect(HARNESS_IDENTITY.opencode.billingProvider).toBe('provider-id')
    expect(HARNESS_IDENTITY.hermes.billingProvider).toBe('billing-provider-column')
    expect(HARNESS_IDENTITY.agentistics.billingProvider).toBe('runtime-provider-config')
    for (const h of ['claude', 'codex', 'gemini', 'copilot', 'antigravity', 'kimi'] as const) {
      expect(HARNESS_IDENTITY[h].billingProvider).toBe('launch-route-metadata')
    }
  })
})

describe('per harness: only the declared source is accepted, never the model family', () => {
  for (const h of SURFACE_HARNESS_ORDER) {
    const own = HARNESS_IDENTITY[h].billingProvider!
    test(`${h}: explicit route from ${own} resolves`, () => {
      const c = resolveBillingContext({ harness: h, rawModelId: 'claude-opus-5', route: { raw: 'openrouter', evidence: own } })
      expect(c.billingProvider).toBe('openrouter')
    })
    test(`${h}: a route read off the model family / environment / another source is refused`, () => {
      const wrong: IdentityEvidenceKind[] = ['model-family', 'environment', 'current-account']
      for (const ev of wrong) expect(resolveBillingContext({ harness: h, rawModelId: 'claude-opus-5', route: { raw: 'anthropic', evidence: ev } }).billingProvider).toBeNull()
      const other = (['launch-route-metadata', 'provider-id', 'billing-provider-column', 'runtime-provider-config'] as const).find(s => s !== own)!
      expect(resolveBillingContext({ harness: h, rawModelId: 'x', route: { raw: 'anthropic', evidence: other } }).billingProvider).toBeNull()
    })
    test(`${h}: a pure model id with no route has NO provider (identity is never inferred)`, () => {
      for (const id of ['claude-opus-5', 'gpt-6.1-sol', 'gemini-3.8-flash', 'kimi-k3']) {
        expect(resolveBillingContext({ harness: h, rawModelId: id }).billingProvider).toBeNull()
      }
    })
    test(`${h}: an ambiguous or unknown alias is null`, () => {
      for (const raw of ['google', 'custom', '', null, undefined, 'openai-compatible']) {
        expect(resolveBillingContext({ harness: h, rawModelId: 'x', route: { raw, evidence: own } }).billingProvider).toBeNull()
      }
    })
  }
})

describe('gateway is resolved BEFORE canonicalisation (mutant: dropping the prefix)', () => {
  test('routeModelId is the raw id, prefix intact', () => {
    const c = resolveBillingContext({ harness: 'opencode', rawModelId: GATEWAY_ID, route: { raw: 'openrouter', evidence: 'provider-id' } })
    expect(c.routeModelId).toBe(GATEWAY_ID)
    expect(c.billingProvider).toBe('openrouter')
    // The canonical form is what the prefix-dropping bug would have carried — and it names no gateway.
    expect(canonicalModelId(GATEWAY_ID)).toBe('claude-opus-4-8')
    expect(c.routeModelId).not.toBe(canonicalModelId(GATEWAY_ID))
  })
  test('the same model through two routes keeps two identities', () => {
    const a = resolveBillingContext({ harness: 'hermes', rawModelId: 'claude-opus-4-8', route: { raw: 'anthropic', evidence: 'billing-provider-column' } })
    const b = resolveBillingContext({ harness: 'hermes', rawModelId: GATEWAY_ID, route: { raw: 'openrouter', evidence: 'billing-provider-column' } })
    expect([a.billingProvider, b.billingProvider]).toEqual(['anthropic', 'openrouter'])
    expect(a.routeModelId).not.toBe(b.routeModelId)
  })
  test('a gateway-looking id with no stated route does NOT make the provider known', () => {
    expect(resolveBillingContext({ harness: 'claude', rawModelId: GATEWAY_ID }).billingProvider).toBeNull()
  })
})

describe('normalizeBillingProvider', () => {
  test('aliases map to who charges; case/space tolerant', () => {
    expect(normalizeBillingProvider(' OpenRouter ')).toBe('openrouter')
    expect(normalizeBillingProvider('bedrock')).toBe('aws-bedrock')
    expect(normalizeBillingProvider('vertex-ai')).toBe('google-vertex')
    expect(normalizeBillingProvider('zen')).toBe('opencode-zen')
  })
  test('P2-4: moonshot / moonshot-ai / kimi name no platform (CN vs international vs plan): null on every harness', () => {
    for (const raw of ['moonshot', 'moonshot-ai', 'Kimi', ' KIMI ']) {
      expect(normalizeBillingProvider(raw)).toBeNull()
      for (const h of SURFACE_HARNESS_ORDER) {
        const own = HARNESS_IDENTITY[h].billingProvider!
        expect(resolveBillingContext({ harness: h, rawModelId: 'kimi-k3', route: { raw, evidence: own } }).billingProvider).toBeNull()
      }
    }
  })
  test('ambiguous aliases and prototype keys are null', () => {
    for (const raw of ['google', 'gemini', 'constructor', '__proto__', 'toString', 'local', 'ollama']) expect(normalizeBillingProvider(raw)).toBeNull()
  })
})

describe('account binding by interval', () => {
  test('[from, until): the switch instant belongs to the NEW account; history is not relabelled', () => {
    expect(accountAt(SEGMENTS, '2026-12-05T12:00:00Z')).toBe('acct-A')
    expect(accountAt(SEGMENTS, '2026-12-09T23:59:59.999Z')).toBe('acct-A')
    expect(accountAt(SEGMENTS, '2026-12-10T00:00:00Z')).toBe('acct-B')
    expect(accountAt(SEGMENTS, '2027-06-01T00:00:00Z')).toBe('acct-B')
  })
  test('before the first segment, with no timestamp, or with no history: NO account (never the current one)', () => {
    expect(accountAt(SEGMENTS, '2026-11-30T23:59:59Z')).toBeNull()
    expect(accountAt(SEGMENTS, null)).toBeNull()
    expect(accountAt(SEGMENTS, '2026-12-05')).toBeNull()
    expect(accountAt([], '2026-12-05T00:00:00Z')).toBeNull()
    expect(accountAt(null, '2026-12-05T00:00:00Z')).toBeNull()
  })
  test('overlapping segments with different accounts are a corrupt history: refuse', () => {
    const bad: AccountSegment[] = [{ accountKey: 'a', from: '2026-12-01T00:00:00Z' }, { accountKey: 'b', from: '2026-12-02T00:00:00Z' }]
    expect(accountAt(bad, '2026-12-03T00:00:00Z')).toBeNull()
    expect(accountAt(bad, '2026-12-01T12:00:00Z')).toBe('a')
  })
  test('switching account mid-session: before/after resolve differently on every harness', () => {
    for (const h of SURFACE_HARNESS_ORDER as SurfaceHarnessId[]) {
      const own = HARNESS_IDENTITY[h].accountKey!
      const mk = (at: string) => resolveBillingContext({ harness: h, rawModelId: 'm', accountSegments: SEGMENTS, accountEvidence: own, occurredAt: at }).accountKey
      expect([mk('2026-12-09T00:00:00Z'), mk('2026-12-11T00:00:00Z')]).toEqual(['acct-A', 'acct-B'])
    }
  })
  test('an account from a wrong evidence kind (current-account, environment) is refused', () => {
    for (const ev of ['current-account', 'environment', 'model-family'] as const) {
      expect(resolveBillingContext({ harness: 'claude', rawModelId: 'm', accountSegments: SEGMENTS, accountEvidence: ev, occurredAt: '2026-12-11T00:00:00Z' }).accountKey).toBeNull()
    }
  })
  test('history with no link stays without an account but keeps provider and route', () => {
    const c = resolveBillingContext({ harness: 'codex', rawModelId: 'gpt-6.1-sol', route: { raw: 'openai', evidence: 'launch-route-metadata' }, occurredAt: '2026-12-11T00:00:00Z' })
    expect(c).toEqual({ billingProvider: 'openai', accountKey: null, routeModelId: 'gpt-6.1-sol' })
  })
  test('region and tier ride along only when given', () => {
    const c = resolveBillingContext({ harness: 'claude', rawModelId: 'm', region: 'us', serviceTier: 'priority' })
    expect(c).toMatchObject({ region: 'us', serviceTier: 'priority' })
    expect('region' in resolveBillingContext({ harness: 'claude', rawModelId: 'm' })).toBe(false)
  })
})
