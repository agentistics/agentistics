import { describe, expect, test } from 'bun:test'
import { ISOLATION_ENV } from '../account-isolation'
import { handleAccountSwitchRoute } from './account-switch-web'
import type { ManagedSession } from './types'

describe('switch-account GET capability', () => {
  for (const harness of ['hermes', 'antigravity', 'opencode'] as const) {
    test(`${harness}: no switch is offered without isolated accounts`, async () => {
      expect(ISOLATION_ENV[harness]).toBeNull()
      const row: ManagedSession = {
        id: `single-${harness}`, harness, cwd: '/repo', createdAt: '2026-12-01T00:00:00Z',
      }
      for (const id of [row.id, 'conversation-id']) {
        const url = new URL(`http://localhost/api/fleet/switch-account?id=${id}`)
        const response = await handleAccountSwitchRoute(new Request(url), url, {}, {
          readRows: async () => [{ ...row, conversationId: 'conversation-id' }],
        })
        const body = await response!.json()
        expect(body).toMatchObject({ ok: true, supported: false, options: [], unavailable: [], limit: null, auth: null })
        if (harness === 'opencode') expect(body.limitWatch).toBe(true)
      }
    })
  }
})
