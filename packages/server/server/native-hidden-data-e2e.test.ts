import { expect, test } from 'bun:test'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Owner, 2026-12-01: the native harness is OFF and not visible. `/api/data` is what the web, the MCP,
 * the VS Code extension and the TUI all read, so the scrub has to happen in the SERVER — an old native
 * record the consolidate store still holds must not reach any of them. The provider flag is ON here,
 * so the central switch (`NATIVE_HARNESS_ENABLED`) is the only thing hiding it: flip it and this fails.
 * Out of process: `config.ts` resolves HOME / AGENTISTICS_DIR once at load.
 */
const SERVER_DIR = import.meta.dir

const meta = (id: string, harness: string) => ({
  session_id: id, harness, project_path: '/work/demo', start_time: '2026-11-29T10:00:00.000Z', end_time: '2026-11-29T11:00:00.000Z',
  user_message_count: 3, assistant_message_count: 5, tool_counts: {}, tool_output_tokens: {}, agent_file_reads: {}, languages: [],
  git_commits: 0, git_pushes: 0, input_tokens: 100, output_tokens: 50, first_prompt: 'x', user_interruptions: 0, user_response_times: [], tool_errors: 0,
})

test('/api/data leaves an old native session and the harness entry out, keeping every other harness', async () => {
  const home = await mkdtemp(join(tmpdir(), 'agentop-native-data-'))
  const data = join(home, '.agentistics')
  await mkdir(join(data, 'sessions', 'codex'), { recursive: true })
  await writeFile(join(data, 'preferences.json'), JSON.stringify({ archiveMode: 'consolidate' }))
  await writeFile(join(data, 'sessions', 'codex', 'c-1.json'), JSON.stringify(meta('c-1', 'codex')))
  // An OLD native record, in the store's flat root, from a build that wrote one.
  await writeFile(join(data, 'sessions', 'ses_old.json'), JSON.stringify(meta('ses_old', 'agentistics')))
  const script = `
    // The ENGINE answers one recorded native session: the data build must still read it for totals
    // while the surface is off (the \`forTotals\` branch).
    const { mock } = await import('bun:test')
    const enginePath = ${JSON.stringify(join(SERVER_DIR, 'engine/load.ts'))}
    const real = await import(enginePath)
    const facts = { sessionId: 'ses_engine', title: 'Engine native', cwd: '/work/demo', workspaceRoot: '/work/demo', status: 'idle', provider: 'p', model: 'claude-sonnet-4-6', createdAt: '2026-11-29T10:00:00.000Z', updatedAt: '2026-11-29T11:00:00.000Z', messageCount: 2, runCount: 1, models: [{ model: 'claude-sonnet-4-6', provider: 'p', responses: 1, input: 7, output: 3, cacheRead: 0, cacheWrite: 0, partial: false, statedUSD: null }], runs: [{ startedAt: '2026-11-29T10:00:00.000Z', status: 'completed' }] }
    mock.module(enginePath, () => ({ ...real, engineFetch: async p => p === '/api/runtime/sessions/facts' ? new Response(JSON.stringify({ sessions: [facts] })) : null }))
    const { buildApiResponse } = await import(${JSON.stringify(join(SERVER_DIR, 'data.ts'))})
    const d = await buildApiResponse()
    const { loadConversations } = await import(${JSON.stringify(join(SERVER_DIR, 'sessions/conversations.ts'))})
    // RE-QA r3 R2: a project tag's totals include the hidden spend, through the real route.
    const { localTagStore } = await import(${JSON.stringify(join(SERVER_DIR, 'tags-local-store.ts'))})
    const { handleTags } = await import(${JSON.stringify(join(SERVER_DIR, 'tags-handlers.ts'))})
    const tag = await localTagStore.createTag({ name: 'demo', sources: [{ type: 'project', value: '/work/demo' }] })
    const byHarness = await localTagStore.createTag({ name: 'claude', sources: [{ type: 'harness', value: 'claude' }] })
    const tagList = await (await handleTags(new Request('http://x/api/tags'))).json()
    const tagOne = await (await handleTags(new Request('http://x/api/tags/' + tag._id))).json()
    const tags = { list: tagList.tags.find(t => t._id === tag._id).aggregate, harnessTag: tagList.tags.find(t => t._id === byHarness._id).aggregate, one: tagOne }
    console.log(JSON.stringify({ tags, harnesses: d.harnesses, sessions: d.sessions.map(s => [s.session_id, s.harness ?? 'claude']), history: await loadConversations(), historicalUsage: d.historicalUsage, projects: d.projects }))
  `
  const proc = Bun.spawn([process.execPath, '-e', script], {
    env: { ...process.env, HOME: home, AGENTISTICS_DIR: data, AGENTISTICS_PROVIDER: '1' },
    stdout: 'pipe', stderr: 'pipe',
  })
  const out = await new Response(proc.stdout).text()
  const err = await new Response(proc.stderr).text()
  if ((await proc.exited) !== 0) throw new Error(`script failed: ${err.trim().split('\n').slice(-8).join(' | ')}`)
  const r = JSON.parse(out.trim().split('\n').filter(Boolean).at(-1) ?? '{}') as { harnesses: string[]; sessions: [string, string][] }
  expect(r.sessions).toContainEqual(['c-1', 'codex'])
  expect(r.harnesses).toContain('codex')
  expect(r.harnesses).not.toContain('agentistics')
  expect(r.sessions.some(([, h]) => h === 'agentistics')).toBe(false)
  expect(r.sessions.some(([id]) => id === 'ses_old')).toBe(false)
  expect(JSON.stringify((r as any).history)).not.toContain('ses_old')
  expect(JSON.stringify((r as any).history)).not.toContain('agentistics')
  expect(JSON.stringify((r as any).projects)).not.toContain('ses_old')
  expect((r as any).historicalUsage.map((h: { input_tokens: number }) => h.input_tokens).sort((a: number, b: number) => a - b)).toEqual([7, 100])
  expect(r.sessions.some(([id]) => id === 'ses_engine')).toBe(false)
  expect(JSON.stringify(r)).not.toContain('Engine native')
  // c-1 (150 tokens) + the stored native record (150) + the engine's one (10).
  const t = (r as any).tags
  const sum = (b: { input: number; output: number; cacheRead: number; cacheWrite: number }) => b.input + b.output + b.cacheRead + b.cacheWrite
  expect(sum(t.list.tokens)).toBe(310)
  expect(t.list.sessions).toBe(1)
  expect(sum(t.one.tag.aggregate.tokens)).toBe(310)
  expect(t.one.stats.projects).toMatchObject([{ key: '/work/demo', sessions: 1, tokens: 310 }])
  expect(t.one.stats.projects[0].costUSD).toBeCloseTo(t.list.costUSD)
  expect(t.one.stats.daily).toMatchObject([{ date: '2026-11-29', sessions: 1, tokens: 310 }])
  expect(t.one.stats.harnesses.map((h: { key: string }) => h.key)).toEqual(['codex'])
  expect(sum(t.harnessTag.tokens)).toBe(0)
  expect(JSON.stringify(t)).not.toContain('agentistics')
}, 90000)
