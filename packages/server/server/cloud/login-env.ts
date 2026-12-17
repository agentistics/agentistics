/**
 * cloud/login-env.ts — where this machine is, for `agentop cloud login`: which `os` to declare, whether
 * the browser sign-in (loopback) can work here, and how to hand a URL to a desktop browser.
 *
 * The loopback needs a browser on THIS machine that can reach THIS machine's 127.0.0.1. Over SSH, with
 * no display, that is not true, and the device flow (a code typed on another device) is the answer.
 * WSL2 forwards `localhost` from Windows to the distro, so loopback is TRIED there; when the browser
 * never calls back, the "use a code" path appears after `CALLBACK_HINT_MS`.
 */
import { release } from 'node:os'
import type { MachineOs } from '@agentistics/contract'
import { isRunIntentLink } from './run-intent'
import { SAFE_URL } from './browser-url'
export { SAFE_URL } from './browser-url'

/** Without a callback after this long, the code path is offered beside the browser one. */
export const CALLBACK_HINT_MS = 20_000

export interface LoginEnv {
  platform: NodeJS.Platform
  env: Record<string, string | undefined>
  /** The kernel release (`os.release()`): on WSL it names Microsoft. */
  kernelRelease?: string
}

export function isWsl(e: LoginEnv): boolean {
  return e.platform === 'linux' && (Boolean(e.env.WSL_DISTRO_NAME) || Boolean(e.env.WSL_INTEROP) || /microsoft|wsl/i.test(e.kernelRelease ?? ''))
}

export function detectOs(e: LoginEnv): MachineOs {
  if (e.platform === 'darwin') return 'macos'
  if (e.platform === 'win32') return 'windows'
  if (e.platform === 'linux') return isWsl(e) ? 'wsl' : 'linux'
  return 'other'
}

export type LoginPlan =
  | { mode: 'loopback' }
  | { mode: 'device'; reason: 'flag' | 'ssh' | 'headless' }

/** The first decision, before any request: device when asked for or when no local browser is plausible. */
export function planLogin(e: LoginEnv, opts: { device: boolean }): LoginPlan {
  if (opts.device) return { mode: 'device', reason: 'flag' }
  if (e.env.SSH_CONNECTION || e.env.SSH_CLIENT || e.env.SSH_TTY) return { mode: 'device', reason: 'ssh' }
  // Linux proper needs a display; WSL reaches the Windows browser, macOS and Windows always have one.
  if (e.platform === 'linux' && !isWsl(e) && !e.env.DISPLAY && !e.env.WAYLAND_DISPLAY) return { mode: 'device', reason: 'headless' }
  return { mode: 'loopback' }
}

/**
 * powershell.exe joins its arguments into one command text, so `$args` is empty and the URL would be parsed as code.
 * The script is therefore built here, the URL single-quoted (every `'` doubled) and the whole thing passed as
 * base64 of UTF-16LE. Only ever called with a URL that already passed SAFE_URL / isRunIntentLink.
 */
export function powerShellOpenScript(url: string): string {
  return `Start-Process '${url.replace(/'/g, "''")}'`
}
export const encodePowerShellOpen = (url: string): string => Buffer.from(powerShellOpenScript(url), 'utf16le').toString('base64')

/** The launchers to try, in order. Argv, never a shell string. */
export function browserCandidates(e: LoginEnv, url: string): string[][] {
  if (!SAFE_URL.test(url) && !isRunIntentLink(url)) return []
  if (e.platform === 'darwin') return [['open', url]]
  if (e.platform === 'win32') return [['rundll32', 'url.dll,FileProtocolHandler', url]]
  if (isWsl(e)) {
    return [
      ['wslview', url],
      ['powershell.exe', '-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShellOpen(url)],
      ['xdg-open', url],
    ]
  }
  return [['xdg-open', url]]
}

/** Runs one argv to completion and says whether it exited 0. Handed in by `bin/cli.ts`: this module spawns nothing. */
export type LaunchRun = (argv: string[]) => Promise<{ ok: boolean }>

/**
 * Starts a launcher from `sh` and answers within 1.5 s: a launcher that cannot work exits non-zero at once; one
 * that worked may keep running with the browser, so it is left alone (never killed) with its output discarded.
 * The URL travels as a positional argument, never as shell text.
 * The polling budget is injectable for tests; production uses 15 waits of 100 ms.
 */
export const detachedLaunch = (argv: string[], { iterations = 15, intervalMs = 100 }: { iterations?: number; intervalMs?: number } = {}): string[] => [
  'sh', '-c',
  `"$@" </dev/null >/dev/null 2>&1 & p=$!; i=0; while [ "$i" -lt ${iterations} ]; do kill -0 "$p" 2>/dev/null || { wait "$p"; exit $?; }; sleep ${intervalMs / 1000}; i=$((i+1)); done; exit 0`,
  'sh', ...argv,
]

/** True when a launcher took the URL. */
export async function openBrowser(url: string, e: LoginEnv, run: LaunchRun): Promise<boolean> {
  for (const cmd of browserCandidates(e, url)) {
    // Windows has no `sh`, and rundll32 returns at once on its own.
    if ((await run(e.platform === 'win32' ? cmd : detachedLaunch(cmd))).ok) return true
  }
  return false
}

export function readLoginEnv(): LoginEnv {
  return { platform: process.platform, env: process.env, kernelRelease: release() }
}
