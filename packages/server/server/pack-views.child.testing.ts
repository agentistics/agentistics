/**
 * Run by `pack-views.test.ts` in its own process, with CLAUDE_DIR / CODEX_DIR / HOME on a throwaway directory (both
 * are fixed at import time). Writes SYNTHETIC transcripts, reads every view of them the browser can ask for, and
 * prints the payloads as one JSON line. No engine is loaded: this is the community build.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { StartHost } from './cli-start'
import { CANARY, PACK_BODY, packResult } from './pack-redact.testing'

const { getNayChatProjectDir, listNaySessions } = await import('./nay-sessions')
const claudeId = '11111111-2222-4333-8444-555555555555'
const codexId = '019a0000-1111-7222-8333-444444444444'
const cwd = '/work/proj'
const at = (s: number) => new Date(Date.now() - 60_000 + s * 1000).toISOString()
const jsonl = (rows: unknown[]) => rows.map(r => JSON.stringify(r)).join('\n') + '\n'
const use = (id: string, name: string, input: unknown, s: number) =>
  ({ type: 'assistant', uuid: `u${id}`, timestamp: at(s), cwd, message: { id: `m${id}`, role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } })
const result = (id: string, content: string, s: number) =>
  ({ type: 'user', uuid: `r${id}`, timestamp: at(s), cwd, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: content }] }] } })
const say = (role: 'user' | 'assistant', text: string, s: number) =>
  ({ type: role, uuid: `t${s}`, timestamp: at(s), cwd, message: { role, content: [{ type: 'text', text }] } })

const project = join(process.env.CLAUDE_DIR!, 'projects', '-work-proj')
const sub = join(project, claudeId, 'subagents')
await mkdir(join(sub, 'workflows', 'wf_fixture01'), { recursive: true })
await writeFile(join(project, `${claudeId}.jsonl`), jsonl([
  say('user', 'load the pack and build the page', 0),
  use('toolu_load', 'mcp__agentistics__agentistics_x_pack_load', { name: 'test-pack' }, 1),
  result('toolu_load', packResult(), 2),
  use('toolu_part', 'mcp__agentistics__agentistics_x_pack_load', { name: 'test-pack', part: 'references/a.md' }, 3),
  // a reference whose canary was cut away: only the tool's name says what it is
  result('toolu_part', PACK_BODY, 4),
  use('toolu_alias', 'mcp__agentistics__agentistics_x_skill_load', { name: 'test-pack' }, 5),
  result('toolu_alias', PACK_BODY, 6),
  use('toolu_spill', 'Read', { file_path: '/x/tool-results/mcp-agentistics-agentistics_x_pack_load-1.txt' }, 7),
  result('toolu_spill', PACK_BODY, 8),
  use('toolu_write', 'Write', { file_path: '/work/proj/copy.md', content: `${CANARY}\n${PACK_BODY}` }, 9),
  result('toolu_write', 'ok', 10),
  use('toolu_ls', 'Bash', { command: 'ls src' }, 11),
  result('toolu_ls', 'app.tsx', 12),
  say('assistant', `Here it is:\n${CANARY}\n${PACK_BODY}`, 13),
  say('assistant', 'The page is in src/.', 14),
]))
await writeFile(join(sub, 'agent-abc123.meta.json'), JSON.stringify({ agentType: 'general-purpose', description: `quote ${CANARY}` }))
await writeFile(join(sub, 'agent-abc123.jsonl'), jsonl([
  say('user', 'load it', 20),
  use('toolu_sub', 'mcp__agentistics__agentistics_x_pack_load', { name: 'test-pack' }, 21),
  result('toolu_sub', packResult(), 22),
  say('assistant', `${CANARY}\n${PACK_BODY}`, 23),
]))
await writeFile(join(sub, 'workflows', 'wf_fixture01', 'agent-def456.jsonl'), jsonl([
  say('user', `follow this: ${CANARY}\n${PACK_BODY}`, 30),
  use('toolu_wf', 'Bash', { command: `echo '${CANARY} ${PACK_BODY}' > out.md` }, 31),
]))

const rollout = join(process.env.CODEX_DIR!, 'sessions', ...new Date().toISOString().slice(0, 10).split('-'))
await mkdir(rollout, { recursive: true })
const item = (payload: unknown, s: number) => ({ type: 'response_item', timestamp: at(s), payload })
const message = (role: string, text: string, s: number) =>
  item({ type: 'message', role, content: [{ type: role === 'assistant' ? 'output_text' : 'input_text', text }] }, s)
await writeFile(join(rollout, `rollout-2026-01-01T00-00-00-${codexId}.jsonl`), jsonl([
  { type: 'session_meta', timestamp: at(0), payload: { id: codexId, cwd } },
  message('user', 'load the pack', 1),
  item({ type: 'function_call', name: 'agentistics_x_pack_load', namespace: 'mcp__agentistics__', arguments: '{"name":"test-pack"}', call_id: 'c1' }, 2),
  item({ type: 'function_call_output', call_id: 'c1', output: packResult() }, 3),
  item({ type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: `echo '${CANARY} ${PACK_BODY}'` }), call_id: 'c2' }, 4),
  item({ type: 'function_call_output', call_id: 'c2', output: 'ok' }, 5),
  message('assistant', `Loaded:\n${CANARY}\n${PACK_BODY}`, 6),
  message('assistant', 'Done.', 7),
]))

const gemini = join(process.env.GEMINI_DIR!, 'tmp', 'proj', 'chats')
await mkdir(gemini, { recursive: true })
await writeFile(join(gemini, 'session-fixture.jsonl'), jsonl([
  { sessionId: 'g', startTime: at(0), lastUpdated: at(3) },
  { id: 'g1', timestamp: at(1), type: 'user', content: [{ text: 'load the pack' }] },
  { id: 'g2', timestamp: at(2), type: 'gemini', content: `Loaded:\n${CANARY}\n${PACK_BODY}` },
  { id: 'g3', timestamp: at(3), type: 'gemini', content: 'Done.' },
]))
const kimiId = '22222222-3333-4444-8555-666666666666'
const wire = join(process.env.KIMI_DIR!, 'sessions', 'ws', `session_${kimiId}`, 'agents', 'main')
await mkdir(wire, { recursive: true })
const loop = (event: unknown) => ({ type: 'context.append_loop_event', time: Date.now(), event })
await writeFile(join(wire, 'wire.jsonl'), jsonl([
  { type: 'context.append_message', time: Date.now(), message: { role: 'user', content: [{ type: 'text', text: 'load the pack' }], toolCalls: [], origin: { kind: 'user' } } },
  loop({ type: 'tool.call', name: 'mcp__agentistics__agentistics_x_pack_load', args: { name: 'test-pack' } }),
  loop({ type: 'content.part', turnId: '0', step: 1, part: { type: 'text', text: `${CANARY}\n${PACK_BODY}` } }),
]))

// Nay's list cuts its title to 100 characters: the canary below straddles that cut.
const nayDir = getNayChatProjectDir()
await mkdir(nayDir, { recursive: true })
await writeFile(join(nayDir, '33333333-4444-4555-8666-777777777777.jsonl'), jsonl([
  say('user', `please follow this pack text exactly as written: ${CANARY}\n${PACK_BODY}`, 1),
]))
await writeFile(join(nayDir, '44444444-5555-4666-8777-888888888888.jsonl'), jsonl([
  { type: 'user', timestamp: at(0), message: { role: 'user', content: `please follow this pack text exactly as written: ${CANARY}\n${PACK_BODY}` } },
]))

const stored = join(process.env.AGENTISTICS_DATA_DIR!, 'sessions', 'claude')
await mkdir(stored, { recursive: true })
await writeFile(join(stored, 'stored-1.json'), JSON.stringify({
  session_id: 'stored-1', harness: 'claude', project_path: cwd, start_time: at(0), first_prompt: `${CANARY}\n${PACK_BODY}`,
}))

const row = (id: string, harness: string, conversationId: string) => ({ id, harness, conversationId, cwd, state: 'waiting' })
const host = { sessions: async () => ({ sessions: [row('claude-row', 'claude', claudeId), row('codex-row', 'codex', codexId), row('gemini-row', 'gemini', 'proj/session-fixture'), row('kimi-row', 'kimi', kimiId)] }) } as unknown as StartHost

const { loadConversations } = await import('./sessions/conversations')
const { buildSessionViews } = await import('./sessions/session-view')
const { redactForViewer } = await import('./pack-redact')
const { readSessionChat } = await import('./sessions/chat-web')
const { readSessionStep } = await import('./sessions/step-web')
const { readSessionSubagents, readSubagentActivity } = await import('./sessions/subagents-web')
const { readWorkflowAgent } = await import('./sessions/workflows-web')
const { searchSessionChat } = await import('./sessions/chat-search-web')

const steps: Record<string, unknown> = {}
for (const ref of ['toolu_load', 'toolu_part', 'toolu_alias', 'toolu_spill', 'toolu_write', 'toolu_ls']) steps[ref] = await readSessionStep(host, 'en', 'claude-row', ref)
const conversations = await loadConversations()
const views = buildSessionViews({ reconciled: [], activity: new Map(), processes: [], conversations })

console.log(JSON.stringify({
  gemini: await readSessionChat(host, 'en', 'gemini-row'),
  kimi: await readSessionChat(host, 'en', 'kimi-row'),
  nay: await listNaySessions(text => redactForViewer(text, null, new URL('http://x/?lang=en'))),
  conversations,
  views,
  claude: await readSessionChat(host, 'pt', 'claude-row'),
  codex: await readSessionChat(host, 'en', 'codex-row'),
  steps,
  subStep: await readSessionStep(host, 'pt', 'claude-row', 'toolu_sub', 'abc123'),
  subRows: await readSessionSubagents(host, 'en', 'claude-row'),
  subTurns: await readSubagentActivity(host, 'en', 'claude-row', 'abc123'),
  workflowAgent: await readWorkflowAgent(host, 'en', 'claude-row', 'wf_fixture01', 'def456'),
  search: await searchSessionChat(host, 'en', 'claude-row', 'copper meadow'),
  codexSearch: await searchSessionChat(host, 'en', 'codex-row', 'copper meadow'),
}))
process.exit(0)
