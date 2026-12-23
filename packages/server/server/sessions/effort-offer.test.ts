import { describe, expect, it } from 'bun:test'
import { effortsOffered, versionAtLeast } from './effort-offer'
import { SPAWN_SPECS, planSpawn } from './spawn-spec'
import { hasEffortConcept } from './live-runtime'

describe('versionAtLeast', () => {
  it('compares dotted numbers numerically, not as text', () => {
    expect(versionAtLeast('2.2.5', '2.2.5')).toBe(true)
    expect(versionAtLeast('2.10.0', '2.2.5')).toBe(true)
    expect(versionAtLeast('2.2.4', '2.2.5')).toBe(false)
    expect(versionAtLeast('1.19.5', '2.2.5')).toBe(false)
    expect(versionAtLeast('v2.3', '2.2.5')).toBe(true)
  })
  it('says null (not proven) for a version with no digits', () => {
    expect(versionAtLeast('unknown', '2.2.5')).toBeNull()
  })
})

describe('effortsOffered', () => {
  const spec = { efforts: ['low', 'medium', 'high'], effortSince: '2.2.5' }
  it('offers the efforts from the version that states them', () => {
    expect(effortsOffered(spec, '2.2.5')).toEqual(['low', 'medium', 'high'])
  })
  it('hides them on an older build, an unreadable version and an absent one', () => {
    expect(effortsOffered(spec, '1.19.5')).toEqual([])
    expect(effortsOffered(spec, 'garbage')).toEqual([])
    expect(effortsOffered(spec, undefined)).toEqual([])
  })
  it('offers a spec with no effortSince whatever the version', () => {
    expect(effortsOffered({ efforts: ['low'] }, undefined)).toEqual(['low'])
    expect(effortsOffered({}, '1.0.0')).toEqual([])
  })
})

describe('opencode effort (OPENCODE.V2)', () => {
  it('is declared on the spec with the 2.2.5 gate', () => {
    expect(SPAWN_SPECS.opencode!.efforts).toEqual(['low', 'medium', 'high'])
    expect(SPAWN_SPECS.opencode!.effortSince).toBe('2.2.5')
  })
  it('plans a start with an effort and puts nothing on the TUI argv (the protocol carries it)', () => {
    const base = planSpawn({ harness: 'opencode', cwd: '/w' } as never)
    const withEffort = planSpawn({ harness: 'opencode', cwd: '/w', effort: 'high' } as never)
    expect(withEffort.ok).toBe(true)
    if (base.ok && withEffort.ok) expect(withEffort.plan.argv).toEqual(base.plan.argv)
  })
  it('refuses an effort outside the closed set', () => {
    const r = planSpawn({ harness: 'opencode', cwd: '/w', effort: 'max' } as never)
    expect(r.ok).toBe(false)
  })
  it('is not a given for the delivery gate (its presence depends on the installed version)', () => {
    expect(hasEffortConcept('opencode')).toBe(false)
    expect(hasEffortConcept('claude')).toBe(true)
  })
})
