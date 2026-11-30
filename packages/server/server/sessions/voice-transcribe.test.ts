import { describe, expect, it } from 'bun:test'
import {
  AUDIO_MIME, BUSY_RETRY_AFTER_S, KILL_GRACE_MS, MAX_AUDIO_BYTES, MAX_AUDIO_MS, MAX_WAITING, MIN_AVAILABLE_BYTES,
  MIN_TRANSCRIBE_MS, TRANSCRIBE_TIMEOUT_MS, WHISPER_MEMORY_MAX_BYTES, admitAudioFile, admitMemory, audioFamilyOfName,
  createTranscribeGate, ffprobeArgs, judgeDuration, memoryCapPrefix, parseMemAvailable, parseProbeDuration,
  parseTranscribeRequest, readWhisperJson, refusalSentence, shouldTranscribe, sniffAudioFamily, whisperArgs,
  looksLikeCompleteCheckpoint, resolveWhisperModel,
} from './voice-transcribe'

const seg = (text: string, no_speech_prob = 0.05, avg_logprob = -0.3) => ({ text, no_speech_prob, avg_logprob })
const doc = (...segments: unknown[]) => JSON.stringify({ text: 'ignored', segments })

describe('voice-transcribe', () => {
  it('a recording too short to hold a sentence is never sent to whisper', () => {
    expect(shouldTranscribe(MIN_TRANSCRIBE_MS - 1)).toBe(false)
    expect(shouldTranscribe(1300 - 200)).toBe(false)
    expect(shouldTranscribe(MIN_TRANSCRIBE_MS)).toBe(true)
    expect(shouldTranscribe(Number.NaN)).toBe(false)
  })

  it('keeps the segments whisper is confident are speech', () => {
    expect(readWhisperJson(doc(seg(' Pode seguir com o QA.'), seg(' Confere o iPhone.')))).toEqual({ status: 'ok', text: 'Pode seguir com o QA. Confere o iPhone.' })
  })

  it('drops a segment whisper rates as silence or decodes without confidence', () => {
    expect(readWhisperJson(doc(seg(' Oi.'), seg(' Amara.', 0.9)))).toEqual({ status: 'ok', text: 'Oi.' })
    expect(readWhisperJson(doc(seg(' blá', 0.1, -1.4), seg(' ok então')))).toEqual({ status: 'ok', text: 'ok então' })
  })

  it('silence and whisper’s known hallucinations are `no-speech`, never text', () => {
    expect(readWhisperJson(doc())).toEqual({ status: 'no-speech' })
    expect(readWhisperJson(doc(seg(' Obrigado.')))).toEqual({ status: 'no-speech' })
    expect(readWhisperJson(doc(seg(' Legendas pela comunidade Amara.org')))).toEqual({ status: 'no-speech' })
    expect(readWhisperJson(doc(seg(' Thank you for watching!')))).toEqual({ status: 'no-speech' })
    // A real sentence that merely contains the word is kept.
    expect(readWhisperJson(doc(seg(' Obrigado pelo resumo, pode seguir.')))).toEqual({ status: 'ok', text: 'Obrigado pelo resumo, pode seguir.' })
  })

  it('junk output is a failure, not an empty transcript', () => {
    expect(readWhisperJson('not json')).toEqual({ status: 'unavailable', reason: 'failed' })
    expect(readWhisperJson('null')).toEqual({ status: 'unavailable', reason: 'failed' })
  })

  it('pins the language and asks for JSON', () => {
    const a = whisperArgs('/bin/whisper', '/a/voz.m4a', '/tmp/o', 'pt', '/c/whisper/small.pt')
    expect(a.slice(0, 2)).toEqual(['/bin/whisper', '/a/voz.m4a'])
    expect(a[a.indexOf('--language') + 1]).toBe('pt')
    expect(a[a.indexOf('--output_format') + 1]).toBe('json')
    expect(a[a.indexOf('--model') + 1]).toBe('/c/whisper/small.pt')
  })

  it('reads the request strictly', () => {
    expect(parseTranscribeRequest({ path: '/x/a.m4a', durationMs: 2000, lang: 'en' })).toEqual({ path: '/x/a.m4a', durationMs: 2000, lang: 'en' })
    expect(parseTranscribeRequest({ path: '/x/a.m4a', durationMs: 2000 })?.lang).toBe('pt')
    expect(parseTranscribeRequest({ path: '', durationMs: 2000 })).toBeNull()
    expect(parseTranscribeRequest({ path: '/x', durationMs: -1 })).toBeNull()
    expect(parseTranscribeRequest(null)).toBeNull()
  })
})

const bytes = (...parts: Array<string | number[]>) => new Uint8Array(parts.flatMap(p => typeof p === 'string' ? [...p].map(c => c.charCodeAt(0)) : p))

describe('voice-transcribe input limits (QA r2 blocker 2)', () => {
  it('only the closed audio list is admitted, by name AND by the bytes', () => {
    expect(audioFamilyOfName('/a/voz-1.weba')).toBe('webm')
    expect(audioFamilyOfName('/a/voz.M4A')).toBe('mp4')
    expect(audioFamilyOfName('/a/x.mp3')).toBe('mpeg')
    expect(audioFamilyOfName('/a/x.opus')).toBe('ogg')
    expect(audioFamilyOfName('/a/x.wav')).toBe('wav')
    for (const n of ['/a/payload.txt', '/a/x.m4a.txt', '/a/x', '/a/x.mkv', '/a/x.html']) expect(audioFamilyOfName(n), n).toBeNull()
    expect(sniffAudioFamily(bytes([0x1a, 0x45, 0xdf, 0xa3], '....'))).toBe('webm')
    expect(sniffAudioFamily(bytes([0, 0, 0, 0x20], 'ftypM4A '))).toBe('mp4')
    expect(sniffAudioFamily(bytes('OggS', [0, 2]))).toBe('ogg')
    expect(sniffAudioFamily(bytes('RIFF', [1, 2, 3, 4], 'WAVE'))).toBe('wav')
    expect(sniffAudioFamily(bytes('ID3', [4, 0]))).toBe('mpeg')
    expect(sniffAudioFamily(bytes([0xff, 0xfb, 0x90]))).toBe('mpeg')
    expect(sniffAudioFamily(bytes('not audio at all'))).toBeNull()
    expect(sniffAudioFamily(bytes('x'))).toBeNull()
    expect(Object.values(AUDIO_MIME).sort()).toEqual(['audio/mp4', 'audio/mpeg', 'audio/ogg', 'audio/wav', 'audio/webm'])
  })

  it('a directory, an empty file, a wrong type and anything over 10 MB are refused before any process', () => {
    expect(admitAudioFile({ name: '/a/x.m4a', isFile: false, size: 10 })).toEqual({ ok: false, reason: 'bad-file' })
    expect(admitAudioFile({ name: '/a/x.m4a', isFile: true, size: 0 })).toEqual({ ok: false, reason: 'bad-file' })
    expect(admitAudioFile({ name: '/a/x.txt', isFile: true, size: 10 })).toEqual({ ok: false, reason: 'bad-type' })
    expect(admitAudioFile({ name: '/a/x.m4a', isFile: true, size: MAX_AUDIO_BYTES + 1 })).toEqual({ ok: false, reason: 'too-large' })
    expect(admitAudioFile({ name: '/a/x.m4a', isFile: true, size: MAX_AUDIO_BYTES })).toEqual({ ok: true, family: 'mp4' })
    expect(MAX_AUDIO_BYTES).toBe(10 * 1024 * 1024)
  })

  it('the duration is MEASURED (ffprobe) and judged: short, too long (> 5 min), unreadable', () => {
    expect(ffprobeArgs('/usr/bin/ffprobe', '/tmp/d/input.mp4')).toEqual(['/usr/bin/ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', '/tmp/d/input.mp4'])
    expect(parseProbeDuration('1.300000\n')).toBe(1300)
    expect(parseProbeDuration('N/A\n')).toBeNull()
    expect(parseProbeDuration('')).toBeNull()
    expect(parseProbeDuration('-3')).toBeNull()
    expect(judgeDuration(null)).toBe('bad-type')
    expect(judgeDuration(1100)).toBe('short')
    expect(judgeDuration(60_000)).toBe('ok')
    expect(judgeDuration(MAX_AUDIO_MS)).toBe('ok')
    expect(judgeDuration(MAX_AUDIO_MS + 1)).toBe('too-long')
    expect(judgeDuration(1e15)).toBe('too-long')
    expect(MAX_AUDIO_MS).toBe(300_000)
  })

  it('every refusal has a sentence in both languages', () => {
    for (const r of ['no-whisper', 'no-model', 'no-ffprobe', 'failed', 'timeout', 'bad-file', 'bad-type', 'too-large', 'too-long', 'busy', 'low-memory'] as const) {
      expect(refusalSentence(r, 'pt').length, r).toBeGreaterThan(10)
      expect(refusalSentence(r, 'en')).not.toBe(refusalSentence(r, 'pt'))
    }
    expect(refusalSentence('too-large', 'pt')).toContain('10 MB')
    expect(refusalSentence('too-long', 'en')).toContain('5 minutes')
  })

  it('a request never downloads a model: an official name resolves to its cached FILE plus its hash', () => {
    expect(resolveWhisperModel('small', '/home/u/.cache/')).toEqual({
      file: '/home/u/.cache/whisper/small.pt', sha256: '9ecf779972d90ba49c06d968637d720dd632c55bbf19d441fb42bf17a411e794',
    })
    // whisper caches `turbo`/`large` under the url's basename, not the name
    expect(resolveWhisperModel('turbo', '/c')!.file).toBe('/c/whisper/large-v3-turbo.pt')
    expect(resolveWhisperModel('large', '/c')!.file).toBe('/c/whisper/large-v3.pt')
    expect(resolveWhisperModel('/models/base.pt', '/home/u/.cache')).toEqual({ file: '/models/base.pt', sha256: null })
  })

  it('an unknown name, a relative path, a traversal or a relative cache home resolve to nothing (no-model)', () => {
    for (const m of ['smal', 'models/base.pt', '../small.pt', '/models/../etc/x.pt', '/models/base.bin', 'constructor', '__proto__', '']) {
      expect(resolveWhisperModel(m, '/home/u/.cache'), m).toBeNull()
    }
    expect(resolveWhisperModel('small', 'relative/cache')).toBeNull()
  })

  it('QA r2b: a checkpoint cut short (no ZIP end record) is not complete; a whole one is', () => {
    const head = new Uint8Array([0x50, 0x4b, 0x03, 0x04])
    const eocd = new Uint8Array(40); eocd.set([0x50, 0x4b, 0x05, 0x06], 10)
    expect(looksLikeCompleteCheckpoint(head, eocd)).toBe(true)
    expect(looksLikeCompleteCheckpoint(head, new Uint8Array(40).fill(7))).toBe(false) // interrupted download
    expect(looksLikeCompleteCheckpoint(new TextEncoder().encode('incomplete cached model'), eocd)).toBe(false)
    expect(looksLikeCompleteCheckpoint(head, new Uint8Array([0x50, 0x4b, 0x05, 0x06]))).toBe(false) // shorter than a record
  })

  it('QA r2b: whisper is given the ABSOLUTE model file, never a bare name (a name re-downloads)', () => {
    const a = whisperArgs('/bin/whisper', '/tmp/w/input.webm', '/tmp/w', 'pt', '/home/u/.cache/whisper/small.pt')
    expect(a[a.indexOf('--model') + 1]).toBe('/home/u/.cache/whisper/small.pt')
    expect(() => whisperArgs('/bin/whisper', '/tmp/w/input.webm', '/tmp/w', 'pt', 'small')).toThrow()
    expect(() => whisperArgs('/bin/whisper', '/tmp/w/input.webm', '/tmp/w', 'pt', 'whisper/small.pt')).toThrow()
  })

  it('the no-model sentence says missing OR damaged and points outside the app', () => {
    expect(refusalSentence('no-model', 'pt')).toContain('ausente ou danificado')
    expect(refusalSentence('no-model', 'pt')).toContain('fora do app')
    expect(refusalSentence('no-model', 'en')).toContain('missing or damaged')
  })
})

describe('voice-transcribe machine limits (QA r2 blocker 3)', () => {
  it('Linux + systemd user bus = a cgroup scope with MemoryMax and no swap; elsewhere none', () => {
    const cg = memoryCapPrefix({ platform: 'linux', systemdRun: '/usr/bin/systemd-run', userBus: true })
    expect(cg.kind).toBe('cgroup')
    expect(cg.argv).toEqual(['/usr/bin/systemd-run', '--user', '--scope', '--quiet', '--collect', '-p', `MemoryMax=${WHISPER_MEMORY_MAX_BYTES}`, '-p', 'MemorySwapMax=0', '--'])
    expect(memoryCapPrefix({ platform: 'linux', systemdRun: null, userBus: true })).toEqual({ kind: 'none', argv: [] })
    expect(memoryCapPrefix({ platform: 'linux', systemdRun: '/usr/bin/systemd-run', userBus: false })).toEqual({ kind: 'none', argv: [] })
    expect(memoryCapPrefix({ platform: 'darwin', systemdRun: '/x', userBus: true })).toEqual({ kind: 'none', argv: [] })
    expect(memoryCapPrefix({ platform: 'win32', systemdRun: '/x', userBus: true })).toEqual({ kind: 'none', argv: [] })
  })

  it('admission on available memory', () => {
    expect(admitMemory(MIN_AVAILABLE_BYTES)).toBe(true)
    expect(admitMemory(MIN_AVAILABLE_BYTES - 1)).toBe(false)
    expect(admitMemory(null)).toBe(true)
    expect(parseMemAvailable('MemTotal:  16000000 kB\nMemAvailable:    4000000 kB\n')).toBe(4000000 * 1024)
    expect(parseMemAvailable('nothing')).toBeNull()
  })

  it('one run at a time, at most MAX_WAITING behind it, then busy (null)', async () => {
    const gate = createTranscribeGate(2)
    const order: string[] = []
    const a = await gate.enter()!
    const b = gate.enter()!.then(r => { order.push('b'); return r })
    const c = gate.enter()!.then(r => { order.push('c'); return r })
    expect(gate.enter()).toBeNull()
    expect(gate.load).toBe(3)
    expect(order).toEqual([])
    a()
    const rb = await b
    expect(order).toEqual(['b'])
    rb()
    ;(await c)()
    expect(order).toEqual(['b', 'c'])
    expect(gate.load).toBe(0)
    expect(MAX_WAITING).toBe(2)
    expect(BUSY_RETRY_AFTER_S).toBeGreaterThan(0)
  })

  it('the whisper argv carries only our private copy, never the attachment name', () => {
    const a = whisperArgs('/bin/whisper', '/tmp/agentop-whisper-x/input.mp4', '/tmp/agentop-whisper-x', 'pt', '/m/small.pt')
    expect(a[1]).toBe('/tmp/agentop-whisper-x/input.mp4')
    expect(TRANSCRIBE_TIMEOUT_MS).toBeGreaterThan(0)
    expect(KILL_GRACE_MS).toBe(2000)
  })
})
