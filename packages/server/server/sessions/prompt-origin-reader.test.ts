import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promptOriginOf } from '@agentistics/core'
import { promptOriginTurn } from '../../../web/src/lib/systemEvent'
import { HARNESS_TRANSCRIPTS } from './harness-transcript'
import { readRegistry } from './registry'
import { isolateAgentEnv } from './agent-env.testing'
import { MANAGED_SESSIONS_FILE as REGISTRY_FILE } from '../config'

// CHAT.PASSAGEM r2.
// A1: the REAL Codex reader hands the harness's own notes (`# AGENTS.md instructions…`) as `system` user turns
//     BEFORE the brief; the brief must still be found. Fixture = the first lines of a real worker rollout
//     (16/12, "FLAKE.HOOK-CARGA-2"), redacted by structure.
// M3: a registry row's `promptOrigin` is sanitised ON READ (closed shape, prefix capped) — a hand-edited or
//     older file cannot smuggle extra keys or an oversized prefix into the chat.
isolateAgentEnv()

const FIXTURE = new URL('./__fixtures__/codex-handoff-rollout.jsonl', import.meta.url).pathname
const BRIEF = 'BRIEF-FIXTURE title (task x)\n\nDo the redacted work and report back.'

describe('A1 — real Codex rollout: the harness notes come first, the brief is still the parent\'s', () => {
  test('the reader marks the notes `system` and the brief is not', async () => {
    const { turns } = await HARNESS_TRANSCRIPTS.codex!.read(FIXTURE, 400)
    const users = turns.filter(t => t.role === 'user')
    expect(users.length).toBeGreaterThanOrEqual(2)
    expect(users[0]!.system).toBeTruthy()
    expect(users[users.length - 1]!.system).toBeFalsy()
  })

  test('promptOriginTurn skips the notes and lands on the brief', async () => {
    const { turns } = await HARNESS_TRANSCRIPTS.codex!.read(FIXTURE, 400)
    const origin = promptOriginOf({ prompt: BRIEF, parentSessionId: 'lead-1', verified: true })!
    const hit = promptOriginTurn(origin, turns)
    expect(hit).not.toBeNull()
    expect(turns[hit!.index]!.system).toBeFalsy()
    expect(hit!.event.kind).toBe('brief')
    expect(hit!.event.sender).toBe('lead-1')
  })
})

describe('M3 — sanitised on read from the registry file', () => {
  let dir = ''
  beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'po-san-')) })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  test('extra keys dropped, prefix capped, malformed kind dropped', async () => {
    const mk = (id: string, promptOrigin: unknown) => ({ id, harness: 'claude', cwd: dir, createdAt: new Date().toISOString(), promptOrigin })
    writeFileSync(REGISTRY_FILE, JSON.stringify([
      mk('san-1', { from: 'p', kind: 'brief', prefix: 'x'.repeat(500), evil: { a: 1 } }),
      mk('san-2', { from: 'p', kind: 'owner', prefix: 'x' }),
      mk('san-3', 'a string'),
      mk('san-4', { from: 7, kind: 'brief', prefix: 'x' }),
    ]))
    const rows = await readRegistry()
    const by = (id: string) => rows.find(r => r.id === id)
    expect(by('san-1')?.promptOrigin).toEqual({ from: 'p', kind: 'brief', prefix: 'x'.repeat(160) })
    expect(by('san-2')?.promptOrigin).toBeUndefined()
    expect(by('san-3')?.promptOrigin).toBeUndefined()
    expect(by('san-4')?.promptOrigin).toBeUndefined()
  })
})
