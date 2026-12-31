/**
 * test-run-tmp.testing.ts — where a test run's private TMPDIR is made, and how it is removed.
 * `test-tmpdir.testing.ts` (the preload) is its one user; kept apart so it can be tested by calling it.
 */
import { accessSync, constants, existsSync, lstatSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

const PREFIX = 'agt-'
/** Written inside every folder made here: with the prefix, how a nested run knows it already has one. */
export const RUN_TMP_MARKER = '.agentistics-test-run'
/**
 * The longest run folder path, in bytes. Unix socket paths are capped at 107 bytes on Linux and 103
 * on macOS, and tests nest sockets under the run folder: the deepest, a private tmux server, adds 51
 * (`/chat-public-XXXXXX/tmux/tmux-1000/agentop-XXXXXXXX`). 40 leaves 12 spare under the smaller cap.
 */
export const MAX_RUN_TMP_BYTES = 40

export interface RunTmp {
  /** Absolute, symlink-free. */
  dir: string
  /** The temporary directory that contains `dir`. */
  parent: string
  /** True when an outer run made `dir`: it is that run's to remove. */
  reused: boolean
  remove: () => void
}

function writable(path: string): boolean {
  try { accessSync(path, constants.W_OK | constants.X_OK); return true } catch { return false }
}

/**
 * The run folder for a process started with `inherited` as its temporary directory. It goes under
 * `inherited`, or under `fallback` when that would not leave room for sockets.
 */
export function openRunTmp(inherited: string, fallback = '/tmp'): RunTmp {
  // Real and absolute now: a test may change the cwd, or repoint a link on the way here, before removal.
  const base = realpathSync(resolve(inherited))
  if (basename(base).startsWith(PREFIX) && existsSync(join(base, RUN_TMP_MARKER))) {
    return { dir: base, parent: dirname(base), reused: true, remove: () => {} }
  }
  const tooLong = Buffer.byteLength(join(base, `${PREFIX}XXXXXX`)) > MAX_RUN_TMP_BYTES
  const parent = tooLong && writable(fallback) ? realpathSync(fallback) : base
  const dir = mkdtempSync(join(parent, PREFIX))
  writeFileSync(join(dir, RUN_TMP_MARKER), '')
  const made = lstatSync(dir)

  function remove(): void {
    let now: ReturnType<typeof lstatSync>
    try { now = lstatSync(dir) } catch { return } // already gone
    // Only the very directory created above: not a link, nor something else now answering to the path.
    if (!now.isDirectory() || now.dev !== made.dev || now.ino !== made.ino) {
      console.error(`[test-tmpdir] left ${dir} alone: it is no longer the directory this run created`)
      return
    }
    // A test may have left a folder without write permission; never fail the run over it.
    try { rmSync(dir, { recursive: true, force: true }) } catch (e) { console.error(`[test-tmpdir] could not remove ${dir}: ${e}`) }
  }
  return { dir, parent, reused: false, remove }
}
