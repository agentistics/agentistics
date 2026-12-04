import React from 'react'
import { afterEach, expect, test } from 'bun:test'
import { render } from 'ink-testing-library'
import { ControlCenter } from './ControlCenter'
import type { ControlHost, ControlStatus } from './types'

/** QA finding (2): the TUI counted every keystroke as a use of the screen. One count per screen OPENED. */
const STATUS = {
  mode: 'solo', modeLabel: 'solo', version: '1.0.0', sessionView: { grouping: 'repo', showClosed: false, showExited: false, showUnfiled: true, showDone: false, onlyActive: true, layout: 'list' },
  services: [{ id: 'agentistics', label: 'agentistics', state: 'up', runtimes: [{ id: 'native', kind: 'native', state: 'up', available: true, apiUrl: 'http://telemetry.invalid:1' }], running: ['native'], active: { id: 'native', kind: 'native', state: 'up', available: true, apiUrl: 'http://telemetry.invalid:1' }, startOptions: [], restartOptions: [], bootOptions: [], stopOptions: [] }],
} as unknown as ControlStatus

const host = (): ControlHost => {
  const done = async () => ({ ok: true, message: '' })
  return {
    refresh: async () => STATUS, lastStatus: () => STATUS, start: done, restart: done, stop: done, setMode: done, upgrade: done,
    pendingArchiveMode: async () => null, setArchiveMode: done, enableBoot: done, setLang: async () => {}, setSessionView: async () => {},
    setMouse: async () => {}, setSessionPollMs: async () => {}, onOutput: () => () => {}, readLog: async () => [],
    sessions: async () => ({ sessions: [], attention: 0, rang: [] }),
  } as unknown as ControlHost
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const real = globalThis.fetch
const size = { columns: process.stdout.columns, rows: process.stdout.rows }
const pin = (columns: number, rows: number) => {
  Object.defineProperty(process.stdout, 'columns', { value: columns, configurable: true })
  Object.defineProperty(process.stdout, 'rows', { value: rows, configurable: true })
}
afterEach(() => { globalThis.fetch = real; pin(size.columns, size.rows) })

test('keys inside a screen count nothing; opening a screen counts once', async () => {
  const sent: string[] = []
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    if (String(url).includes('/api/telemetry/track')) { const e = JSON.parse(String(init?.body)).events[0]; if (!e.activeOnly) sent.push(e.name) }
    return Response.json({ ok: true })
  }) as typeof fetch
  pin(100, 34)
  const app = render(<ControlCenter host={host()} lang="en" initial={{ tab: 'help' }} onExit={() => {}} />)
  try {
    await sleep(80)
    for (const key of ['j', 'j', 'k', 'g', 'j', 'x']) { app.stdin.write(key); await sleep(15) }
    expect(sent).toEqual(['tui.tela.ajuda'])
    app.stdin.write(']')
    await sleep(60)
    expect(sent).toEqual(['tui.tela.ajuda', 'tui.tela.contribuir'])
  } finally { app.unmount() }
})
