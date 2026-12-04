/**
 * VM-EDGE 3.2 r4 — the "did a host field change?" comparison runs INSIDE the write's critical section, so a host
 * change that lands between the request's authorization and its write cannot be undone by a visitor's echo.
 */
import { expect, test } from 'bun:test'
import { handleUserUiPrefs, type UserUiPrefsDeps } from './user-ui-prefs-routes'

test('public echo cannot undo a host change made after authorization', async () => {
  let machine: Record<string, unknown> = { mutedSessions: ['target'] }
  const deps: UserUiPrefsDeps = {
    localShell: false,
    readMachine: async () => machine,
    updateMachine: async mutate => {
      machine = { mutedSessions: [] } // host changed policy between the check and the lock
      machine = { ...machine, ...mutate(machine) }
      return machine
    },
  }
  const req = new Request('http://localhost/api/user-prefs', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mutedSessions: ['target'] }) })
  const res = await handleUserUiPrefs(req, {}, deps)
  expect(res.status).toBe(403)
  expect(await res.json()).toMatchObject({ error: 'capability_disabled', capability: 'localShell' })
  expect(machine.mutedSessions).toEqual([])
})
