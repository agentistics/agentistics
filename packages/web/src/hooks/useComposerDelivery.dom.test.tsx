/**
 * The hook is tied to `shouldAutoRetry`: only a never-attempted (`queued`) message is sent without a
 * gesture. An ambiguous (`unconfirmed`) or refused (`blocked`) one waits for the person's Resend.
 */
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, createElement } from 'react'

let createRoot: typeof import('react-dom/client').createRoot
let useComposerDelivery: typeof import('./useComposerDelivery').useComposerDelivery
let outbox: typeof import('../lib/composerOutbox')

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1280, height: 800 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  createRoot = (await import('react-dom/client')).createRoot
  useComposerDelivery = (await import('./useComposerDelivery')).useComposerDelivery
  outbox = await import('../lib/composerOutbox')
})
afterAll(async () => { await GlobalRegistrator.unregister() })
afterEach(() => { localStorage.clear() })

const keep = (messageId: string, state: 'queued' | 'unconfirmed' | 'blocked') =>
  outbox.composerOutbox.save({ request: { id: 'row', action: 'prompt', text: `text ${messageId}`, messageId }, conversation: 'conv:one', native: false, state })

async function mount(sent: string[]) {
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  const raw = async (req: { messageId?: string }) => { sent.push(req.messageId ?? ''); return { ok: true, delivery: 'confirmed' as const, messageId: req.messageId, message: '' } }
  function Probe() { useComposerDelivery('conv:one', 'row', raw as never, false); return null }
  await act(async () => root.render(createElement(Probe)))
  await act(async () => { await new Promise(r => setTimeout(r, 20)) })
  return async () => { await act(async () => root.unmount()); host.remove() }
}

test('unconfirmed and blocked messages are never sent by the hook on their own', async () => {
  keep('m-unconfirmed', 'unconfirmed'); keep('m-blocked', 'blocked')
  const sent: string[] = []
  const unmount = await mount(sent)
  try { expect(sent).toEqual([]) } finally { await unmount() }
  expect(outbox.composerOutbox.list().map(p => p.state).sort()).toEqual(['blocked', 'unconfirmed'])
})

test('a queued message is sent exactly once, and only that one', async () => {
  keep('m-unconfirmed', 'unconfirmed'); keep('m-blocked', 'blocked'); keep('m-queued', 'queued')
  const sent: string[] = []
  const unmount = await mount(sent)
  try { expect(sent).toEqual(['m-queued']) } finally { await unmount() }
})

test('resending a refused message into a reopened row names it, so the server drops its record', async () => {
  outbox.composerOutbox.save({ request: { id: 'old-row', action: 'prompt', text: 'carry me', messageId: 'm-old' }, conversation: 'conv:one', native: false, state: 'blocked' })
  const seen: { messageId?: string; supersedes?: string }[] = []
  let resend: ((p: import('../lib/composerOutbox').KeptPrompt) => Promise<void>) | null = null
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  const raw = async (req: { messageId?: string; supersedes?: string }) => { seen.push(req); return { ok: true, delivery: 'confirmed' as const, messageId: req.messageId, message: '' } }
  function Probe() { resend = useComposerDelivery('conv:one', 'row', raw as never, false).resend; return null }
  await act(async () => root.render(createElement(Probe)))
  try {
    await act(async () => { await resend!(outbox.composerOutbox.list()[0]!) })
    expect(seen).toHaveLength(1)
    expect(seen[0]!.supersedes).toBe('m-old')
    expect(outbox.composerOutbox.list().some(p => p.request.messageId === 'm-old')).toBe(false)
  } finally { await act(async () => root.unmount()); host.remove() }
})
