/** The board transport reads a Cloud answer through a byte ceiling: over it the call rejects and nothing is parsed. */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { BOARD } from '@agentistics/contract'
import { createCloudTransport, BOARD_REPLY_MAX, boardChangesReplyMax } from './transport'

let server: ReturnType<typeof Bun.serve>
let base = ''
beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(req) {
      const path = new URL(req.url).pathname
      if (path === '/legal-page') {
        // A page the contract allows: 200 comments of maxBodyTextBytes each (~6.3 MiB), over the old fixed 2 MiB ceiling.
        const ops = Array.from({ length: 200 }, (_, i) => ({ id: i, text: 'x'.repeat(BOARD.maxBodyTextBytes) }))
        return Response.json({ ops })
      }
      if (path === '/small') return Response.json({ rev: 3, ops: [] })
      if (path === '/chunked-big') {
        // No Content-Length: the cap has to hold on the stream itself.
        const chunk = new TextEncoder().encode('x'.repeat(64 * 1024))
        let sent = 0
        return new Response(new ReadableStream({
          pull(c) { if (sent > BOARD_REPLY_MAX + chunk.byteLength) return c.close(); sent += chunk.byteLength; c.enqueue(chunk) },
        }))
      }
      // 4 MiB with a declared length, valid JSON if it were ever parsed.
      return new Response(JSON.stringify({ pad: 'x'.repeat(4 * 1024 * 1024) }))
    },
  })
  base = `http://127.0.0.1:${server.port}`
})
afterAll(() => { server.stop(true) })

const over = (path: string) => createCloudTransport((_p, init) => fetch(base + path, init))

describe('board transport: capped Cloud bodies', () => {
  it('a body under the ceiling still parses', async () => {
    expect(await over('/small').getBoard()).toEqual({ status: 200, body: { rev: 3, ops: [] } } as never)
  })

  it('a max-size LEGAL changes page (200 x maxBodyTextBytes) gets through, so the cursor cannot stick', async () => {
    const r = await over('/legal-page').getChanges({ cursor: 0, limit: 200 })
    expect(r.status).toBe(200)
    expect((r.body as { ops: unknown[] }).ops).toHaveLength(200)
  })

  it('the ceiling follows the page asked for and stays bounded', () => {
    expect(boardChangesReplyMax(200)).toBeGreaterThanOrEqual(200 * BOARD.maxOpBytes)
    expect(boardChangesReplyMax(1)).toBe(BOARD_REPLY_MAX)
    expect(boardChangesReplyMax(500)).toBeLessThan(80 * 1024 * 1024)
  })

  it('a 4 MiB body is refused: the call rejects with response_too_large, no reply is produced', async () => {
    expect(BOARD_REPLY_MAX).toBeLessThan(4 * 1024 * 1024)
    await expect(over('/big').getChanges({ cursor: 0, limit: 10 })).rejects.toThrow('response_too_large')
  })

  it('an undeclared-length stream past the ceiling is cancelled and refused', async () => {
    await expect(over('/chunked-big').getBoard()).rejects.toThrow('response_too_large')
  })
})

describe('derived ceilings', () => {
  it('a legal 3 MiB postOps answer to a tiny request goes through (the cap follows the OPS sent, not the request bytes)', async () => {
    const srv = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => Response.json({ rev: 1, results: [{ pad: 'x'.repeat(3 * 1024 * 1024) }] }) })
    try {
      const t = createCloudTransport((_p, init) => fetch(`http://127.0.0.1:${srv.port}/x`, init))
      const ops = Array.from({ length: 100 }, (_, i) => ({ id: `o${i}` }))
      const r = await t.postOps({ v: 1, batchId: 'b', clientTime: 't', ops } as never)
      expect(r.status).toBe(200)
      await expect(t.postOps({ v: 1, batchId: 'b', clientTime: 't', ops: ops.slice(0, 1) } as never)).rejects.toThrow('response_too_large')
    } finally { srv.stop(true) }
  })

  it('NaN, negative, zero and Infinity clamp to sane ceilings', () => {
    for (const bad of [NaN, -5, 0, -Infinity]) expect(boardChangesReplyMax(bad)).toBe(BOARD_REPLY_MAX)
    expect(boardChangesReplyMax(Infinity)).toBe(BOARD_REPLY_MAX)
    expect(boardChangesReplyMax(1e9)).toBe(boardChangesReplyMax(BOARD.maxPageSize))
  })
})
