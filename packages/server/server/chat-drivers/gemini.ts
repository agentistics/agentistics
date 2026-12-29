/**
 * Gemini CLI driver for the Nay chat catalog: availability, sign-in state, setup guidance and MCP registration.
 */

import path from 'node:path'
import { agentisticsMcpLaunch, sameMcpLaunch } from '../mcp-launch'
import { existsSync } from 'node:fs'
import { mcpTargetPath } from '../mcp-targets'
import { HOME_DIR } from '../config'
import { mayRegisterHarnessMcp } from '../mcp-registration'
import type { ChatDriver } from './types'
import { findCli } from './cli-detect'

const GEMINI_SETTINGS_PATH = mcpTargetPath('gemini', HOME_DIR)
const GEMINI_OAUTH_PATH = path.join(HOME_DIR, '.gemini', 'oauth_creds.json')
const MCP_SERVER_NAME = 'agentistics'

function geminiIsAvailable(): boolean {
  return findCli('gemini')
}

/**
 * Read the user-scope Gemini settings (~/.gemini/settings.json).
 * Returns an empty object if missing or invalid.
 */
async function readGeminiSettings(): Promise<Record<string, unknown>> {
  try {
    const raw = await Bun.file(GEMINI_SETTINGS_PATH).text()
    const parsed = JSON.parse(raw) as Record<string, unknown>
    return typeof parsed === 'object' && parsed !== null ? parsed : {}
  } catch {
    return {}
  }
}

async function writeGeminiSettings(settings: Record<string, unknown>): Promise<void> {
  await Bun.write(GEMINI_SETTINGS_PATH, JSON.stringify(settings, null, 2) + '\n')
}

/**
 * Register the agentistics MCP server in Gemini user-scope settings.
 * Idempotent — skips if already registered with the same port.
 */
async function ensureGeminiMcp(port: number): Promise<void> {
  if (!mayRegisterHarnessMcp(port)) return
  const apiUrl = `http://localhost:${port}`
  // `agentop mcp` on an installed binary, the script in a checkout — see `mcp-launch.ts`.
  const launch = agentisticsMcpLaunch()

  const settings = await readGeminiSettings()
  const servers = (settings['mcpServers'] ?? {}) as Record<string, {
    command?: string
    args?: string[]
    env?: Record<string, string>
  }>

  const existing = servers[MCP_SERVER_NAME]
  const urlOk = existing?.env?.['AGENTISTICS_API'] === apiUrl
  if (urlOk && sameMcpLaunch(existing, launch)) return // already up to date

  // A stale entry (the old script path) is removed first, so the add below replaces it rather
  // than colliding with it.
  if (existing) {
    await Bun.spawn(['gemini', 'mcp', 'remove', '-s', 'user', MCP_SERVER_NAME], { stdout: 'pipe', stderr: 'pipe' }).exited
  }

  // Use the CLI to add at user scope — this is the canonical way and handles
  // the trust / settings merge correctly.
  const proc = Bun.spawn(
    [
      'gemini', 'mcp', 'add', '-s', 'user', '--trust',
      '-e', `AGENTISTICS_API=${apiUrl}`,
      MCP_SERVER_NAME,
      launch.command, ...launch.args,
    ],
    { stdout: 'pipe', stderr: 'pipe' },
  )
  await proc.exited
}

export const geminiDriver: ChatDriver = {
  id: 'gemini',

  isAvailable() {
    return geminiIsAvailable()
  },

  authReady() {
    return existsSync(GEMINI_OAUTH_PATH)
  },

  setup: {
    installCmd: 'npm i -g @google/gemini-cli',
    loginCmd: 'gemini',
    docUrl: 'https://goo.gle/gemini-cli',
    note: 'Free-tier access has been discontinued for some accounts and migrated to Antigravity (https://antigravity.google). If you receive an IneligibleTierError at runtime, visit the Antigravity link to check your account eligibility.',
  },

  async ensureMcp(port: number) {
    await ensureGeminiMcp(port)
  },
}
