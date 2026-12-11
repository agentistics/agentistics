/**
 * mcp-harness-web.ts — the `/api/mcp/*` routes when they are about OpenCode or Hermes.
 *
 * `harness` absent or `claude` is the Claude panel, handled by the caller; this module is asked first and answers
 * `null` for it. The paths are the same ones, so the same capability gate (`mcpAdmin`, `localShell`) applies.
 */
import { readProcArgv } from './mcp-admin'
import { CANONICAL_MCP_NAME } from './mcp-launch'
import { checkManagedMcp, defaultMcpHarnessIo, installManagedMcp, listManagedMcp, removeManagedMcp, replaceManagedMcp, type McpHarnessIo } from './mcp-harness'
import { isManagedMcpHarness, type ManagedMcpHarness } from './mcp-harness-config'
import { checkStdio } from './mcp-check'
import type { McpScope } from './mcp-config'

export interface McpHarnessBody {
  harness?: unknown
  paste?: string
  name?: string
  scope?: string
  projectPath?: string
  lang?: string
}

export type McpHarnessRoute = 'servers' | 'check' | 'install' | 'remove' | 'replace'

export interface McpHarnessAnswer { status: number; body: unknown }

const answer = (body: unknown, status = 200): McpHarnessAnswer => ({ status, body })

/** `null` = not about a managed assistant: the Claude routes answer. */
export async function handleManagedMcp(
  route: McpHarnessRoute, input: McpHarnessBody, io: McpHarnessIo = defaultMcpHarnessIo(readProcArgv),
): Promise<McpHarnessAnswer | null> {
  const raw = input.harness
  if (raw === undefined || raw === null || raw === '' || raw === 'claude') return null
  if (!isManagedMcpHarness(raw)) return answer({ ok: false, message: 'unknown harness' }, 400)
  const harness: ManagedMcpHarness = raw
  const lang = input.lang === 'pt' ? 'pt' as const : 'en' as const

  if (route === 'servers') return answer(await listManagedMcp(io, harness, input.projectPath))
  if (route === 'check') {
    if (input.name === CANONICAL_MCP_NAME) {
      // Handed to every session by agentistics itself, so it is checked as launched, not through the assistant.
      const own = (await listManagedMcp(io, harness, input.projectPath)).servers.find(s => s.builtin)!
      const r = own.command ? await checkStdio(own.command, own.args ?? [], own.projectPath) : { outcome: 'uncheckable' as const }
      return answer({ ok: true, ...r })
    }
    const r = await checkManagedMcp(io, harness, input.name ?? '', input.scope ?? '', input.projectPath)
    return r ? answer({ ok: true, ...r }) : answer({ ok: false, message: 'unknown server' }, 404)
  }

  const scope = input.scope
  if (scope !== 'user' && scope !== 'project' && scope !== 'local') return answer({ ok: false, message: 'bad scope' }, 400)
  const target = {
    harness, scope: scope as McpScope, lang,
    ...(input.projectPath ? { projectPath: input.projectPath } : {}),
  }
  if (route === 'install') {
    return answer(await installManagedMcp(io, { ...target, paste: input.paste ?? '', ...(input.name ? { name: input.name } : {}) }))
  }
  if (route === 'replace') {
    return answer(await replaceManagedMcp(io, { ...target, name: input.name ?? '', paste: input.paste ?? '' }))
  }
  return answer(await removeManagedMcp(io, { ...target, name: input.name ?? '' }))
}
