/**
 * Codex driver for the Nay chat catalog: availability, sign-in state, setup guidance and MCP registration.
 */

import path from 'node:path'
import { agentisticsMcpLaunch } from '../mcp-launch'
import { existsSync } from 'node:fs'
import { mcpTargetPath } from '../mcp-targets'
import { HOME_DIR } from '../config'
import { mayRegisterHarnessMcp } from '../mcp-registration'
import type { ChatDriver } from './types'
import { findCli } from './cli-detect'

const CODEX_CONFIG_PATH = mcpTargetPath('codex', HOME_DIR)
const CODEX_AUTH_PATH = path.join(HOME_DIR, '.codex', 'auth.json')
const MCP_SERVER_NAME = 'agentistics'

function codexIsAvailable(): boolean {
  return findCli('codex')
}

/**
 * Read ~/.codex/config.toml as raw text.
 * Returns empty string if missing or unreadable.
 */
async function readCodexConfig(): Promise<string> {
  try {
    return await Bun.file(CODEX_CONFIG_PATH).text()
  } catch {
    return ''
  }
}

/**
 * Register the agentistics MCP server for Codex via `codex mcp add`.
 * Idempotent — skips if already registered with the same URL and script path.
 *
 * Codex writes MCP servers to ~/.codex/config.toml under [mcp_servers.<name>].
 * We check the raw TOML for the AGENTISTICS_API URL and script path to avoid
 * re-registering on every server restart.
 */
async function ensureCodexMcp(port: number): Promise<void> {
  if (!mayRegisterHarnessMcp(port)) return
  const apiUrl = `http://localhost:${port}`
  // `agentop mcp` on an installed binary, the script in a checkout — see `mcp-launch.ts`.
  const launch = agentisticsMcpLaunch()

  // Quick idempotency check: if the URL and every piece of the launch already appear in the
  // config, skip re-registration (same approach as registerMcpGlobally for Claude).
  const rawConfig = await readCodexConfig()
  const urlOk = rawConfig.includes(apiUrl)
  const launchOk = [launch.command, ...launch.args].every(part => rawConfig.includes(part))
    && !(launch.command !== 'bun' && rawConfig.includes('agentistics-mcp.ts'))
  if (urlOk && launchOk) return

  // A stale entry (the old script path) is removed first, so the add below cannot collide with it.
  if (rawConfig.includes(`mcp_servers.${MCP_SERVER_NAME}`)) {
    await Bun.spawn(['codex', 'mcp', 'remove', MCP_SERVER_NAME], { stdout: 'pipe', stderr: 'pipe' }).exited
  }

  // Use the Codex CLI to add at user scope
  const proc = Bun.spawn(
    [
      'codex', 'mcp', 'add',
      '--env', `AGENTISTICS_API=${apiUrl}`,
      MCP_SERVER_NAME,
      '--', launch.command, ...launch.args,
    ],
    { stdout: 'pipe', stderr: 'pipe' },
  )
  await proc.exited
}

export const codexDriver: ChatDriver = {
  id: 'codex',

  isAvailable() {
    return codexIsAvailable()
  },

  authReady() {
    return existsSync(CODEX_AUTH_PATH)
  },

  setup: {
    installCmd: 'npm i -g @openai/codex',
    loginCmd: 'codex login',
    docUrl: 'https://github.com/openai/codex',
  },

  async ensureMcp(port: number) {
    await ensureCodexMcp(port)
  },
}
