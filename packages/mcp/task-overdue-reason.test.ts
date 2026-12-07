import { expect, test } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { gitTestEnv } from '../core/src/gitTestEnv'

// OVERDUE.REACAO: the MCP forwards `reason`, asks for `?overdue=1`, and hands a refusal back with its code and sentence.
test('task_edit and task_subtask forward the reason; the overdue filter and the refusal reach the caller', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-overdue-'))
  const seen: Array<{ path: string; body?: Record<string, unknown> }> = []
  const sentence = 'This date has passed: send `reason`.'
  const api = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
    const url = new URL(req.url)
    if (!url.pathname.startsWith('/api/tasks')) return Response.json({})
    const body = req.method === 'POST' ? await req.json() as Record<string, unknown> : undefined
    seen.push({ path: url.pathname + url.search, ...(body ? { body } : {}) })
    if (body && body.dueDate && !body.reason) {
      return Response.json({ ok: false, error: 'overdue_needs_reason', code: 'overdue_needs_reason', sentence, message: sentence }, { status: 422 })
    }
    return Response.json({ ok: true })
  } })
  const transport = new StdioClientTransport({ command: process.execPath, args: [join(import.meta.dir, 'agentistics-mcp.ts')],
    env: { ...gitTestEnv(), HOME: dir, AGENTISTICS_DIR: dir, AGENTISTICS_API: `http://127.0.0.1:${api.port}` } as Record<string, string>, stderr: 'pipe' })
  const client = new Client({ name: 'overdue-test', version: '1.0' })
  const call = async (name: string, args: Record<string, unknown>) => {
    seen.length = 0
    const out = await client.callTool({ name, arguments: args })
    return (out.content as Array<{ text: string }>)[0]!.text
  }
  try {
    await client.connect(transport)
    await call('agentistics_task_edit', { ref: 't1', dueDate: '2099-01-01', reason: 'vendor' })
    expect(seen.map(s => s.body?.reason)).toEqual(['vendor'])
    await call('agentistics_task_subtask', { ref: 't1', id: 's1', dueDate: '2099-01-01', reason: 'regression' })
    expect(seen.map(s => s.body?.reason)).toEqual(['regression'])
    const refused = await call('agentistics_task_edit', { ref: 't1', dueDate: '2099-01-01' })
    expect(refused).toContain('overdue_needs_reason')
    expect(refused).toContain(sentence)
    await call('agentistics_tasks', { overdue: true })
    expect(seen.map(s => s.path)).toEqual(['/api/tasks?overdue=1'])
  } finally { await client.close(); api.stop(true) }
})
