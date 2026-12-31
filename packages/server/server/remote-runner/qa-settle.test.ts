// From the security QA's probe. The REAL SessionHub (5 s cadence, refresh after an act) under the runner's stop, in real time.
import { expect, test } from 'bun:test'
import { createSessionHub } from '../sessions/session-hub'
import { runRemote, type RunnerConfig, type RunnerPorts } from './runner'

const cfg: RunnerConfig = { sessionId: 'r', executionId: 'e', workspaceId: 'w', projectId: 'p', harness: 'claude', resume: true, tickMs: 100, heartbeatMs: 60_000 }
const wait = (ms: number) => new Promise<void>(r => setTimeout(r, ms))

/** `stopsAfter`: ms from Escape until the screen shows the prompt. `null`: already at the prompt. */
async function stop(stopsAfter: number | null, phase: number, push = false) {
  let escAt: number | null = null, signalled = false
  const ev: string[] = []
  const atPrompt = () => stopsAfter === null || (escAt !== null && Date.now() - escAt >= stopsAfter)
  const hub = createSessionHub({
    poll: async () => { const s = atPrompt() ? 'waiting' : 'working'; await wait(150); return { sessions: [{ activity: s }], attention: 0, rang: [], polledAtMs: Date.now() } as never },
    intervalMs: 5_000, idleIntervalMs: 15_000, busy: () => true,
  })
  await hub.read()
  const p: RunnerPorts = {
    oomKilled: null, untilSignal: null, history: async () => {}, now: Date.now, sleep: wait, alive: () => !signalled, signalled: () => signalled,
    prepareWorkspace: async () => ({ baseCommit: 'a', resumeRef: 'c', nextSeq: 3 }), startTunnel: async () => ({ stop() {}, viewers: () => 1 }),
    openSession: async () => ({ ok: true, sessionId: 's' }), resumeSession: async () => ({ ok: true, sessionId: 's' }),
    fleet: async () => { const s = await hub.read() as unknown as { polledAtMs: number; sessions: { activity: string }[] }; return { sessionId: 's', state: s.sessions[0]!.activity, conversationId: 'c', polledAtMs: s.polledAtMs } },
    measure: async () => ({ treeCpu: 0, totalCpu: 0, children: [] }), heartbeat: async () => 'ok',
    interrupt: async () => { escAt = Date.now(); if (push && stopsAfter !== null) setTimeout(() => void hub.refresh(), stopsAfter + 20); void hub.refresh(); return true },
    checkpoint: async seq => { ev.push(`ckpt+${Date.now() - at}ms`); return { seq, sha256: '', size: 1, checkpointId: 'c', excluded: [], lost: [] } },
    committed: async () => {}, log: () => {},
  }
  let at = 0
  setTimeout(() => { at = Date.now(); signalled = true }, phase)
  const exit = await runRemote(cfg, p)
  hub.stop?.()
  return { exit, ev, took: Date.now() - at }
}

for (const push of [false, true]) for (const s of [null, 50, 400, 1_500, 3_500, 6_000]) {
  test.concurrent(`stops ${s} ms after Escape, adapter push ${push}`, async () => {
    const runs = await Promise.all([500, 2_500, 4_500].map(ph => stop(s, ph, push)))
    console.log(`push=${push} stopsAfter=${s}: ${runs.map(r => (r.ev[0] ?? `NONE(${r.took}ms)`)).join(' | ')}`)
    // 6 s to stop with no word from the adapter: the first prompt is seen past the 10 s, and the last committed checkpoint stands.
    expect(runs.map(r => r.ev.length)).toEqual(Array(3).fill(!push && s === 6_000 ? 0 : 1))
  }, 40_000)
}

test('a stop during the restore: the redo is not claimed and lost', async () => {
  let dead = false; const ev: string[] = []
  const p = {
    oomKilled: null, untilSignal: null, now: Date.now, sleep: async () => {}, alive: () => !dead, signalled: () => dead,
    prepareWorkspace: async () => { dead = true; return { baseCommit: 'a', resumeRef: 'c', nextSeq: 3 } }, startTunnel: async () => ({ stop() {}, viewers: () => 0 }),
    openSession: async () => ({ ok: true, sessionId: 's' }), resumeSession: async () => { ev.push('resume'); return { ok: true, sessionId: 's' } }, fleet: async () => null,
    measure: async () => ({ treeCpu: 0, totalCpu: 0, children: [] }), heartbeat: async () => 'ok', sendPrompt: async () => { ev.push('send'); return true },
    checkpoint: async (seq: number) => { ev.push('ckpt'); return { seq, sha256: '', size: 1, checkpointId: 'c', excluded: [], lost: [] } }, committed: async () => {},
    openTurn: { put: async () => {}, get: async () => { ev.push('claim'); return { afterSeq: 2, at: '', redo: true, prompt: 'lost' } } }, log: () => {},
  } as unknown as RunnerPorts
  await runRemote(cfg, p)
  expect(ev).toEqual([])
})
