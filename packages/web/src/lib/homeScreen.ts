/**
 * homeScreen.ts — the Home screen's rules: what the box would do with the words in it, who is
 * waiting, what can be continued, and today's figures. Everything but `useHomeLanding` is PURE.
 *
 * The box never acts on a guess in silence: `homeOptions` returns EVERY thing it could do, best guess
 * first, and the screen lists them. A wrong guess costs one arrow key, not a session started by
 * mistake.
 */
import { useEffect, useSyncExternalStore } from 'react'
import { useNavigate } from 'react-router-dom'
import { needsOwner, type OwnerWaitRow, type SessionMeta } from '@agentistics/core'
import { homeScreenStore } from './appFlags'
import { dedupeEnded, type TeamRow } from './asideTabs'
import { agentMinutesByDay, dayKey } from './overviewScope'

export const HOME_PATH = '/home'

export function useHomeOn(): boolean {
  return useSyncExternalStore(homeScreenStore.subscribe, homeScreenStore.get, homeScreenStore.get)
}

/** Was the app OPENED here (typed, bookmark, installed icon)? A reload or Back keeps the page it was on. */
function openedNow(): boolean {
  try {
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
    return nav?.type === 'navigate'
  } catch { return false }
}

let landed = false

/**
 * With the switch on, OPENING the app lands on Home. Only the first screen of the visit and only `/`:
 * from then on `/` is the Overview, exactly as its menu entry says.
 */
export function useHomeLanding(pathname: string): void {
  const navigate = useNavigate()
  const on = useHomeOn()
  useEffect(() => {
    if (landed) return
    // `/home` before the switch is known redirects to `/`; that is not a place the person chose.
    if (pathname === HOME_PATH && !on) return
    if (pathname !== '/') { landed = true; return }
    if (!on) return
    landed = true
    if (openedNow()) navigate(HOME_PATH, { replace: true })
  }, [pathname, on, navigate])
}

export function greeting(hour: number, pt: boolean): string {
  if (hour >= 5 && hour < 12) return pt ? 'Bom dia' : 'Good morning'
  if (hour >= 12 && hour < 18) return pt ? 'Boa tarde' : 'Good afternoon'
  return pt ? 'Boa noite' : 'Good evening'
}

export interface HomeRow extends OwnerWaitRow {
  id: string
  title: string
  project?: string | undefined
  lastUserMessageAt?: number | undefined
  startedAt?: number | undefined
  endedAt?: number | undefined
}

const at = (r: HomeRow): number => r.lastUserMessageAt ?? r.startedAt ?? 0

/** Who waits on the person: open questions first, then the most recent. */
export function waitingRows<T extends HomeRow>(rows: readonly T[]): T[] {
  const ask = (r: T) => (r.state === 'waiting-approval' ? 0 : 1)
  return rows.filter(needsOwner).sort((a, b) => ask(a) - ask(b) || at(b) - at(a))
}

export function workingRows<T extends HomeRow>(rows: readonly T[]): T[] {
  return rows.filter(r => r.state === 'working').sort((a, b) => at(b) - at(a))
}

/**
 * Ended conversations that can be reopened, the most recent end first. One session is ONE row: its
 * registry row and the history's `closed:` row are merged by the sidebar's own `dedupeEnded`.
 */
export function resumableRows<T extends HomeRow>(rows: readonly T[], canReopen: (id: string) => boolean): T[] {
  const ended = rows.filter(r => (r.state === 'exited' || r.state === 'lost' || r.state === 'closed') && r.endedAt !== undefined && canReopen(r.id))
  return (dedupeEnded(ended as unknown as (T & TeamRow)[]) as T[])
    .sort((a, b) => b.endedAt! - a.endedAt!)
}

export type HomeOption =
  | { kind: 'open'; id: string; title: string; project?: string | undefined }
  | { kind: 'ask' }
  | { kind: 'new' }

const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()

const QUESTION = /^(quanto|quantas?|quantos|qual|quais|quem|como|quando|onde|o que|por que|cade|how|what|which|who|when|where|why)\b/

export function isQuestion(text: string): boolean {
  const t = fold(text)
  return t.endsWith('?') || QUESTION.test(t)
}

/** A search is a few words; a longer text is a request even when its words are in some title. */
const SEARCH_WORDS = 4
const MAX_MATCHES = 3

/**
 * Everything the typed text could mean, best guess first: a question goes to Nay, a few words that name
 * a session open it, anything else starts a session. `ask`/`start` say what this machine can do.
 */
export function homeOptions(text: string, rows: readonly HomeRow[], can: { ask: boolean; start: boolean }): HomeOption[] {
  const t = fold(text)
  if (!t) return []
  const words = t.split(' ')
  const hits: HomeOption[] = t.length < 3 || words.length > SEARCH_WORDS ? [] : rows
    .filter(r => { const title = fold(r.title); return words.every(w => title.includes(w)) })
    .sort((a, b) => (b.endedAt ?? Infinity) - (a.endedAt ?? Infinity) || at(b) - at(a))
    .slice(0, MAX_MATCHES)
    .map(r => ({ kind: 'open', id: r.id, title: r.title, project: r.project }))
  const ask: HomeOption[] = can.ask ? [{ kind: 'ask' }] : []
  const start: HomeOption[] = can.start ? [{ kind: 'new' }] : []
  return isQuestion(text) ? [...ask, ...hits, ...start] : [...hits, ...start, ...ask]
}

/** Today's agent hours (an estimate, see `agentMinutesByDay`) and the sessions that had activity today. */
export function homeToday(sessions: readonly SessionMeta[], now: Date): { hours: number; sessions: number } {
  const today = dayKey(now)
  let minutes = 0
  let count = 0
  for (const s of sessions) {
    minutes += agentMinutesByDay(s).get(today) ?? 0
    const active = s.daily ? (s.daily[today]?.messages ?? 0) > 0 : !!s.start_time && dayKey(new Date(s.start_time)) === today
    if (active) count++
  }
  return { hours: minutes / 60, sessions: count }
}

/** The one sentence under the greeting. The figures of the day are in their own block, not here. */
export function homeSentence(waiting: number, working: number, pt: boolean): string {
  if (pt) {
    const w = waiting === 0 ? 'Nada espera você' : waiting === 1 ? '1 sessão espera você' : `${waiting} sessões esperam você`
    const a = working === 0 ? 'nenhum agente está trabalhando' : working === 1 ? '1 agente está trabalhando' : `${working} agentes estão trabalhando`
    return `${w} e ${a}.`
  }
  const w = waiting === 0 ? 'Nothing is waiting for you' : waiting === 1 ? '1 session is waiting for you' : `${waiting} sessions are waiting for you`
  const a = working === 0 ? 'no agent is working' : working === 1 ? '1 agent is working' : `${working} agents are working`
  return `${w} and ${a}.`
}
