import { expect, test } from 'bun:test'
import { __setFleetHostForTest, runFleetAction } from './packages/server/server/sessions/fleet-web'

test('edge resume refuses an out-of-scope harness before the host', async () => {
  let seen: unknown = null
  __setFleetHostForTest('en', {
    sessions: async () => ({ sessions: [{ id: 'old', harness: 'claude', cwd: '/tmp', resume: { sessionId: 'old-conversation' } }] }),
    resumeSession: async (req: unknown) => { seen = req; return { ok: false, message: 'fixture' } },
  } as never)
  try {
    await runFleetAction('en', { id: 'old', action: 'resume' }, {}, { localShell: false })
    expect(seen).toBeNull()
  } finally { __setFleetHostForTest('en', null) }
})
