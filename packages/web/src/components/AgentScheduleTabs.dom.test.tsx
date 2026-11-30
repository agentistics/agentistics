/**
 * The schedule editor in a real DOM (happy-dom): the Grade and the Digitar tabs over ONE draft —
 * painting shows up as typed windows and typing shows up as painted hours.
 */
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, useState } from 'react'
import type { Root } from 'react-dom/client'
import type { AgentSchedule } from '@agentistics/core'
import { AgentScheduleEditor } from './AgentScheduleEditor'

let createRoot: typeof import('react-dom/client').createRoot
let root: Root | undefined
let host: HTMLDivElement
let previousAct: unknown
let latest: AgentSchedule
let realElementFromPoint: typeof document.elementFromPoint | undefined
beforeAll(async () => {
  GlobalRegistrator.register({ width: 1280, height: 900 })
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never
  previousAct = (globalThis as any).IS_REACT_ACT_ENVIRONMENT
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  createRoot = (await import('react-dom/client')).createRoot
  realElementFromPoint = document.elementFromPoint
})
afterEach(async () => { await act(async () => { root?.unmount() }); root = undefined; host?.remove(); document.elementFromPoint = realElementFromPoint! })
afterAll(async () => { (globalThis as any).IS_REACT_ACT_ENVIRONMENT = previousAct; await GlobalRegistrator.unregister() })

function Harness({ start, isMobile = false }: { start: AgentSchedule; isMobile?: boolean }) {
  const [s, setS] = useState(start)
  latest = s
  return <AgentScheduleEditor who="Claude Code · Pessoal" draft={s} onChange={setS} lang="pt" isMobile={isMobile} />
}
async function mount(start: AgentSchedule, isMobile = false) {
  host = document.createElement('div'); document.body.append(host)
  await act(async () => { root = createRoot(host); root.render(<Harness start={start} isMobile={isMobile} />) })
}
const cell = (d: number, h: number) => host.querySelector<HTMLElement>(`[data-grid-cell][data-d="${d}"][data-h="${h}"]`)!
const tab = (id: 'grade' | 'digitar') => host.querySelector<HTMLButtonElement>(`[role="tab"][data-segment="${id}"]`)!
const summary = () => host.querySelector('[data-agent-schedule-line]')!.textContent
async function pointer(el: Element, type: string, pointerType = 'mouse') {
  await act(async () => { el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, pointerType, clientX: 1, clientY: 1 })) })
}
async function type(el: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => { el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
}
const WEEK: AgentSchedule = { enabled: true, days: { mon: { windows: [{ from: '09:00', to: '18:00' }] } } }

test('Grade is the default tab and shows all 24 hours of all 7 days', async () => {
  await mount(WEEK)
  expect(tab('grade').getAttribute('aria-selected')).toBe('true')
  expect(tab('digitar').getAttribute('aria-selected')).toBe('false')
  expect(host.querySelectorAll('[data-grid-cell]').length).toBe(7 * 24)
  const headers = Array.from(host.querySelectorAll('[role="columnheader"]')).map(e => e.textContent).filter(Boolean)
  expect(headers[0]).toBe('00'); expect(headers[23]).toBe('23')
  expect(cell(0, 9).dataset.on).toBe('on'); expect(cell(0, 18).dataset.on).toBe('off')
})

test('drag-paint in Grade shows up as typed windows in Digitar, and typing shows up painted', async () => {
  await mount(WEEK)
  // Drag across Tuesday 10 → 12 (the cell under the pointer is what elementFromPoint answers).
  let under: Element = cell(1, 10)
  document.elementFromPoint = (() => under) as never
  await pointer(cell(1, 10), 'pointerdown')
  under = cell(1, 11); await pointer(cell(1, 10), 'pointermove')
  under = cell(1, 12); await pointer(cell(1, 10), 'pointermove')
  await act(async () => { window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })) })
  under = cell(1, 14); await pointer(cell(1, 10), 'pointermove') // after the release: nothing
  expect(latest.days.tue).toEqual({ windows: [{ from: '10:00', to: '13:00' }] })
  expect(cell(1, 14).dataset.on).toBe('off')
  expect(summary()).toContain('terça, das 10:00 às 13:00')

  await act(async () => { tab('digitar').click() })
  const tue = host.querySelector('[data-agent-day-row="tue"]')!
  const fields = Array.from(tue.querySelectorAll<HTMLInputElement>('[data-time-field]'))
  expect(fields.map(f => f.value)).toEqual(['10:00', '13:00'])
  expect(summary()).toContain('terça, das 10:00 às 13:00') // the same Resumo on both tabs

  await type(fields[1]!, '1530')
  expect(latest.days.tue!.windows).toEqual([{ from: '10:00', to: '15:30' }])
  await act(async () => { tab('grade').click() })
  expect(cell(1, 14).dataset.on).toBe('on')
  expect(cell(1, 15).dataset.on).toBe('part')
  expect(cell(1, 15).style.backgroundImage).toContain('50%')
})

test('a drag that starts on a painted cell erases', async () => {
  await mount(WEEK)
  let under: Element = cell(0, 9)
  document.elementFromPoint = (() => under) as never
  await pointer(cell(0, 9), 'pointerdown')
  under = cell(0, 10); await pointer(cell(0, 9), 'pointermove')
  expect(latest.days.mon!.windows).toEqual([{ from: '11:00', to: '18:00' }])
})

test('keyboard: arrows move the focus, Space toggles', async () => {
  await mount(WEEK)
  const start = host.querySelector<HTMLElement>('[data-grid-cell][tabindex="0"]')!
  expect(start.dataset.d).toBe('0'); expect(start.dataset.h).toBe('9')
  const key = async (k: string) => { await act(async () => { host.querySelector('[role="grid"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })) }) }
  await key('ArrowDown'); await key('ArrowLeft'); await key(' ')
  expect(latest.days.tue).toEqual({ windows: [{ from: '08:00', to: '09:00' }] })
  expect(host.querySelector<HTMLElement>('[data-grid-cell][tabindex="0"]')!.dataset.d).toBe('1')
})

test('all day: typed 00:00–23:59 shows the pill, the full row painted and "dia inteiro"', async () => {
  await mount(WEEK)
  await act(async () => { tab('digitar').click() })
  const mon = host.querySelector('[data-agent-day-row="mon"]')!
  const [from, to] = Array.from(mon.querySelectorAll<HTMLInputElement>('[data-time-field]'))
  await type(from!, '0')
  await type(to!, '23:59')
  expect(latest.days.mon!.allDay).toBe(true)
  expect(host.querySelector('[data-agent-allday-pill]')?.textContent).toBe('Dia inteiro')
  expect(summary()).toContain('segunda, dia inteiro')
  await act(async () => { tab('grade').click() })
  expect([...Array(24).keys()].every(h => cell(0, h).dataset.on === 'on')).toBe(true)
})

test('an overnight window says it ends the next day and paints the next morning', async () => {
  await mount({ enabled: true, days: { fri: { windows: [{ from: '22:00', to: '02:00' }] } } })
  expect(cell(4, 23).dataset.on).toBe('on')
  expect(cell(5, 1).dataset.on).toBe('on')
  expect(cell(5, 2).dataset.on).toBe('off')
  await act(async () => { tab('digitar').click() })
  expect(host.querySelector('[data-agent-day-row="fri"] [data-agent-overnight]')?.textContent).toBe('termina no dia seguinte')
  expect(host.querySelector('[data-agent-day-row="sat"]')!.textContent).toContain('Não usa')
})

test('copy to the marked days and the per-day ceiling are kept in Digitar', async () => {
  await mount(WEEK)
  await act(async () => { tab('digitar').click() })
  await act(async () => { host.querySelector<HTMLButtonElement>('[data-agent-copy="mon"]')!.click() })
  await act(async () => { host.querySelector<HTMLButtonElement>('[data-copy-target="wed"]')!.click() })
  await act(async () => { host.querySelector<HTMLButtonElement>('[data-agent-copy-ok]')!.click() })
  expect(latest.days.wed).toEqual({ windows: [{ from: '09:00', to: '18:00' }] })
  // The per-day ceiling: hidden behind "Teto do dia…" until asked for (or already set), then typed.
  expect(host.querySelector('[data-agent-day-cap="mon"]')).toBeNull()
  await act(async () => { host.querySelector<HTMLButtonElement>('[data-agent-cap-open="mon"]')!.click() })
  const capInput = host.querySelector<HTMLInputElement>('[data-agent-day-cap="mon"] input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(capInput, '20')
    capInput.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(latest.days.mon!.maxDailyPct).toBe(20)
})

test('390: the grid scrolls inside its own box with 44px tap targets in Digitar', async () => {
  await mount(WEEK, true)
  const grid = host.querySelector<HTMLElement>('[role="grid"]')!
  expect(grid.style.minWidth).toBe('600px')
  expect(grid.parentElement!.style.overflowX).toBe('auto')
  expect(cell(0, 0).style.height).toBe('26px')
  await act(async () => { tab('digitar').click() })
  const f = host.querySelector<HTMLInputElement>('[data-time-field]')!
  expect(f.style.height).toBe('44px')
  expect(f.style.fontSize).toBe('16px')
})
