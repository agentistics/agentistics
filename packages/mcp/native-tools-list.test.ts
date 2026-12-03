import { expect, test } from 'bun:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { HARNESS_ORDER } from '@agentistics/core'

test('actual MCP tools/list never advertises the disabled harness, with an available runtime', async () => {
  const api = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch(req) {
    return Response.json(new URL(req.url).pathname === '/api/engine'
      ? { present: true, nativeExperimental: true, manifest: { provides: { nativeRuntime: true } } }
      : { tools: [] })
  } })
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [process.env.AGENTISTICS_MCP_ENTRY ?? `${import.meta.dir}/agentistics-mcp.ts`],
    env: { ...process.env, AGENTISTICS_API: `http://127.0.0.1:${api.port}` } as Record<string, string>,
    stderr: 'pipe',
  })
  const client = new Client({ name: 'native-hidden-qa', version: '1' })
  try {
    await client.connect(transport)
    const { tools } = await client.listTools()
    const sessions = tools.find(t => t.name === 'agentistics_sessions')!
    expect((sessions.inputSchema.properties!.harness as any).enum).toEqual(['all', ...HARNESS_ORDER])
    const inspect = (value: unknown) => {
      if (!value || typeof value !== 'object') return
      if (Array.isArray(value)) { for (const v of value) inspect(v); return }
      const obj = value as Record<string, unknown>
      if (Array.isArray(obj.enum)) expect(obj.enum).not.toContain('agentistics')
      for (const v of Object.values(obj)) inspect(v)
    }
    for (const tool of tools) inspect(tool.inputSchema)
    console.log(`tools/list: ${tools.length} tools; sessions harness enum=${JSON.stringify((sessions.inputSchema.properties!.harness as any).enum)}; entry=${process.env.AGENTISTICS_MCP_ENTRY ?? 'source'}`)
  } finally { await client.close(); api.stop(true) }
}, 20000)
