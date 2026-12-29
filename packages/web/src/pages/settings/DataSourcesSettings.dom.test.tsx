/** Settings → Data & sources (option A): guarantees, the assistant × metric matrix, freshness, no paths. */
import React, { act } from 'react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import type { Root } from 'react-dom/client'

let createRoot: typeof import('react-dom/client').createRoot
let DataSourcesSettings: typeof import('./DataSourcesSettings').default
let RR: typeof import('react-router-dom')
beforeAll(async () => {
  GlobalRegistrator.register({ width: 1280, height: 900 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  createRoot = (await import('react-dom/client')).createRoot
  RR = await import('react-router-dom')
  DataSourcesSettings = (await import('./DataSourcesSettings')).default
})
afterAll(async () => { await GlobalRegistrator.unregister() })

let host: HTMLDivElement, root: Root
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })

const iso = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()
const data = {
  harnesses: ['claude', 'codex'],
  sessions: [
    { harness: 'claude', start_time: iso(90), end_time: iso(2) },
    { harness: 'claude', start_time: iso(500), end_time: iso(400) },
    { harness: 'codex', start_time: iso(300), end_time: iso(240) },
  ],
}

function mount(lang: 'pt' | 'en', width: number, appData: typeof data = data) {
  ;(window as unknown as { innerWidth: number }).innerWidth = width
  window.matchMedia = ((q: string) => ({ matches: width < 768 && q.includes('max-width'), addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
  act(() => {
    root.render(
      <RR.MemoryRouter><RR.Routes>
        <RR.Route element={<RR.Outlet context={{ lang, data: appData }} />}><RR.Route path="/" element={<DataSourcesSettings />} /></RR.Route>
      </RR.Routes></RR.MemoryRouter>,
    )
  })
}

describe('desktop matrix', () => {
  test('PT: three guarantees, the matrix, freshness and conversations, and no path or file name', () => {
    mount('pt', 1280)
    const t = host.textContent ?? ''
    expect(t).toContain('Fica no seu computador')
    expect(t).toContain('Só leitura')
    expect(t).toContain('Sem número inventado')
    expect(t).toContain('2 assistentes com dados')
    expect(t).toContain('atualizado há 2 min')
    expect(t).toContain('2 conversas')
    expect(t).toContain('Como os custos são estimados')
    expect(t).not.toMatch(/~\/|\.jsonl|\.json\b|stats-cache|sqlite/i)
    const table = host.querySelector('[data-testid="coverage-matrix"]')!
    expect(table.querySelectorAll('thead th').length).toBe(9)
    // claude: everything measured; codex has tokens partial and subagents unavailable
    const rows = Array.from(table.querySelectorAll('tbody tr'))
    const claude = rows.find(r => r.textContent?.includes('Claude Code'))!
    expect(Array.from(claude.querySelectorAll('button')).every(b => b.getAttribute('data-state') === 'measured')).toBe(true)
    const codex = rows.find(r => r.textContent?.includes('Codex'))!
    const states = Array.from(codex.querySelectorAll('button')).map(b => b.getAttribute('data-state'))
    expect(states[0]).toBe('partial')
    expect(states[4]).toBe('unavailable')
  })

  test('EN: the same screen in English; an assistant with no conversations says so', () => {
    mount('en', 1280)
    const t = host.textContent ?? ''
    expect(t).toContain('Stays on your computer')
    expect(t).toContain('No invented numbers')
    expect(t).toContain('updated 2 min ago')
    expect(t).toContain('no data yet')
    expect(t).toContain('How costs are estimated')
  })

  test('one assistant with data says it in the singular, in both languages', () => {
    const one = { harnesses: ['claude'], sessions: [data.sessions[0]!] }
    mount('pt', 1280, one)
    expect(host.textContent).toContain('1 assistente com dados')
    expect(host.textContent).not.toContain('1 assistentes')
    act(() => root.unmount()); host.remove()
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
    mount('en', 1280, one)
    expect(host.textContent).toContain('1 assistant with data')
    expect(host.textContent).not.toContain('1 assistants')
  })

  test('the reason is reachable by click (tap) and states why', () => {
    mount('pt', 1280)
    const table = host.querySelector('[data-testid="coverage-matrix"]')!
    const codex = Array.from(table.querySelectorAll('tbody tr')).find(r => r.textContent?.includes('Codex'))!
    const sub = codex.querySelectorAll('button')[4] as HTMLButtonElement
    expect(sub.getAttribute('aria-label')).toContain('não disponível')
    act(() => { sub.click() })
    expect(host.querySelector('[role="tooltip"]')?.textContent).toContain('subagentes')
  })
})

describe('mobile cards', () => {
  test('390px: a RecordCard per assistant with the eight metrics, no table', () => {
    mount('pt', 390)
    expect(host.querySelector('[data-testid="coverage-matrix"]')).toBeNull()
    const cards = host.querySelector('[data-testid="coverage-cards"]')!
    expect(cards.querySelectorAll('ul').length).toBeGreaterThanOrEqual(2)
    expect(cards.querySelector('ul')!.querySelectorAll('li').length).toBe(8)
    expect(cards.textContent).toContain('completo')
    expect(cards.textContent).toMatch(/\d de 8/)
  })

  test('390px: every state dot is a button with a projected tap target (`ag-tap-icon`), so it stays a circle', () => {
    mount('pt', 390)
    const dots = Array.from(host.querySelectorAll<HTMLButtonElement>('[data-testid="coverage-cards"] button[data-state]'))
    expect(dots.length).toBeGreaterThan(0)
    for (const d of dots) {
      expect(d.className).toContain('ag-tap-icon')
      expect(d.style.width).toBe('16px')
      expect(d.style.height).toBe('16px')
    }
  })
})
