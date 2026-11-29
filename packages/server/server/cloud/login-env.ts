/**
 * cloud/login-env.ts — where this machine is, for `agentop cloud login`: which `os` to declare, whether
 * the browser sign-in (loopback) can work here, and how to hand a URL to a desktop browser.
 *
 * The loopback needs a browser on THIS machine that can reach THIS machine's 127.0.0.1. Over SSH, with
 * no display, that is not true, and the device flow (a code typed on another device) is the answer.
 * WSL2 forwards `localhost` from Windows to the distro, so loopback is TRIED there; when the browser
 * never calls back, the "use a code" path appears after `CALLBACK_HINT_MS`.
 */
import type { MachineOs } from '@agentistics/contract'

/** Without a callback after this long, the code path is offered beside the browser one. */
export const CALLBACK_HINT_MS = 20_000

export interface LoginEnv {
  platform: NodeJS.Platform
  env: Record<string, string | undefined>
  /** `/proc/version` text on Linux ('' elsewhere or when unreadable). */
  procVersion?: string
}

export function isWsl(e: LoginEnv): boolean {
  return e.platform === 'linux' && (Boolean(e.env.WSL_DISTRO_NAME) || Boolean(e.env.WSL_INTEROP) || /microsoft|wsl/i.test(e.procVersion ?? ''))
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

/** Only a plain https/http URL made of URL characters is ever handed to a launcher (no shell, no quoting games). */
export const SAFE_URL = /^https?:\/\/[A-Za-z0-9.:@_~/?=&%+-]+$/

/** The launchers to try, in order. Argv, never a shell string. */
export function browserCandidates(e: LoginEnv, url: string): string[][] {
  if (!SAFE_URL.test(url)) return []
  if (e.platform === 'darwin') return [['open', url]]
  if (e.platform === 'win32') return [['rundll32', 'url.dll,FileProtocolHandler', url]]
  if (isWsl(e)) {
    return [
      ['wslview', url],
      ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', `Start-Process '${url}'`],
      ['xdg-open', url],
    ]
  }
  return [['xdg-open', url]]
}

/** True when a launcher took the URL. Detached, output discarded. */
export async function openBrowser(url: string, e: LoginEnv = { platform: process.platform, env: process.env }): Promise<boolean> {
  for (const cmd of browserCandidates(e, url)) {
    try {
      const p = Bun.spawn(cmd, { stdout: 'ignore', stderr: 'ignore', stdin: 'ignore' })
      // A launcher that cannot work fails at once; one that worked may keep running with the browser.
      const code = await Promise.race([p.exited, new Promise<number>((r) => setTimeout(() => r(0), 1500))])
      if (code === 0) return true
    } catch {
      // Not installed: try the next one.
    }
  }
  return false
}

export async function readLoginEnv(): Promise<LoginEnv> {
  let procVersion = ''
  if (process.platform === 'linux') procVersion = await Bun.file('/proc/version').text().catch(() => '')
  return { platform: process.platform, env: process.env, procVersion }
}
