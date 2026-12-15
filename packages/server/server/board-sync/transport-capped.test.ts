/** The board transport reads a Cloud answer through a byte ceiling: over it the call rejects and nothing is parsed. */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { createCloudTransport, BOARD_REPLY_MAX } from './transport'

let server: ReturnType<typeof Bun.serve>
let base = ''
beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(req) {
      const path = new URL(req.url).pathname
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

  it('a 4 MiB body is refused: the call rejects with response_too_large, no reply is produced', async () => {
    expect(BOARD_REPLY_MAX).toBeLessThan(4 * 1024 * 1024)
    await expect(over('/big').getChanges({ cursor: 0, limit: 10 })).rejects.toThrow('response_too_large')
  })

  it('an undeclared-length stream past the ceiling is cancelled and refused', async () => {
    await expect(over('/chunked-big').getBoard()).rejects.toThrow('response_too_large')
  })
})
