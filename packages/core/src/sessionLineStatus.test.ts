import { describe, expect, test } from 'bun:test'
import {
  STATE_FILTER_KINDS, applyStateFilter, filterTeamsByMatch, lineStatusKind, parseStateFilter,
  rowLineStatusKind, stateFilterCountLabel, stateFilterMatches, toggleStateFilterKind,
} from './sessionLineStatus'

type Row = { id: string; state: string; activeSignal?: 'tool' | 'task' | 'heavy-lock' | 'heavy-hold' | 'output'; waitingOnWorkers?: number; afterNotice?: true }

const working: Row = { id: 'w', state: 'working' }
const cmd: Row = { id: 'c', state: 'working', activeSignal: 'tool' }
const you: Row = { id: 'y', state: 'waiting' }
const workers: Row = { id: 'k', state: 'waiting', waitingOnWorkers: 2 }
const approval: Row = { id: 'a', state: 'waiting-approval' }

describe('rowLineStatusKind — the ONE mapping the row icon uses', () => {
  test('reads the same fields the icon reads', () => {
    expect(rowLineStatusKind(working)).toBe(lineStatusKind('working', undefined))
    expect(rowLineStatusKind(cmd)).toBe('cmd')
    expect(rowLineStatusKind(you)).toBe('you')
    expect(rowLineStatusKind(workers)).toBe('workers')
    expect(rowLineStatusKind({ state: 'waiting', afterNotice: true })).toBe('notice')
    expect(rowLineStatusKind(approval)).toBe('approval')
  })
})

describe('the state filter', () => {
  test('no filter = the list unchanged', () => {
    const rows = [working, cmd, you]
    expect(applyStateFilter(rows, [])).toEqual(rows)
    expect(stateFilterMatches(you, [])).toBe(true)
  })
  test('keeps only the rows whose icon kind is chosen (multi-select is OR)', () => {
    expect(applyStateFilter([working, cmd, you, workers], ['you', 'cmd']).map(r => r.id)).toEqual(['c', 'y'])
  })
  test('toggle adds and removes; "all" is the empty list', () => {
    expect(toggleStateFilterKind([], 'you')).toEqual(['you'])
    expect(toggleStateFilterKind(['you', 'cmd'], 'you')).toEqual(['cmd'])
  })
  test('a stored value is sanitised to known kinds, deduped, in menu order', () => {
    expect(parseStateFilter(['you', 'junk', 'writing', 'you', 3])).toEqual(['writing', 'you'])
    expect(parseStateFilter('nope')).toEqual([])
  })
  test('the menu offers the kinds a live row can wear, never ended/fell', () => {
    expect(STATE_FILTER_KINDS).not.toContain('ended')
    expect(STATE_FILTER_KINDS).not.toContain('fell')
    expect(STATE_FILTER_KINDS).toContain('workers')
  })
  test('the count says "N de M" only while filtered', () => {
    expect(stateFilterCountLabel(4, 9, true, true)).toBe('4 de 9')
    expect(stateFilterCountLabel(4, 9, false, true)).toBe('4 of 9')
    expect(stateFilterCountLabel(9, 9, true, false)).toBe('9')
  })
})

describe('filterTeamsByMatch — hierarchy survives the filter', () => {
  const leader: Row = { id: 'L', state: 'waiting', waitingOnWorkers: 3 }
  const m1: Row = { id: 'm1', state: 'working' }
  const m2: Row = { id: 'm2', state: 'working' }
  const m3: Row = { id: 'm3', state: 'waiting' }
  const teams = [{ key: 'L', leader, members: [m1, m2, m3] }]

  test('leader + workers mixed: leader matches, only matching workers under it', () => {
    const match = (r: Row) => stateFilterMatches(r, ['workers', 'writing'])
    const out = filterTeamsByMatch(teams, match)
    expect(out).toHaveLength(1)
    expect(out[0]!.leaderContext).toBe(false)
    expect(out[0]!.members.map(m => m.id)).toEqual(['m1', 'm2'])
  })
  test('worker-only match: leader kept as a dimmed CONTEXT header', () => {
    const out = filterTeamsByMatch(teams, r => stateFilterMatches(r, ['writing']))
    expect(out[0]!.leaderContext).toBe(true)
    expect(out[0]!.members.map(m => m.id)).toEqual(['m1', 'm2'])
  })
  test('leader-only match: leader shown, no workers', () => {
    const out = filterTeamsByMatch(teams, r => r.id === 'L')
    expect(out[0]!.leaderContext).toBe(false)
    expect(out[0]!.members).toEqual([])
  })
  test('nothing matches: the team is gone', () => {
    expect(filterTeamsByMatch(teams, () => false)).toEqual([])
  })
  test('leaders-only: a leader that does not match is not shown as context', () => {
    expect(filterTeamsByMatch(teams, r => r.id === 'm1', { leadersOnly: true })).toEqual([])
  })
  test('search AND state: both predicates must hold', () => {
    const search = (r: Row) => r.id !== 'm2'
    const out = filterTeamsByMatch(teams, r => search(r) && stateFilterMatches(r, ['writing']))
    expect(out[0]!.members.map(m => m.id)).toEqual(['m1'])
    expect(out[0]!.leaderContext).toBe(true)
  })
})
