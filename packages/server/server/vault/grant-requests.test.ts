// COFRE.M3 — an agent's ask for vault references: bounded, one per session, grants nothing.
import { beforeEach, describe, expect, test } from 'bun:test'
import { GRANT_REQUEST_CAP, GRANT_REQUEST_TTL_MS, __resetGrantRequestsForTests, cleanReason, pendingGrantRequests, requestGrant, settleGrantRequest } from './grant-requests'

let T = 1_000_000
beforeEach(() => { T = 1_000_000; __resetGrantRequestsForTests(() => T) })

describe('grant requests', () => {
  test('valid refs of the three places are queued; a second ask of the same session replaces the first', () => {
    const a = requestGrant('s1', ['vault://db', 'vault://ws.db', 'vault://org.stripe'], 'need the db')
    expect(a.ok).toBe(true)
    expect(requestGrant('s1', ['vault://me.x'], 'again').ok).toBe(true)
    const p = pendingGrantRequests()
    expect(p).toHaveLength(1)
    expect(p[0]).toMatchObject({ sessionId: 's1', refs: ['vault://me.x'], reason: 'again' })
  })
  test('all-or-nothing: one malformed ref refuses the whole ask', () => {
    expect(requestGrant('s1', ['vault://ok', 'not a ref'], '').ok).toBe(false)
    expect(requestGrant('s1', ['vault://ok', 'vault://../etc'], '').ok).toBe(false)
    expect(requestGrant('s1', [], '').ok).toBe(false)
    expect(requestGrant('', ['vault://ok'], '').ok).toBe(false)
    expect(requestGrant('s1', Array.from({ length: 21 }, (_, i) => `vault://k${i}`), '').ok).toBe(false)
    expect(pendingGrantRequests()).toEqual([])
  })
  test('reason is one printable line, ≤ 200 chars, no bidi controls', () => {
    expect(cleanReason('a\nb‮c\u0007d')).toBe('a b c d')
    expect(cleanReason('x'.repeat(500))).toHaveLength(200)
    expect(cleanReason(42)).toBe('')
  })
  test('expires after the TTL; capped; settle removes it', () => {
    for (let i = 0; i < GRANT_REQUEST_CAP + 5; i++) requestGrant(`s${i}`, ['vault://k'], '')
    expect(pendingGrantRequests()).toHaveLength(GRANT_REQUEST_CAP)
    const id = pendingGrantRequests()[0]!.id
    expect(settleGrantRequest(id)).toBe(true)
    expect(settleGrantRequest(id)).toBe(false)
    T += GRANT_REQUEST_TTL_MS
    expect(pendingGrantRequests()).toEqual([])
  })
  test('the pending list is a copy: editing it changes nothing', () => {
    requestGrant('s1', ['vault://k'], '')
    pendingGrantRequests()[0]!.refs.push('vault://evil')
    expect(pendingGrantRequests()[0]!.refs).toEqual(['vault://k'])
  })
})
