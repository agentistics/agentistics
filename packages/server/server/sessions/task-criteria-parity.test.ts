import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { AGENT_TOOL_NAMES, AGENT_TOOL_POLICY } from '@agentistics/core'
import { routeCapability } from '../capability-guard'

/**
 * B.2 S1 — AC-16a: `agentistics_task_criteria` exists as HTTP route, MCP tool and CLI verb `agentop task criteria`, and the
 * three reach the ONE door (`taskCriteria`). The catalogue row of this repo is the agent tool policy (its lint pins the
 * routes the handler calls to the same capability `capability-guard.ts` gives them).
 */
const SERVER = join(import.meta.dir, '..')
const read = (rel: string) => readFileSync(join(SERVER, rel), 'utf8')

describe('AC-16a: one door, three surfaces', () => {
  test('MCP: the tool is declared, handled, and listed in the policy table with the routes it calls', () => {
    const mcp = readFileSync(join(SERVER, '..', '..', 'mcp', 'agentistics-mcp.ts'), 'utf8')
    expect(mcp).toContain('name: "agentistics_task_criteria"')
    expect(mcp).toContain('case "agentistics_task_criteria":')
    expect(AGENT_TOOL_NAMES).toContain('agentistics_task_criteria')
    expect(AGENT_TOOL_POLICY.agentistics_task_criteria.routes).toEqual(['GET /api/tasks/:ref/criteria', 'POST /api/tasks/:ref/criteria'])
    expect(AGENT_TOOL_POLICY.agentistics_task_criteria.capability).toBe('localShell')
  })
  test('HTTP: the route is registered BEFORE the generic /api/tasks/<ref> GET and calls taskCriteria; the guard gives it localShell', () => {
    const index = read('index.ts')
    const route = index.indexOf('/^\\/api\\/tasks\\/([^/]+)\\/criteria$/')
    const generic = index.indexOf("if (url.pathname.startsWith('/api/tasks/') && req.method === 'GET')")
    expect(route).toBeGreaterThan(0)
    expect(route).toBeLessThan(generic)
    expect(index.slice(route, route + 3000)).toContain('taskCriteria(')
    expect(routeCapability('/api/tasks/t-1/criteria')).toBe('localShell')
  })
  test('HTTP: criteria refusals answer 422 on the task and subtask status routes', () => {
    const index = read('index.ts')
    expect((index.match(/'criteria_unverified'/g) ?? []).length).toBeGreaterThanOrEqual(3)
  })
  test('CLI: `agentop task criteria` dispatches to runCriteria, which calls taskCriteria', () => {
    const cli = read('sessions/cli-task.ts')
    expect(cli).toContain("if (argv[0] === 'criteria') return await runCriteria(argv.slice(1))")
    expect(cli.slice(cli.indexOf('export async function runCriteria'))).toContain('taskCriteria(')
  })
  test('engine board: criteria refusals map to 422 for the engine caller', () => {
    const eb = read('engine/engine-board.ts')
    expect(eb).toContain("'criteria_open'")
    expect(eb).toContain("'criteria_unverified'")
  })
})
