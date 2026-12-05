import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { FEATURE_BY_KEY } from '@agentistics/core'
import { createUsageQueue, installActionObserver, noteCounting, sendUsage, sendUsageOnLeave, trackWeb } from './usageActions'
import { routeUsageName, USAGE_ROUTES, watchRouteView } from './usageTelemetry'

/** The app's own wiring over a fake page and a fake server: every request is recorded. */
function fakePage({ enabled, focused = true }: { enabled?: boolean; focused?: boolean } = {}) {
  noteCounting(undefined)
  const doc = new EventTarget() as EventTarget & { visibilityState: string; hasFocus: () => boolean; focused: boolean }
  doc.visibilityState = 'visible'; doc.focused = focused; doc.hasFocus = () => doc.focused
  const win = new EventTarget()
  const posts: { name: string; activeOnly?: boolean }[][] = []
  const urls: string[] = []
  const server = { enabled, status: 200 }
  const target = { fetch: (async (url: unknown, init?: RequestInit) => {
    urls.push(`${init?.method ?? 'GET'} ${String(url)}`)
    if (url === '/api/telemetry/track') { expect(init!.keepalive).toBe(true); posts.push(JSON.parse(String(init!.body)).events) }
    return Response.json(init ? {} : { telemetryEnabled: server.enabled }, { status: server.status })
  }) as typeof fetch }
  const send = ((url: string, init?: RequestInit) => target.fetch(url, init)) as typeof fetch
  const queue = createUsageQueue(events => sendUsage(events, send), 5)
  const view = (name: 'web.rota.inicio' | 'web.rota.custos' = 'web.rota.inicio') =>
    watchRouteView(name, { document: doc as never, window: win as never, queue, leave: e => sendUsageOnLeave(e, send) })
  return { doc, win, posts, urls, server, target, send, view }
}
const batch = () => Bun.sleep(25)
const views = (posts: { name: string; activeOnly?: boolean }[][]) => posts.flat().map(e => `${e.name}${e.activeOnly ? ' activity' : ''}`)

test('the view is sent on arrival, without the page ever being left', async () => {
  const page = fakePage()
  const stop = page.view()
  await batch()
  expect(page.posts).toEqual([[{ name: 'web.rota.inicio', surface: 'web', activeOnly: false } as never]])
  page.win.dispatchEvent(new Event('pagehide'))
  page.doc.visibilityState = 'hidden'; page.doc.dispatchEvent(new Event('visibilitychange'))
  stop(); await batch()
  expect(page.posts).toHaveLength(1)
})

test('screens changed quickly go in one batch, in order', async () => {
  const page = fakePage()
  page.view('web.rota.inicio')()
  page.view('web.rota.custos')
  await batch()
  expect(page.posts).toHaveLength(1)
  expect(views(page.posts)).toEqual(['web.rota.inicio', 'web.rota.custos'])
  page.view('web.rota.inicio'); await batch()
  expect(page.posts).toHaveLength(2)
})

test('a page not focused counts at the first focused interaction, and never before', async () => {
  const page = fakePage({ focused: false })
  const stop = page.view()
  page.doc.dispatchEvent(new Event('keydown'))
  page.win.dispatchEvent(new Event('pagehide'))
  await batch()
  expect(page.urls).toEqual([])
  page.doc.focused = true; page.doc.dispatchEvent(new Event('pointerdown'))
  await batch()
  expect(views(page.posts)).toEqual(['web.rota.inicio'])
  stop()
})

test('leaving carries only the activity after the view, once', async () => {
  const page = fakePage()
  const stop = page.view()
  await batch()
  page.doc.dispatchEvent(new Event('keydown'))
  page.doc.visibilityState = 'hidden'; page.doc.dispatchEvent(new Event('visibilitychange'))
  page.win.dispatchEvent(new Event('pagehide'))
  stop(); await batch()
  expect(views(page.posts)).toEqual(['web.rota.inicio', 'web.rota.inicio activity'])
})

test('with counting off the browser makes no POST at all: views, activity, leaving or actions', async () => {
  const page = fakePage({ enabled: false })
  const stop = page.view()
  await batch()
  page.doc.dispatchEvent(new Event('keydown'))
  page.win.dispatchEvent(new Event('pagehide'))
  trackWeb('web.acao.relatorio.pdf', page.send)
  stop(); await batch()
  expect(page.posts).toEqual([])
  expect(page.urls.filter(u => !u.startsWith('GET /api/preferences'))).toEqual([])
})

test('an unreadable preference sends nothing', async () => {
  const page = fakePage()
  page.server.status = 503
  page.view(); await batch()
  expect(page.posts).toEqual([])
})

test('turning counting off in this tab silences a leaving page before any new read', async () => {
  const page = fakePage()
  const undo = installActionObserver(page.target)
  page.view(); await batch()
  await page.target.fetch('/api/preferences', { method: 'PUT', body: JSON.stringify({ telemetryEnabled: false }) })
  page.doc.dispatchEvent(new Event('keydown'))
  page.win.dispatchEvent(new Event('pagehide'))
  await batch()
  expect(page.posts).toHaveLength(1)
  undo()
})

test('every AppRouter path has an explicit catalogue mapping, including nested paths and aliases', () => {
  const router = readFileSync(new URL('../AppRouter.tsx', import.meta.url), 'utf8')
  let settings = false
  for (const line of router.split('\n')) {
    const path = /<Route path="([^"]+)"/.exec(line)?.[1]
    if (!path) continue
    if (path === 'settings') settings = true
    else if (line.includes('</Route>')) settings = false
    const full = settings && path !== 'settings' ? `/settings/${path}` : path === '*' ? '/*' : `/${path}`
    expect(full in USAGE_ROUTES, full).toBe(true)
    const name = USAGE_ROUTES[full]
    if (name) expect(FEATURE_BY_KEY.has(name), full).toBe(true)
    if (path === '*' && settings) settings = false
  }
})
test('parameters, urls, query and arbitrary paths never become feature names', () => {
  expect(routeUsageName('/sessions/private-id')).toBe('web.rota.sessoes.detalhe')
  expect(routeUsageName('/tasks/board')).toBe('web.rota.tarefas')
  expect(routeUsageName('/sessions/private-id/terminal')).toBe('web.rota.sessoes.terminal')
  expect(routeUsageName('/private/secret')).toBeUndefined()
})
