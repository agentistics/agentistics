/**
 * fork-capability.ts — the measured continuation/account-switch boundary.
 *
 * A harness must earn fork-following: a new transcript file is otherwise indistinguishable from
 * another conversation in the same workspace. Claude is the only harness for which the transcript
 * successor probe has been measured. The other structured harnesses are deliberately declared
 * unsupported until their own stores provide an equivalent exclusive proof.
 */
import type { HarnessId } from '@agentistics/core'

export interface ForkCapability {
  follow: boolean
  /** Short, user-facing reason when follow is not available. */
  absent?: string
  /** The probe/source that earned the capability. */
  probe: string
}

export const FORK_CAPABILITIES: Record<HarnessId, ForkCapability> = {
  claude: { follow: true, probe: 'transcript successor UUID overlap + pending prompt' },
  codex: { follow: false, absent: 'Codex account-switch/fork continuation is not verified on this machine.', probe: 'not verified' },
  gemini: { follow: false, absent: 'Gemini CLI account-switch/fork continuation is not verified on this machine.', probe: 'not verified' },
  kimi: { follow: false, absent: 'Kimi account-switch/fork continuation is not verified on this machine.', probe: 'not verified' },
  copilot: { follow: false, absent: 'Copilot account-switch/fork continuation is not verified on this machine.', probe: 'not verified' },
  antigravity: { follow: false, absent: 'Antigravity account-switch/fork continuation is not verified on this machine.', probe: 'not verified' },
  // MEASURED 2026-10-31, opencode 1.19.5, throwaway HOME, `opencode acp`: `session/fork` returns the SUCCESSOR's id
  // (exact, no guessing), the fork is titled `<title> (fork #1)`, lists under the same cwd, and a prompt to it recalls
  // what the parent was told. So the successor is named by the protocol, not inferred from a transcript.
  opencode: { follow: true, probe: 'ACP session/fork returns the successor sessionId; history carried (opencode 1.19.5)' },
  hermes: { follow: true, probe: 'ACP session/fork returns the successor sessionId (recorded against a live hermes 2026.9.24, engine acp-hermes-recorded fixture)' },
}

export function forkCapabilityFor(harness: string | undefined): ForkCapability {
  return FORK_CAPABILITIES[(harness ?? '') as HarnessId] ?? {
    follow: false, absent: 'This harness’s account-switch/fork continuation is not verified.', probe: 'not verified',
  }
}

export function forkCapabilitySentence(harness: string | undefined, lang: 'pt' | 'en'): string | undefined {
  const c = forkCapabilityFor(harness)
  if (c.follow) return undefined
  return lang === 'pt'
    ? 'A troca de conta/ramificação desta ferramenta não foi verificada; a conversa não será seguida automaticamente.'
    : 'This tool’s account-switch/fork continuation is not verified; the conversation will not be followed automatically.'
}

/**
 * Harnesses whose structured driver declares `fork` (engine-api 1.18 `StructuredSpawn.forkOf`): the ones a row
 * may OFFER "Fork this conversation" for. Distinct from `follow` above — that is about recognising a
 * successor, this is about being able to ASK for one. Claude follows forks but its driver declares none.
 */
export const FORK_ACTION_HARNESSES: ReadonlySet<string> = new Set(['opencode', 'hermes'])
