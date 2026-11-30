/** No jsdom in this repo: the markup is rendered statically and the edits are pure (agentScheduleView.test.ts). */
import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import type { AgentSchedule, PlanLimits } from '@agentistics/core'
import { AgentScheduleEditor } from './AgentScheduleEditor'
import { PlanUsageCard, PlanUsageSummary } from './PlanLimitMeter'

const NOW = Date.parse('2026-11-02T12:00:00Z')
const sched: AgentSchedule = { enabled: true, days: { mon: { windows: [{ from: '09:00', to: '12:00' }, { from: '22:00', to: '02:00' }], maxDailyPct: 20 } } }
const limits: PlanLimits = { harness: 'claude', account: 'acc_1', plan: 'Max 5x', source: 'claude-usage-api', updatedAt: NOW, windows: [{ kind: 'week', usedPct: 30, resetsAt: NOW + 86_400_000 }] }

describe('AgentScheduleEditor (CONTAS.AGENDA-GRADE: Grade | Digitar over one draft)', () => {
  const html = renderToStaticMarkup(<AgentScheduleEditor draft={sched} onChange={() => {}} who="Claude Code · Vini" lang="pt"
    view={{ reason: 'outside-window', on: false, dayUsedPct: 4, maxDailyPct: 20 }} />)
  test('Grade is the default tab: 7 × 24 hour cells, the overnight tail painted on Tuesday', () => {
    expect(html).toContain('data-agent-schedule-tabs="grade"')
    expect(html.match(/data-grid-cell/g)?.length).toBe(7 * 24)
    expect(html).toContain('data-d="1" data-h="1" data-on="on"')
  })
  const typed = renderToStaticMarkup(<AgentScheduleEditor draft={sched} onChange={() => {}} who="x" lang="pt" initialTab="digitar" />)
  test('Digitar: windows, the midnight crossing, the ceiling and the copy action of a selected day', () => {
    expect(typed.match(/data-agent-window/g)?.length).toBe(2)
    expect(typed).toContain('value="22:00"')
    expect(typed).toContain('termina no dia seguinte')
    expect(typed).toContain('value="20"')
    expect(typed).toContain('% da semana')
    expect(typed).toContain('data-agent-copy="mon"')
    expect(typed.match(/data-agent-day-row="/g)?.length).toBe(7)
  })
  test('English', () => {
    const en = renderToStaticMarkup(<AgentScheduleEditor draft={sched} onChange={() => {}} who="x" lang="en" />)
    expect(en).toContain('Stop agents when the week reaches')
    expect(en).toContain('Mon')
    expect(en).toContain('>Grid<')
  })
})

describe('the popup draws only the switch and "Sign in again"', () => {
  const html = renderToStaticMarkup(<PlanUsageSummary limits={[limits]} now={NOW} lang="pt"
    agentUse={() => ({ on: false, enabled: false, override: false, pending: false, setEnabled: () => {}, setOverride: () => {}, accountId: 'acc_1', reloginable: true, loginBroken: true })} onRelogin={() => {}} />)
  test('the two switches + re-login per account', () => {
    expect(html).toContain('data-plan-row-controls="acc_1"')
    expect(html).toContain('role="switch"')
    expect(html).toContain('aria-checked="false"')
    expect(html).toContain('Refazer login')
    expect(html.match(/role="switch"/g)?.length).toBe(2)
    expect(html).toContain('Sobrescrever a agenda')
    expect(html).toContain('disabled')  // the override cannot be turned on while the Agenda is off
  })
  test('a signed-out account draws "sem login", not stale 0/0 rings (RELOGIN.NAYARA)', () => {
    expect(html).toContain('sem login')
    expect(html).not.toContain('Semana')
    const en = renderToStaticMarkup(<PlanUsageSummary limits={[limits]} now={NOW} lang="en"
      agentUse={() => ({ on: false, enabled: false, override: false, pending: false, setEnabled: () => {}, setOverride: () => {}, accountId: 'acc_1', reloginable: true, loginBroken: true })} onRelogin={() => {}} />)
    expect(en).toContain('signed out')
    // The same account while its login works keeps its rings.
    const ok = renderToStaticMarkup(<PlanUsageSummary limits={[limits]} now={NOW} lang="pt"
      agentUse={() => ({ on: true, enabled: true, override: false, pending: false, setEnabled: () => {}, setOverride: () => {}, accountId: 'acc_1', reloginable: true, loginBroken: false })} onRelogin={() => {}} />)
    expect(ok).not.toContain('sem login')
    expect(ok).toContain('Semana')
  })
  test('no schedule in the popup', () => {
    expect(html).not.toContain('data-agent-schedule')
    expect(html).not.toContain('data-agent-day')
  })
  test('a working account (login ok) never shows the button, even if it could run it', () => {
    const h = renderToStaticMarkup(<PlanUsageSummary limits={[limits]} now={NOW} lang="pt"
      agentUse={() => ({ on: true, enabled: true, override: false, pending: false, setEnabled: () => {}, setOverride: () => {}, accountId: 'acc_1', reloginable: true, loginBroken: false })} onRelogin={() => {}} />)
    expect(h).not.toContain('Refazer login')
  })
  test('no re-login button when the account cannot run it', () => {
    const h = renderToStaticMarkup(<PlanUsageSummary limits={[limits]} now={NOW} lang="pt"
      agentUse={() => ({ on: true, enabled: true, override: false, pending: false, setEnabled: () => {}, setOverride: () => {}, accountId: 'acc_1', reloginable: false })} onRelogin={() => {}} />)
    expect(h).not.toContain('Refazer login')
  })
})

describe('the plan-usage modal card: the two switches, no schedule editor and no Save of its own', () => {
  test('badge + the two switches + a pointer to Accounts', () => {
    const html = renderToStaticMarkup(<PlanUsageCard limits={limits} now={NOW} lang="pt"
      agentUse={{ on: true, enabled: true, override: false, pending: false, setEnabled: () => {}, setOverride: () => {}, accountId: 'acc_1', schedule: sched, view: { reason: 'override-on', on: true, dayUsedPct: null } }} />)
    expect(html).toContain('data-agent-use-badge="override-on"')
    expect(html).toContain('data-agent-use-switches="inline"')
    expect(html).toContain('Sobrescrever a agenda')
    expect(html).not.toContain('data-agent-schedule-toggle')
    expect(html).not.toContain('data-agent-schedule-save')
    expect(html).toContain('data-agent-schedule-in-account')
  })
})

describe('F2: the popup row shows the off-by-schedule reason', () => {
  const html = renderToStaticMarkup(<PlanUsageSummary limits={[limits]} now={NOW} lang="pt"
    agentUse={() => ({ on: false, enabled: false, override: false, pending: false, setEnabled: () => {}, setOverride: () => {}, accountId: 'acc_1', reloginable: false, view: { reason: 'weekly-cap', on: false, dayUsedPct: null, weekUsedPct: 50, maxWeeklyPct: 50 } })} />)
  test('reason text beside the switch', () => {
    expect(html).toContain('data-agent-use-badge="weekly-cap"')
    expect(html).toContain('Teto da semana atingido')
  })
})

describe('all day + weekly ceiling in the editor', () => {
  const full: AgentSchedule = { enabled: true, maxWeeklyPct: 60, days: { mon: { windows: [{ from: '09:00', to: '18:00' }], allDay: true, maxDailyPct: 20 } } }
  const html = renderToStaticMarkup(<AgentScheduleEditor draft={full} onChange={() => {}} who="x" lang="pt" initialTab="digitar"
    view={{ reason: 'in-window', on: true, dayUsedPct: 4, weekUsedPct: 30, maxDailyPct: 20, maxWeeklyPct: 60 }} />)
  test('all day is listed as 00:00 às 23:59 with the "Dia inteiro" pill, and keeps the daily ceiling', () => {
    expect(html).toContain('data-agent-allday-pill')
    expect(html).toContain('value="00:00"')
    expect(html).toContain('value="23:59"')
    expect(html).not.toContain('data-agent-allday="mon"')
    expect(html).toContain('value="20"')
    expect(html).toContain('Gastar no máximo')
    expect(html).toContain('% da semana neste dia')
  })
  test('F1: no "00:00 – 24:00", and the Resumo says "dia inteiro"', () => {
    expect(html).not.toContain('24:00')
    expect(html).toContain('data-agent-schedule-line')
    expect(html).toContain('segunda, dia inteiro.')
  })
  test('weekly ceiling field under the Resumo, with the live reading', () => {
    expect(html.indexOf('data-agent-schedule-line')).toBeLessThan(html.indexOf('data-agent-weekly-cap'))
    expect(html).toContain('Parar os agentes quando a semana chegar a')
    expect(html).toContain('value="60"')
    expect(html).toContain('semana em 30% agora')
  })
  test('override on: the schedule is said to be ignored and kept', () => {
    const o = renderToStaticMarkup(<AgentScheduleEditor draft={full} onChange={() => {}} who="x" lang="pt" muted overridden />)
    expect(o).toContain('A agenda está sendo ignorada enquanto “Sobrescrever” estiver ligado. Ela fica guardada.')
  })
})
