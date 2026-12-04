/**
 * The reaction drawn INSIDE its notice is the same bubble as a standalone turn: same actions (reply), anchor,
 * attachments and in-message cards. One props builder feeds both.
 */
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, createElement } from 'react'
import type { Root } from 'react-dom/client'
import type { ChatBubbleProps, ChatTurn } from './ChatBubble'

let createRoot: typeof import('react-dom/client').createRoot
let mod: typeof import('./ChatBubble')
let originalActEnvironment: boolean | undefined
const roots: { root: Root; host: HTMLElement }[] = []

beforeAll(async () => {
  originalActEnvironment = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT
  GlobalRegistrator.register({ width: 1200, height: 800 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never
  createRoot = (await import('react-dom/client')).createRoot
  mod = await import('./ChatBubble')
})
afterEach(async () => {
  for (const { root, host } of roots.splice(0)) { await act(async () => root.unmount()); host.remove() }
})
afterAll(async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = originalActEnvironment
  await GlobalRegistrator.unregister()
})

async function mount(node: React.ReactNode) {
  const host = document.createElement('div'); document.body.appendChild(host)
  const root = createRoot(host)
  roots.push({ root, host })
  await act(async () => root.render(node))
  return host
}

test('the grouped reaction has the same actions, anchor, cards and markup as the standalone turn', async () => {
  const turn: ChatTurn = { role: 'assistant', text: 'reaction body' }
  const replied: ChatTurn[] = []
  const propsOf = (t: ChatTurn, i: number): ChatBubbleProps => ({
    turn: t, lang: 'en', harness: 'claude', sessionId: 's', cwd: '/w', anchorId: `anchor-${i}`,
    onReply: x => replied.push(x), onForward: () => {}, onSelectStart: () => {},
    inside: createElement('span', { 'data-card': '' }, 'pack card'),
  })
  const loose = await mount(createElement(mod.ChatBubble, propsOf(turn, 0)))
  const grouped = await mount(mod.noticeReactionNode([0], [turn], propsOf))
  expect(grouped.querySelector('#anchor-0')).not.toBeNull()
  expect(grouped.querySelector('[data-card]')).not.toBeNull()
  expect(grouped.innerHTML).toBe(loose.innerHTML)

  const menu = grouped.querySelector('button[title="Reply, forward, select, copy"]') as HTMLButtonElement
  expect(menu).not.toBeNull()
  await act(async () => { menu.click() })
  const reply = Array.from(grouped.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Reply')!
  await act(async () => { reply.click() })
  expect(replied).toEqual([turn])
})

test('a notice that owns no reply draws nothing', () => {
  expect(mod.noticeReactionNode(undefined, [], () => { throw new Error('unused') })).toBeUndefined()
})
