/** Child-process fixture: real HTTP routes and composite routing, an in-memory protocol driver. */
import { mock } from 'bun:test'
import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { structuredRegistry, type StructuredSession, type StructuredSpawn, type HarnessChatDelta, type StructuredExit } from '@agentistics/engine-api'
import { withStructured } from '../sessions/structured-backend'
import { tmuxBackend } from '../sessions/backend-tmux'
import { __setSessionBackendForTest } from '../sessions'
import { addSession, patchSession } from '../sessions/registry'
import * as pollers from '../sessions/sessions-host'

// Keep the production hub/filter: inject an external row at the process-poller boundary.
const create = pollers.createSessionsPoller
mock.module('../sessions/sessions-host', () => ({ ...pollers, createSessionsPoller: (...args: Parameters<typeof create>) => {
  const real = create(...args)
  return { poll: async () => {
    const snap = await real.poll()
    const row = snap.sessions[0]
    return row ? { ...snap, sessions: [...snap.sessions, { ...row, id: 'external:public-fixture', status: 'external', label: 'external-secret-fixture', pid: 2147483647 }] } : snap
  } }
} }))

// A terminal session inherited from a local profile. Its isolated tmux socket belongs to this test.
await addSession({ id: 'terminal-fixture', harness: 'claude', cwd: process.env.PUBLIC_CHAT_WORK!, createdAt: new Date().toISOString() })
await tmuxBackend.spawn({ id: 'terminal-fixture', cwd: process.env.PUBLIC_CHAT_WORK!, argv: ['claude'] })

const reg = structuredRegistry([{
  id: 'claude-stream-json', status: 'ready', harnesses: ['claude'], note: 'HTTP test fixture',
  declares: () => ({
    assignId: { via: 'fixture' }, resume: { via: 'fixture' }, model: { absent: 'fixture' }, effort: { absent: 'fixture' },
    mcp: { absent: 'fixture' }, instructions: { channel: 'protocol', via: 'fixture' }, live: { via: 'fixture' },
    permissions: { absent: 'fixture' }, questions: { absent: 'fixture' }, cancel: { via: 'fixture' },
  }),
  async start(req: StructuredSpawn) {
    const conversation = req.resumeId ?? req.conversationId ?? req.id
    const turns: Array<{ role: 'user' | 'assistant'; text: string }> = []
    const subs = new Set<(d: HarnessChatDelta) => void>()
    const exits = new Set<(e: StructuredExit) => void>()
    let ended = false
    const dir = join(process.env.HOME!, '.claude', 'projects', req.cwd.replace(/[^a-zA-Z0-9]/g, '-'))
    mkdirSync(dir, { recursive: true })
    const session: StructuredSession = {
      id: req.id, harness: req.harness, driver: 'claude-stream-json',
      conversationId: () => conversation, activity: () => ended ? 'exited' : 'waiting', attention: () => null,
      screen: () => ['fixture ready', '> '], lastActivityMs: () => Date.now(),
      prompt(text) {
        appendFileSync(process.env.PUBLIC_CHAT_RECEIVED!, text + '\n')
        // `bulk N`: one prompt that leaves N more turns behind, for a conversation longer than the view's window.
        const bulk = Number(/^bulk (\d+)$/.exec(text)?.[1] ?? 0)
        const said = [['user', text], ['assistant', 'fixture reply'], ...Array.from({ length: bulk }, (_, i) => [i % 2 ? 'assistant' : 'user', `line ${i}`])] as ['user' | 'assistant', string][]
        for (const [role, body] of said) {
          turns.push({ role, text: body })
          appendFileSync(join(dir, conversation + '.jsonl'), JSON.stringify({ type: role, sessionId: conversation, cwd: req.cwd, timestamp: new Date().toISOString(), uuid: crypto.randomUUID(), message: { role, content: role === 'user' ? body : [{ type: 'text', text: body }] } }) + '\n')
        }
        for (const on of subs) on({ kind: 'window', turns: [...turns], older: false })
        return true
      },
      answer: () => false, cancel() {},
      follow(max, on) { on({ kind: 'window', turns: turns.slice(-max), older: turns.length > max }); on({ kind: 'state', working: false }); subs.add(on); return () => { subs.delete(on) } },
      onExit(on) { exits.add(on); return () => { exits.delete(on) } },
      dispose() { ended = true; for (const on of exits) on({ kind: 'disposed' }) },
    }
    return { ok: true, session }
  },
}])
__setSessionBackendForTest(withStructured(tmuxBackend, {
  structured: async () => reg, acp: async () => null, allowed: async () => [], flagOn: () => true,
  onStarted: (id, driver) => { void patchSession(id, { structuredDriver: driver }) },
  onConversation: async (id, conversationId) => { await patchSession(id, { conversationId }) },
}))
