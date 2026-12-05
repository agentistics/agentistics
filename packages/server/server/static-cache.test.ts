import { describe, expect, test } from 'bun:test'
import { byteRange, cacheKind, etagMatches, etagOf, staticCacheControl, staticResponse } from './static-cache'
import { contentTypeOf } from './content-type'
import { applyBaselineHeaders } from './response-policy'
import { connect } from 'node:net'

describe('cacheKind', () => {
  test('the shell is never cached', () => {
    for (const p of ['/index.html', '/sw.js', '/manifest.webmanifest', '/registerSW.js']) {
      expect(cacheKind(p)).toBe('shell')
      expect(staticCacheControl(p)).toContain('no-store')
    }
  })

  test('content-addressed files keep for a year', () => {
    for (const p of ['/assets/index-BkBQxu01.js', '/fonts/inter-400.woff2']) {
      expect(cacheKind(p)).toBe('immutable')
      expect(staticCacheControl(p)).toBe('public, max-age=31536000, immutable')
    }
  })

  test('icons, favicons and logos are revalidated, never pinned for a year', () => {
    for (const p of ['/icons/icon-192.png', '/icons/icon-512-maskable.png', '/favicon.ico', '/logo.png',
      '/logo-light.png', '/minimalistLogo.png', '/apple-touch-icon.png', '/harness/claude.svg']) {
      expect(cacheKind(p)).toBe('revalidate')
      expect(staticCacheControl(p)).toBe('no-cache')
      expect(staticCacheControl(p)).not.toContain('max-age')
    }
  })
})

// iOS Safari plays a <video> only from a server that answers byte ranges.
describe('byteRange', () => {
  test('reads start-end, open end and suffix, clamped to the size', () => {
    expect(byteRange('bytes=0-1', 100)).toEqual({ start: 0, end: 1 })
    expect(byteRange('bytes=90-', 100)).toEqual({ start: 90, end: 99 })
    expect(byteRange('bytes=-10', 100)).toEqual({ start: 90, end: 99 })
    expect(byteRange('bytes=50-500', 100)).toEqual({ start: 50, end: 99 })
  })

  test('absent, malformed or multi-range means the whole file; past the end is unsatisfiable', () => {
    for (const h of [null, '', 'bytes=-', 'items=0-1', 'bytes=0-1,5-6', 'bytes=5-2']) expect(byteRange(h, 100)).toBeNull()
    expect(byteRange('bytes=100-', 100)).toBe('unsatisfiable')
    expect(byteRange('bytes=-0', 100)).toBe('unsatisfiable')
  })
})

describe('the embedded covers', () => {
  const bytes = Buffer.from('0123456789')
  const mp4 = { content: bytes.toString('base64'), contentType: contentTypeOf('a.mp4'), encoding: 'base64' as const }

  test('webp and mp4 are typed (nosniff would refuse octet-stream)', () => {
    expect(contentTypeOf('a.webp')).toBe('image/webp')
    expect(contentTypeOf('a.mp4')).toBe('video/mp4')
  })

  test('a Range request gets 206 with that slice; without one, the whole video', async () => {
    const part = staticResponse('/assets/v.mp4', mp4, null, 'bytes=2-4')
    expect(part.status).toBe(206)
    expect(part.headers.get('Content-Range')).toBe('bytes 2-4/10')
    expect(part.headers.get('Content-Type')).toBe('video/mp4')
    expect(await part.text()).toBe('234')
    const whole = staticResponse('/assets/v.mp4', mp4)
    expect(whole.status).toBe(200)
    expect(whole.headers.get('Accept-Ranges')).toBe('bytes')
    expect(await whole.text()).toBe('0123456789')
  })

  test('past the end is 416 and says the size in Content-Range', () => {
    for (const range of ['bytes=10-', 'bytes=99-120', 'bytes=-0']) {
      const res = staticResponse('/assets/v.mp4', mp4, null, range)
      expect(res.status).toBe(416)
      expect(res.headers.get('Content-Range')).toBe('bytes */10')
    }
  })

  // The headers a player reads are the ones on the wire, after the server and the baseline headers.
  test('on the wire: 206 carries Content-Length of the slice, 416 the size', async () => {
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: req => applyBaselineHeaders(
        staticResponse('/assets/v.mp4', mp4, req.headers.get('if-none-match'), req.headers.get('range')),
        { tls: false, dev: false, isApi: false, embed: false },
      ),
    })
    // A raw socket: `fetch` could compute or hide the headers this is about.
    const raw = (range: string) => new Promise<string>((resolve, reject) => {
      let got = ''
      const socket = connect(server.port!, '127.0.0.1', () =>
        socket.write(`GET /assets/v.mp4 HTTP/1.1\r\nHost: x\r\nRange: ${range}\r\nConnection: close\r\n\r\n`))
      socket.on('data', d => { got += d.toString('latin1') })
      socket.on('end', () => resolve(got))
      socket.on('error', reject)
    })
    try {
      const [head, body] = (await raw('bytes=2-4')).split('\r\n\r\n') as [string, string]
      expect(head).toStartWith('HTTP/1.1 206 ')
      expect(`${head.toLowerCase()}\r\n`).toContain('\r\ncontent-length: 3\r\n')
      expect(head.toLowerCase()).toContain('\r\ncontent-range: bytes 2-4/10\r\n')
      expect(head.toLowerCase()).not.toContain('transfer-encoding')
      expect(body).toBe('234')
      const past = (await raw('bytes=10-')).toLowerCase()
      expect(past).toStartWith('http/1.1 416 ')
      expect(past).toContain('\r\ncontent-range: bytes */10\r\n')
    } finally { server.stop(true) }
  })

  test('the app handler hands the Range header to the static server', async () => {
    const index = await Bun.file(new URL('./index.ts', import.meta.url)).text()
    expect(index).toContain("serveStatic(url.pathname, req.headers.get('if-none-match'), req.headers.get('range'))")
  })

  test('an image keeps its type and ignores Range', () => {
    const res = staticResponse('/assets/c.webp', { ...mp4, contentType: contentTypeOf('c.webp') }, null, 'bytes=0-1')
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('image/webp')
  })
})

describe('ETag', () => {
  test('the same bytes give the same tag and different bytes a different one', () => {
    expect(etagOf('abc')).toBe(etagOf('abc'))
    expect(etagOf('abc')).not.toBe(etagOf('abd'))
    expect(etagOf(new Uint8Array([1, 2, 3]))).toBe(etagOf(new Uint8Array([1, 2, 3])))
  })

  test('If-None-Match matches exactly, in a list, weakly, or as *', () => {
    const t = etagOf('x')
    expect(etagMatches(t, t)).toBe(true)
    expect(etagMatches(`"other", ${t}`, t)).toBe(true)
    expect(etagMatches(`W/${t}`, t)).toBe(true)
    expect(etagMatches('*', t)).toBe(true)
    expect(etagMatches('"other"', t)).toBe(false)
    expect(etagMatches(null, t)).toBe(false)
    expect(etagMatches('', t)).toBe(false)
  })
})
