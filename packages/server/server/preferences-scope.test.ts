import { describe, expect, test } from 'bun:test'
import type { Preferences } from './preferences'
import { changedHostKeys, PREFERENCE_SCOPE, scopeOf } from './preferences-scope'

// Compile-time: exactly the keys of `Preferences`, no more, no fewer (a new field fails `tsc` until classified).
const _exact: Record<keyof Preferences, 'ui' | 'host'> = PREFERENCE_SCOPE
const _noExtra: Record<keyof typeof PREFERENCE_SCOPE, true> = {} as Record<keyof Preferences, true>
void _exact; void _noExtra

describe('classification', () => {
  test('the host fields a visitor must never write are host', () => {
    for (const k of ['scanRoots', 'archiveMode', 'handoffConfig', 'chatEnabled', 'shellEnabled', 'browserEnabled', 'editorEnabled', 'chatWorkingDir', 'chatMcpEnabled',
      'backup', 'cloud', 'sessionPresets', 'away', 'autoSwitchAccounts', 'acpHarnesses', 'delegation', 'checkin', 'checkinDefaults', 'delivery', 'experimental',
      'envBackend', 'telemetryEnabled', 'briefingAutoInstall', 'sessionPollMs', 'browserHomeUrl', 'chatResponder', 'billing', 'chatHarness', 'chatModel', 'chatEffort', 'opencodePlan',
      'mutedSessions', 'sessionGroups', 'finishedTasks']) {
      expect(scopeOf(k), k).toBe('host')
    }
  })
  test('how a person reads the product stays writable', () => {
    for (const k of ['lang', 'theme', 'currency', 'textScale', 'customLayout', 'cardOrder', 'pinnedSessions', 'ui','accessibility', 'sessionView']) {
      expect(scopeOf(k), k).toBe('ui')
    }
  })
  test('a key nobody classified is host (fail closed)', () => {
    expect(scopeOf('somethingNew')).toBe('host')
    expect(scopeOf('__proto__')).toBe('host')
    expect(scopeOf('toString')).toBe('host')
  })
  test('every entry is exactly ui or host', () => {
    for (const v of Object.values(PREFERENCE_SCOPE)) expect(['ui', 'host']).toContain(v)
  })
})

describe('changedHostKeys', () => {
  const stored = { theme: 'dark', archiveMode: 'consolidate', scanRoots: ['/a', '/b'], backup: { schedule: 'daily', keep: 3 }, chatEnabled: false }

  test('the page re-sends the whole document it read: nothing changed, nothing refused', () => {
    expect(changedHostKeys(stored, { ...stored, theme: 'light' })).toEqual([])
  })
  test('key order inside an object does not make it a change', () => {
    expect(changedHostKeys(stored, { backup: { keep: 3, schedule: 'daily' } })).toEqual([])
  })
  test('a different host value is named', () => {
    expect(changedHostKeys(stored, { ...stored, archiveMode: 'full' })).toEqual(['archiveMode'])
    expect(changedHostKeys(stored, { scanRoots: ['/a'] })).toEqual(['scanRoots'])
    expect(changedHostKeys(stored, { scanRoots: ['/b', '/a'] })).toEqual(['scanRoots'])
    expect(changedHostKeys(stored, { backup: { schedule: 'daily', keep: 4 } })).toEqual(['backup'])
  })
  test('flipping the chat switch back on is a change', () => {
    expect(changedHostKeys(stored, { chatEnabled: true })).toEqual(['chatEnabled'])
  })
  test('a host field that is stored nowhere and sent now is a change; absent-and-undefined is not', () => {
    expect(changedHostKeys({}, { scanRoots: ['/x'] })).toEqual(['scanRoots'])
    expect(changedHostKeys({}, { scanRoots: undefined })).toEqual([])
  })
  test('an unknown key that differs is host; an unknown key re-sent equal is not', () => {
    expect(changedHostKeys({}, { surprise: 1 })).toEqual(['surprise'])
    expect(changedHostKeys({ surprise: 1 }, { surprise: 1 })).toEqual([])
  })
  test('ui keys are never reported, however much they change', () => {
    expect(changedHostKeys(stored, { theme: 'light', lang: 'pt', ui: { a: 1 } })).toEqual([])
  })
  test('ui.muteWorkers is host even when the whole ui object is replaced', () => {
    const current = { ui: { muteWorkers: true, taskBoard: 'a' } }
    expect(changedHostKeys(current, { ui: { muteWorkers: false, taskBoard: 'a' } })).toEqual(['ui.muteWorkers'])
    expect(changedHostKeys(current, { ui: { taskBoard: 'a' } })).toEqual(['ui.muteWorkers'])
    expect(changedHostKeys(current, { ui: null })).toEqual(['ui.muteWorkers'])
    expect(changedHostKeys(current, { ui: { muteWorkers: true, taskBoard: 'b' } })).toEqual([])
    expect(changedHostKeys(current, { ...current })).toEqual([])
  })
  test('all ui subkeys consumed by the host require localShell', () => {
    for (const key of ['sessionRoles', 'forgottenSessionRows']) {
      expect(changedHostKeys({}, { ui: { [key]: { value: 1 } } })).toEqual([`ui.${key}`])
    }
  })
  test("ui.floatingPanels is a visitor's own layout, not host policy", () => {
    expect(changedHostKeys({}, { ui: { floatingPanels: { v: 1 } } })).toEqual([])
  })
})
