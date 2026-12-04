/**
 * exposure.ts — the single source of truth for "how reachable is this instance?".
 *
 * Every dangerous capability (local shell, local chat, host transcript reads, MCP admin) asks
 * this module instead of re-deriving the answer from env vars at the call site. The decision
 * functions are pure and unit-tested; the runtime singletons at the bottom are the only IO.
 *
 * Profiles:
 *   local  — solo machine on 127.0.0.1. Full local power, no auth (today's behaviour).
 *   lan    — an instance reachable from a trusted network (LAN/Tailscale). Auth on, local power
 *            off unless explicitly opted in.
 *   public — an instance published on the internet. Chat works as it does locally (the publisher's
 *            own sign-in in front of the instance is the entry barrier); every other host power —
 *            shell, terminal, exec, raw transcripts, process list, MCP admin — is unavailable,
 *            with no opt-in.
 *
 * Fail-closed: an unrecognised AGENTISTICS_EXPOSURE value resolves to `public`.
 *
 * The edge runtime (`runtime-profile.ts`) is always `public`. An explicit `local`/`lan` or the
 * local-shell opt-in beside it also refuses the boot; here it merely can never widen anything.
 */
import { RUNTIME, type RuntimeProfile } from './runtime-profile'

export type ExposureProfile = 'local' | 'lan' | 'public'

export interface ExposureEnv {
  exposure: string | undefined
  allowLocalShell: boolean
  tls: boolean
  /** Absent means `full`. */
  runtime?: RuntimeProfile
}

export interface Capabilities {
  /** Host shell and direct CLI execution, including POST /api/chat-tty. */
  localShell: boolean
  /** The chat: start/resume a session, send text and attachments, read the conversation, answer a
   *  permission prompt, cancel (`/api/fleet` chat operations). */
  localChat: boolean
  /** GET /api/{claude,codex,gemini,copilot,nay}-sessions — reads host transcripts. */
  localTranscripts: boolean
  /** GET /api/live-sessions' LOCAL half — reads /proc: which assistants run on the host and in
   *  which directories. A cwd is usually a repository name, so this is host state even though it
   *  is not a transcript. Gated inside the route handler (`readLocalLiveSnapshot` in index.ts), not
   *  registered in capability-guard. */
  localProcesses: boolean
  /** `/api/mcp` and everything under it — reads this machine's MCP server configuration and, via
   *  `/api/mcp/install` and `/api/mcp/remove`, runs `claude mcp` to change it (~/.claude.json).
   *  RUNNING a configured server (`/api/mcp/check`, `/api/mcp/tools`) is `localShell`, not this. */
  mcpAdmin: boolean
  /** Session cookies must carry Secure + the __Host- prefix. */
  requireSecureCookies: boolean
}

export function resolveProfile(env: ExposureEnv): ExposureProfile {
  if (env.runtime === 'edge') return 'public'
  if (env.exposure === undefined || env.exposure === '') return 'local'
  if (env.exposure === 'local' || env.exposure === 'lan' || env.exposure === 'public') return env.exposure
  return 'public' // unknown value → most restrictive
}

export function capabilitiesFor(profile: ExposureProfile, env: ExposureEnv): Capabilities {
  if (profile === 'local') {
    return {
      localShell: true,
      localChat: true,
      localTranscripts: true,
      localProcesses: true,
      mcpAdmin: true,
      requireSecureCookies: false,
    }
  }
  if (profile === 'lan') {
    return {
      localShell: env.allowLocalShell,
      localChat: env.allowLocalShell,
      localTranscripts: env.allowLocalShell,
      // LAN host powers require explicit opt-in.
      localProcesses: env.allowLocalShell,
      mcpAdmin: env.allowLocalShell,
      requireSecureCookies: env.tls,
    }
  }
  return {
    localShell: false,
    localChat: true,
    localTranscripts: false,
    localProcesses: false,
    mcpAdmin: false,
    requireSecureCookies: true,
  }
}

// ---------------------------------------------------------------------------
// Runtime singletons. Read straight from process.env (not config.ts) so this module
// stays importable from anywhere without pulling in the filesystem-touching config chain.
// ---------------------------------------------------------------------------

export const EXPOSURE_ENV: ExposureEnv = {
  exposure: process.env.AGENTISTICS_EXPOSURE,
  allowLocalShell: process.env.AGENTISTICS_ALLOW_LOCAL_SHELL === '1',
  tls: process.env.AGENTISTICS_TLS === '1',
  runtime: RUNTIME,
}

export const PROFILE: ExposureProfile = resolveProfile(EXPOSURE_ENV)
export const CAPS: Capabilities = capabilitiesFor(PROFILE, EXPOSURE_ENV)
