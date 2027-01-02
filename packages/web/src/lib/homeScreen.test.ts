import { afterEach, describe, expect, test } from 'bun:test'
import type { SessionMeta } from '@agentistics/core'
import { homeScreenStore } from './appFlags'
import { APP_AREAS, areaOfPath, baseAreas } from './appAreas'
import { greeting, homeOptions, homeSentence, homeToday, isQuestion, resumableRows, waitingRows, workingRows, type HomeRow } from './homeScreen'

const row = (id: string, title: string, over: Partial<HomeRow> = {}): HomeRow => ({ id, title, state: 'waiting', ...over })
const can = { ask: true, start: true }
const kinds = (text: string, rows: HomeRow[] = [], c = can) => homeOptions(text, rows, c).map(o => (o.kind === 'open' ? o.id : o.kind))

describe('what the box would do', () => {
  const rows = [row('a', 'Relatório de vendas'), row('b', 'Corrigir o relatório', { state: 'exited', endedAt: 5 }), row('c', 'Site novo')]
  test('nothing typed offers nothing', () => { expect(kinds('   ', rows)).toEqual([]) })
  test('a question goes to Nay first, in both languages', () => {
    for (const q of ['Quanto gastei hoje?', 'o que ficou pronto', 'how long did they work', 'Está tudo certo?']) {
      expect(isQuestion(q)).toBe(true)
      expect(kinds(q)[0]).toBe('ask')
    }
  })
  test('a few words that name a session open it: accents ignored, live before ended', () => {
    expect(kinds('relatorio', rows)).toEqual(['a', 'b', 'new', 'ask'])
    expect(kinds('VENDAS relatório', rows)[0]).toBe('a')
  })
  test('a request is never swallowed by a title that happens to contain its words', () => {
    expect(kinds('corrigir o relatório de vendas do mês passado', rows)).toEqual(['new', 'ask'])
  })
  test('what the machine cannot do is not offered', () => {
    expect(kinds('criar um site', [], { ask: false, start: true })).toEqual(['new'])
    expect(kinds('criar um site', [], { ask: false, start: false })).toEqual([])
  })
  test('at most three sessions', () => {
    expect(kinds('site', Array.from({ length: 9 }, (_, i) => row(`s${i}`, `site ${i}`))).filter(k => k.startsWith('s'))).toHaveLength(3)
  })
})

describe('who is on the screen', () => {
  test('questions first, then most recent; a leader waiting on its workers is not waiting on you', () => {
    const rows = [
      row('old', 'x', { lastUserMessageAt: 1 }), row('new', 'x', { lastUserMessageAt: 9 }), row('q', 'x', { state: 'waiting-approval', lastUserMessageAt: 0 }),
      row('lead', 'x', { waitingOnWorkers: 2 }), row('notice', 'x', { afterNotice: true }), row('w', 'x', { state: 'working' }),
    ]
    expect(waitingRows(rows).map(r => r.id)).toEqual(['q', 'new', 'old'])
    expect(workingRows(rows).map(r => r.id)).toEqual(['w'])
  })
  test('only ended rows that can be reopened, latest end first', () => {
    const rows = [row('a', 'um', { state: 'exited', endedAt: 1 }), row('b', 'dois', { state: 'closed', endedAt: 3 }), row('c', 'três', { state: 'lost', endedAt: 2 }), row('d', 'quatro', { state: 'lost' }), row('e', 'cinco', { endedAt: 9 })]
    expect(resumableRows(rows, id => id !== 'c').map(r => r.id)).toEqual(['b', 'a'])
  })
})

test('greeting follows the local clock', () => {
  expect([4, 5, 11, 12, 17, 18, 23].map(h => greeting(h, true))).toEqual(['Boa noite', 'Bom dia', 'Bom dia', 'Boa tarde', 'Boa tarde', 'Boa noite', 'Boa noite'])
  expect(greeting(9, false)).toBe('Good morning')
})

test('the sentence agrees in number', () => {
  expect(homeSentence(0, 1, true)).toBe('Nada espera você e 1 agente está trabalhando.')
  expect(homeSentence(1, 0, true)).toBe('1 sessão espera você e nenhum agente está trabalhando.')
  expect(homeSentence(3, 2, false)).toBe('3 sessions are waiting for you and 2 agents are working.')
})

test('today counts only today: a long session gives its share, not its lifetime', () => {
  const s = (over: Partial<SessionMeta>) => ({ session_id: 'x', start_time: '', ...over }) as SessionMeta
  const day = (messages: number) => ({ messages, hours: { 9: 1, 10: 1, 11: 1 } }) as never
  const out = homeToday([
    s({ active_minutes: 120, daily: { '2026-12-29': day(3), '2026-12-30': day(1) } }),
    s({ active_minutes: 600, daily: { '2026-12-01': day(5) } }),
    s({ start_time: new Date(2026, 11, 30, 12).toISOString(), active_minutes: 30 }),
  ], new Date(2026, 11, 30, 15))
  expect(out).toEqual({ hours: 1, sessions: 2 })
})

describe('the switch', () => {
  afterEach(() => { homeScreenStore.set(false) })
  const order = ['metrics', 'sessions', 'tasks', 'usage', 'repositories', 'vault', 'settings']
  test('off by default: the menu is the approved one and /home belongs to nobody', () => {
    expect(homeScreenStore.get()).toBe(false)
    expect(APP_AREAS.map(a => a.id)).toEqual(order as never)
    expect(areaOfPath('/home')).toBeNull()
  })
  test('on: Home comes first, the approved order stays, and `/` is still the Overview', () => {
    homeScreenStore.set(true)
    expect(APP_AREAS.map(a => a.id)).toEqual(['home', ...order] as never)
    expect(areaOfPath('/home')?.area.id).toBe('home')
    expect(areaOfPath('/')?.page?.id).toBe('overview')
    homeScreenStore.set(false)
    expect(APP_AREAS.map(a => a.id)).toEqual(order as never)
  })
  test('baseAreas never edits the base list', () => {
    baseAreas(true)
    expect(baseAreas(false).map(a => a.id)).toEqual(order as never)
  })
})
