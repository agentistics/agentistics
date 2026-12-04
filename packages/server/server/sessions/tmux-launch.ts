/** Keep prompt/context payloads out of tmux's command message, independent of the harness. */
import { lstat, readdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { pasteBufferName, TMUX_SOCKET, tmuxName } from './tmux-cli'

// Leave room for tmux's options/environment below the observed ~4 KB failure boundary.
const INLINE_ARGV_BYTES = 2048

/** POSIX shell literal: no expansion of $, backticks, quotes, or embedded newlines. */
function quote(arg: string): string {
  return `'${arg.replace(/'/g, `'"'"'`)}'`
}

function needsPayloadTransport(argv: string[]): boolean {
  return argv.reduce((n, arg) => n + Buffer.byteLength(arg, 'utf8') + 1, 0) > INLINE_ARGV_BYTES
    || argv.some(arg => /[\r\n]/.test(arg))
}

/** First-message channels (e.g. kimi) also keep their context off send-keys' command line. */
export function planTmuxLiteral(id: string, text: string): { load: string[]; paste: string[]; stdin: string } | null {
  if (!needsPayloadTransport([text])) return null
  const name = pasteBufferName(id)
  return {
    load: ['-L', TMUX_SOCKET, 'load-buffer', '-b', name, '-'],
    // Raw paste, without bracketed-paste markers or LF -> CR conversion: same bytes as send-keys -l.
    paste: ['-L', TMUX_SOCKET, 'paste-buffer', '-r', '-d', '-b', name, '-t', tmuxName(id)],
    stdin: text,
  }
}

/** How long the launcher waits for the key buffer (polls every 50 ms), and when the backend drops an unclaimed one. */
export const SECRET_BUFFER_WAIT_POLLS = 200
export const SECRET_BUFFER_DROP_MS = 15_000

export function planTmuxLaunch(argv: string[], dir: string, nonce: string, secretEnv?: Readonly<Record<string, string>>, socket: string = TMUX_SOCKET): {
  argv: string[]
  file?: { path: string; text: string }
  /** The provider keys, carried in a tmux BUFFER (server memory) loaded through stdin after the session exists. */
  secretBuffer?: { name: string; load: string[]; stdin: string; drop: string[] }
} {
  // HARNESS.CONFIG-PELA-INTERFACE (r9): a provider key for an OpenCode/Hermes pane is NEVER written to disk, never
  // rides tmux `-e` (visible in `ps`) nor an argv. The launcher on disk carries only a buffer NAME; the backend
  // loads the `export` lines into that tmux buffer through STDIN (`load-buffer -`, the same transport
  // `planTmuxLiteral` uses) once the session exists; the launcher reads it into shell memory, deletes it, and
  // execs the harness — so the keys exist only in tmux's memory for that moment and then in the child's env.
  // A name that is not a variable, or a value with a line break, is dropped rather than half-written.
  const exports = Object.entries(secretEnv ?? {})
    .filter(([k, v]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && !/[\n\r\0]/.test(v))
    .map(([k, v]) => `export ${k}=${quote(v)}\n`).join('')
  if (!exports && !needsPayloadTransport(argv)) return { argv }
  const path = join(dir, `launch-${nonce}.sh`)
  if (exports) {
    const name = `agentop-env-${nonce.replace(/[^A-Za-z0-9-]/g, '')}`
    const t = `tmux -L ${quote(socket)}`
    const fetch = [
      'i=0',
      `while ! b=$(${t} show-buffer -b ${name} 2>/dev/null); do`,
      `  i=$((i+1)); if [ "$i" -ge ${SECRET_BUFFER_WAIT_POLLS} ]; then b=; echo 'agentistics: the provider keys did not arrive; starting without them' >&2; break; fi`,
      '  sleep 0.05',
      'done',
      `${t} delete-buffer -b ${name} 2>/dev/null`,
      'eval "$b"',
      'unset b i',
    ].join('\n')
    return {
      argv: ['/bin/sh', path],
      file: { path, text: `#!/bin/sh\nrm -f -- "$0"\n${fetch}\nexec ${argv.map(quote).join(' ')}\n` },
      secretBuffer: { name, load: ['-L', socket, 'load-buffer', '-b', name, '-'], stdin: exports, drop: ['-L', socket, 'delete-buffer', '-b', name] },
    }
  }
  // exec preserves the pane pid, signals, terminal and exit status. The script is data on disk;
  // tmux only sees /bin/sh and its short path, never the payload, even for first-message channels.
  // The launcher deletes itself before anything else: the shell already holds the open file, so the
  // rest is still read, while the context never outlives the one read tmux's pane makes of it.
  // Done by the script rather than by the backend because the backend cannot know when the pane
  // has read it (`new-session` returns before the shell does).
  return { argv: ['/bin/sh', path], file: { path, text: `#!/bin/sh\nrm -f -- "$0"\nexec ${argv.map(quote).join(' ')}\n` } }
}

const LAUNCHER_NAME = /^launch-[0-9a-f-]+\.sh$/i
export const STALE_LAUNCHER_MS = 10 * 60_000
const SWEEP_MAX_DIRS = 500
// Where the next sweep starts, so a root holding more than SWEEP_MAX_DIRS directories is covered
// over successive sweeps instead of the same first slice every time.
let sweepCursor = 0

/**
 * Remove launchers a crashed spawn left behind (written, never run). Only files named like the
 * ones `planTmuxLaunch` makes, directly inside `<root>/<session-id>/`, older than `maxAgeMs`.
 * Symlinks are never followed — a linked directory or file is skipped, so nothing outside `root` is
 * touched. Never throws; bounded by `SWEEP_MAX_DIRS` per call, rotating through the rest across calls.
 * Returns how many were removed.
 */
export async function sweepStaleLaunchers(root: string, now = Date.now(), maxAgeMs = STALE_LAUNCHER_MS): Promise<number> {
  let removed = 0
  const all = (await readdir(root, { withFileTypes: true }).catch(() => []))
    .filter(e => e.isDirectory())
    .map(e => e.name)
    .sort()
  if (sweepCursor >= all.length) sweepCursor = 0
  const dirs = all.slice(sweepCursor, sweepCursor + SWEEP_MAX_DIRS)
  sweepCursor += dirs.length
  for (const d of dirs) {
    const dir = join(root, d)
    for (const f of await readdir(dir).catch(() => [] as string[])) {
      if (!LAUNCHER_NAME.test(f)) continue
      const path = join(dir, f)
      const st = await lstat(path).catch(() => null)
      if (!st?.isFile() || now - st.mtimeMs < maxAgeMs) continue
      if (await unlink(path).then(() => true, () => false)) removed++
    }
  }
  return removed
}

export function tmuxSpawnError(code: number, out: string, err: string): string {
  const detail = [err.trim(), out.trim()].filter(Boolean).join('\n')
  return `tmux new-session failed (code ${code})${detail ? `: ${detail}` : ''}`
}
