/**
 * voice-transcribe.ts — PURE: the SERVER-SIDE transcription of a voice message, for the browsers
 * that cannot transcribe one themselves.
 *
 * The chat's voice message transcribes in the browser first (the Web Speech API, the same one the
 * dictation button uses). iOS Safari is where that fails: the page holds the microphone for the
 * recording, and Safari will not run its speech recogniser on a microphone the page already
 * captures, so the recogniser hears nothing and the message went out "no transcription available"
 * (measured 29/11: a 1,3 s m4a from an iPhone). When that happens the client asks the server, which
 * runs a LOCAL `whisper` (openai-whisper's CLI) on the stored attachment — if this machine has one.
 *
 * Nothing here is installed or downloaded: a machine without `whisper` answers `unavailable` and the
 * message says so in words. Two answers are NOT failures and are said as such, never papered over
 * with text: a recording too short to hold a sentence (`short`) and one whisper found no speech in
 * (`no-speech`). whisper is known to HALLUCINATE on silence (a short quiet clip comes back as
 * "Obrigado." or a subtitle credit), so its own per-segment confidence is read and a segment that
 * is probably not speech is dropped — what is left, or `no-speech`.
 */

import { isAbsolute } from 'node:path'

/** Below this a recording is not transcribed at all: whisper invents text for clips this short. */
export const MIN_TRANSCRIBE_MS = 1200
/** A segment whisper itself rates as more likely silence than speech is dropped. */
export const NO_SPEECH_MAX = 0.6
/** A segment decoded with less confidence than this is dropped (whisper's own default threshold). */
export const LOGPROB_MIN = -1.0
/** The model when `AGENTISTICS_WHISPER_MODEL` says nothing: `small` runs ~4x real time on a CPU. */
export const DEFAULT_WHISPER_MODEL = 'small'
/**
 * How long one transcription may take before it is abandoned: SIGTERM to the whole process group,
 * then SIGKILL `KILL_GRACE_MS` later. The QA (r2) measured a child that ignores SIGTERM holding the
 * request for ever with a SIGTERM alone, so the escalation is not optional.
 */
export const TRANSCRIBE_TIMEOUT_MS = 180_000
export const KILL_GRACE_MS = 2_000
/** ffprobe only reads a container header; anything slower than this is not a file worth whisper. */
export const PROBE_TIMEOUT_MS = 10_000

/** The largest attachment this route will hand to a speech model (5 min of phone audio is ~5 MB). */
export const MAX_AUDIO_BYTES = 10 * 1024 * 1024
/** The longest recording it will transcribe — MEASURED with ffprobe, never the client's number. */
export const MAX_AUDIO_MS = 5 * 60_000
/** One transcription runs; at most this many wait behind it; the next is refused with a 429. */
export const MAX_WAITING = 2
/** `Retry-After` (seconds) on that 429. */
export const BUSY_RETRY_AFTER_S = 20
/**
 * Memory. whisper `small` peaked at ~2,0 GB on a 1,3 s clip (QA r2). On Linux with a systemd user
 * manager the child runs in its own scope with `MemoryMax` + `MemorySwapMax=0`, so it is killed by the
 * kernel rather than allowed to take the machine; everywhere it starts only when this much is
 * AVAILABLE (MemAvailable on Linux, free memory elsewhere).
 */
export const WHISPER_MEMORY_MAX_BYTES = 3 * 1024 * 1024 * 1024
export const MIN_AVAILABLE_BYTES = 3 * 1024 * 1024 * 1024

export type TranscribeRefusal =
  | 'no-whisper' | 'no-model' | 'no-ffprobe' | 'failed' | 'timeout' | 'bad-file'
  | 'bad-type' | 'too-large' | 'too-long' | 'busy' | 'low-memory'

export type TranscribeResult =
  | { status: 'ok'; text: string }
  | { status: 'short' }
  | { status: 'no-speech' }
  | { status: 'unavailable'; reason: TranscribeRefusal }

/**
 * The closed set of recordings this route accepts: extension → container FAMILY. The extension alone
 * is not trusted — the copy's first bytes must be that family too (`sniffAudioFamily`). `weba` is what
 * the chat names a Chrome/Firefox recording (audio/webm).
 */
export type AudioFamily = 'webm' | 'mp4' | 'mpeg' | 'ogg' | 'wav'
export const AUDIO_EXTENSIONS: Readonly<Record<string, AudioFamily>> = {
  weba: 'webm', webm: 'webm',
  m4a: 'mp4', mp4: 'mp4',
  mp3: 'mpeg', mpeg: 'mpeg',
  ogg: 'ogg', oga: 'ogg', opus: 'ogg',
  wav: 'wav',
}
/** The MIME each family stands for (audio/webm, audio/mp4 + audio/m4a, audio/mpeg, audio/ogg, audio/wav). */
export const AUDIO_MIME: Readonly<Record<AudioFamily, string>> = {
  webm: 'audio/webm', mp4: 'audio/mp4', mpeg: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav',
}

/** The family an attachment's NAME claims, or null when it is not on the list. */
export function audioFamilyOfName(name: string): AudioFamily | null {
  const m = /\.([a-z0-9]+)$/i.exec(name)
  return m ? AUDIO_EXTENSIONS[m[1]!.toLowerCase()] ?? null : null
}

/** The container family the first bytes prove, or null. Needs at least 12 bytes. */
export function sniffAudioFamily(head: Uint8Array): AudioFamily | null {
  const at = (i: number, s: string) => [...s].every((c, k) => head[i + k] === c.charCodeAt(0))
  if (head.length >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return 'webm'
  if (head.length >= 8 && at(4, 'ftyp')) return 'mp4'
  if (head.length >= 4 && at(0, 'OggS')) return 'ogg'
  if (head.length >= 12 && at(0, 'RIFF') && at(8, 'WAVE')) return 'wav'
  if (head.length >= 3 && at(0, 'ID3')) return 'mpeg'
  if (head.length >= 2 && head[0] === 0xff && (head[1]! & 0xe0) === 0xe0) return 'mpeg'
  return null
}

/** Admission on the file itself, before any process starts. */
export function admitAudioFile(f: { name: string; isFile: boolean; size: number }): { ok: true; family: AudioFamily } | { ok: false; reason: TranscribeRefusal } {
  if (!f.isFile || f.size <= 0) return { ok: false, reason: 'bad-file' }
  const family = audioFamilyOfName(f.name)
  if (!family) return { ok: false, reason: 'bad-type' }
  if (f.size > MAX_AUDIO_BYTES) return { ok: false, reason: 'too-large' }
  return { ok: true, family }
}

/** The argv that MEASURES a file's duration. No shell; the file is always our private copy. */
export function ffprobeArgs(bin: string, file: string): string[] {
  return [bin, '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', file]
}

/** ffprobe's answer in ms, or null when it is not a number (not a readable recording). */
export function parseProbeDuration(stdout: string): number | null {
  const t = stdout.trim().split(/\s+/)[0] ?? ''
  if (!/^\d+(\.\d+)?$/.test(t)) return null
  const ms = Math.round(Number(t) * 1000)
  return Number.isFinite(ms) ? ms : null
}

/** The measured duration, judged: too short to hold a sentence, too long to run, or fine. */
export function judgeDuration(ms: number | null): 'ok' | 'short' | 'too-long' | 'bad-type' {
  if (ms === null) return 'bad-type'
  if (!shouldTranscribe(ms)) return 'short'
  return ms > MAX_AUDIO_MS ? 'too-long' : 'ok'
}

/**
 * The official checkpoints, as openai-whisper's own `_MODELS` table names them: the file it caches a
 * name under (`<cache>/whisper/<file>`) and the SHA-256 that file must have (the hash is the path
 * segment of whisper's own download URL). Copied from openai-whisper 20250625's `__init__.py`.
 *
 * Why it is here (QA r2b, the blocker): handing whisper the NAME (`--model small`) makes its loader
 * call `_download`, which re-checks the SHA-256 and, when an interrupted download left a short file,
 * fetches the model again — inside a request. So the request path never passes a name: the file is
 * resolved and VERIFIED here and whisper gets its ABSOLUTE PATH, which its loader reads straight from
 * disk (`os.path.isfile(name)`) with no download branch at all.
 */
export const WHISPER_OFFICIAL_MODELS: Readonly<Record<string, { file: string; sha256: string }>> = {
  'tiny.en': { file: 'tiny.en.pt', sha256: 'd3dd57d32accea0b295c96e26691aa14d8822fac7d9d27d5dc00b4ca2826dd03' },
  tiny: { file: 'tiny.pt', sha256: '65147644a518d12f04e32d6f3b26facc3f8dd46e5390956a9424a650c0ce22b9' },
  'base.en': { file: 'base.en.pt', sha256: '25a8566e1d0c1e2231d1c762132cd20e0f96a85d16145c3a00adf5d1ac670ead' },
  base: { file: 'base.pt', sha256: 'ed3a0b6b1c0edf879ad9b11b1af5a0e6ab5db9205f891f668f8b0e6c6326e34e' },
  'small.en': { file: 'small.en.pt', sha256: 'f953ad0fd29cacd07d5a9eda5624af0f6bcf2258be67c92b79389873d91e0872' },
  small: { file: 'small.pt', sha256: '9ecf779972d90ba49c06d968637d720dd632c55bbf19d441fb42bf17a411e794' },
  'medium.en': { file: 'medium.en.pt', sha256: 'd7440d1dc186f76616474e0ff0b3b6b879abc9d1a4926b7adfa41db2d497ab4f' },
  medium: { file: 'medium.pt', sha256: '345ae4da62f9b3d59415adc60127b97c714f32e89e936602e85993674d08dcb1' },
  'large-v1': { file: 'large-v1.pt', sha256: 'e4b87e7e0bf463eb8e6956e646f1e277e901512310def2c24bf0e11bd3c28e9a' },
  'large-v2': { file: 'large-v2.pt', sha256: '81f7c96c852ee8fc832187b0132e569d6c3065a3252ed18e56effd0b6a73e524' },
  'large-v3': { file: 'large-v3.pt', sha256: 'e5b1a55b89c1367dacf97e3e19bfd829a01529dbfdeefa8caeb59b3f1b81dadb' },
  large: { file: 'large-v3.pt', sha256: 'e5b1a55b89c1367dacf97e3e19bfd829a01529dbfdeefa8caeb59b3f1b81dadb' },
  'large-v3-turbo': { file: 'large-v3-turbo.pt', sha256: 'aff26ae408abcba5fbf8813c21e62b0941638c5f6eebfb145be0c9839262a19a' },
  turbo: { file: 'large-v3-turbo.pt', sha256: 'aff26ae408abcba5fbf8813c21e62b0941638c5f6eebfb145be0c9839262a19a' },
}

/** The model this request will load: an ABSOLUTE file, plus the SHA-256 it must have when known. */
export interface WhisperModelSpec { file: string; sha256: string | null }

/**
 * Which file a configured model means — never a name whisper would resolve (and maybe download) on
 * its own. An official name resolves into the cache with its known hash; an ABSOLUTE `.pt` path is a
 * custom checkpoint (structure checked, no hash known). Anything else — an unknown name, a relative
 * path, a traversal — is `null` (`no-model`).
 */
export function resolveWhisperModel(model: string, cacheHome: string): WhisperModelSpec | null {
  const official = Object.prototype.hasOwnProperty.call(WHISPER_OFFICIAL_MODELS, model) ? WHISPER_OFFICIAL_MODELS[model]! : null
  if (official) {
    if (!isAbsolute(cacheHome)) return null
    return { file: `${cacheHome.replace(/\/+$/, '')}/whisper/${official.file}`, sha256: official.sha256 }
  }
  if (isAbsolute(model) && /\.pt$/i.test(model) && !model.split(/[\\/]/).includes('..')) return { file: model, sha256: null }
  return null
}

/**
 * A whisper checkpoint is a `torch.save` ZIP: it starts with a local-file header (`PK\x03\x04`) and
 * ends with an end-of-central-directory record (`PK\x05\x06`) in its last 64 KiB + 22 bytes. A
 * download cut short has the first and not the second, so this catches an interrupted file even when
 * no hash is known (a custom path). `tail` is the file's LAST bytes (up to 65 557).
 */
export function looksLikeCompleteCheckpoint(head: Uint8Array, tail: Uint8Array): boolean {
  if (head.length < 4 || head[0] !== 0x50 || head[1] !== 0x4b || head[2] !== 0x03 || head[3] !== 0x04) return false
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail[i] === 0x50 && tail[i + 1] === 0x4b && tail[i + 2] === 0x05 && tail[i + 3] === 0x06) return true
  }
  return false
}

/**
 * How the whisper child's memory is capped on this machine. Linux with a systemd user manager: a
 * transient scope (`systemd-run --user --scope`, which EXECs the command, so the pid and its process
 * group stay ours) with `MemoryMax` and no swap — verified on WSL2 Ubuntu (a 200 MB allocation under
 * 50M was OOM-killed). Everywhere else — macOS, Windows, Linux without a user bus — there is no
 * cgroup to use: the cap is the admission check (`MIN_AVAILABLE_BYTES`), the timeout and the queue.
 * `prlimit --as` is deliberately NOT used: RLIMIT_AS caps reserved VIRTUAL memory, which PyTorch
 * reserves far beyond what it touches, so it fails healthy runs rather than bounding real use.
 */
export function memoryCapPrefix(env: { platform: string; systemdRun: string | null; userBus: boolean }, bytes = WHISPER_MEMORY_MAX_BYTES): { kind: 'cgroup' | 'none'; argv: string[] } {
  if (env.platform !== 'linux' || !env.systemdRun || !env.userBus) return { kind: 'none', argv: [] }
  return {
    kind: 'cgroup',
    argv: [env.systemdRun, '--user', '--scope', '--quiet', '--collect', '-p', `MemoryMax=${bytes}`, '-p', 'MemorySwapMax=0', '--'],
  }
}

/** May a transcription start with this much memory available? `null` (unknown) = yes. */
export function admitMemory(availableBytes: number | null, min = MIN_AVAILABLE_BYTES): boolean {
  return availableBytes === null || availableBytes >= min
}

/** MemAvailable from /proc/meminfo, in bytes, or null. */
export function parseMemAvailable(meminfo: string): number | null {
  const m = /^MemAvailable:\s+(\d+)\s+kB/m.exec(meminfo)
  return m ? Number(m[1]) * 1024 : null
}

/**
 * One transcription at a time, at most `maxWaiting` behind it. `enter()` answers `null` when the
 * line is full (the route's 429) or a promise of a `release` to call when done (always, in a finally).
 */
export function createTranscribeGate(maxWaiting = MAX_WAITING) {
  let running = false
  const waiting: Array<() => void> = []
  const release = () => {
    const next = waiting.shift()
    if (next) next()
    else running = false
  }
  return {
    enter(): Promise<() => void> | null {
      if (!running) { running = true; return Promise.resolve(release) }
      if (waiting.length >= maxWaiting) return null
      return new Promise(resolve => { waiting.push(() => resolve(release)) })
    },
    get load() { return (running ? 1 : 0) + waiting.length },
  }
}

/** The sentence a refusal is said with — never a bare code on the screen. */
export function refusalSentence(reason: TranscribeRefusal, lang: 'pt' | 'en'): string {
  const pt = lang === 'pt'
  switch (reason) {
    case 'bad-type': return pt
      ? 'Este arquivo não é um áudio aceito (webm, m4a/mp4, mp3, ogg ou wav).'
      : 'This file is not an accepted audio recording (webm, m4a/mp4, mp3, ogg or wav).'
    case 'too-large': return pt
      ? `Áudio grande demais para transcrever aqui (máximo ${MAX_AUDIO_BYTES / 1024 / 1024} MB).`
      : `The recording is too large to transcribe here (at most ${MAX_AUDIO_BYTES / 1024 / 1024} MB).`
    case 'too-long': return pt
      ? `Áudio longo demais para transcrever aqui (máximo ${MAX_AUDIO_MS / 60_000} minutos).`
      : `The recording is too long to transcribe here (at most ${MAX_AUDIO_MS / 60_000} minutes).`
    case 'busy': return pt
      ? 'Este computador já está transcrevendo outros áudios; tente de novo em alguns segundos.'
      : 'This computer is already transcribing other recordings; try again in a few seconds.'
    case 'low-memory': return pt
      ? 'Pouca memória livre neste computador para transcrever agora.'
      : 'Not enough free memory on this computer to transcribe right now.'
    case 'no-model': return pt
      ? 'Modelo do whisper ausente ou danificado neste computador — instale/baixe o modelo fora do app.'
      : 'The whisper model is missing or damaged on this computer — install/download it outside the app.'
    case 'no-ffprobe': return pt
      ? 'Falta o ffmpeg (ffprobe) neste computador para ler o áudio.'
      : 'ffmpeg (ffprobe) is missing on this computer, so the recording cannot be read.'
    case 'no-whisper': return pt
      ? 'Este computador não tem o whisper instalado.'
      : 'This computer has no whisper installed.'
    case 'timeout': return pt
      ? 'A transcrição demorou demais e foi interrompida.'
      : 'The transcription took too long and was stopped.'
    case 'bad-file': return pt
      ? 'O áudio não é um anexo desta conversa.'
      : 'The recording is not an attachment of this chat.'
    default: return pt
      ? 'A transcrição falhou neste computador.'
      : 'The transcription failed on this computer.'
  }
}

/**
 * Lines whisper is known to produce from silence or noise (its training data is full of subtitle
 * credits). Matched against a WHOLE transcript only — a real sentence that contains "obrigado" is
 * kept.
 */
const HALLUCINATIONS = [
  /^(obrigad[oa]s?|valeu|tchau)[.!]*$/i,
  /^(thank you|thanks)( for watching)?[.!]*$/i,
  /legendas? (pela|por) comunidade/i,
  /amara\.org/i,
  /^(you|bye)[.!]*$/i,
  /^\[?(m[úu]sica|music|silence|sil[êe]ncio)\]?[.!]*$/i,
]

/** Should this recording go to whisper at all? */
export function shouldTranscribe(durationMs: number): boolean {
  return Number.isFinite(durationMs) && durationMs >= MIN_TRANSCRIBE_MS
}

/**
 * The argv for one transcription. `lang` pins the language: auto-detection is its own error source.
 * `modelFile` MUST be the absolute path of an already-verified checkpoint — a bare name sends whisper
 * down its download branch (see `WHISPER_OFFICIAL_MODELS`), so one is refused here outright.
 */
export function whisperArgs(bin: string, file: string, outDir: string, lang: 'pt' | 'en', modelFile: string): string[] {
  if (!isAbsolute(modelFile)) throw new Error('whisperArgs: the model must be an absolute file path, never a name')
  return [
    bin, file,
    '--model', modelFile,
    '--language', lang,
    '--task', 'transcribe',
    '--output_format', 'json',
    '--output_dir', outDir,
    '--fp16', 'False',
    '--verbose', 'False',
    '--condition_on_previous_text', 'False',
  ]
}

interface WhisperSegment { text?: unknown; no_speech_prob?: unknown; avg_logprob?: unknown }

/** Read whisper's JSON output into an answer. Never throws: junk is `failed`. */
export function readWhisperJson(raw: string): TranscribeResult {
  let doc: { segments?: unknown; text?: unknown }
  try { doc = JSON.parse(raw) as typeof doc } catch { return { status: 'unavailable', reason: 'failed' } }
  if (!doc || typeof doc !== 'object') return { status: 'unavailable', reason: 'failed' }
  const segments = Array.isArray(doc.segments) ? (doc.segments as WhisperSegment[]) : []
  const kept: string[] = []
  for (const s of segments) {
    if (!s || typeof s.text !== 'string') continue
    const noSpeech = typeof s.no_speech_prob === 'number' ? s.no_speech_prob : 0
    const logprob = typeof s.avg_logprob === 'number' ? s.avg_logprob : 0
    if (noSpeech > NO_SPEECH_MAX || logprob < LOGPROB_MIN) continue
    const t = s.text.trim()
    if (t !== '') kept.push(t)
  }
  const text = kept.join(' ').replace(/\s+/g, ' ').trim()
  if (text === '' || HALLUCINATIONS.some(re => re.test(text))) return { status: 'no-speech' }
  return { status: 'ok', text }
}

/**
 * The request body, read strictly. `null` = a bad request. `durationMs` is the client's own figure
 * and is only a hint: the decision is made on the duration ffprobe measures.
 */
export function parseTranscribeRequest(body: unknown): { path: string; durationMs: number; lang: 'pt' | 'en' } | null {
  if (!body || typeof body !== 'object') return null
  const b = body as { path?: unknown; durationMs?: unknown; lang?: unknown }
  if (typeof b.path !== 'string' || b.path === '' || b.path.length > 4096) return null
  if (typeof b.durationMs !== 'number' || !Number.isFinite(b.durationMs) || b.durationMs < 0) return null
  return { path: b.path, durationMs: b.durationMs, lang: b.lang === 'en' ? 'en' : 'pt' }
}
