/**
 * The three leftovers of the overdue reaction on the calendar (visual proof r2): the detail called a passed ESTIMATE
 * "late since", the Cronograma called a piece with a due day "no date", and on a phone the bottom bar covered the
 * detail's last button.
 */
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, createElement } from 'react'
import type { Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { buildCalendar } from '@agentistics/core'
import { MOBILE_PILL_BAR_Z, NAY_FAB_Z } from '../../lib/zLayers'
import { CalendarDetail } from './CalendarDetail'

const NOW = Date.parse('2026-12-07T18:00:00.000Z')
const { pieces } = buildCalendar({
  nowMs: NOW, lives: [], resets: [],
  tasks: [{ id: 't', title: 'Tarefa', status: 'in_progress' }],
  subtasks: [
    { id: 'real', taskId: 't', title: 'Real', status: 'todo', dueDate: '2026-11-20' },
    { id: 'est', taskId: 't', title: 'Est', status: 'todo', dueDate: '2026-11-07', dueEstimated: true },
    { id: 'rev', taskId: 't', title: 'Rev', status: 'in_review', dueDate: '2026-11-20' },
    { id: 'none', taskId: 't', title: 'None', status: 'todo' },
  ],
  records: ['real', 'est', 'rev', 'none'].map(id => ({ subtaskId: id, taskId: 't', phase: 'fila' })),
})

let root: Root | undefined
let createRoot: typeof import('react-dom/client').createRoot
let Week: typeof import('./ScheduleView').ScheduleView

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1280, height: 900 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  createRoot = (await import('react-dom/client')).createRoot
  Week = (await import('./ScheduleView')).ScheduleView
})
afterEach(async () => { await act(async () => root?.unmount()); root = undefined; document.body.innerHTML = '' })
afterAll(async () => GlobalRegistrator.unregister())

const mount = async (el: React.ReactElement) => {
  const host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => { root!.render(el) })
}
const noop = () => {}
const detail = async (id: string, pt: boolean, isMobile = false) => {
  await mount(createElement(MemoryRouter, null, createElement(CalendarDetail, { selection: { kind: 'piece', key: `t/${id}` }, anchor: null, pieces, versions: [], marks: [], nowMs: NOW, pt, isMobile, onClose: noop, onSelect: noop })))
  return document.querySelector<HTMLElement>('[data-cal-detail]')!
}
const term = (el: HTMLElement, text: string) => Array.from(el.querySelectorAll<HTMLElement>('dt')).find(d => d.textContent === text)

for (const pt of [true, false]) {
  const late = pt ? 'atrasada desde' : 'overdue since'
  const passed = pt ? 'estimativa vencida desde' : 'estimate passed since'

  test(`detail (${pt ? 'pt' : 'en'}): a passed estimate says so in the warning tone, never "late since"`, async () => {
    const el = await detail('est', pt)
    expect(el.textContent).not.toContain(late)
    const dt = term(el, passed)!
    expect(dt.style.color).toBe('var(--accent-amber)')
    expect((dt.nextElementSibling as HTMLElement).style.color).toBe('var(--accent-amber)')
  })

  test(`detail (${pt ? 'pt' : 'en'}): a passed typed day is still "late since"`, async () => {
    const el = await detail('real', pt)
    expect(term(el, late)).toBeDefined()
    expect(el.textContent).not.toContain(passed)
  })

  test(`detail (${pt ? 'pt' : 'en'}): a piece waiting on review has neither line`, async () => {
    const el = await detail('rev', pt)
    expect(el.textContent).not.toContain(late)
    expect(el.textContent).not.toContain(passed)
  })

  test(`week (${pt ? 'pt' : 'en'}): a piece with a due day and no start shows the day, not "no date"`, async () => {
    await mount(createElement(Week, { anchor: '2026-12-07', nowMs: NOW, pieces, pt, selected: null, onOpenPiece: noop }))
    const chip = (id: string) => document.querySelector(`[data-cal-row="t/${id}"] [data-cal-chip]`)!.textContent
    expect(chip('real')).toBe(pt ? 'prazo 20/11' : 'due 20/11')
    expect(chip('est')).toBe(pt ? 'prazo 07/11 · estimado' : 'due 07/11 · estimated')
    expect(chip('none')).toBe(pt ? 'sem data · fica na fila' : 'no date · stays in queue')
  })
}

test('phone: the detail sheet is drawn above the bottom bar and its button, and keeps the home-indicator inset', async () => {
  const el = await detail('real', true, true)
  expect(Number(el.style.zIndex)).toBeGreaterThan(MOBILE_PILL_BAR_Z)
  expect(Number(el.style.zIndex)).toBeGreaterThan(NAY_FAB_Z)
  expect(el.style.paddingBottom).toContain('var(--mobile-nav-inset)')
})
