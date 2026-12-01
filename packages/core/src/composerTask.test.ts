import { expect, test } from 'bun:test'
import { composerTaskHints, validComposerTask } from './composerTask'
import { awayBriefingLines, type AwayState } from './awayMode'

test('task options: the switch alone ({}) is a request; a stated priority/date must be real', () => {
  for (const priority of ['urgent', 'high', 'medium', 'low']) expect(validComposerTask({ priority })).toBe(true)
  expect(validComposerTask({})).toBe(true)
  expect(validComposerTask({ dueDate: '2026-12-05' })).toBe(true)
  for (const value of [null, true, [], { priority: 'none' }, { priority: 'medium', dueDate: '2026-02-31' }, { priority: 'medium', dueDate: 'tomorrow' }]) expect(validComposerTask(value)).toBe(false)
  expect(validComposerTask({ priority: 'medium', dueDate: '2028-02-29' })).toBe(true)
  expect(validComposerTask({ priority: 'medium', dueDate: '2028-02-29T23:45' })).toBe(true)
  for (const dueDate of ['2026-02-31T10:00', '2026-11-11T24:00', '2026-11-11T12:60', '2026-11-11T12:00Z']) expect(validComposerTask({ priority: 'medium', dueDate })).toBe(false)
})

test('hints: only stated priority and deadlines count, on the BRT calendar day', () => {
  // 02:30Z on 1 Dec is still 30 Nov in São Paulo — the day rule must not follow the process clock.
  const now = Date.parse('2026-12-01T02:30:00Z')
  expect(composerTaskHints('corrigir o calendário', now)).toEqual({})
  expect(composerTaskHints('alta disponibilidade no log de 05/12', now)).toEqual({})
  expect(composerTaskHints('Urgente: o login caiu', now)).toEqual({ priority: 'urgent' })
  expect(composerTaskHints('prioridade alta, revisar o PR', now)).toEqual({ priority: 'high' })
  expect(composerTaskHints('baixa prioridade', now)).toEqual({ priority: 'low' })
  expect(composerTaskHints('Priority: medium — tidy the docs', now)).toEqual({ priority: 'medium' })
  expect(composerTaskHints('fazer isso até amanhã', now)).toEqual({ dueDate: '2026-12-01' })
  expect(composerTaskHints('entregar até hoje', now)).toEqual({ dueDate: '2026-11-30' })
  expect(composerTaskHints('ship it due tomorrow', now)).toEqual({ dueDate: '2026-12-01' })
  expect(composerTaskHints('prazo: 2026-12-09', now)).toEqual({ dueDate: '2026-12-09' })
  expect(composerTaskHints('até 05/12', now)).toEqual({ dueDate: '2026-12-05' })
  // A day already past this year is next year's; an impossible day is no date at all.
  expect(composerTaskHints('até 10/01', now)).toEqual({ dueDate: '2027-01-10' })
  expect(composerTaskHints('até 31/02', now)).toEqual({})
  expect(composerTaskHints('URGENTE, prazo até 03/12/2026', now)).toEqual({ priority: 'urgent', dueDate: '2026-12-03' })
})

test('autonomous registration paragraph appears once, for active leaders only, in both languages', () => {
  const state = { on: true, until: null, authorised: ['workers'], maxWorkers: 1, topCaps: {}, note: '' } as AwayState
  for (const lang of ['pt', 'en'] as const) {
    const text = awayBriefingLines(state, 'leader', Date.now(), { lang }).join('\n')
    const marker = lang === 'pt' ? 'Registro autônomo:' : 'Autonomous registration:'
    expect(text.split(marker)).toHaveLength(2)
    expect(text).toContain('in_progress → in_review')
    expect(text).toContain('Benchmark')
    expect(awayBriefingLines(state, 'worker', Date.now(), { lang }).join('\n')).not.toContain(marker)
    expect(awayBriefingLines({ ...state, on: false }, 'leader', Date.now(), { lang })).toEqual([])
  }
})
