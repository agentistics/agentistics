/**
 * Child-process driver for service-guard-paths.test.ts: the runtime profile is read from the
 * environment at import, so each profile needs its own process. Calls every host verb that can open,
 * resume, reopen or fork a session and prints what each answered, as one JSON line.
 */
import { createControlHost } from '../cli-start'
import { addSession } from '../sessions/registry'
import { spawnManaged } from '../cli-start'

const cwd = process.env.GUARD_CWD!
const host = createControlHost('en', { suspend: async (fn: () => unknown) => fn() } as never)
const row = (id: string, harness: 'claude' | 'hermes', ended: boolean) => ({
  id, harness, cwd, createdAt: new Date(Date.now() - 60_000).toISOString(),
  conversationId: `conv-${id}`, label: id, ...(ended ? { endedAt: new Date().toISOString() } : {}),
})
for (const r of [row('agentop-c1', 'claude', true), row('agentop-h1', 'hermes', true)]) await addSession(r as never)
// A session that FELL with the machine: no end recorded, alive a moment ago, no backend entry.
await addSession({ ...row('agentop-c2', 'claude', false), lastSeenMs: Date.now() - 5_000 } as never)

const scope = (m: { ok: boolean; message: string }) => ({ ok: m.ok, refused: m.message.includes('does not start the') })
const out: Record<string, { ok: boolean; refused: boolean }> = {}
const call = async (name: string, f: () => Promise<{ ok: boolean; message: string }>) => {
  try { out[name] = scope(await f()) } catch (e) { out[name] = { ok: false, refused: false } }
}
for (const [h, id] of [['claude', 'agentop-c1'], ['hermes', 'agentop-h1']] as const) {
  await call(`${h}:resume`, () => host.resumeSession!({ sessionId: `conv-${id}`, harness: h, cwd, label: id, attach: false, replaces: id }))
  await call(`${h}:backToStructured`, () => host.backToStructured!(id))
  await call(`${h}:fork`, () => host.forkSession!(id))
  await call(`${h}:spawn`, () => host.spawnSession!({ harness: h, cwd, attach: false, origin: 'web' }))
  await call(`${h}:spawnManaged`, () => spawnManaged({ harness: h, cwd, attach: false }, {} as never, 'en'))
  await call(`${h}:handoff`, () => host.spawnSession!({ harness: h, cwd, attach: false, origin: 'web', handoff: true, parentSessionId: id } as never))
}
await call('claude:reopenFell', () => host.reopenFell!(['agentop-c2']))
console.log('RESULT ' + JSON.stringify(out))
process.exit(0)
