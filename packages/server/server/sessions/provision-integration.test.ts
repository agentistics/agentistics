import { expect, mock, test } from 'bun:test'
import { structuredRegistry } from '@agentistics/engine-api'
import { structuredIntentOf } from './structured-route'
import type { SessionBackend } from './types'

test('the production composite exposes a failed fallback write through the fleet registry', async () => {
  // `mock.module` outlives this file in the same `bun test` process (mock.restore does not undo it):
  // keep the real modules and put them back in finally, or every later structured test sees the fixture.
  const real = await import('./structured-backend')
  const realTmux = { ...(await import('./backend-tmux')) }
  const realExports = { ...real }
  const withStructured = real.withStructured
  const registry = await import('./registry')
  const id = `provision-composite-${process.pid}`
  const engine = structuredRegistry([{ id: 'acp', status: 'ready', harnesses: ['opencode'], note: 'fixture', declares: () => null as never, start: async () => ({ ok: false as const, reason: 'login fixture' }) }])
  let terminalStarts = 0
  const base = { id: 'tmux', spawn: async () => { terminalStarts++ } } as unknown as SessionBackend
  mock.module('./backend-tmux', () => ({ tmuxBackend: base }))
  mock.module('./structured-backend', () => ({ ...real, withStructured: (b: SessionBackend, p: Parameters<typeof withStructured>[1]) => withStructured(b, { ...p, structured: async () => engine, acp: async () => null, flagOn: () => true, durable: undefined, prepare: async () => {} }) }))
  const index = await import('./index')
  try {
    index.__setSessionBackendForTest(null)
    const backend = await index.resolveBackend()
    await backend.spawn({ id, cwd: '/tmp', argv: ['opencode'], structured: structuredIntentOf({ harness: 'opencode', origin: 'web', prompt: 'hello' }, { model: 'm', conversationId: 'fixture' }) })
    expect(terminalStarts).toBe(1)
    await registry.addSession({ id, harness: 'opencode', cwd: '/tmp', createdAt: '2026-12-05T00:00:00Z' })
    expect((await registry.readRegistry()).find(row => row.id === id)?.provisionFallback?.firstRefusal).toBe('login fixture')
  } finally {
    await registry.removeSession(id)
    mock.module('./structured-backend', () => realExports)
    mock.module('./backend-tmux', () => realTmux)
    index.__setSessionBackendForTest(null)
    mock.restore()
  }
})
