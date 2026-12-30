import { describe, expect, test } from 'bun:test'
import type { SessionOpenRequest } from '../cloud/tunnel/box'
import { capacityOf, guardOpener } from './guard'

const req = (permissionMode?: SessionOpenRequest['permissionMode']): SessionOpenRequest => ({ idempotencyKey: 'k', projectId: 'p', harness: 'claude', ...(permissionMode ? { permissionMode } : {}) })
const viewer = { viewerId: 'v', label: 'v' }

describe('guardOpener', () => {
  const calls: string[] = []
  const opener = guardOpener(async r => { calls.push(r.permissionMode ?? '-'); return { ok: true, sessionId: 's', harness: 'claude', model: '', permissionMode: r.permissionMode ?? 'ask', clamped: false, state: 'starting' } })
  test('bypass is refused as not_allowed and never reaches the host', async () => {
    const r = await opener(req('bypass'), viewer)
    expect(r).toMatchObject({ ok: false, code: 'not_allowed' })
    expect(calls).toEqual([])
  })
  test('plan, ask and accept-edits go through', async () => {
    for (const m of ['plan', 'ask', 'accept-edits'] as const) expect((await opener(req(m), viewer)).ok).toBe(true)
    expect(calls).toEqual(['plan', 'ask', 'accept-edits'])
  })
})

test('capacity is exactly one slot, one project, one harness', () => {
  const c = capacityOf({ projectId: 'proj', harness: 'claude', openSessions: 3, now: new Date('2026-12-23T00:00:00Z') })
  expect(c).toMatchObject({ slotsTotal: 1, slotsUsed: 1, projects: ['proj'], harnesses: ['claude'], remoteSessions: true })
  expect(c.projects).toHaveLength(1)
})

import { createRemoteOpener } from '../cloud/tunnel/remote-open'
import { singleProjectApi } from './guard'

describe('singleProjectApi + the ordinary opener', () => {
  const posted: any[] = []
  const inner = { async fetch(m: string, p: string, _h: any, body?: Uint8Array) {
    if (p.startsWith('/api/fleet/new') && m === 'GET') return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({ harnesses: [{ id: 'claude', installed: true }] })) }
    if (p === '/api/fleet/new') { posted.push(JSON.parse(new TextDecoder().decode(body!))); return { status: 200, headers: {}, body: new TextEncoder().encode('{"ok":true,"id":"sess1"}') } }
    return { status: 404, headers: {}, body: new Uint8Array() }
  } }
  const api = singleProjectApi(inner, { projectId: '-work-repo', path: '/work/repo' })
  const open = guardOpener(createRemoteOpener({ local: api, ceiling: () => 'accept-edits' }).bind(null))
  test('the one project opens, in its own directory, with the mode asked', async () => {
    const r = await open({ ...req('accept-edits'), projectId: '-work-repo' }, viewer)
    expect(r).toMatchObject({ ok: true, permissionMode: 'accept-edits' })
    expect(posted[0]).toMatchObject({ cwd: '/work/repo', harness: 'claude', mode: 'accept-edits' })
  })
  test('any other project id is unknown', async () => {
    expect(await open({ ...req('plan'), projectId: 'other' }, viewer)).toMatchObject({ ok: false, code: 'unknown_project' })
  })
})
