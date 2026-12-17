import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { start } from './cli-session'
import { parseSessionArgs } from './cli-parse'
import { addSession, readRegistry } from './registry'
import { ensureSessionIdentityKey } from './session-identity'
import { __setHarnessAgentsReaderForTest } from './harness-agents-io'
import type { SessionBackend } from './types'
import { isolateAgentEnv } from './agent-env.testing'

// The first prompt a VERIFIED parent session types is that session's words: the registry row records it so the
// chat can draw a system card instead of the owner's bubble. A session the owner opens records nothing.
isolateAgentEnv()

const saved = process.env.AGENTOP_MANAGED_ID
beforeAll(() => __setHarnessAgentsReaderForTest(async () => []))
afterAll(() => __setHarnessAgentsReaderForTest(null))
afterEach(() => { if (saved === undefined) delete process.env.AGENTOP_MANAGED_ID; else process.env.AGENTOP_MANAGED_ID = saved })

const backend = () => ({
  id: 'tmux', unavailable: async () => undefined, list: async () => [],
  spawn: async () => {}, capture: async () => [], kill: async () => true,
}) as unknown as SessionBackend

async function run(caller: string | undefined, flags: string[], prompt: string): Promise<number> {
  if (caller) process.env.AGENTOP_MANAGED_ID = caller; else delete process.env.AGENTOP_MANAGED_ID
  const cmd = parseSessionArgs(['claude', '--bg', '--force', ...flags, '--cwd', process.cwd(), '-p', prompt])
  if (cmd.kind !== 'start') throw new Error('not a start')
  const log = console.log; const err = console.error
  console.log = () => {}; console.error = () => {}
  try { return await start(cmd, backend(), { settleMs: 50, provesCaller: async () => true }) } finally { console.log = log; console.error = err }
}

const rowWithPrompt = async (needle: string) => (await readRegistry()).find(r => r.promptOrigin?.prefix.includes(needle))
const leader = (id: string) => addSession({ id, harness: 'claude', cwd: process.cwd(), createdAt: new Date().toISOString(), label: 'Leader', conversationId: `conv-${id}` })

describe('the first prompt of a session opened by another session', () => {
  test('--handoff from a verified leader is recorded as a handoff from it', async () => {
    await leader('po-lead-1')
    expect(await run('po-lead-1', ['--handoff'], 'PO-HANDOFF take over the migration')).toBe(0)
    const child = await rowWithPrompt('PO-HANDOFF')
    expect(child?.promptOrigin).toEqual({ from: 'po-lead-1', kind: 'handoff', prefix: 'PO-HANDOFF take over the migration' })
  }, 60_000)

  test('a worker brief from a verified session is recorded as a brief', async () => {
    await leader('po-lead-2')
    await ensureSessionIdentityKey()
    expect(await run('po-lead-2', [], 'PO-BRIEF implement the card')).toBe(0)
    const child = await rowWithPrompt('PO-BRIEF')
    expect(child?.promptOrigin?.kind).toBe('brief')
    expect(child?.promptOrigin?.from).toBe('po-lead-2')
  }, 60_000)

  test('the owner opening a session (no parent session) records nothing — even with the very same text', async () => {
    expect(await run(undefined, [], 'PO-BRIEF implement the card')).toBe(0)
    const owned = (await readRegistry()).filter(r => r.parentSessionId === undefined && !r.handoffFrom && r.promptOrigin === undefined)
    expect(owned.length).toBeGreaterThan(0)
    // Only the two rows above carry a record; the owner's copy of the same words does not.
    expect((await readRegistry()).filter(r => r.promptOrigin?.prefix.includes('PO-BRIEF'))).toHaveLength(1)
  }, 60_000)
})
