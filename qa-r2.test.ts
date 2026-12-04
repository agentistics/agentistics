import { expect, test } from 'bun:test'
import { createControlHost } from './packages/server/server/cli-start'
import { __setFleetHostForTest, runFleetAction } from './packages/server/server/sessions/fleet-web'
import { __setSessionBackendForTest } from './packages/server/server/sessions'
import { addSession } from './packages/server/server/sessions/registry'

test('edge fleet resume blocks claude before querying a fake backend', async () => {
  let lists = 0, kills = 0
  __setSessionBackendForTest({ list: async () => { lists++; return [] }, kill: async () => { kills++; return true } } as never)
  const real = createControlHost('en', { suspend: async (fn: () => unknown) => fn() } as never)
  __setFleetHostForTest('en', {
    sessions: async () => ({ sessions: [{ id: 'old', harness: 'claude', cwd: '/tmp', resume: { sessionId: 'qa-conv' } }] }),
    resumeSession: real.resumeSession!.bind(real),
  } as never)
  try {
    const out = await runFleetAction('en', { id: 'old', action: 'resume' }, {}, { localShell: false })
    expect(out.ok).toBe(false)
    expect(out.message).toContain('does not start the')
    expect({ lists, kills }).toEqual({ lists: 0, kills: 0 })
  } finally { __setFleetHostForTest('en', null); __setSessionBackendForTest(null) }
})
