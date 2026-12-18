/**
 * CHAT.AUDIO-RASCUNHO (owner 17/12): a draft audio whose SOUND is gone must never be a silent Send.
 *
 * Measured in the owner's own browser store: a 0:24 clip was delivered, its 24 chunks were deleted,
 * and the record was not — `remove` ran two transactions and the second never committed. What was
 * left was a draft card ("1 áudio · sai tudo num envio só", 0:24) with nothing behind it; Send then
 * skipped it in silence, so a message of only that audio did nothing at all.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { fakeIdb } from './fakeIdb.testutil'
import type { VoiceDraft } from './voiceTypes'

let ctl: typeof import('./voiceController')
let st: typeof import('./voiceStore')

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1280, height: 800 })
  ctl = await import('./voiceController')
  st = await import('./voiceStore')
})
afterAll(async () => { await GlobalRegistrator.unregister() })

const draft = (id: string, extra: Partial<VoiceDraft> = {}): VoiceDraft => ({
  id, origin: 'conv:a', sessionId: 'row-a', startedAt: 1, mime: 'audio/webm', durationMs: 24_000,
  transcript: null, status: 'draft', heartbeat: 1, ...extra,
})

async function storeWith(ids: { id: string; chunks: number }[]) {
  const idb = fakeIdb()
  const store = st.createVoiceStore(idb.factory)
  for (const { id, chunks } of ids) {
    await store.put(draft(id))
    for (let i = 0; i < chunks; i++) await store.addChunk(id, i, new Blob([`${id}-${i}`]))
  }
  return { idb, store }
}

test('removing a sent draft is all-or-nothing: the page closing midway never leaves a record without its audio', async () => {
  const { idb, store } = await storeWith([{ id: 'sent', chunks: 24 }])
  // The connection takes one more transaction and then is closing (the tab going away).
  idb.closeAfter(1)
  await store.remove('sent')
  const records = idb.count('recordings')
  const chunks = idb.count('chunks')
  // Either the whole draft is gone, or the whole draft (audio included) is still there to resend.
  expect([[0, 0], [1, 24]]).toContainEqual([records, chunks])
})

test('a draft left without its sound (an older half-removal) says so and Send does not drop it in silence', async () => {
  const { idb, store } = await storeWith([{ id: 'ok', chunks: 2 }])
  // What the owner's browser held: the record of a delivered clip whose chunks were already deleted.
  idb.seed('recordings', draft('ghost', { startedAt: 2 }))
  const c = ctl.createVoiceController(store)
  await c.restore()
  const drafts = c.getSnapshot().drafts
  expect(drafts.map(d => [d.id, d.missingAudio === true])).toEqual([['ok', false], ['ghost', true]])

  const sent: number[] = []
  const missing: string[][] = []
  const ok = await c.sendMany(drafts.map(d => d.id), async recs => { sent.push(recs.length); return true }, ids => { missing.push([...ids]) })
  // Nothing went out with a block silently left behind, the person is told which one, and nothing was deleted.
  expect(ok).toBe(false)
  expect(sent).toEqual([])
  expect(missing).toEqual([['ghost']])
  expect(c.getSnapshot().drafts.map(d => d.id)).toEqual(['ok', 'ghost'])
  expect(idb.count('chunks')).toBe(2)

  // Removing the empty block (the offered action) lets the rest go.
  await c.discard('ghost')
  expect(await c.sendMany(['ok'], async recs => { sent.push(recs.length); return true })).toBe(true)
  expect(sent).toEqual([1])
  expect(c.getSnapshot().drafts).toEqual([])
})

test('the draft header does not count a block without sound as ready to send', async () => {
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { createElement } = await import('react')
  const { VoiceBlocks } = await import('../components/chat/VoiceBlocks')
  const voice = (drafts: VoiceDraft[]) => ({ drafts, blobOf: async () => new Blob([]), reorder: async () => {}, discardDraft: async () => {} }) as any
  const head = (drafts: VoiceDraft[], pt: boolean) =>
    renderToStaticMarkup(createElement(VoiceBlocks, { voice: voice(drafts), pt, isMobile: false, attachments: 0 })).replace(/<[^>]+>/g, '|')
  const mixed = [draft('ok'), draft('ghost', { missingAudio: true })]
  expect(head(mixed, true)).toContain('1 áudio · 1 sem som · remova o áudio sem som para enviar')
  expect(head(mixed, true)).not.toContain('sai tudo num envio só')
  expect(head(mixed, false)).toContain('1 audio · 1 without sound · remove the audio without sound to send')
  expect(head([draft('ghost', { missingAudio: true })], true)).toContain('1 sem som · remova')
  expect(head([draft('ghost', { missingAudio: true })], true)).not.toContain('1 áudio ·')
  expect(head([draft('a'), draft('b')], true)).toContain('2 áudios · sai tudo num envio só')
})

test('the draft block shows why it cannot go and offers to remove it, instead of a player with no sound', async () => {
  const { createRoot } = await import('react-dom/client')
  const { act, createElement } = await import('react')
  const { VoiceBlocks } = await import('../components/chat/VoiceBlocks')
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  const discarded: string[] = []
  const voice = {
    drafts: [draft('ghost', { missingAudio: true })],
    blobOf: async () => new Blob([]),
    reorder: async () => {},
    discardDraft: async (id: string) => { discarded.push(id) },
  } as any
  const node = document.createElement('div')
  document.body.append(node)
  const root = createRoot(node)
  try {
    await act(async () => root.render(createElement(VoiceBlocks, { voice, pt: true, isMobile: false, attachments: 0 })))
    expect(node.textContent).toContain('perdeu o som')
    const remove = node.querySelector('[data-voice-missing-remove]') as HTMLButtonElement
    expect(remove).not.toBeNull()
    await act(async () => remove.click())
    expect(discarded).toEqual(['ghost'])
  } finally {
    await act(async () => root.unmount())
    node.remove()
  }
})
