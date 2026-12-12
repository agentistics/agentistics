/** U8 3b: the three machine calls over the Cloud client, and the tunnel's `board.changed` frame (05 §3.1, §3.3, tunnel 1.2.0). */
import { describe, expect, it } from 'bun:test'
import { PATHS } from '@agentistics/contract'
import { createCloudTransport } from './transport'
import { parseIncoming } from '../cloud/tunnel/wire'

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

describe('createCloudTransport', () => {
  it('frames the three calls on the contract paths', async () => {
    const seen: Array<{ path: string; init?: RequestInit }> = []
    const t = createCloudTransport(async (path, init) => { seen.push({ path, init }); return json(200, { ok: true }) })
    await t.getBoard()
    await t.getChanges({ cursor: 7, limit: 50 })
    await t.getChanges({ cursor: 0, limit: 50, full: 1 })
    await t.postOps({ ops: [] } as never)
    expect(seen.map(s => s.path)).toEqual([PATHS.board, `${PATHS.boardChanges}?cursor=7&limit=50`, `${PATHS.boardChanges}?cursor=0&limit=50&full=1`, PATHS.boardOps])
    expect(seen[3]!.init).toMatchObject({ method: 'POST', body: '{"ops":[]}' })
  })

  it('reads the status, the body and Retry-After; a body-less answer has no body', async () => {
    const t = createCloudTransport(async () => json(429, { code: 'rate_limited' }, { 'retry-after': '12' }) as Response)
    expect(await t.getBoard()).toEqual({ status: 429, body: { code: 'rate_limited' }, retryAfterS: 12 } as never)
    const empty = createCloudTransport(async () => new Response(null, { status: 503 }))
    expect(await empty.getBoard()).toEqual({ status: 503 })
  })

  it('an unpaired machine is a 401 (the loop parks), a network failure rejects (the loop backs off)', async () => {
    const unpaired = createCloudTransport(async () => { throw Object.assign(new Error('not paired'), { name: 'PairingRequiredError' }) })
    expect(await unpaired.getBoard()).toEqual({ status: 401 })
    const down = createCloudTransport(async () => { throw new Error('ECONNREFUSED') })
    await expect(down.getBoard()).rejects.toThrow('ECONNREFUSED')
  })
})

describe('tunnel frame board.changed', () => {
  it('parses a valid rev into a wake-up and refuses a bad one by name', () => {
    expect(parseIncoming('{"t":"board.changed","rev":12}')).toEqual({ ok: true, frame: { t: 'board.changed', rev: 12 } })
    expect(parseIncoming('{"t":"board.changed","rev":-1}')).toEqual({ ok: false, reason: 'bad_board_changed' })
    expect(parseIncoming('{"t":"board.changed"}')).toEqual({ ok: false, reason: 'bad_board_changed' })
  })
})
