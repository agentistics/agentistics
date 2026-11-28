import { describe, expect, test } from 'bun:test'
import { fetchLiveStates, liveStateIndex, sessionsInState } from './session-state'

const fleet = { rows: [
  { id: 'm1', conversationId: 'c1', state: 'working' },
  { id: 'm2', conversationId: 'c2', state: 'waiting', waitingOnWorkers: 2 },
  { id: 'm3', conversationId: 'c3', state: 'waiting' },
  { id: 'm4', state: 'working', activeSignal: 'tool' },
] }

describe('agentistics_sessions `state` — the row icon mapping', () => {
  test('indexes the fleet by conversation id (and managed id) with the icon kind', () => {
    const ix = liveStateIndex(fleet)
    expect(ix.get('c1')).toBe('writing')
    expect(ix.get('c2')).toBe('workers')
    expect(ix.get('c3')).toBe('you')
    expect(ix.get('m4')).toBe('cmd')
    expect(liveStateIndex(null).size).toBe(0)
  })
  test('a fleet that cannot be read is an explicit error, never an empty list', async () => {
    await expect(fetchLiveStates(() => Promise.reject(new Error('HTTP 500'))))
      .rejects.toThrow(/state filter unavailable.*HTTP 500/)
    await expect(fetchLiveStates(() => Promise.resolve({ nope: true })))
      .rejects.toThrow(/state filter unavailable/)
    expect((await fetchLiveStates(() => Promise.resolve(fleet))).get('c1')).toBe('writing')
    // A real fleet with nothing alive is an answer, not a failure.
    expect((await fetchLiveStates(() => Promise.resolve({ rows: [] }))).size).toBe(0)
  })
  test('keeps only the sessions in the asked kinds; none asked = unchanged', () => {
    const sessions = [{ session_id: 'c1' }, { session_id: 'c2' }, { session_id: 'c3' }, { session_id: 'gone' }]
    const ix = liveStateIndex(fleet)
    expect(sessionsInState(sessions, ix, []).map(s => s.session_id)).toEqual(['c1', 'c2', 'c3', 'gone'])
    expect(sessionsInState(sessions, ix, ['you', 'workers']).map(s => s.session_id)).toEqual(['c2', 'c3'])
  })
})
