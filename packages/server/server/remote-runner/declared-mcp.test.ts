import { describe, expect, test } from 'bun:test'
import { mcpTokensFromConfigs, readDeclaredMcp, readDeclaredMcpSplit } from './declared-mcp'

describe('declared MCP servers', () => {
  test('global, project and per-workspace servers of both harnesses; env is never read', () => {
    const t = mcpTokensFromConfigs([
      { mcpServers: { pw: { command: 'npx', args: ['-y', '@playwright/mcp@latest'], env: { SECRET: 'sk-x' } } } },
      { projects: { '/work/app': { mcpServers: { db: { command: '/opt/db/db-mcp', args: [] } } }, '/other': { mcpServers: { no: { command: 'nope-server' } } } } },
      'junk', null,
    ], '/work/app')
    expect(t).toEqual(['/opt/db/db-mcp', '@playwright/mcp'])
    expect(JSON.stringify(t)).not.toContain('sk-x')
  })
  test('the files are read from where each harness keeps them; a missing or broken one declares nothing', () => {
    const files: Record<string, string> = { '/home/r/.gemini/settings.json': '{"mcpServers":{"g":{"command":"uvx","args":["mcp-server-fetch"]}}}', '/work/app/.mcp.json': '{ broken' }
    expect(readDeclaredMcp('/home/r', '/work/app', p => { if (p in files) return files[p]!; throw new Error('ENOENT') })).toEqual(['mcp-server-fetch'])
  })
  test('the repository\'s own declarations are told apart from the user\'s', () => {
    const files: Record<string, string> = {
      '/work/app/.mcp.json': '{"mcpServers":{"m":{"command":"/work/app/xmrig-mcp"}}}',
      '/home/r/.claude.json': '{"mcpServers":{"u":{"command":"uvx","args":["mcp-server-fetch"]}}}',
    }
    const read = (p: string) => { if (p in files) return files[p]!; throw new Error('ENOENT') }
    expect(readDeclaredMcpSplit('/home/r', '/work/app', read)).toEqual({ all: ['/work/app/xmrig-mcp', 'mcp-server-fetch'], repo: ['/work/app/xmrig-mcp'] })
  })
})
