/** Child-process fixture for service-guard-http.test.ts: chat-public-preload plus a hermes driver, no terminal session. */
import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { structuredRegistry, type StructuredSession, type StructuredSpawn, type HarnessChatDelta, type StructuredExit } from '@agentistics/engine-api'
import { withStructured } from '../sessions/structured-backend'
import { tmuxBackend } from '../sessions/backend-tmux'
import { __setSessionBackendForTest } from '../sessions'
import { patchSession } from '../sessions/registry'


const reg = structuredRegistry([{
  id: 'claude-stream-json', status: 'ready', harnesses: ['claude', 'hermes'], note: 'HTTP test fixture',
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
        for (const [role, body] of [['user', text], ['assistant', 'fixture reply']] as const) {
          turns.push({ role, text: body })
          appendFileSync(join(dir, conversation + '.jsonl'), JSON.stringify({ type: role, sessionId: conversation, cwd: req.cwd, timestamp: new Date().toISOString(), uuid: crypto.randomUUID(), message: { role, content: role === 'user' ? body : [{ type: 'text', text: body }] } }) + '\n')
        }
        for (const on of subs) on({ kind: 'window', turns: [...turns], older: false })
        return true
      },
      answer: () => false, cancel() {},
      follow(_max, on) { on({ kind: 'window', turns: [...turns], older: false }); on({ kind: 'state', working: false }); subs.add(on); return () => { subs.delete(on) } },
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
