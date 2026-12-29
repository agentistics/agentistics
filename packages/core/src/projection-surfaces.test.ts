import { describe, expect, test } from 'bun:test'
import { PROJECTION_SURFACES_ENV, projectionSurfaceOn, projectionSurfaces, retiredSurfacesFlagWarning, sessionsSurfaceOn } from './projection-surfaces'

describe('projection surfaces (per-surface rollout of the projected read path)', () => {
  test('absent or blank: every surface reads the projections (the default since the backfill item)', () => {
    expect(projectionSurfaces({})).toEqual(['mcp', 'vscode', 'tui', 'web'])
    expect(projectionSurfaceOn('mcp', {})).toBe(true)
    expect(projectionSurfaceOn('tui', { [PROJECTION_SURFACES_ENV]: '  ' })).toBe(true)
  })

  test('"legacy" / "none" (the retired flag) change nothing: projections stay on, and a warning is produced', () => {
    const all: ('mcp' | 'vscode' | 'tui' | 'web')[] = ['mcp', 'vscode', 'tui', 'web']
    expect(projectionSurfaces({ [PROJECTION_SURFACES_ENV]: 'legacy' })).toEqual(all)
    expect(projectionSurfaceOn('web', { [PROJECTION_SURFACES_ENV]: ' LEGACY ' })).toBe(true)
    expect(projectionSurfaces({ [PROJECTION_SURFACES_ENV]: 'none' })).toEqual(all)
    expect(projectionSurfaces({ [PROJECTION_SURFACES_ENV]: 'legacy,mcp' })).toEqual(['mcp'])
    expect(retiredSurfacesFlagWarning({ [PROJECTION_SURFACES_ENV]: 'legacy' })).toContain('no longer does anything')
    expect(retiredSurfacesFlagWarning({ [PROJECTION_SURFACES_ENV]: ' None ' })).not.toBeNull()
  })

  test('no warning when the flag is absent or names real surfaces', () => {
    expect(retiredSurfacesFlagWarning({})).toBeNull()
    expect(retiredSurfacesFlagWarning({ [PROJECTION_SURFACES_ENV]: 'mcp,web' })).toBeNull()
    expect(retiredSurfacesFlagWarning({ [PROJECTION_SURFACES_ENV]: 'sessions' })).toBeNull()
  })

  test('a comma list names the surfaces, trimmed and case-insensitive', () => {
    const env = { [PROJECTION_SURFACES_ENV]: ' MCP , tui' }
    expect(projectionSurfaces(env)).toEqual(['mcp', 'tui'])
    expect(projectionSurfaceOn('mcp', env)).toBe(true)
    expect(projectionSurfaceOn('tui', env)).toBe(true)
    expect(projectionSurfaceOn('web', env)).toBe(false)
  })

  test('unknown names are ignored, not an error; a list of only unknown names is no surface', () => {
    expect(projectionSurfaces({ [PROJECTION_SURFACES_ENV]: 'mcp,desktop,,' })).toEqual(['mcp'])
    expect(projectionSurfaces({ [PROJECTION_SURFACES_ENV]: 'desktop' })).toEqual([])
  })

  test('"all" names every surface', () => {
    expect(projectionSurfaces({ [PROJECTION_SURFACES_ENV]: 'all' })).toEqual(['mcp', 'vscode', 'tui', 'web'])
  })
})

import { metricsSearchParams } from './projection-client'

describe('the `sessions` token (LIVE.2) is opt-in, unlike the four metric surfaces', () => {
  const on = (v: string | undefined) => sessionsSurfaceOn(v === undefined ? {} : { AGENTISTICS_PROJECTIONS_SURFACES: v })
  test('absent, blank, "all", "legacy" and a list without it: OFF — the default-on call is the owner\'s (LIVE.4)', () => {
    for (const v of [undefined, '', ' ', 'all', 'legacy', 'none', 'mcp,web']) expect(on(v)).toBe(false)
  })
  test('named explicitly (trimmed, any case, among others): ON; it moves no metric surface', () => {
    expect(on('sessions')).toBe(true)
    expect(on(' Sessions ')).toBe(true)
    expect(on('mcp, sessions')).toBe(true)
    expect(projectionSurfaces({ AGENTISTICS_PROJECTIONS_SURFACES: 'sessions' })).toEqual([])
  })
})

describe('metrics query parameters', () => {
  test('an array is a repeated parameter, never joined with a comma', () => {
    expect(metricsSearchParams({ project: ['/a,b', '/c'], metrics: 'cost' }).toString()).toBe('project=%2Fa%2Cb&project=%2Fc&metrics=cost')
  })
})
