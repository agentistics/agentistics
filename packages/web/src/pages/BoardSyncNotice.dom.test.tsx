import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, createElement } from 'react'
import type { Root } from 'react-dom/client'

let root: Root | undefined
let createRoot: typeof import('react-dom/client').createRoot
let Notice: typeof import('./TasksPage').BoardSyncNotice

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1280, height: 900 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  createRoot = (await import('react-dom/client')).createRoot
  Notice = (await import('./TasksPage')).BoardSyncNotice
})
afterEach(async () => { await act(async () => root?.unmount()); root = undefined; document.body.innerHTML = '' })
afterAll(async () => GlobalRegistrator.unregister())

const status = (why: string | null, notSent = 0) => ({ state: 'idle', why, workspaceId: 'ws_1', notSent })
async function show(sync: ReturnType<typeof status> | null, lang: string) {
  const host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root!.render(createElement(Notice, { sync, lang })))
  const t = host.querySelector('[role="status"]')?.textContent?.trim() ?? null
  await act(async () => root?.unmount()); root = undefined; document.body.innerHTML = ''
  return t
}

test('B7: why=pull_stuck is said on the sync line (pt/en), with or without not-sent changes', async () => {
  expect(await show(status('pull_stuck'), 'pt')).toContain('A sincronização com a nuvem está parada')
  expect(await show(status('pull_stuck'), 'en')).toContain('Sync with the Cloud is stuck')
  const both = await show(status('pull_stuck', 2), 'en')
  expect(both).toContain('2 changes were not sent')
  expect(both).toContain('Sync with the Cloud is stuck')
})

test('the notice stays absent when nothing is wrong, and the not-sent sentence is unchanged', async () => {
  expect(await show(status(null), 'en')).toBeNull()
  expect(await show(null, 'pt')).toBeNull()
  expect(await show(status('unreachable'), 'en')).toBeNull()
  expect(await show(status(null, 1), 'pt')).toBe('1 mudança não foi enviada à nuvem e continua só neste computador.')
})
