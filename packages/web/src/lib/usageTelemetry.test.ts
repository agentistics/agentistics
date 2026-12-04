import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { FEATURE_BY_KEY } from '@agentistics/core'
import { routeUsageName, USAGE_ROUTES } from './usageTelemetry'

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
