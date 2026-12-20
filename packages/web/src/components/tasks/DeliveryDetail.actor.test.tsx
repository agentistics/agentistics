import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act } from 'react'
import type { TaskEvent } from '../../lib/tasks'

let createRoot: typeof import('react-dom/client').createRoot
let MemoryRouter: typeof import('react-router-dom').MemoryRouter
let ActivityTabView: typeof import('./DeliveryDetail').ActivityTabView
let originalActEnvironment: boolean | undefined

beforeAll(async () => {
  originalActEnvironment = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT
  GlobalRegistrator.register({ width: 1280, height: 900 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never
  createRoot = (await import('react-dom/client')).createRoot
  MemoryRouter = (await import('react-router-dom')).MemoryRouter
  ActivityTabView = (await import('./DeliveryDetail')).ActivityTabView
})

afterAll(async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = originalActEnvironment
  await GlobalRegistrator.unregister()
})

const event = (actor: string, patch: Partial<TaskEvent> = {}): TaskEvent => ({
  id: `e-${actor.replace(/\W/g, '')}1234`, taskId: 't-3d092f5797', at: '2026-10-18T09:00:00Z',
  actor, kind: 'status', from: 'todo', to: 'in_progress', ...patch,
})

async function render(events: TaskEvent[], lang: 'pt' | 'en'): Promise<string> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => {
    root.render(<MemoryRouter><ActivityTabView events={events} loading={false} lang={lang} /></MemoryRouter>)
  })
  const html = host.innerHTML
  await act(async () => { root.unmount() })
  host.remove()
  return html
}

describe('the task drawer Activity names its actor', () => {
  test('"you" reads Você / You, never the raw word', async () => {
    expect(await render([event('you')], 'pt')).toContain('>Você</strong>')
    expect(await render([event('you')], 'en')).toContain('>You</strong>')
    expect(await render([event('you')], 'pt')).not.toContain('>you</strong>')
  })
  test('a session id reads Sessão / Session, a plain name stays', async () => {
    expect(await render([event('session:688c52cc')], 'pt')).toContain('>Sessão</strong>')
    expect(await render([event('session:688c52cc')], 'en')).toContain('>Session</strong>')
    expect(await render([event('Maria')], 'pt')).toContain('>Maria</strong>')
  })
  test('a check-in row is attributed through the same mapping', async () => {
    const html = await render([event('you', { kind: 'checkin', to: undefined, from: undefined, summary: 'tudo certo' } as Partial<TaskEvent>)], 'pt')
    expect(html).toContain('Você')
    expect(html).not.toContain('· you<')
  })
})
