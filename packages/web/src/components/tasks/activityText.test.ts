import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'bun:test'
import type { TaskStatusDef } from '@agentistics/core'
import { activitySentence } from './activityText'
import { statusViewItems } from './statusDefaults'
import { liveStatusMap } from './board'

/**
 * Every `kind` the server can write into the activity log, read off its own sources: literal
 * `event(id, actor, 'kind', …)` calls (dotted kinds included) and the `eventKind = 'kind'`
 * assignments task-web.ts's criterion door passes through a variable.
 */
const SERVER_DIR = join(import.meta.dir, '../../../../server/server')
/** Every file that writes a TaskEvent. A NEW writer file is caught by `finds every writer file` below. */
const WRITERS = ['sessions/task-web.ts', 'sessions/task-store.ts', 'checkin.ts', 'delivery/sweep.ts']
/** `event(id, actor, 'kind', …)` — dotted kinds included. */
const EVENT_CALL = /\bevent\([^,\n]+,[^\n]*?,\s*'([a-z_.-]+)'\s*[,)]/g
/** `kind: 'kind', at:` — an event object written literally. */
const KIND_AT = /\bkind:\s*'([a-z_.-]+)',\s*at:/g
/** `eventKind = 'kind'` — the criterion door passes its kind through a variable. */
const EVENT_KIND = /\beventKind\s*=\s*'([a-z_.-]+)'/g
/** TaskEvent literals, including spread fields before `kind` (sweep), regardless of field order.
 * Require the event destination/type and task/actor/time fields so comment/message kinds stay out.
 * One nested object level covers the conditional subtask spreads used by these writers. */
const EVENT_FIELDS = '(?:[^{}]|\\{[^{}]*\\})*?'
const TASK_EVENT_OBJECT = new RegExp(
  `\\b(?:events\\.push\\(\\s*|[\\w$]+\\s*:\\s*TaskEvent\\s*=\\s*)\\{`
  + `(?=${EVENT_FIELDS}\\btaskId\\s*[:,])(?=${EVENT_FIELDS}\\bactor\\s*[:,])(?=${EVENT_FIELDS}\\bat\\s*[:,}])`
  + `${EVENT_FIELDS}\\bkind:\\s*'([a-z_.-]+)'`, 'g',
)

function kindsIn(src: string): string[] {
  const out: string[] = []
  for (const re of [EVENT_CALL, KIND_AT, EVENT_KIND, TASK_EVENT_OBJECT]) for (const m of src.matchAll(re)) out.push(m[1]!)
  return out
}

function serverEventKinds(): string[] {
  const kinds = new Set<string>()
  for (const f of WRITERS) for (const k of kindsIn(readFileSync(join(SERVER_DIR, f), 'utf8'))) kinds.add(k)
  return [...kinds].sort()
}

function serverTsFiles(dir = SERVER_DIR): string[] {
  const out: string[] = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) out.push(...serverTsFiles(p))
    else if (e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') && !e.name.endsWith('.generated.ts')) out.push(p)
  }
  return out
}

/** Sanity floor: kinds that must be found by the scan (a regex change that loses one fails here). */
const MUST_SCAN = [
  'criterion.added', 'criterion.edited', 'criterion.met', 'criterion.failed', 'criterion.waived', 'criterion.reopened',
  'auto_deliver_held', 'overdue', 'checkin',
]

describe('activity sentences in pt', () => {
  test('the server really writes the kinds this test expects to cover', () => {
    const k = serverEventKinds()
    for (const want of ['status', 'claim', 'release', 'priority', 'type', 'session', 'move', 'comment', 'step', 'create']) {
      expect(k).toContain(want)
    }
  })
  test('the scan finds the dotted and variable-passed kinds by itself', () => {
    for (const k of MUST_SCAN) expect(serverEventKinds()).toContain(k)
  })
  test('the scan itself sees dotted kinds the server writes literally', () => {
    const src = WRITERS.map(f => readFileSync(join(SERVER_DIR, f), 'utf8')).join('\n')
    const literal = [...src.matchAll(/'(criterion\.[a-z]+)'/g)].map(m => m[1]!)
    for (const k of new Set(literal)) expect(serverEventKinds()).toContain(k)
  })
  test('each scan regex works on its own, dotted kinds included', () => {
    const only = (re: RegExp, src: string) => [...src.matchAll(re)].map(m => m[1])
    expect(only(EVENT_CALL, `event(taskId, author, 'criterion.met', { to: 'x' })`)).toEqual(['criterion.met'])
    expect(only(KIND_AT, `{ kind: 'criterion.waived', at: now }`)).toEqual(['criterion.waived'])
    expect(only(EVENT_KIND, `eventKind = 'criterion.reopened'`)).toEqual(['criterion.reopened'])
    expect(only(TASK_EVENT_OBJECT, `events.push({ id: ids.event(), taskId: r.taskId,
      ...(r.subtaskId ? { subtaskId: r.subtaskId } : {}), at, actor: ACTOR, kind: 'criterion.met' })`)).toEqual(['criterion.met'])
    expect(only(TASK_EVENT_OBJECT, `const registered: TaskEvent = {
      kind: 'create', actor: 'owner:composer', taskId: saved.taskId, at: request.at }`)).toEqual(['create'])
    for (const src of [
      `comments.push({ taskId, actor, at, kind: 'handback' })`,
      `messages.push({ taskId, actor, at, kind: 'notice' })`,
      `events.push({ at, kind: 'message' })`,
      `events.push({ taskId, actor, at, detail: { kind: 'nested' } })`,
      `events.push({ taskId, actor, at }); comments.push({ kind: 'handback' })`,
    ]) expect(only(TASK_EVENT_OBJECT, src)).toEqual([])
  })
  test('the sweep task-event literal is scanned even though kind follows at', () => {
    const src = readFileSync(join(SERVER_DIR, 'delivery/sweep.ts'), 'utf8')
    expect([...src.matchAll(TASK_EVENT_OBJECT)].map(m => m[1])).toContain('status')
    // QA M6: a future kind at this exact write must enter the translation coverage scan.
    expect(kindsIn(src.replace("kind: 'status'", "kind: 'sweep_new_kind'"))).toContain('sweep_new_kind')
  })
  test('finds every writer file: a server file writing task events is in WRITERS', () => {
    const writers = serverTsFiles().filter(p => {
      const src = readFileSync(p, 'utf8')
      return /\btaskId\b/.test(src) && kindsIn(src).length > 0
    }).map(p => p.slice(SERVER_DIR.length + 1))
    for (const w of writers) expect(WRITERS).toContain(w)
  })
  test('criterion, held-delivery and overdue kinds never fall to the raw kind', () => {
    for (const kind of ['criterion.added', 'criterion.edited', 'criterion.met', 'criterion.failed', 'criterion.waived', 'criterion.reopened', 'auto_deliver_held', 'overdue']) {
      expect(activitySentence({ kind }, 'en')).not.toBe(kind)
      expect(activitySentence({ kind }, 'pt')).not.toBe('atualizou a tarefa')
    }
    expect(activitySentence({ kind: 'criterion.met' }, 'pt')).toBe('marcou um critério como cumprido')
    expect(activitySentence({ kind: 'overdue' }, 'en')).toBe('recorded the task as overdue')
  })
  test('check-in has its own sentence on the board in both languages', () => {
    expect(activitySentence({ kind: 'checkin' }, 'pt')).toBe('registrou uma rodada de acompanhamento')
    expect(activitySentence({ kind: 'checkin' }, 'en')).toBe('recorded a check-in round')
  })
  test('step event is translated', () => {
    expect(activitySentence({ kind: 'step', to: '3', detail: 'passo 3' }, 'pt')).toBe('avançou para o passo 3')
  })
  test('no event kind the server writes ever prints the raw kind in pt', () => {
    for (const kind of serverEventKinds()) {
      const text = activitySentence({ kind, to: 'x', from: 'y', detail: 'z' }, 'pt')
      expect(text).not.toBe(kind)
      expect(text.toLowerCase()).not.toBe(kind.toLowerCase())
      expect(text).not.toMatch(/^(step|type|create|status|claim|release|priority|session|move|comment)$/i)
    }
  })
  test('an unknown future kind gets a generic pt sentence', () => {
    expect(activitySentence({ kind: 'brand_new_kind' }, 'pt')).toBe('atualizou a tarefa')
  })
})

describe('the Visualização popover names statuses in pt', () => {
  const def = (id: string, label: string, order: number) =>
    ({ id, label, color: '#999', order, protected: false } as unknown as TaskStatusDef)
  const LIST = [def('todo', 'To do', 0), def('in_progress', 'In progress', 1), def('blocked', 'Blocked', 2), def('done', 'Done', 3), def('qa', 'Ready for QA', 4)]
  test('protected statuses are translated, an explicit custom name is kept', () => {
    const items = statusViewItems(LIST, 'pt', () => 0)
    expect(items.map(i => i.label)).toEqual(['A fazer', 'Em andamento', 'Bloqueado', 'Concluído', 'Ready for QA'])
  })
  test('en keeps the stored names', () => {
    expect(statusViewItems(LIST, 'en', () => 0).map(i => i.label)).toEqual(['To do', 'In progress', 'Blocked', 'Done', 'Ready for QA'])
  })
  test('the shared status map (chips, headers, WIP rows) agrees', () => {
    expect(liveStatusMap(LIST, 'pt').todo!.label).toBe('A fazer')
  })
})
