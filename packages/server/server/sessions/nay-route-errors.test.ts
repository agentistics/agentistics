import { describe, expect, test } from 'bun:test'
import { NAY_BODY_MAX, nayWorkingDirConflict, withNayBody } from './nay-route-errors'

describe('POST /api/fleet/nay route errors', () => {
  test('a deleted folder is a 409 with the Settings → Chat sentence', async () => {
    const en = await nayWorkingDirConflict(new Request('http://x/api/fleet/nay?lang=en'), '/tmp/deleted').json() as { ok: boolean; message: string }
    expect(en).toEqual({ ok: false, message: 'the agent folder /tmp/deleted no longer exists — pick another in Settings → Chat' })
    expect(nayWorkingDirConflict(new Request('http://x/api/fleet/nay?lang=pt'), '/tmp/apagada').status).toBe(409)
  })
})

describe('POST /api/fleet/nay body: nothing starts unless the request was understood', () => {
  async function post(body: BodyInit | undefined, lang = 'en') {
    const started: unknown[] = []
    const res = await withNayBody(new Request(`http://x/api/fleet/nay?lang=${lang}`, { method: 'POST', body, headers: { 'content-type': 'application/json' } }), { 'x-cors': '1' },
      async b => { started.push(b); return Response.json({ ok: true, id: 'n1' }) })
    return { status: res.status, started, answer: await res.json() as { ok: boolean; message?: string } }
  }
  /** A body of exactly `bytes` bytes. */
  const sized = (bytes: number) => JSON.stringify({ prompt: 'a'.repeat(bytes - JSON.stringify({ prompt: '' }).length) })

  test('the limit itself starts, with the whole question; one byte more is a 413 and starts nothing', async () => {
    const at = await post(sized(NAY_BODY_MAX))
    expect(at.status).toBe(200)
    expect((at.started[0] as { prompt: string }).prompt.length).toBe(NAY_BODY_MAX - 13)
    const over = await post(sized(NAY_BODY_MAX + 1), 'pt')
    expect(over).toEqual({ status: 413, started: [], answer: { ok: false, message: 'O texto é grande demais para enviar de uma vez. Encurte e tente de novo.' } })
  })

  test('an oversized stream that declares no length is refused too', async () => {
    const over = await post(new Blob([sized(NAY_BODY_MAX + 1)]).stream())
    expect([over.status, over.started]).toEqual([413, []])
  })

  test('JSON that cannot be read, or a question that is not text, is a 400 and starts nothing', async () => {
    for (const bad of ['{"prompt":"half', '"words"', '[1]', '{"prompt":5}']) {
      const out = await post(bad)
      expect([bad, out.status, out.started]).toEqual([bad, 400, []])
      expect(out.answer).toEqual({ ok: false, message: 'The request could not be read, and nothing was started. Try again.' })
    }
  })

  test('no body, and an empty object, still mean "use the defaults"', async () => {
    expect(await post(undefined)).toMatchObject({ status: 200, started: [null] })
    expect(await post('{}')).toMatchObject({ status: 200, started: [{}] })
  })

  test('the route itself reads its body through this door and no other', async () => {
    const src = await Bun.file(new URL('../index.ts', import.meta.url)).text()
    const at = src.indexOf("url.pathname === '/api/fleet/nay' && req.method === 'POST'")
    const route = src.slice(at, src.indexOf("url.pathname === '/api/fleet/new' && req.method === 'POST'", at))
    expect(route).toContain('return await withNayBody(req, CORS_HEADERS, async body => {')
    expect(route.indexOf('withNayBody(')).toBeLessThan(route.indexOf('await startNaySession('))
    expect(route).not.toContain('readJsonLimited')
  })
})
