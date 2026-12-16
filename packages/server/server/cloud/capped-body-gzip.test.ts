/** A hostile Cloud gzips its answer whatever we ask: memory stays bounded and the reply is refused, never inflated. */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { gzipSync } from 'node:zlib'
import { cloudFetch, readCappedBytes } from './capped-body'

const INFLATED = 96 * 1024 * 1024
let server: ReturnType<typeof Bun.serve>
let base = ''
let seenEncoding: string | null = null
let bomb: Uint8Array
beforeAll(() => {
  bomb = gzipSync(Buffer.alloc(INFLATED)) // ~100 KB on the wire
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(req) {
      seenEncoding = req.headers.get('accept-encoding')
      // gzip regardless of what the client asked for
      return new Response(bomb as unknown as BodyInit, { headers: { 'content-encoding': 'gzip', 'content-type': 'application/json' } })
    },
  })
  base = `http://127.0.0.1:${server.port}/`
})
afterAll(() => { server.stop(true) })

describe('cloudFetch + readCappedBytes: compressed replies', () => {
  it('asks for identity, refuses a gzip reply and never inflates it', async () => {
    Bun.gc(true)
    const before = process.memoryUsage().rss
    const res = await cloudFetch(new Request(base))
    expect(seenEncoding).toBe('identity')
    await expect(readCappedBytes(res, 2 * 1024 * 1024)).rejects.toThrow('encoded_body')
    Bun.gc(true)
    expect(process.memoryUsage().rss - before).toBeLessThan(INFLATED / 2)
  })

  it('the bytes on the wire are still the compressed ones (decompress is off)', async () => {
    const res = await cloudFetch(new Request(base))
    expect(res.headers.get('content-encoding')).toBe('gzip')
    const raw = new Uint8Array(await res.arrayBuffer())
    expect(raw.byteLength).toBe(bomb.byteLength)
  })
})
