import type { HarnessId } from '@agentistics/core'
import type { ChatDriver } from './types'
import { claudeDriver } from './claude'
import { codexDriver } from './codex'
import { geminiDriver } from './gemini'
import { copilotDriver } from './copilot'
import { readHarnessDefaults } from '../sessions/harness-defaults'

/** Backends that can actually serve Nay chat. */
export const ALL_DRIVERS: ChatDriver[] = [claudeDriver, codexDriver, geminiDriver, copilotDriver]


/**
 * The default model a chat with this harness runs when none is asked for: the one this machine's
 * CLI is configured with, or `''` (the CLI's own default — no `--model` flag at all). Never guessed.
 */
export async function chatDefaultModel(harness: HarnessId): Promise<string> {
  const configured = await readHarnessDefaults(harness).catch(() => ({} as { model?: string }))
  return configured.model ?? ''
}

