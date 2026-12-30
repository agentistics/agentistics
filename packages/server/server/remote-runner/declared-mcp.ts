/**
 * remote-runner/declared-mcp.ts — the MCP servers the HARNESS declares for this workspace, read from its own configuration.
 *
 * §3.3 says a child beyond "the harness and its MCPs" is activity. The MCPs are whatever the harness is configured to launch —
 * the user's, the repository's (`.mcp.json`), a project's `npx @playwright/mcp` — not a short fixed list of ours. Claude Code:
 * `<workDir>/.mcp.json`, `~/.claude.json` (global and per-project `mcpServers`), `~/.claude/settings.json`. Gemini CLI:
 * `~/.gemini/settings.json` and `<workDir>/.gemini/settings.json`. Only the launch line (command + args) is read; `env` (where
 * a server's own keys live) is never looked at, and nothing here is logged.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { declaredMcpTokens } from './proc-tree'

type Servers = Record<string, { command?: unknown; args?: unknown }>
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)

/** PURE: configuration documents → the identifying tokens of every declared server. */
export function mcpTokensFromConfigs(docs: readonly unknown[], workDir: string): string[] {
  const out = new Set<string>()
  const take = (servers: unknown) => {
    if (!isObj(servers)) return
    for (const v of Object.values(servers as Servers)) if (isObj(v)) for (const t of declaredMcpTokens(v)) out.add(t)
  }
  for (const d of docs) {
    if (!isObj(d)) continue
    take(d.mcpServers)
    if (isObj(d.projects) && isObj(d.projects[workDir])) take((d.projects[workDir] as Record<string, unknown>).mcpServers)
  }
  return [...out].sort()
}

const readDocs = (files: string[], read: (p: string) => string): unknown[] => {
  const docs: unknown[] = []
  for (const f of files) {
    try { docs.push(JSON.parse(read(f))) } catch { /* absent or not JSON: nothing declared there */ }
  }
  return docs
}

/**
 * Every declared server's token (`all`), and the ones the REPOSITORY declares (`repo`: files inside the work dir, which the person
 * did not write — their CPU is judged, see `MCP_CPU_MAX`). The user's own and global servers are in `all` only.
 */
export function readDeclaredMcpSplit(home: string, workDir: string, read: (p: string) => string = p => readFileSync(p, 'utf8')): { all: string[]; repo: string[] } {
  const repoFiles = [join(workDir, '.mcp.json'), join(workDir, '.gemini', 'settings.json')]
  const userFiles = [join(home, '.claude.json'), join(home, '.claude', 'settings.json'), join(home, '.gemini', 'settings.json')]
  const repo = mcpTokensFromConfigs(readDocs(repoFiles, read), workDir)
  return { all: mcpTokensFromConfigs([...readDocs(repoFiles, read), ...readDocs(userFiles, read)], workDir), repo }
}

export const readDeclaredMcp = (home: string, workDir: string, read?: (p: string) => string): string[] => readDeclaredMcpSplit(home, workDir, read).all
