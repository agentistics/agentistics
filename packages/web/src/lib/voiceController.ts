/**
 * voiceController.ts — the ONE voice recorder of the page, outside every view.
 *
 * It owns the microphone, the `MediaRecorder`, the live wave and the speech recogniser, and drives
 * the pure `voiceRecorder.ts` state machine. A composer only ATTACHES to it: leaving the session or
 * the screen changes nothing about a running recording, and coming back shows it again.
 *
 * Nothing is lost (CHAT.AUDIO-GRAVACAO-PERSISTE): every second goes to `voiceStore.ts`; a recording
 * that was not sent stays there as a DRAFT of its session, and its audio is deleted only after a
 * successful send or an explicit discard. And nothing is sent by itself: only a send asked for in
 * the origin session's composer sends.
 */

import { appendDictation, dictationLocale, dictationSupport, splitDictation } from './dictation'
import { pushLocalNotification } from './notifications'
import { sessionScratch } from './sessionScratch'
import { sortDrafts } from './voiceBlocks'
import { HOLD_MS, IDLE, elapsedMs, formatClock, micErrorMessage, recording, reduce, type RecEvent, type RecState } from './voiceRecorder'
import { createVoiceStore, type VoiceDraft, type VoiceStore } from './voiceStore'
import { playVoiceCue, type VoiceCue } from './voiceSounds'

type Recognition = {
  lang: string; continuous: boolean; interimResults: boolean
  start: () => void; stop: () => void; abort?: () => void
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }> }) => void) | null
  onend: (() => void) | null
  onerror: ((e: { error?: string }) => void) | null
}

import { draftOf, type VoiceRecording, type VoiceMode, type VoiceTarget, type VoiceHandlers, type VoiceSnapshot } from './voiceTypes'
import { randomId } from './uid'
export { draftOf, type VoiceRecording, type VoiceMode, type VoiceTarget, type VoiceHandlers, type VoiceSnapshot } from './voiceTypes'

/** A recording stops (into a draft, never sent) at this length. */
export const MAX_RECORDING_MS = 15 * 60_000
const CHUNK_MS = 1000
const SAMPLE_MS = 50
const BEAT_MS = 2000
/** Without Web Locks: a `recording` entry silent for this long belongs to a page that is gone. */
const STALE_MS = 15_000
const TRANSCRIPT_GRACE_MS = 1500

const owns = draftOf

/** Put words into a conversation's text draft when its composer is not on screen. */
function appendToScratch(origin: string, text: string): void {
  sessionScratch.writeDraft(origin, appendDictation(sessionScratch.readDraft(origin), text))
}

export function createVoiceController(store: VoiceStore = createVoiceStore(), opts: { wallClock?: () => number; appendText?: (origin: string, text: string) => void; cue?: (cue: VoiceCue) => void } = {}) {
  const wallClock = opts.wallClock ?? (() => Date.now())
  const cue = opts.cue ?? playVoiceCue
  const appendText = opts.appendText ?? appendToScratch
  const listeners = new Set<() => void>()
  const composers = new Map<string, { target: VoiceTarget; handlers: () => VoiceHandlers }[]>()
  const levels: { current: number[] } = { current: [] }
  let state: RecState = IDLE
  /** What is being armed or recorded; `null` while idle. */
  let target: (VoiceTarget & { id: string; lang: 'pt' | 'en' }) | null = null
  let mode: VoiceMode = 'audio'
  let all: VoiceDraft[] = []
  const busy = new Set<string>()
  /** Drafts checked once for their sound: a kept draft's audio only ever leaves with its record. */
  const withAudio = new Set<string>()
  const noAudio = new Set<string>()
  const said = new Set<string>()
  let hint: string | null = null
  let hintTimer: ReturnType<typeof setTimeout> | null = null
  let snapshot: VoiceSnapshot = { active: null, hint: null, drafts: [] }

  const resources = () => ({
    owner: null as typeof target,
    stream: null as MediaStream | null,
    recorder: null as MediaRecorder | null,
    chunks: [] as Blob[],
    seq: 0,
    writes: [] as Promise<unknown>[],
    meta: null as VoiceDraft | null,
    warned: false,
    ctx: null as AudioContext | null,
    analyser: null as AnalyserNode | null,
    buf: null as Uint8Array | null,
    sampler: null as ReturnType<typeof setInterval> | null,
    beat: null as ReturnType<typeof setInterval> | null,
    unlock: null as (() => void) | null,
    recog: null as Recognition | null,
    heard: [] as string[],
    interim: '',
    recogDone: null as Promise<void> | null,
    armTimer: null as ReturnType<typeof setTimeout> | null,
    opening: null as Promise<boolean> | null,
  })
  type Resources = ReturnType<typeof resources>
  let io = resources()

  function publish(): void {
    const live = target
    snapshot = {
      active: live && state.phase !== 'idle'
        ? {
          id: live.id, origin: live.origin, sessionId: live.sessionId, label: live.label, state, mode,
          heard: [...io.heard, io.interim].map(s => s.trim()).filter(Boolean).join(' '),
          shown: composerOf(live) !== null,
        }
        : null,
      hint,
      drafts: sortDrafts(all.filter(d => d.status === 'draft' && !busy.has(d.id)))
        .map(d => noAudio.has(d.id) ? { ...d, missingAudio: true as const } : d),
    }
    for (const l of listeners) l()
  }

  async function reload(): Promise<void> {
    all = await store.list()
    // A draft with a record and no sound cannot be sent: say it on the block, never at Send in silence.
    for (const d of all) {
      if (d.status !== 'draft' || busy.has(d.id) || withAudio.has(d.id) || noAudio.has(d.id)) continue
      ;((await store.blob(d.id, d.mime)).size > 0 ? withAudio : noAudio).add(d.id)
    }
    publish()
  }

  const composerOf = (t: VoiceTarget) => {
    for (const list of composers.values()) {
      const found = list.find(c => owns(c.target, t))
      if (found) return found
    }
    return null
  }

  /** Said in the recording's own composer; with none on screen, as the app's toast. */
  function notify(t: (VoiceTarget & { lang: 'pt' | 'en' }) | null, sentence: string): void {
    const c = t ? composerOf(t) : null
    if (c) c.handlers().onNotice(sentence)
    else pushLocalNotification({ type: 'info', title: t?.lang === 'en' ? 'Voice message' : 'Mensagem de voz', message: sentence, meta: { localAction: true, ...(t ? { id: t.sessionId } : {}) } })
  }

  const pt = () => target?.lang !== 'en'

  function release(io: Resources): void {
    if (io.armTimer) { clearTimeout(io.armTimer); io.armTimer = null }
    if (io.sampler) { clearInterval(io.sampler); io.sampler = null }
    if (io.beat) { clearInterval(io.beat); io.beat = null }
    if (io.recog) { io.recog.onresult = null; io.recog.onend = null; io.recog.onerror = null; try { (io.recog.abort ?? io.recog.stop).call(io.recog) } catch { /* ended */ } io.recog = null }
    io.stream?.getTracks().forEach(t => t.stop())
    io.stream = null
    void io.ctx?.close().catch(() => {})
    io.ctx = null; io.analyser = null; io.buf = null
    io.opening = null
    io.unlock?.(); io.unlock = null
  }

  /** Ask for the microphone. Resolves `false` (and says why) when it cannot be had. */
  function openMic(io: Resources = currentResources(), who = target): Promise<boolean> {
    io.owner = who
    if (io.stream) return Promise.resolve(true)
    if (io.opening) return io.opening
    io.opening = (async () => {
      if (typeof window === 'undefined' || !window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        notify(who, micErrorMessage('insecure', pt())); return false
      }
      if (typeof MediaRecorder === 'undefined') { notify(who, micErrorMessage('no-recorder', pt())); return false }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
        // A tap (or a cancel) finished while the browser was still asking: let the device go at once.
        if (state.phase === 'idle' || target !== who || io !== currentResources()) { stream.getTracks().forEach(t => t.stop()); return false }
        io.stream = stream
        try {
          const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
          if (Ctx) {
            const ctx = new Ctx()
            const analyser = ctx.createAnalyser()
            analyser.fftSize = 1024
            ctx.createMediaStreamSource(stream).connect(analyser)
            io.ctx = ctx; io.analyser = analyser; io.buf = new Uint8Array(analyser.fftSize)
          }
        } catch { /* no wave; the recording still works */ }
        return true
      } catch (err) {
        notify(who, micErrorMessage((err as { name?: string })?.name ?? '', pt()))
        return false
      } finally {
        io.opening = null
      }
    })()
    return io.opening
  }

  const currentResources = () => io

  function level(io: Resources): number {
    if (!io.analyser || !io.buf) return 0.08
    io.analyser.getByteTimeDomainData(io.buf as Uint8Array<ArrayBuffer>)
    let sum = 0
    for (const v of io.buf) { const d = (v - 128) / 128; sum += d * d }
    return Math.min(1, Math.sqrt(sum / io.buf.length) * 5)
  }

  function startTranscript(lang: 'pt' | 'en', io: Resources): void {
    io.recogDone = null
    if (typeof window === 'undefined' || dictationSupport(window as never, lang).state !== 'ready') return
    const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition }
    const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition
    if (!Ctor) return
    try {
      const rec = new Ctor()
      rec.lang = dictationLocale(lang)
      rec.continuous = true
      rec.interimResults = true
      let resolveDone: () => void = () => {}
      io.recogDone = new Promise<void>(res => { resolveDone = res })
      rec.onresult = e => {
        // A paused recogniser can still deliver queued results, even after a new one starts.
        if (io.recog !== rec) return
        const { final, interim } = splitDictation(e as never)
        if (final !== '') io.heard.push(final)
        io.interim = interim
        publish()
      }
      rec.onend = () => { resolveDone() }
      rec.onerror = () => { resolveDone() }
      io.recog = rec
      rec.start()
    } catch { io.recog = null; io.recogDone = null }
  }

  /** Held for as long as the recording runs: another tab then knows it is not a crashed one. */
  function holdLock(id: string, io: Resources): void {
    const locks = typeof navigator === 'undefined' ? undefined : navigator.locks
    if (!locks?.request) return
    const held = new Promise<void>(res => { io.unlock = res })
    void locks.request(`ag-voice:${id}`, () => held).catch(() => {})
  }

  async function liveElsewhere(d: VoiceDraft): Promise<boolean> {
    const locks = typeof navigator === 'undefined' ? undefined : navigator.locks
    if (locks?.query) {
      const q = await locks.query()
      return (q.held ?? []).some(l => l.name === `ag-voice:${d.id}`)
    }
    return wallClock() - d.heartbeat < STALE_MS
  }

  function keepMeta(io: Resources): void {
    const meta = io.meta
    if (!meta) return
    meta.durationMs = elapsedMs(state, performance.now())
    meta.heartbeat = wallClock()
    io.writes.push(store.put({ ...meta }).then(where => wrote(where, io)))
  }

  function wrote(where: 'stored' | 'memory', io: Resources): void {
    if (where !== 'memory' || io.warned) return
    io.warned = true
    notify(io.owner, io.owner?.lang !== 'en'
      ? 'O armazenamento do navegador não aceitou o áudio: ele está só na memória. Envie antes de recarregar a página.'
      : 'Browser storage did not take the audio: it is only in memory. Send it before reloading the page.')
  }

  function capIfFull(): boolean {
    if (!recording(state) || elapsedMs(state, performance.now()) < MAX_RECORDING_MS) return false
    const who = target
    const ms = elapsedMs(state, performance.now())
    state = IDLE
    void finish('keep', ms)
    notify(who, who?.lang === 'en'
      ? 'The recording reached 15 minutes and was stopped. It was kept, not sent.'
      : 'A gravação chegou a 15 minutos e parou. Ela foi guardada, não enviada.')
    return true
  }

  async function startRecording(): Promise<void> {
    // Every async operation owns its resources. A final dataavailable/onstop (or a permission
    // response) can arrive after the next recording has already started.
    const io = currentResources()
    const mine = target
    const ok = await openMic(io, mine)
    // The press may have ended (or been cancelled) while the permission prompt was up.
    if (!ok) { if (target === mine) { state = IDLE; target = null; release(io); publish() } return }
    if (target !== mine || !mine || !recording(state) || !io.stream) { release(io); return }
    try {
      const rec = new MediaRecorder(io.stream)
      io.chunks = []
      io.seq = 0
      io.writes = []
      io.warned = false
      const meta: VoiceDraft = {
        id: mine.id, origin: mine.origin, sessionId: mine.sessionId, startedAt: wallClock(),
        mime: rec.mimeType || 'audio/webm', durationMs: 0, transcript: null, status: 'recording', heartbeat: wallClock(),
      }
      rec.ondataavailable = ev => {
        if (ev.data.size === 0) return
        io.chunks.push(ev.data)
        io.writes.push(store.addChunk(meta.id, io.seq++, ev.data).then(where => wrote(where, io)))
        if (io.recorder !== rec) return
        keepMeta(io)
        capIfFull()
      }
      holdLock(meta.id, io)
      io.meta = meta
      rec.start(CHUNK_MS)
      io.recorder = rec
      cue('start')
      keepMeta(io)
    } catch {
      notify(mine, micErrorMessage('no-recorder', pt()))
      state = IDLE; target = null; release(io); publish(); return
    }
    levels.current = []
    io.sampler = setInterval(() => {
      if (state.pausedAt !== null) return
      levels.current.push(level(io))
      if (levels.current.length > 600) levels.current.splice(0, levels.current.length - 600)
    }, SAMPLE_MS)
    io.beat = setInterval(() => { if (!capIfFull()) keepMeta(io) }, BEAT_MS)
    startTranscript(mine.lang, io)
  }

  /**
   * `send` delivers it, `add` puts it in the draft ("+"), `stop` is the indicator's stop (the same,
   * from outside the chat), `keep` just keeps the audio, `drop` throws it away.
   */
  type Finish = 'send' | 'add' | 'stop' | 'keep' | 'drop'
  async function finish(how: Finish, durationMs: number): Promise<void> {
    const run = io
    // Publish idle only after detaching the old resources. Its callbacks retain `run` until the
    // native recorder has delivered the last chunk and every IndexedDB write has settled.
    io = resources()
    await finishRecording(run, how, durationMs)
  }

  async function finishRecording(io: Resources, how: Finish, durationMs: number): Promise<void> {
    const recorder = io.recorder
    const meta = io.meta
    const chunks = io.chunks
    const writes = io.writes
    const who = target
    const chosen = mode
    // The handlers are the ones on screen when the button was pressed.
    const handlers = who ? composerOf(who)?.handlers() : undefined
    const sender = how === 'send' ? handlers?.onSend : how === 'add' && chosen === 'text' ? handlers?.onAdd : undefined
    io.recorder = null
    io.meta = null
    target = null
    if (io.sampler) { clearInterval(io.sampler); io.sampler = null }
    if (io.beat) { clearInterval(io.beat); io.beat = null }
    if (meta) busy.add(meta.id)
    publish()
    const stopped = new Promise<void>(res => {
      if (!recorder || recorder.state === 'inactive') { res(); return }
      recorder.onstop = () => res()
      try { recorder.stop() } catch { res() }
    })
    if (how === 'drop' || !recorder || !meta) {
      release(io)
      if (meta) {
        await stopped
        await Promise.all(writes)
        await store.remove(meta.id)
        busy.delete(meta.id)
        await reload()
      }
      return
    }
    // The recogniser keeps its last phrase until it is stopped: stop it and give it a moment.
    const done = io.recogDone
    const heard = io.heard
    if (io.recog) { try { io.recog.stop() } catch { /* ended */ } }
    await Promise.all([
      stopped,
      done ? Promise.race([done, new Promise<void>(res => setTimeout(res, TRANSCRIPT_GRACE_MS))]) : Promise.resolve(),
    ])
    const blob = new Blob(chunks, { type: meta.mime })
    const transcript = heard.length > 0 ? heard.join(' ') : null
    release(io)
    await Promise.all(writes)
    if (blob.size === 0) {
      await store.remove(meta.id)
      busy.delete(meta.id)
      await reload()
      notify(who, who?.lang === 'en' ? 'Nothing was recorded.' : 'Nada foi gravado.')
      return
    }
    const draft: VoiceDraft = { ...meta, status: 'draft', durationMs, transcript }
    await store.put(draft)
    said.add(draft.id)
    // Only the recording's own Send, and only when what goes is the audio (not dictation).
    if (sender && how === 'send' && chosen === 'audio') cue('send')
    if (sender) await deliver(draft.id, () => sender({ blob, mime: draft.mime, durationMs, transcript, mode: chosen, ...(how === 'send' ? { fromRecording: true } : {}) }))
    else if (how === 'stop' && chosen === 'text' && transcript !== null) {
      // The strip's stop on a "becomes text" recording: the words go to that chat's text field.
      await deliver(draft.id, () => { appendText(draft.origin, transcript); return true })
    } else { busy.delete(draft.id); await reload() }
  }

  async function deliver(id: string, send: () => void | boolean | Promise<boolean | void>): Promise<void> {
    busy.add(id)
    publish()
    let ok: boolean | void = false
    try { ok = await send() } finally {
      if (ok === true) await store.remove(id)
      busy.delete(id)
      await reload()
    }
  }

  function dispatch(e: RecEvent, from?: VoiceTarget & { lang: 'pt' | 'en' }): void {
    const before = state
    if (from) {
      if (before.phase !== 'idle' && target && !owns(target, from)) {
        if (e.type === 'press' || e.type === 'key') {
          notify(from, from.lang === 'en'
            ? 'A voice message is already being recorded in another chat. Finish it there first.'
            : 'Já há um áudio sendo gravado em outra conversa. Termine-o lá primeiro.')
        }
        return
      }
      if (before.phase === 'idle' && (e.type === 'press' || e.type === 'key')) {
        mode = 'audio'
        target = { origin: from.origin, sessionId: from.sessionId, label: from.label, lang: from.lang, id: randomId() }
      }
    }
    const { state: next, effect } = reduce(before, e)
    state = next
    switch (effect) {
      case 'start': hint = null; void startRecording(); break
      case 'send': void finish('send', elapsedMs(before, 'at' in e ? e.at : performance.now())); break
      case 'add': void finish('add', elapsedMs(before, 'at' in e ? e.at : performance.now())); break
      case 'cancel': { const who = target; void finish('drop', 0); notify(who, who?.lang === 'en' ? 'Recording discarded.' : 'Gravação descartada.'); break }
      case 'too-short': { const who = target; void finish('drop', 0); notify(who, who?.lang === 'en' ? 'Too short — hold for at least a second.' : 'Áudio curto demais — segure por pelo menos 1 segundo.'); break }
      case 'hint':
        hint = target?.origin ?? null
        if (hintTimer) clearTimeout(hintTimer)
        hintTimer = setTimeout(() => { hint = null; publish() }, 2200)
        target = null
        release(io)
        io = resources()
        break
      case 'pause': {
        const rec = io.recog
        // Invalidate callbacks before stop: native recognition stops asynchronously.
        io.recog = null
        io.recogDone = null
        if (io.interim.trim()) io.heard.push(io.interim.trim())
        io.interim = ''
        try { rec?.stop() } catch { /* already ended */ }
        try { io.recorder?.pause() } catch { /* ignore */ }
        keepMeta(io)
        break
      }
      case 'resume':
        try { io.recorder?.resume() } catch { /* ignore */ }
        if (target) startTranscript(target.lang, io)
        break
      default: break
    }
    if (state.phase === 'idle') {
      target = null
      // Arming has opened the microphone but the pure machine has no recording to cancel yet.
      if (before.phase === 'arming' && effect === 'none') { release(io); io = resources() }
    }
    if (next !== before) publish()
  }

  return {
    levels,
    subscribe(cb: () => void): () => void { listeners.add(cb); return () => { listeners.delete(cb) } },
    getSnapshot: (): VoiceSnapshot => snapshot,
    state: (): RecState => state,
    dispatch,
    openMic,
    /** Arm after `HOLD_MS` of a held press. */
    armSoon(from: VoiceTarget & { lang: 'pt' | 'en' }): void {
      io.armTimer = setTimeout(() => { io.armTimer = null; dispatch({ type: 'arm', at: performance.now() }, from) }, HOLD_MS)
    },
    disarm(): void { if (io.armTimer) { clearTimeout(io.armTimer); io.armTimer = null } },

    /** A composer on screen. Detaching never stops a recording. */
    attach(t: VoiceTarget, handlers: () => VoiceHandlers): () => void {
      const entry = { target: t, handlers }
      composers.set(t.origin, [...(composers.get(t.origin) ?? []), entry])
      if (target) publish()
      return () => {
        const rest = (composers.get(t.origin) ?? []).filter(c => c !== entry)
        if (rest.length > 0) composers.set(t.origin, rest)
        else composers.delete(t.origin)
        if (!target || !owns(target, t) || composerOf(target)) return
        // Mid-gesture, the finger's composer is gone: nothing recorded yet is dropped, a hold locks.
        if (state.phase === 'arming') { this.disarm(); dispatch({ type: 'discard' }); return }
        else if (state.phase === 'holding') dispatch({ type: 'interrupt', at: performance.now() })
        // The app-wide indicator takes over from here.
        publish()
      }
    },

    /**
     * Read what is kept, turning recordings whose page is gone into drafts. Each draft is returned
     * (to be said) ONCE per page.
     */
    async restore(): Promise<VoiceDraft[]> {
      const found: VoiceDraft[] = []
      for (const d of await store.list()) {
        if (d.id === target?.id || d.id === io.meta?.id || busy.has(d.id)) continue
        if (d.status === 'recording') {
          if (await liveElsewhere(d)) continue
          // What the recogniser heard died with that page: the server transcribes on send.
          const draft: VoiceDraft = { ...d, status: 'draft', transcript: null }
          await store.put(draft)
          d.status = 'draft'
        }
        if (!said.has(d.id)) { said.add(d.id); found.push(d) }
      }
      await reload()
      return found
    },

    async blobOf(d: VoiceDraft): Promise<Blob> { return store.blob(d.id, d.mime) },

    /** Send a kept draft through `send`; its audio goes only when `send` answers `true`. */
    async sendDraft(d: VoiceDraft, send: VoiceHandlers['onSend']): Promise<void> {
      if (busy.has(d.id)) return
      busy.add(d.id)
      publish()
      const blob = await store.blob(d.id, d.mime)
      // Another tab already sent or deleted it (it vanishes on reload), or its sound is gone (the
      // block then says so and offers to remove it): nothing to send either way.
      if (blob.size === 0) { noAudio.add(d.id); withAudio.delete(d.id); busy.delete(d.id); await reload(); return }
      await deliver(d.id, () => send({ blob, mime: d.mime, durationMs: d.durationMs, transcript: d.transcript }))
    },

    /** The person's explicit "delete". */
    async discard(id: string): Promise<void> {
      await store.remove(id)
      withAudio.delete(id); noAudio.delete(id)
      await reload()
    },

    /** Move a draft to another session (the successor of one that is gone). */
    async moveDraft(id: string, to: VoiceTarget): Promise<void> {
      const d = (await store.list()).find(x => x.id === id)
      if (!d) return
      const { successorId: _, ...rest } = d
      await store.put({ ...rest, origin: to.origin, sessionId: to.sessionId })
      await reload()
    },

    async rememberSuccessor(id: string, successorId: string): Promise<void> {
      const d = (await store.list()).find(x => x.id === id)
      if (!d || d.status !== 'draft') return
      await store.put({ ...d, successorId })
      await reload()
    },

    /** The running recording's session is gone for good: stop into a draft. */
    stopToDraft(reason: 'session-ended' | 'user' = 'session-ended'): void {
      if (!recording(state)) return
      const ms = elapsedMs(state, performance.now())
      const who = target
      state = IDLE
      void finish(reason === 'user' ? 'stop' : 'keep', ms)
      notify(who, `${reason === 'user'
        ? (who?.lang === 'en' ? 'Kept in the draft, not sent' : 'Guardado no rascunho, sem enviar')
        : (who?.lang === 'en' ? 'The session ended; the audio was kept' : 'A sessão foi encerrada; o áudio foi guardado')} (${formatClock(ms)}).`)
    },

    /** The "Vira: Texto / Áudio" switch of the running recording. */
    setMode(next: VoiceMode): void {
      if (state.phase === 'idle' || mode === next) return
      mode = next
      publish()
    },

    /** The draft's blocks in the order the person put them. */
    async reorder(ids: readonly string[]): Promise<void> {
      const stored = await store.list()
      for (const [i, id] of ids.entries()) {
        const d = stored.find(x => x.id === id)
        if (d) await store.put({ ...d, order: i })
      }
      await reload()
    },

    /**
     * Send several kept blocks as one message; their audio goes only when `send` answers `true`.
     *
     * A block whose record is here and whose sound is not is NEVER skipped in silence: it was, so a
     * message of only that block sent nothing and said nothing (owner 17/12, "n ta dando pra enviar
     * esse audio"), and a message with text went out without the audio the draft showed. Then
     * nothing is sent, nothing is deleted, and `onMissing` names those blocks for the composer to say.
     */
    async sendMany(ids: readonly string[], send: (recs: VoiceRecording[]) => Promise<boolean>, onMissing?: (ids: string[]) => void): Promise<boolean> {
      if (ids.some(id => busy.has(id))) return false
      for (const id of ids) busy.add(id)
      publish()
      let ok = false
      try {
        const stored = await store.list()
        const recs: VoiceRecording[] = []
        const used: string[] = []
        const missing: string[] = []
        for (const id of ids) {
          const d = stored.find(x => x.id === id)
          // Another tab already sent or deleted it.
          if (!d) continue
          const blob = await store.blob(d.id, d.mime)
          if (blob.size === 0) { missing.push(id); continue }
          used.push(id)
          recs.push({ blob, mime: d.mime, durationMs: d.durationMs, transcript: d.transcript, mode: 'audio' })
        }
        if (missing.length > 0) {
          for (const id of missing) { noAudio.add(id); withAudio.delete(id) }
          onMissing?.(missing)
          return false
        }
        ok = await send(recs)
        if (ok) for (const id of used) await store.remove(id)
      } finally {
        for (const id of ids) busy.delete(id)
        await reload()
      }
      return ok
    },
  }
}

export type VoiceController = ReturnType<typeof createVoiceController>

let shared: VoiceController | null = null
/** The page's recorder. */
export function voiceController(): VoiceController {
  shared ??= createVoiceController()
  return shared
}
/** Tests only: start over with a fresh page recorder. */
export function resetVoiceController(): void {
  shared?.dispatch({ type: 'discard' })
  shared = null
}
