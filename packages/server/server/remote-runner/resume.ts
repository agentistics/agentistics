/**
 * remote-runner/resume.ts — reopening the harness conversation of a restored checkpoint, through the host's own door.
 *
 * `POST /api/fleet/act` reads `action` (not `verb`) and `id` is the id of a fleet ROW, never the harness's conversation id:
 * the host reads the reopen target OFF that row (`runFleetAction`, case `resume`), because taking a directory or a conversation
 * from the request body would start an assistant anywhere on the machine. So this finds the row that carries the conversation,
 * asks for the reopen, and reads the answer's `ok` — the route answers HTTP 200 with `{ok:false}` for a refusal, so the status says
 * nothing. A reopen starts the conversation again, not the permission mode it ran in: the mode is put back with `setMode` on the
 * NEW id the reopen returns, and a mode that cannot be put back fails the resume rather than leaving a session less strict than asked.
 */
import type { LocalApi } from '../cloud/tunnel/box'
import { LADDER_TO_CANONICAL } from '../cloud/tunnel/remote-open'
import { text } from './exec'
import type { RemoteMode } from './mode'

const J = { 'content-type': 'application/json' }
const enc = new TextEncoder()
const parse = (b: Uint8Array): unknown => { try { return JSON.parse(text(b)) } catch { return null } }

interface Row { id: string; harness: string; conversationId?: string; state?: string }

export type ResumeOutcome = { ok: true; sessionId: string } | { ok: false; reason: 'no_row' | 'refused' | 'mode_not_applied' }

export async function resumeThroughFleet(local: LocalApi, o: { conversationId: string; harness: string; mode: RemoteMode | string; log?: (l: string) => void }): Promise<ResumeOutcome> {
  const list = parse((await local.fetch('GET', '/api/fleet', {}, undefined)).body) as { sessions?: Row[] } | null
  const rows = (list?.sessions ?? []).filter(r => r.harness === o.harness && r.conversationId === o.conversationId)
  // A conversation already running is not reopened a second time: act on the row that is.
  const row = rows.find(r => r.state !== 'closed' && r.state !== 'exited') ?? rows[0]
  if (!row) { o.log?.('resume: the host lists no row for the restored conversation'); return { ok: false, reason: 'no_row' } }

  const act = async (body: Record<string, unknown>) => {
    const r = await local.fetch('POST', '/api/fleet/act', J, enc.encode(JSON.stringify(body)))
    return { status: r.status, out: parse(r.body) as { ok?: boolean; id?: string; message?: string } | null }
  }
  const opened = await act({ action: 'resume', id: row.id })
  if (opened.status !== 200 || opened.out?.ok !== true) { o.log?.(`resume refused: ${String(opened.out?.message ?? opened.status).slice(0, 200)}`); return { ok: false, reason: 'refused' } }
  const sessionId = opened.out.id ?? row.id

  const canonical = LADDER_TO_CANONICAL[o.mode as keyof typeof LADDER_TO_CANONICAL]
  if (canonical === undefined) return { ok: false, reason: 'mode_not_applied' }
  const set = await act({ action: 'setMode', id: sessionId, text: canonical })
  // `default` (ask) is what a reopened conversation starts in, so a driver that cannot list it costs nothing; every other mode is a restriction or a grant that must hold.
  if ((set.status !== 200 || set.out?.ok !== true) && canonical === 'default') { o.log?.('resume: the host cannot set the default mode; the reopened session starts in it'); return { ok: true, sessionId } }
  if (set.status !== 200 || set.out?.ok !== true) { o.log?.(`resume: the mode ${canonical} could not be put back: ${String(set.out?.message ?? set.status).slice(0, 200)}`); return { ok: false, reason: 'mode_not_applied' } }
  return { ok: true, sessionId }
}
