/**
 * voice-transcribe-web.ts — the IO half of `voice-transcribe.ts`: find a local `whisper`, run it on
 * one stored attachment, read its JSON back. `POST /api/fleet/transcribe` (index.ts) is the door; it
 * is registered by name in `capability-guard.ts` (localShell) and as a NEVER route of the agent tool
 * policy (an MCP may not start a speech model on the host).
 *
 * What bounds it (QA r2 blockers 2 and 3):
 *  - the INPUT: one of the chat's own attachments (`resolveAttachmentReadReal`, real-path containment),
 *    a regular file, ≤ `MAX_AUDIO_BYTES`, an allowed extension whose first bytes prove that container,
 *    and a duration MEASURED by ffprobe (≤ `MAX_AUDIO_MS`) — the client's number decides nothing;
 *  - the PATHS: the attachment is COPIED into a fresh private directory (`mkdtemp`, 0700) as
 *    `input.<ext>`, so no user-chosen name reaches an argv or an output path, and the checks run on
 *    the very bytes whisper reads; the directory is removed on every path out;
 *  - the PROCESS: argv only, never a shell; its own process group (`detached`), so a timeout sends
 *    SIGTERM to the whole group and SIGKILL `KILL_GRACE_MS` later, and the group is swept after a
 *    normal exit too (whisper starts ffmpeg); awaited, never on the event loop;
 *  - the MACHINE: one run at a time and at most `MAX_WAITING` behind it (then `busy` → 429), a model
 *    that is already on disk and VERIFIED, handed to whisper by ABSOLUTE PATH (a request never
 *    downloads: given a name, whisper's loader re-fetches a cache file whose hash is wrong — QA r2b;
 *    `verifyWhisperModel` refuses that file as `no-model` instead), an admission on available memory, and on
 *    Linux with a systemd user manager a cgroup scope with `MemoryMax` and no swap (`memoryCapPrefix`).
 *
 * DOORS ADMISSION (CHAT.AUDIO-R2 r2b, recorded on s-e783e1d509): this module is the one new raw-writer
 * site set — `mkdtemp`/`copyFile`/`rm` of its own private temp dir and one `spawn` — and touches no
 * board or delivery book.
 */

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { copyFile, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { freemem, homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { hostWhich } from '../host-which'
import { resolveAttachmentReadReal } from './attachment-web'
import {
  DEFAULT_WHISPER_MODEL, KILL_GRACE_MS, MAX_AUDIO_BYTES, PROBE_TIMEOUT_MS, TRANSCRIBE_TIMEOUT_MS,
  admitAudioFile, admitMemory, createTranscribeGate, ffprobeArgs, judgeDuration, memoryCapPrefix,
  looksLikeCompleteCheckpoint, parseMemAvailable, parseProbeDuration, readWhisperJson, resolveWhisperModel,
  sniffAudioFamily, whisperArgs, type TranscribeResult, type WhisperModelSpec,
} from './voice-transcribe'

const home = () => process.env.HOME || homedir()

/** The whisper CLI: `AGENTISTICS_WHISPER`, then the PATH, then `~/.local/bin` (pip --user installs
 *  there, and a systemd unit's PATH usually does not include it). */
export function findWhisper(): string | null {
  const env = process.env.AGENTISTICS_WHISPER
  if (env && existsSync(env)) return env
  const found = hostWhich('whisper', { negativeTtlMs: 60_000 })
  if (found) return found
  const local = join(home(), '.local', 'bin', 'whisper')
  return existsSync(local) ? local : null
}

/** ffprobe (ships with the ffmpeg whisper needs anyway): `AGENTISTICS_FFPROBE`, then the PATH. */
export function findFfprobe(): string | null {
  const env = process.env.AGENTISTICS_FFPROBE
  if (env) return existsSync(env) ? env : null
  return hostWhich('ffprobe', { negativeTtlMs: 60_000 })
}

export interface BoundedRun { code: number | null; timedOut: boolean; stdout: string }

/**
 * Run `argv` with no shell in its OWN process group and a hard deadline: SIGTERM to the group at
 * `timeoutMs`, SIGKILL to the group `graceMs` later; after the leader exits the group is swept with
 * SIGKILL (a descendant it left behind dies with it). Never throws.
 */
export function runBounded(argv: string[], opts: { timeoutMs: number; graceMs: number; captureStdout?: boolean }): Promise<BoundedRun> {
  return new Promise(resolve => {
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(argv[0]!, argv.slice(1), {
        shell: false, detached: true, windowsHide: true,
        stdio: ['ignore', opts.captureStdout ? 'pipe' : 'ignore', 'ignore'],
      })
    } catch {
      resolve({ code: null, timedOut: false, stdout: '' }); return
    }
    const pid = child.pid
    const group = (sig: NodeJS.Signals) => {
      if (pid === undefined) return
      try { process.kill(-pid, sig) } catch { try { child.kill(sig) } catch { /* gone */ } }
    }
    let stdout = ''
    child.stdout?.on('data', (d: Buffer) => { if (stdout.length < 4096) stdout += d.toString('utf8') })
    let timedOut = false
    let killTimer: ReturnType<typeof setTimeout> | undefined
    const timer = setTimeout(() => {
      timedOut = true
      group('SIGTERM')
      killTimer = setTimeout(() => group('SIGKILL'), opts.graceMs)
    }, opts.timeoutMs)
    let done = false
    const finish = (code: number | null) => {
      if (done) return
      done = true
      clearTimeout(timer)
      if (killTimer) clearTimeout(killTimer)
      group('SIGKILL')
      child.stdout?.destroy()
      resolve({ code, timedOut, stdout })
    }
    child.on('error', () => finish(null))
    child.on('exit', code => finish(code))
  })
}

async function availableMemory(): Promise<number | null> {
  if (process.platform === 'linux') {
    try { return parseMemAvailable(await readFile('/proc/meminfo', 'utf8')) } catch { return null }
  }
  return freemem()
}

function capPrefix() {
  const runtime = process.env.XDG_RUNTIME_DIR
  return memoryCapPrefix({
    platform: process.platform,
    systemdRun: process.platform === 'linux' ? hostWhich('systemd-run', { negativeTtlMs: 60_000 }) : null,
    userBus: !!runtime && existsSync(join(runtime, 'bus')),
  })
}

const gate = createTranscribeGate()

/** Stat of a verified checkpoint → its verdict. A replaced or rewritten file has a new key. */
const modelVerdicts = new Map<string, Promise<boolean>>()

/**
 * Is the checkpoint at `spec.file` complete? A regular file, a ZIP whose end record is present, and —
 * for an official model — the SHA-256 whisper itself would demand. Read from disk only, no network,
 * and memoized by (path, device, inode, size, mtime, ctime): hashing `small` (~480 MB) is paid once per
 * process, not per request, and an in-flight check is shared. ctime is in the key because a rewrite in
 * place can restore mtime but never ctime.
 */
export async function verifyWhisperModel(spec: WhisperModelSpec): Promise<boolean> {
  const st = await stat(spec.file).catch(() => null)
  if (!st || !st.isFile() || st.size < 64) return false
  const key = `${spec.file}\0${st.dev}\0${st.ino}\0${st.size}\0${st.mtimeMs}\0${st.ctimeMs}\0${spec.sha256 ?? ''}`
  let verdict = modelVerdicts.get(key)
  if (!verdict) {
    verdict = checkModelFile(spec.file, st.size, spec.sha256).catch(() => false)
    modelVerdicts.set(key, verdict)
    if (modelVerdicts.size > 16) modelVerdicts.delete(modelVerdicts.keys().next().value!)
  }
  return verdict
}

/** `length` bytes of `file` from `start` — a read-only stream (this module opens no file handle). */
async function readRange(file: string, start: number, length: number): Promise<Uint8Array> {
  const chunks: Buffer[] = []
  if (length > 0) for await (const c of createReadStream(file, { start, end: start + length - 1 })) chunks.push(c as Buffer)
  return new Uint8Array(Buffer.concat(chunks))
}

async function checkModelFile(file: string, size: number, sha256: string | null): Promise<boolean> {
  const tailLen = Math.min(size, 65_557)
  const head = await readRange(file, 0, 4)
  const tail = await readRange(file, size - tailLen, tailLen)
  if (!looksLikeCompleteCheckpoint(head, tail)) return false
  if (!sha256) return true
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file, { highWaterMark: 1024 * 1024 })) hash.update(chunk as Buffer)
  return hash.digest('hex') === sha256
}

/**
 * The ABSOLUTE path of the configured model, verified, or null (`no-model`). The request path never
 * hands whisper a NAME: with a name its loader re-checks the hash and DOWNLOADS on a mismatch (QA r2b).
 */
async function admittedWhisperModel(): Promise<string | null> {
  const spec = resolveWhisperModel(
    process.env.AGENTISTICS_WHISPER_MODEL || DEFAULT_WHISPER_MODEL,
    process.env.XDG_CACHE_HOME || join(home(), '.cache'),
  )
  if (!spec) return null
  return (await verifyWhisperModel(spec)) ? spec.file : null
}

export async function transcribeAttachment(req: { path: string; durationMs: number; lang: 'pt' | 'en' }): Promise<TranscribeResult> {
  const file = await resolveAttachmentReadReal(req.path)
  if (!file) return { status: 'unavailable', reason: 'bad-file' }
  const st = await stat(file).catch(() => null)
  const admitted = admitAudioFile({ name: file, isFile: !!st?.isFile(), size: st?.size ?? 0 })
  if (!admitted.ok) return { status: 'unavailable', reason: admitted.reason }

  const bin = findWhisper()
  if (!bin) return { status: 'unavailable', reason: 'no-whisper' }
  const modelFile = await admittedWhisperModel()
  if (!modelFile) return { status: 'unavailable', reason: 'no-model' }
  const probe = findFfprobe()
  if (!probe) return { status: 'unavailable', reason: 'no-ffprobe' }

  const entered = gate.enter()
  if (!entered) return { status: 'unavailable', reason: 'busy' }
  const release = await entered
  const out = await mkdtemp(join(tmpdir(), 'agentop-whisper-')).catch(() => null)
  try {
    if (!out) return { status: 'unavailable', reason: 'failed' }
    // The copy is what is checked and what whisper reads: no TOCTOU, and no user name in any path.
    const input = join(out, `input.${admitted.family}`)
    await copyFile(file, input)
    const copied = await stat(input)
    if (copied.size <= 0 || copied.size > MAX_AUDIO_BYTES) return { status: 'unavailable', reason: copied.size > 0 ? 'too-large' : 'bad-file' }
    const head = (await readFile(input)).subarray(0, 16)
    if (sniffAudioFamily(head) !== admitted.family) return { status: 'unavailable', reason: 'bad-type' }

    const measured = await runBounded(ffprobeArgs(probe, input), { timeoutMs: PROBE_TIMEOUT_MS, graceMs: KILL_GRACE_MS, captureStdout: true })
    const verdict = judgeDuration(measured.code === 0 ? parseProbeDuration(measured.stdout) : null)
    if (verdict === 'short') return { status: 'short' }
    if (verdict !== 'ok') return { status: 'unavailable', reason: verdict }

    if (!admitMemory(await availableMemory(), minAvailable())) return { status: 'unavailable', reason: 'low-memory' }
    const run = await runBounded([...capPrefix().argv, ...whisperArgs(bin, input, out, req.lang, modelFile)], { timeoutMs: TRANSCRIBE_TIMEOUT_MS, graceMs: KILL_GRACE_MS })
    if (run.timedOut) return { status: 'unavailable', reason: 'timeout' }
    if (run.code !== 0) return { status: 'unavailable', reason: 'failed' }
    const json = await readFile(join(out, 'input.json'), 'utf8').catch(() => null)
    return json === null ? { status: 'unavailable', reason: 'failed' } : readWhisperJson(json)
  } catch {
    return { status: 'unavailable', reason: 'failed' }
  } finally {
    if (out) await rm(out, { recursive: true, force: true }).catch(() => {})
    release()
  }
}

/** `AGENTISTICS_WHISPER_MIN_AVAILABLE_MB` lowers or raises the admission (tests run fakes at 0). */
function minAvailable(): number | undefined {
  const raw = process.env.AGENTISTICS_WHISPER_MIN_AVAILABLE_MB
  const mb = raw ? Number(raw) : Number.NaN
  return Number.isFinite(mb) && mb >= 0 ? mb * 1024 * 1024 : undefined
}
