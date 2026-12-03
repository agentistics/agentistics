/**
 * A voice recording is never lost (CHAT.AUDIO-GRAVACAO-PERSISTE): it survives leaving the chat, a
 * reload and the session ending; its audio is deleted only after a successful send or a discard.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { fakeIdb } from './fakeIdb.testutil'

let createRoot: typeof import('react-dom/client').createRoot
let hook: typeof import('./useVoiceRecorder')
let ctl: typeof import('./voiceController')
let st: typeof import('./voiceStore')
let rec: typeof import('./voiceRecovery')
let host: HTMLDivElement, root: Root
let oldAct: boolean | undefined

let recorders: FakeRecorder[] = []
let clock = 0
class FakeRecorder {
  state = 'inactive'
  mimeType = 'audio/webm'
  timeslice: number | undefined
  ondataavailable: ((e: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  constructor() { recorders.push(this) }
  start(timeslice?: number) { this.state = 'recording'; this.timeslice = timeslice }
  pause() { this.state = 'paused' }
  resume() { this.state = 'recording' }
  stop() { this.state = 'inactive'; queueMicrotask(() => this.onstop?.()) }
  emit(s: string) { this.ondataavailable?.({ data: new Blob([s]) }) }
}
let tracksStopped = 0
let streams: { stopped: boolean }[] = []
const realNow = performance.now.bind(performance)

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1280, height: 800 })
  oldAct = (globalThis as any).IS_REACT_ACT_ENVIRONMENT
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  createRoot = (await import('react-dom/client')).createRoot
  hook = await import('./useVoiceRecorder')
  ctl = await import('./voiceController')
  st = await import('./voiceStore')
  rec = await import('./voiceRecovery')
})
beforeEach(() => {
  recorders = []; tracksStopped = 0; streams = []; clock = 1000
  Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined })
  performance.now = () => clock
  ;(globalThis as any).fetch = async () => new Response(null, { status: 404 })
  ;(globalThis as any).MediaRecorder = FakeRecorder
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true })
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: async () => {
      const stream = { stopped: false }
      streams.push(stream)
      return { getTracks: () => [{ stop: () => { stream.stopped = true; tracksStopped++ } }] }
    } },
  })
  host = document.createElement('div'); document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => { await act(async () => { root.unmount() }); host.remove(); performance.now = realNow })
afterAll(async () => { (globalThis as any).IS_REACT_ACT_ENVIRONMENT = oldAct; await GlobalRegistrator.unregister() })

const tick = () => act(async () => { await new Promise(r => setTimeout(r, 15)) })

test('QA: navigating during the initial press must not crash cleanup or leak the microphone', async () => {
  const { controller } = setup()
  await mount(controller, 'conv:a')
  await act(async () => { api.dispatch({ type: 'press', x: 0, y: 0 }); await controller.openMic() })
  await mount(controller, null)
  expect(controller.getSnapshot().active).toBeNull()
  expect(streams[0]!.stopped).toBe(true)
})

test('QA: starting another clip while the previous stop flushes keeps its final chunk and its own microphone', async () => {
  const { controller } = setup()
  await mount(controller, 'conv:a')
  await startHandsFree()
  const first = recorders[0]!
  first.emit('head,')
  first.stop = () => { first.state = 'inactive' }
  clock += 5000
  await act(async () => { controller.stopToDraft() })
  await startHandsFree()
  expect(recorders).toHaveLength(2)
  await act(async () => { first.emit('tail'); first.onstop?.() })
  await tick()
  const draft = controller.getSnapshot().drafts[0]!
  expect(await (await controller.blobOf(draft)).text()).toBe('head,tail')
  expect(streams[0]!.stopped).toBe(true)
  expect(streams[1]!.stopped).toBe(false)
  recorders[1]!.emit('second')
  await act(async () => controller.stopToDraft())
  await tick()
  expect(await Promise.all(controller.getSnapshot().drafts.map(async d => (await controller.blobOf(d)).text()))).toEqual(['head,tail', 'second'])
})

test('a permission result from a detached press cannot replace or stop the next microphone', async () => {
  const { controller } = setup()
  let permit!: (s: unknown) => void
  const devices = navigator.mediaDevices
  const get = devices.getUserMedia
  devices.getUserMedia = () => new Promise<MediaStream>(res => { permit = s => res(s as MediaStream) })
  await mount(controller, 'conv:a')
  await act(async () => { api.dispatch({ type: 'press', x: 0, y: 0 }); void controller.openMic() })
  await mount(controller, null)
  devices.getUserMedia = get
  await mount(controller, 'conv:a')
  await startHandsFree()
  let oldStopped = false
  await act(async () => permit({ getTracks: () => [{ stop: () => { oldStopped = true } }] }))
  expect(oldStopped).toBe(true)
  expect(streams[0]!.stopped).toBe(false)
  expect(recorders).toHaveLength(1)
  await act(async () => { recorders[0]!.emit('new mic'); controller.stopToDraft() })
  await tick()
  expect(await (await controller.blobOf(api.drafts[0])).text()).toBe('new mic')
})

test('discard waits for its own final dataavailable before removing chunks', async () => {
  const { controller, idb } = setup()
  await mount(controller, 'conv:a')
  await startHandsFree()
  const first = recorders[0]!
  first.stop = () => { first.state = 'inactive' }
  await act(async () => { first.emit('head'); api.dispatch({ type: 'discard' }) })
  await startHandsFree()
  await act(async () => { first.emit('tail'); first.onstop?.() })
  await tick()
  expect(idb.count('chunks')).toBe(0)
  expect(streams[1]!.stopped).toBe(false)
  await act(async () => controller.stopToDraft())
})

test('Web Lock protects a live tab even with a heartbeat older than 15 seconds; releases only its own lock', async () => {
  const held = new Set<string>()
  Object.defineProperty(navigator, 'locks', { configurable: true, value: {
    query: async () => ({ held: [...held].map(name => ({ name })) }),
    request: async (name: string, fn: () => Promise<void>) => { held.add(name); try { await fn() } finally { held.delete(name) } },
  } })
  const { controller, idb } = setup()
  await mount(controller, 'conv:a')
  await startHandsFree()
  await act(async () => recorders[0]!.emit('live'))
  await tick()
  const other = ctl.createVoiceController(st.createVoiceStore(idb.factory), { wallClock: () => Date.now() + 60_000 })
  expect(await other.restore()).toEqual([])
  expect(other.getSnapshot().drafts).toEqual([])
  expect(held.size).toBe(1)
  await act(async () => controller.stopToDraft())
  await tick()
  expect(held.size).toBe(0)
  expect((await other.restore()).map(d => d.status)).toEqual(['draft'])
})

test('without Web Locks the heartbeat protects for 14999 ms and recovers at 15000 ms', async () => {
  const { controller, idb } = setup()
  await mount(controller, 'conv:a')
  await startHandsFree()
  await act(async () => recorders[0]!.emit('recover'))
  await tick()
  const heartbeat = (await st.createVoiceStore(idb.factory).list())[0]!.heartbeat
  let now = heartbeat + 14999
  const other = ctl.createVoiceController(st.createVoiceStore(idb.factory), { wallClock: () => now })
  expect(await other.restore()).toEqual([])
  now++
  expect((await other.restore()).map(d => d.status)).toEqual(['draft'])
  expect(await (await other.blobOf(other.getSnapshot().drafts[0]!)).text()).toBe('recover')
  await act(async () => controller.stopToDraft())
})

test('Escape asks before discarding a recording, and never sends it', async () => {
  const { VoiceRecordToolbar } = await import('../components/chat/VoiceControls')
  const { controller, idb } = setup()
  function Toolbar() {
    api = hook.useVoiceRecorder({ lang: 'pt', controller, origin: 'conv:a', onSend: () => { sent.push(1); return true }, onNotice: () => {} })
    return api.active ? <VoiceRecordToolbar voice={api} pt sending={false} /> : null
  }
  await act(async () => root.render(<Toolbar />))
  await startHandsFree()
  await act(async () => recorders[0]!.emit('keep me'))
  clock += 5000
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
  await tick()
  expect(api.active).toBe(true)
  expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  expect(idb.count('chunks')).toBe(1)
  expect(sent).toEqual([])
  await act(async () => api.dispatch({ type: 'discard' }))
  await tick()
})

test('trash asks before discarding more than 3 seconds; cancel and Escape preserve audio', async () => {
  const { VoiceRecordToolbar } = await import('../components/chat/VoiceControls')
  const { controller, idb } = setup()
  function Toolbar() {
    api = hook.useVoiceRecorder({ lang: 'pt', controller, origin: 'conv:a', onSend: () => true, onNotice: () => {} })
    return <VoiceRecordToolbar voice={api} pt sending={false} />
  }
  await act(async () => root.render(<Toolbar />))
  await startHandsFree()
  await act(async () => recorders[0]!.emit('keep until confirmed'))
  clock += 5000
  await act(async () => api.dispatch({ type: 'pause', at: clock }))
  const trash = () => host.querySelector<HTMLButtonElement>('[aria-label="Apagar gravação"]')!
  await act(async () => trash().click())
  expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  expect(recorders[0]!.state).toBe('paused')
  const button = (text: string) => Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find(b => b.textContent === text)!
  await act(async () => button('Cancelar').click())
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(idb.count('chunks')).toBe(1)
  await act(async () => trash().click())
  await act(async () => button('Apagar').click())
  await tick()
  expect(idb.count('chunks')).toBe(0)
  expect(api.active).toBe(false)
})

let api: any
let sent: any[] = []
let notices: string[] = []
let answer = true

function Composer({ controller, origin }: { controller: any; origin: string }) {
  api = hook.useVoiceRecorder({
    lang: 'pt', controller, origin, sessionId: `row-${origin}`,
    onSend: async r => { sent.push(r); return answer },
    onNotice: s => { notices.push(s) },
  })
  return <div data-phase>{api.state.phase}</div>
}

const mount = async (controller: any, origin: string | null) => {
  await act(async () => root.render(origin === null ? <div /> : <Composer key={origin} controller={controller} origin={origin} />))
  await tick()
}

async function startHandsFree() {
  await act(async () => { api.dispatch({ type: 'key', at: clock }) })
  await tick()
}

function setup(idb = fakeIdb()) {
  sent = []; notices = []; answer = true
  const store = st.createVoiceStore(idb.factory)
  return { idb, store, controller: ctl.createVoiceController(store) }
}

test('leaving the session keeps recording; coming back shows it and sends every second of it', async () => {
  const { controller, idb } = setup()
  await mount(controller, 'conv:a')
  await startHandsFree()
  expect(recorders[0]!.timeslice).toBe(1000)
  await act(async () => { recorders[0]!.emit('one,') })
  await mount(controller, 'conv:b')
  expect(api.active).toBe(false)
  expect(recorders[0]!.state).toBe('recording')
  expect(tracksStopped).toBe(0)
  await act(async () => { recorders[0]!.emit('two,') })
  await mount(controller, null)
  await mount(controller, 'conv:a')
  expect(api.locked).toBe(true)
  await tick()
  expect(idb.count('chunks')).toBe(2)
  clock += 20_000
  await act(async () => { api.dispatch({ type: 'send', at: clock }) })
  await tick()
  expect(sent).toHaveLength(1)
  expect(await sent[0].blob.text()).toBe('one,two,')
  expect(sent[0].durationMs).toBe(20_000)
  // Sent: nothing is left on disk.
  expect(idb.count('chunks')).toBe(0)
  expect(idb.count('recordings')).toBe(0)
})

test('another chat cannot start a second recording over the one running', async () => {
  const { controller } = setup()
  await mount(controller, 'conv:a')
  await startHandsFree()
  await mount(controller, 'conv:b')
  await startHandsFree()
  expect(recorders).toHaveLength(1)
  expect(notices.join(' ')).toContain('outra conversa')
})

test('a reload restores the unfinished recording as a draft of its session, said once', async () => {
  const { controller, idb } = setup()
  await mount(controller, 'conv:a')
  await startHandsFree()
  clock += 182_000
  await act(async () => { recorders[0]!.emit('abc') })
  await tick()
  await mount(controller, null)
  // The page died: a new store and a new controller over the same disk.
  const again = ctl.createVoiceController(st.createVoiceStore(idb.factory), { wallClock: () => Date.now() + 60_000 })
  const recovered = await again.restore()
  expect(recovered.map(d => d.durationMs)).toEqual([182_000])
  expect(await again.restore()).toEqual([])
  await mount(again, 'conv:a')
  expect(api.drafts).toHaveLength(1)
  expect(await (await again.blobOf(api.drafts[0])).text()).toBe('abc')
  await mount(again, 'conv:b')
  expect(api.drafts).toHaveLength(0)
})

test('a recording still alive in another tab is not taken for a crashed one', async () => {
  const { controller, idb } = setup()
  await mount(controller, 'conv:a')
  await startHandsFree()
  await act(async () => { recorders[0]!.emit('abc') })
  await tick()
  const other = ctl.createVoiceController(st.createVoiceStore(idb.factory))
  expect(await other.restore()).toEqual([])
  expect(other.getSnapshot().drafts).toEqual([])
})

test('a failed send keeps the draft; sending it again deletes it; discard deletes it', async () => {
  const { controller, idb } = setup()
  await mount(controller, 'conv:a')
  for (const round of ['send', 'discard']) {
    answer = false
    await startHandsFree()
    clock += 5000
    await act(async () => { recorders.at(-1)!.emit('x') })
    await act(async () => { api.dispatch({ type: 'send', at: clock }) })
    await tick()
    expect(api.drafts).toHaveLength(1)
    expect(idb.count('chunks')).toBe(1)
    answer = true
    if (round === 'send') await act(async () => { await api.sendDraft(api.drafts[0]) })
    else await act(async () => { await api.discardDraft(api.drafts[0].id) })
    await tick()
    expect(api.drafts).toHaveLength(0)
    expect(idb.count('chunks')).toBe(0)
    expect(idb.count('recordings')).toBe(0)
  }
})

test('deleting while recording removes its audio', async () => {
  const { controller, idb } = setup()
  await mount(controller, 'conv:a')
  await startHandsFree()
  await act(async () => { recorders[0]!.emit('x') })
  await act(async () => { api.dispatch({ type: 'discard' }) })
  await tick()
  expect(idb.count('chunks')).toBe(0)
  expect(idb.count('recordings')).toBe(0)
  expect(tracksStopped).toBe(1)
})

test('leaving mid-hold locks instead of sending or discarding', async () => {
  const { controller } = setup()
  await mount(controller, 'conv:a')
  await act(async () => { api.dispatch({ type: 'press', x: 0, y: 0 }) })
  await act(async () => { api.dispatch({ type: 'arm', at: clock }) })
  await tick()
  await mount(controller, null)
  expect(controller.getSnapshot().active?.state.phase).toBe('locked')
  expect(recorders[0]!.state).toBe('recording')
})

test('a full disk keeps the audio in memory and says so', async () => {
  const { controller } = setup(fakeIdb({ quota: () => true }))
  await mount(controller, 'conv:a')
  await startHandsFree()
  clock += 4000
  await act(async () => { recorders[0]!.emit('kept') })
  await tick()
  expect(notices.join(' ')).toContain('só na memória')
  await act(async () => { api.dispatch({ type: 'send', at: clock }) })
  await tick()
  expect(await sent[0].blob.text()).toBe('kept')
})

test('the 15 minute cap stops into a draft and never sends by itself', async () => {
  const { controller } = setup()
  await mount(controller, 'conv:a')
  await startHandsFree()
  await act(async () => { recorders[0]!.emit('long') })
  clock += 15 * 60_000
  await act(async () => { recorders[0]!.emit('!') })
  await tick()
  expect(sent).toHaveLength(0)
  expect(api.active).toBe(false)
  expect(api.drafts).toHaveLength(1)
})

test('session gone: the draft is offered to the successor the registry named, or to download', () => {
  const draft = (id: string, conv: string, successorId?: string) => ({
    id, origin: `conv:${conv}`, sessionId: `row-${conv}`, startedAt: 0, mime: 'audio/webm',
    durationMs: 3000, transcript: null, status: 'draft' as const, heartbeat: 0, ...(successorId ? { successorId } : {}),
  })
  const rows = [
    { id: 'row-live', conversationId: 'live', state: 'working' },
    { id: 'row-old', conversationId: 'old', state: 'exited', handoffTo: 'row-new' },
    { id: 'row-new', conversationId: 'new', state: 'working' },
  ]
  const plan = rec.planRecovery([draft('1', 'live'), draft('2', 'old'), draft('3', 'vanished'), draft('4', 'purged', 'row-new')], rows)
  expect(plan.offers.map(o => [o.draft.id, o.successor?.id ?? null, o.gone])).toEqual([
    ['2', 'row-new', false], ['3', null, true], ['4', 'row-new', true],
  ])
  // The successor is remembered while the old row still says it, for the day the row is gone.
  expect(plan.remember).toEqual([{ id: '2', successorId: 'row-new' }])
})

test('moving a draft to the successor shows it there and not in the old chat', async () => {
  const { controller } = setup()
  await mount(controller, 'conv:a')
  await startHandsFree()
  clock += 3000
  await act(async () => { recorders[0]!.emit('x') })
  answer = false
  await act(async () => { api.dispatch({ type: 'send', at: clock }) })
  await tick()
  await act(async () => { await controller.moveDraft(api.drafts[0].id, { origin: 'conv:new', sessionId: 'row-new' }) })
  expect(api.drafts).toHaveLength(0)
  await mount(controller, 'conv:new')
  expect(api.drafts).toHaveLength(1)
})

test('the clip offers send and delete; the gone session is offered to successor and download, never dropped', async () => {
  const { MemoryRouter } = await import('react-router-dom')
  const { VoiceDrafts } = await import('../components/chat/VoiceDrafts')
  const { VoiceRecoveryHost } = await import('../components/VoiceRecoveryHost')
  const { controller, idb } = setup()
  await mount(controller, 'conv:a')
  await startHandsFree()
  clock += 3000
  await act(async () => { recorders[0]!.emit('x') })
  answer = false
  await act(async () => { api.dispatch({ type: 'send', at: clock }) })
  await tick()
  function Clip() {
    const voice = hook.useVoiceRecorder({ lang: 'pt', controller, origin: 'conv:a', sessionId: 'row-conv:a', onSend: () => true, onNotice: () => {} })
    return <VoiceDrafts voice={voice} pt isMobile={false} canSend />
  }
  await act(async () => root.render(<Clip />))
  await tick()
  expect(host.textContent).toContain('Áudio não enviado (0:03)')
  for (const label of ['Enviar áudio guardado', 'Apagar áudio', 'Baixar áudio', 'Tocar']) expect(host.querySelector(`[aria-label="${label}"]`)).not.toBeNull()
  const rows = async () => [{ id: 'row-new', conversationId: 'new', state: 'working' }, { id: 'row-conv:a', conversationId: 'a', state: 'exited', handoffTo: 'row-new' }]
  await act(async () => root.render(<MemoryRouter><VoiceRecoveryHost lang="pt" controller={controller} rows={rows} /></MemoryRouter>))
  await tick()
  await tick()
  const buttons = () => Array.from(document.querySelectorAll('[role="dialog"] button')).map(b => b.textContent)
  expect(buttons()).toEqual(['Baixar o áudio', 'Apagar o áudio', 'Depois', 'Levar para a sucessora'])
  await act(async () => { (Array.from(document.querySelectorAll('[role="dialog"] button')).find(b => b.textContent === 'Depois') as HTMLButtonElement).click() })
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(idb.count('chunks')).toBe(1)
})

test('a running recording whose session no longer exists is stopped into a draft and offered', async () => {
  const { MemoryRouter } = await import('react-router-dom')
  const { VoiceRecoveryHost } = await import('../components/VoiceRecoveryHost')
  const { controller, idb } = setup()
  await mount(controller, 'conv:a')
  await startHandsFree()
  await act(async () => { recorders[0]!.emit('x') })
  clock += 60_000
  await mount(controller, null)
  await act(async () => root.render(<MemoryRouter><VoiceRecoveryHost lang="en" controller={controller} rows={async () => []} /></MemoryRouter>))
  await tick()
  await tick()
  expect(recorders[0]!.state).toBe('inactive')
  expect(tracksStopped).toBe(1)
  expect(controller.getSnapshot().drafts.map(d => d.durationMs)).toEqual([60_000])
  expect(idb.count('chunks')).toBe(1)
})

test('with no composer drawn (ended session), the running recording can still be stopped and is kept', async () => {
  const { VoiceInReach } = await import('../components/chat/VoiceDrafts')
  const { controller } = setup()
  await mount(controller, 'conv:a')
  await startHandsFree()
  clock += 5000
  await act(async () => { recorders[0]!.emit('x') })
  function Ended() {
    const voice = hook.useVoiceRecorder({ lang: 'pt', controller, origin: 'conv:a', sessionId: 'row-conv:a', onSend: () => false, onNotice: () => {} })
    return <VoiceInReach voice={voice} pt isMobile={false} sending={false} />
  }
  await act(async () => root.render(<Ended />))
  await tick()
  expect(host.querySelector('[data-voice-timer]')).not.toBeNull()
  await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Enviar mensagem de voz"]')!.click() })
  await tick()
  expect(host.textContent).toContain('Áudio não enviado (0:05)')
})

test('a draft another tab already deleted is not sent as an empty message', async () => {
  const { controller, idb } = setup()
  await mount(controller, 'conv:a')
  await startHandsFree()
  clock += 3000
  await act(async () => { recorders[0]!.emit('x') })
  answer = false
  await act(async () => { api.dispatch({ type: 'send', at: clock }) })
  await tick()
  const draft = api.drafts[0]
  await st.createVoiceStore(idb.factory).remove(draft.id)
  sent = []
  await act(async () => { await api.sendDraft(draft) })
  await tick()
  expect(sent).toHaveLength(0)
  expect(api.drafts).toHaveLength(0)
})
