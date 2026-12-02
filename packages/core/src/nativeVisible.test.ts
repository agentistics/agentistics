import { describe, expect, it } from 'bun:test'
import { HARNESS_ORDER, NATIVE_HARNESS_ENABLED, NATIVE_HARNESS_ID, nativeHarnessVisible, nativeVisibleFrom, surfaceHarnesses, withoutHiddenNative, type SurfaceHarnessId } from './types'

/** Owner, 2026-12-01: the native harness is OFF and invisible. Flipping the switch must turn this red. */
describe('NATIVE_HARNESS_ENABLED — the central switch is pinned OFF', () => {
  it('is false', () => {
    expect(NATIVE_HARNESS_ENABLED).toBe(false)
  })
  it('hides the harness even when the runtime says it is available', () => {
    expect(nativeHarnessVisible(true)).toBe(false)
    expect(nativeHarnessVisible(false)).toBe(false)
  })
})

/**
 * v2.103 listed the native harness on every surface with the experimental flag OFF. These pin the
 * three pieces every surface now goes through: the gate's reading, the list, and the data scrub.
 */
const engine = (over: Record<string, unknown> = {}) => ({
  present: true, manifest: { provides: { nativeRuntime: true } }, nativeExperimental: true, ...over,
})

describe('nativeVisibleFrom — the gate read off GET /api/engine', () => {
  it('a full engine with the flag on is STILL hidden: the central switch is off', () => {
    expect(nativeVisibleFrom(engine())).toBe(false)
  })
  it('the flag off hides it — the v2.103 regression', () => {
    expect(nativeVisibleFrom(engine({ nativeExperimental: false }))).toBe(false)
  })
  it('no engine, an engine without the runtime, junk: hidden', () => {
    expect(nativeVisibleFrom(engine({ present: false }))).toBe(false)
    expect(nativeVisibleFrom(engine({ manifest: { provides: {} } }))).toBe(false)
    expect(nativeVisibleFrom(null)).toBe(false)
    expect(nativeVisibleFrom('yes')).toBe(false)
    expect(nativeVisibleFrom({})).toBe(false)
  })
})

describe('surfaceHarnesses', () => {
  it('never lists the native harness while the central switch is off, even if a caller says visible', () => {
    expect(surfaceHarnesses(true)).toEqual(HARNESS_ORDER)
    expect(surfaceHarnesses(true)).not.toContain(NATIVE_HARNESS_ID)
  })
  it('drops the native harness while hidden, and only it', () => {
    expect(surfaceHarnesses(false)).toEqual(HARNESS_ORDER)
    expect(surfaceHarnesses(false)).not.toContain(NATIVE_HARNESS_ID)
  })
  it('every other harness stays listed (the switch removes only the native one)', () => {
    expect(surfaceHarnesses(true).length).toBe(HARNESS_ORDER.length)
    expect(HARNESS_ORDER.length).toBeGreaterThan(0)
  })
})

describe('withoutHiddenNative', () => {
  const data = {
    harnesses: ['claude', NATIVE_HARNESS_ID] as SurfaceHarnessId[],
    sessions: [{ harness: 'claude' as SurfaceHarnessId }, { harness: NATIVE_HARNESS_ID as SurfaceHarnessId }, {}],
    other: 1,
  }
  it('removes the native sessions and harness entry while hidden, keeping everything else', () => {
    const out = withoutHiddenNative(data, false)
    expect(out.harnesses).toEqual(['claude'])
    expect(out.sessions).toEqual([{ harness: 'claude' }, {}])
    expect(out.other).toBe(1)
    expect(data.harnesses).toContain(NATIVE_HARNESS_ID) // never mutates
  })
  it('scrubs native records even when the runtime gate says visible (central switch off)', () => {
    const shown = withoutHiddenNative(data, true)
    expect(shown).not.toBe(data)
    expect(shown.harnesses).toEqual(['claude'])
    expect(shown.sessions).toEqual([{ harness: 'claude' }, {}])
    const plain = { harnesses: ['claude'] as SurfaceHarnessId[], sessions: [{}] }
    expect(withoutHiddenNative(plain, false)).toBe(plain)
  })
})
