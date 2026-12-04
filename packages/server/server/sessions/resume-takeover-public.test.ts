/**
 * VM-EDGE 3.2 (QA r3 finding 2): `act resume` is exempt from the HTTP gate that demands a live structured
 * session, so a resume that comes from a server WITHOUT `localShell` could reach `planTakeover` and signal a
 * process of the host — the owner's own assistant, running in a local terminal, holding the conversation.
 * A resume without host power now leaves that process alone and says why.
 *
 * The holder here is a real `sleep` the test owns (reported through the harness's agents list, which is one of
 * the sources `liveConversationHolders` reads); it is stopped by the PID this test saved, never by name.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createControlHost } from '../cli-start'
import { __setHarnessAgentsReaderForTest } from './harness-agents-io'
import { __setSessionBackendForTest } from './index'
import { __setSpawnBudgetForTest } from './memory-probe'
import { resetHarnessAvailability } from './harness-available'
import { readRegistry, removeSession } from './registry'
import type { SessionBackend } from './types'

const created: string[] = []
const backend = {
  id: 'tmux', unavailable: async () => undefined,
  spawn: async ({ id }: { id: string }) => { created.push(id) },
  list: async () => [],
  capture: async () => [], kill: async () => true,
  attachCommand: () => [], detachHint: async () => 'test',
} as unknown as SessionBackend
const terminal = { async suspend<T>(_fn: () => Promise<T>): Promise<T> { throw new Error('no terminal') } }
let dir = ''
let pathBefore: string | undefined
let holder: ReturnType<typeof Bun.spawn> | undefined

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'resume-takeover-'))
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'claude'), '#!/bin/sh\nexit 0\n')
  chmodSync(join(bin, 'claude'), 0o755)
  pathBefore = process.env.PATH
  process.env.PATH = `${bin}:${pathBefore ?? ''}`
  resetHarnessAvailability()
  __setSessionBackendForTest(backend)
  __setSpawnBudgetForTest({ value: null })
  holder = Bun.spawn(['sleep', '60'], { stdout: 'ignore', stderr: 'ignore' })
})
afterAll(async () => {
  holder?.kill()
  await holder?.exited
  for (const r of await readRegistry()) if (r.cwd === dir || created.includes(r.id)) await removeSession(r.id)
  if (pathBefore === undefined) delete process.env.PATH
  else process.env.PATH = pathBefore
  resetHarnessAvailability()
  __setSessionBackendForTest(null)
  __setHarnessAgentsReaderForTest(null)
  __setSpawnBudgetForTest(null)
  rmSync(dir, { recursive: true, force: true })
})

const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }

test('a resume WITHOUT localShell leaves the host process that holds the conversation alone, and says so', async () => {
  const conversationId = randomUUID()
  const pid = holder!.pid
  __setHarnessAgentsReaderForTest(async () => [{ sessionId: conversationId, pid, name: 'owner-terminal' }] as never)
  const out = await createControlHost('en', terminal).resumeSession!({
    sessionId: conversationId, harness: 'claude', cwd: dir, label: 'x', attach: false, origin: 'web', localShell: false,
  })
  expect(out.ok).toBe(false)
  expect(out.message).toContain('machine that hosts this server')
  expect(alive(pid)).toBe(true)
  expect(created).toEqual([])
})

test('the same resume WITH host power takes the established path (not this refusal), and the test process is still never signalled', async () => {
  const conversationId = randomUUID()
  const pid = holder!.pid
  __setHarnessAgentsReaderForTest(async () => [{ sessionId: conversationId, pid, name: 'owner-terminal' }] as never)
  const out = await createControlHost('en', terminal).resumeSession!({
    sessionId: conversationId, harness: 'claude', cwd: dir, label: 'x', attach: false, origin: 'web', localShell: true,
  })
  // `sleep` is not an assistant process, so the established guard abandons the takeover — with ITS sentence.
  expect(out.ok).toBe(false)
  expect(out.message).not.toContain('machine that hosts this server')
  expect(alive(pid)).toBe(true)
})
