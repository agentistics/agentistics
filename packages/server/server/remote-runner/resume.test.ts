import { afterEach, describe, expect, test } from 'bun:test'
import type { LocalApi } from '../cloud/tunnel/box'
import { __setFleetHostForTest, runFleetAction } from '../sessions/fleet-web'
import { resumeThroughFleet } from './resume'

/**
 * The local API here is the REAL `runFleetAction` (the code behind `/api/fleet/act`: it reads `action`, looks the row up in the fleet,
 * and reads the reopen target off it) over a stub host that records what it was asked. The route's own wrapper in index.ts only
 * parses the body and gates the verb; it is not reproduced.
 */
function world(rows: Record<string, unknown>[], o: { resumeOk?: boolean; setModeOk?: boolean } = {}) {
  const acts: Record<string, unknown>[] = []
  const hostCalls: { resume: unknown[]; setMode: [string, string][] } = { resume: [], setMode: [] }
  const host = {
    sessions: async () => ({ sessions: rows }),
    resumeSession: async (a: unknown) => { hostCalls.resume.push(a); return o.resumeOk === false ? { ok: false, message: 'nope' } : { ok: true, message: 'reopened', id: 'row-new' } },
    setSessionMode: async (id: string, m: string) => { hostCalls.setMode.push([id, m]); return o.setModeOk === false ? { ok: false, message: 'no such mode' } : { ok: true, message: m } },
  }
  __setFleetHostForTest('en', host as never)
  const local: LocalApi = {
    async fetch(method, path, _h, body) {
      const j = (status: number, v: unknown) => ({ status, headers: {}, body: new TextEncoder().encode(JSON.stringify(v)) })
      if (method === 'GET' && path === '/api/fleet') return j(200, { sessions: rows })
      if (method === 'POST' && path === '/api/fleet/act') {
        const req = JSON.parse(new TextDecoder().decode(body))
        acts.push(req)
        return j(200, await runFleetAction('en', req, {}, { localShell: true })) // HTTP 200 whatever the verdict, as the route answers
      }
      return j(404, {})
    },
  }
  return { local, acts, hostCalls }
}
afterEach(() => __setFleetHostForTest('en', null))

const row = { id: 'row-old', harness: 'claude', conversationId: 'conv-1', state: 'exited', cwd: '/work/app', title: 't', named: false, actionable: false, resume: { sessionId: 'conv-1', title: 't' } }

describe('resume through the real /api/fleet/act action', () => {
  test('finds the ROW of the conversation, reopens it by that id and puts the mode back on the NEW id', async () => {
    const w = world([{ id: 'other', harness: 'claude', conversationId: 'conv-9', state: 'exited', resume: { sessionId: 'conv-9' } }, row])
    const r = await resumeThroughFleet(w.local, { conversationId: 'conv-1', harness: 'claude', mode: 'plan' })
    expect(r).toEqual({ ok: true, sessionId: 'row-new' })
    expect(w.acts[0]).toMatchObject({ action: 'resume', id: 'row-old' }) // `action`, and a ROW id, not the conversation id
    expect(w.hostCalls.resume).toHaveLength(1); expect(w.hostCalls.resume[0]).toMatchObject({ sessionId: 'conv-1', harness: 'claude', cwd: '/work/app' })
    expect(w.hostCalls.setMode).toEqual([['row-new', 'plan']])
  })
  test('accept-edits maps to the canonical mode, ask to default', async () => {
    const a = world([row]); await resumeThroughFleet(a.local, { conversationId: 'conv-1', harness: 'claude', mode: 'accept-edits' })
    expect(a.hostCalls.setMode).toEqual([['row-new', 'accept-edits']])
    const b = world([row]); await resumeThroughFleet(b.local, { conversationId: 'conv-1', harness: 'claude', mode: 'ask' })
    expect(b.hostCalls.setMode).toEqual([['row-new', 'default']])
  })
  test('a refusal that arrives as HTTP 200 + {ok:false} is a failure, not a success', async () => {
    const w = world([row], { resumeOk: false })
    expect(await resumeThroughFleet(w.local, { conversationId: 'conv-1', harness: 'claude', mode: 'plan' })).toEqual({ ok: false, reason: 'refused' })
    expect(w.hostCalls.setMode).toEqual([])
  })
  test('no row for the conversation → named failure, nothing asked of the host', async () => {
    const w = world([{ ...row, conversationId: 'conv-other', resume: { sessionId: 'conv-other' } }])
    expect(await resumeThroughFleet(w.local, { conversationId: 'conv-1', harness: 'claude', mode: 'plan' })).toEqual({ ok: false, reason: 'no_row' })
    expect(w.acts).toEqual([])
  })
  test('a restriction that cannot be put back fails the resume; the default mode may stay as the reopen started it', async () => {
    const plan = world([row], { setModeOk: false })
    expect(await resumeThroughFleet(plan.local, { conversationId: 'conv-1', harness: 'claude', mode: 'plan' })).toEqual({ ok: false, reason: 'mode_not_applied' })
    const ask = world([row], { setModeOk: false })
    expect(await resumeThroughFleet(ask.local, { conversationId: 'conv-1', harness: 'claude', mode: 'ask' })).toEqual({ ok: true, sessionId: 'row-new' })
  })
  test('the OLD request ({verb, id: conversationId}) is refused by the real action switch: this test fails on the old code', async () => {
    const w = world([row])
    const old = await w.local.fetch('POST', '/api/fleet/act', {}, new TextEncoder().encode(JSON.stringify({ verb: 'resume', id: 'conv-1' })))
    expect(JSON.parse(new TextDecoder().decode(old.body))).toMatchObject({ ok: false })
    expect(old.status).toBe(200) // which is exactly why the caller has to read `ok`
    expect(w.hostCalls.resume).toEqual([])
  })
})
