/**
 * cloud/export/op.ts — the `cloud-export` service op and the real computer behind it: the session as the fleet sees it now, the
 * person's git, and the record of what was sent (in the preferences, under `cloud.sent`, which only this module writes).
 * With the launch switch off it answers nothing.
 */
import { cloudLaunched } from '../launch'
import type { CloudFetch } from '../client'
import type { SealedStore } from '../identity'
import { exportSentence } from './rules'
import type { ExportDeps, Exports, Refusal } from './service'

export const EXPORT_OP = 'cloud-export'
export interface ExportHost { store: SealedStore; fetch?: CloudFetch }
type Reply = { ok: true } & Record<string, unknown> | { ok: false; code: string; sentence: string; retryAfter?: number }

let shared: { dir: string; fetch?: CloudFetch; exports: Promise<Exports> } | null = null

const ledger: ExportDeps['ledger'] = {
  all: async () => (await (await import('../../preferences')).readPreferences()).cloud?.sent ?? {},
  set: async (conversationId, r) => {
    await (await import('../../preferences')).updatePreferences(p => {
      const { [conversationId]: _, ...rest } = p.cloud?.sent ?? {}
      return { cloud: { ...p.cloud, sent: r ? { ...rest, [conversationId]: r } : rest } }
    })
  },
}

async function build(host: ExportHost): Promise<Exports> {
  const [{ createExports }, { bunExec }, { gitEnv }, fleet, { resolveClaudeTranscriptAnyAccount }] = await Promise.all([
    import('./service'), import('../../remote-runner/exec'), import('../handoff/repo'), import('../../sessions/fleet-web'), import('../../sessions/chat-tail'),
  ])
  const rowOf = async (id: string) => {
    // A fresh look: "is it working?" must not be answered by the last tick.
    await (await fleet.fleetSessionHub()).refresh()
    return (await (await fleet.hostForFleet('en')).sessions?.())?.sessions.find(r => r.id === id) ?? null
  }
  return createExports({
    ...host, ledger, exec: bunExec, gitEnv: () => gitEnv(process.env),
    session: async id => {
      const row = await rowOf(id)
      if (!row) return null
      const conversationId = row.conversationId
      return {
        id: row.id, harness: row.harness, state: row.state, cwd: row.cwd, ...(row.background ? { background: true } : {}), ...(row.waitingOnWorkers ? { waitingOnWorkers: row.waitingOnWorkers } : {}),
        ...(conversationId ? { conversationId } : {}), ...(row.model ? { model: row.model } : {}),
        transcript: conversationId ? await resolveClaudeTranscriptAnyAccount(row.cwd, conversationId) : null,
      }
    },
    close: async id => {
      const row = await rowOf(id)
      if (!row || row.state === 'closed' || row.state === 'exited' || row.state === 'lost') return true
      // `force`: the person was told it ends here, and the Cloud already has it.
      return (await fleet.runFleetAction('en', { id, action: 'kill', force: true })).ok
    },
  })
}

export async function handleExportOp(h: Record<string, unknown>, host: ExportHost): Promise<Reply> {
  const lang = h.lang === 'pt' ? 'pt' : 'en'
  const bad: Reply = { ok: false, code: 'bad-request', sentence: 'bad request' }
  if (!cloudLaunched()) return bad
  if (shared?.dir !== host.store.dir || shared.fetch !== host.fetch) shared = { dir: host.store.dir, fetch: host.fetch, exports: build(host) }
  const exports = await shared.exports
  if (h.action === 'list') {
    const { jobs, sent } = await exports.list()
    return { ok: true, sent, jobs: jobs.map(j => (j.state === 'failed' ? { ...j, sentence: exportSentence(j.code, lang, j.files) } : j)) }
  }
  if ((h.action !== 'check' && h.action !== 'start') || typeof h.sessionId !== 'string' || !/^[A-Za-z0-9:_.-]{1,200}$/.test(h.sessionId)) return bad
  const r: { ok: true } & Record<string, unknown> | Refusal = await exports[h.action](h.sessionId)
  return r.ok ? r : { ok: false, code: r.code, sentence: exportSentence(r.code, lang, r.files), ...(r.retryAfter ? { retryAfter: r.retryAfter } : {}) }
}
