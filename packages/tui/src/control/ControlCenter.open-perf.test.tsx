import React from 'react'
import { describe, test, expect } from 'bun:test'
import { render } from 'ink-testing-library'
import { ControlCenter } from './ControlCenter'
import type { ControlHost, ControlSession, ControlSessions, ControlStatus, SessionViewPrefs } from './types'

/**
 * PERF.CLI-ABRIR — the cockpit's OPENING must not wait on work for tabs nobody is looking at.
 *
 * Each test pins one rule the opening fix introduced, so removing it fails here and not only in a
 * stopwatch: (1) the Backup tab reads the store only while it is on screen, (2) at most ONE fleet
 * read is in flight, (3) an action still gets a read that STARTS after it, (4) the Sessions tab
 * writes the arrangement only when it really changed.
 */

const ESC_DOWN = '\x1b[B'
const COLS = 120
const ROWS = 34
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

function plain(frame: string | undefined): string {
  return (frame ?? '').replace(/\x1b\[[0-9;:?]*[ -/]*[@-~]/g, '')
}

async function until(pred: () => boolean, what: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`timed out after ${timeoutMs}ms waiting for ${what}`)
    await sleep(20)
  }
}

function row(id: string, title: string): ControlSession {
  return {
    id, title, harness: 'claude', state: 'waiting', stateLabel: 'waiting', actionable: true,
    cwd: '/home/dev/repo', project: 'repo',
  } as ControlSession
}
const ROWS_ALL = [row('aaa11', 'alpha'), row('bbb22', 'bravo')]

const VIEW: Partial<SessionViewPrefs> = {
  grouping: 'none', showClosed: true, showExited: true, showUnfiled: true, showDone: true,
  onlyActive: false, layout: 'list',
}
function status(extra: Partial<ControlStatus> = {}): ControlStatus {
  return { mode: 'solo', modeLabel: 'solo', services: [], version: '1.0.0', sessionView: VIEW, ...extra } as ControlStatus
}

interface Probe {
  host: ControlHost
  backupReads: () => number
  sessionReads: () => number
  maxConcurrent: () => number
  writes: () => number
  killed: string[]
  /** Hold the NEXT `sessions()` call open until `release()`; it answers with the fleet as it was at call time. */
  hold: () => { release: () => void; started: Promise<void> }
}

function probe(opts: { refreshMs?: number; sessionsMs?: number; status?: ControlStatus } = {}): Probe {
  const st = opts.status ?? status()
  const killed: string[] = []
  let backup = 0, reads = 0, inflight = 0, max = 0, writes = 0
  let held: { gate: Promise<void>; open: () => void; started: () => void } | null = null
  const done = async () => ({ ok: true, message: '' })
  const host = {
    // `refresh` lands AFTER the first render with a status that CHANGES the poll effect's deps
    // (`showClosed`), which is what used to re-arm the effect and start a second read beside the first.
    refresh: async () => { await sleep(opts.refreshMs ?? 0); return { ...st, sessionView: { ...VIEW, showClosed: false } } as ControlStatus },
    lastStatus: () => ({ ...st, sessionView: { ...VIEW, showClosed: true } }) as ControlStatus,
    start: done, restart: done, stop: done, setMode: done, upgrade: done, enableBoot: done,
    setLang: async () => {}, setMouse: async () => {}, setSessionPollMs: async () => {},
    setSessionView: async () => { writes++ },
    onOutput: () => () => {}, readLog: async () => [],
    backupStatus: async () => { backup++; return null },
    sessions: async (): Promise<ControlSessions> => {
      reads++
      inflight++
      max = Math.max(max, inflight)
      const snapshot = ROWS_ALL.filter(s => !killed.includes(s.id))
      try {
        if (held) { const h = held; held = null; h.started(); await h.gate }
        else await sleep(opts.sessionsMs ?? 0)
      } finally { inflight-- }
      return { sessions: snapshot, attention: 0, rang: [] }
    },
    killSession: async (id: string) => { killed.push(id); return { ok: true, message: '' } },
  } as unknown as ControlHost
  return {
    host, killed,
    backupReads: () => backup, sessionReads: () => reads, maxConcurrent: () => max, writes: () => writes,
    hold: () => {
      let open = () => {}, started = () => {}
      const gate = new Promise<void>(r => { open = r })
      const startedP = new Promise<void>(r => { started = r })
      held = { gate, open, started }
      return { release: () => open(), started: startedP }
    },
  }
}

async function mount(host: ControlHost, tab: 'help' | 'sessions' | 'backup') {
  const size = { columns: process.stdout.columns, rows: process.stdout.rows }
  Object.defineProperty(process.stdout, 'columns', { value: COLS, configurable: true })
  Object.defineProperty(process.stdout, 'rows', { value: ROWS, configurable: true })
  const element = <ControlCenter host={host} lang="en" initial={{ tab }} onExit={() => {}} />
  const app = render(element)
  Object.defineProperty(app.stdout, 'columns', { get: () => COLS, configurable: true })
  app.rerender(element)
  return {
    app,
    frame: () => plain(app.lastFrame()),
    stop: () => {
      app.unmount()
      Object.defineProperty(process.stdout, 'columns', { value: size.columns, configurable: true })
      Object.defineProperty(process.stdout, 'rows', { value: size.rows, configurable: true })
    },
  }
}

describe('cockpit opening — work for hidden tabs is not done', () => {
  test('the Backup tab does NOT read the store while another tab is on screen', async () => {
    const p = probe()
    const m = await mount(p.host, 'help')
    try {
      await until(() => p.sessionReads() >= 1, 'the first fleet read')
      await sleep(250)
      expect(p.backupReads()).toBe(0)
    } finally { m.stop() }
  }, 30_000)

  test('…and DOES read it once that tab is the one on screen (the guard is not a dead read)', async () => {
    const p = probe()
    const m = await mount(p.host, 'backup')
    try {
      await until(() => p.backupReads() >= 1, 'the Backup tab to read its status')
    } finally { m.stop() }
  }, 30_000)

  test('two first fleet reads never run side by side: the re-arm joins the read in flight', async () => {
    // `sessions()` takes 300 ms and `refresh()` lands in the middle of it with a different
    // `showClosed`, which re-runs the poll effect. It used to start a second cold read right there.
    const p = probe({ sessionsMs: 300, refreshMs: 60 })
    const m = await mount(p.host, 'sessions')
    try {
      await until(() => p.sessionReads() >= 1, 'the first fleet read')
      await sleep(700)
      expect(p.sessionReads()).toBeGreaterThanOrEqual(1)
      expect(p.maxConcurrent()).toBe(1)
    } finally { m.stop() }
  }, 30_000)

  test('an ACTION during a read in flight still gets a read that starts AFTER it', async () => {
    // A 2.5 s interval fires a read that we hold open. While it is held, the row is stopped. The held
    // read answers with the fleet as it was BEFORE the kill (still two rows); only a read started after
    // the action can drop `bravo`. Joining the flight without queueing leaves the stale list on screen.
    const p = probe({ status: status({ sessionPollMs: 2500 } as Partial<ControlStatus>) })
    const m = await mount(p.host, 'sessions')
    try {
      await until(() => m.frame().includes('alpha') && m.frame().includes('bravo'), 'both rows drawn')
      const h = p.hold()
      await h.started
      // second row, then `x`, then up to `Yes`, then enter.
      m.app.stdin.write(ESC_DOWN); await sleep(30)
      m.app.stdin.write('x'); await sleep(60)
      m.app.stdin.write('\x1b[A'); await sleep(30)
      m.app.stdin.write('\r')
      await until(() => p.killed.length === 1, 'the kill to be requested')
      // The action's own refresh request must have landed while the read is STILL held.
      await sleep(250)
      h.release()
      await until(() => !m.frame().includes('bravo'), 'the stopped row to leave the list', 1_200)
      expect(p.killed).toEqual(['bbb22'])
    } finally { m.stop() }
  }, 30_000)
})

describe('Sessions tab — the arrangement is written only when it changed', () => {
  test('fleet refreshes alone write nothing; a real change writes once', async () => {
    const p = probe({ status: status({ sessionPollMs: 100 } as Partial<ControlStatus>) })
    const m = await mount(p.host, 'sessions')
    try {
      await until(() => m.frame().includes('alpha'), 'the list drawn')
      // Let several polls land: each moves `view`/`onView` identity, none moves the arrangement.
      const before = p.sessionReads()
      await until(() => p.sessionReads() >= before + 4, 'four more fleet reads')
      await sleep(100)
      expect(p.writes()).toBeLessThanOrEqual(1)
      const settled = p.writes()
      // A real change (`ctrl+x` is not one; pin the row with `space`) is written.
      m.app.stdin.write(' ')
      await until(() => p.writes() > settled, 'the pin to be persisted')
      const afterChange = p.writes()
      const reads = p.sessionReads()
      await until(() => p.sessionReads() >= reads + 3, 'three more fleet reads')
      await sleep(100)
      expect(p.writes()).toBe(afterChange)
    } finally { m.stop() }
  }, 30_000)
})
