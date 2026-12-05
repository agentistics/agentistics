/** r2: WHICH stored failure reopens the overlay, whose words it wears, and that Close stays closed. */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { UpgradeOverlay } from '../components/UpgradeOverlay'
import { IDLE_FLOW, dismissFlow, getFlow, resetFlow, restoreFailedUpgrade, setFlowForTest, startUpgrade } from './upgradeFlow'

const HOUR = 3600_000
const local = new Map<string, string>()
const posts: { url: string; body: any }[] = []
const keys = ['window', 'sessionStorage', 'localStorage', 'caches'] as const
const real = Object.fromEntries(keys.map(k => [k, (globalThis as any)[k]]))
const realFetch = globalThis.fetch
const json = (o: unknown, ok = true) => new Response(JSON.stringify(o), { status: ok ? 200 : 500 })

function install(handler: (url: string, init?: RequestInit) => Response) {
  const store = (m: Map<string, string>) => ({ getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) }, removeItem: (k: string) => { m.delete(k) } })
  ;(globalThis as any).localStorage = store(local)
  ;(globalThis as any).sessionStorage = store(new Map())
  ;(globalThis as any).window = { location: { pathname: '/', search: '', hash: '', reload() {} }, scrollY: 0 }
  globalThis.fetch = (async (u: any, init?: RequestInit) => {
    if (init?.method === 'POST') posts.push({ url: String(u), body: init.body ? JSON.parse(String(init.body)) : null })
    return handler(String(u), init)
  }) as typeof fetch
}
const server = (progress: object | null) => install(url =>
  url.startsWith('/api/upgrade/status') ? json({ progress }) : url.startsWith('/api/version') ? json({ current: '1.0.0' }) : json({ ok: true }))

beforeEach(() => { resetFlow(); local.clear(); posts.length = 0 })
afterEach(() => {
  resetFlow()
  globalThis.fetch = realFetch
  for (const k of keys) { if (real[k] === undefined) delete (globalThis as any)[k]; else (globalThis as any)[k] = real[k] }
})

const failed = (o: object) => ({ stage: 'failed', version: '2.0.0', at: Date.now() - HOUR, reason: 'download failed: HTTP 404', ...o })

describe('which stored failure opens the overlay', () => {
  test('a recent one with a version does', async () => {
    server(failed({}))
    await restoreFailedUpgrade('en')
    expect(getFlow()).toMatchObject({ phase: 'failed', source: 'updater' })
  })
  test('an old automatic or CLI one never does', async () => {
    server(failed({ at: Date.now() - 25 * HOUR }))
    await restoreFailedUpgrade('en')
    expect(getFlow().phase).toBe('idle')
  })
  test('one without version or UI attempt (CLI/auto without network) never does', async () => {
    server(failed({ version: '', reason: 'version check failed' }))
    await restoreFailedUpgrade('en')
    expect(getFlow().phase).toBe('idle')
  })
  test('one without version but from a UI attempt does', async () => {
    server(failed({ version: '', reason: 'version check failed', attempt: 'a' }))
    await restoreFailedUpgrade('en')
    expect(getFlow().phase).toBe('failed')
  })
  test('a dismissed record never does', async () => {
    server(failed({ dismissed: true }))
    await restoreFailedUpgrade('en')
    expect(getFlow().phase).toBe('idle')
  })
  test('a reported timeout comes back as a timeout, in the page language, not as the updater', async () => {
    server(failed({ kind: 'wait', reason: undefined }))
    await restoreFailedUpgrade('pt')
    expect(getFlow()).toMatchObject({ phase: 'timeout', source: 'local', message: 'O servidor não confirmou a atualização dentro do tempo esperado.' })
  })
})

describe('Close persists', () => {
  test('the server is told which record, and a reload keeps it closed even if it forgot', async () => {
    const p = failed({ failureId: 'failure-1' })
    server(p)
    await restoreFailedUpgrade('en')
    dismissFlow()
    expect(posts).toContainEqual({ url: '/api/upgrade/dismiss', body: { failureId: 'failure-1' } })
    await restoreFailedUpgrade('en')
    expect(getFlow().phase).toBe('idle')
  })
})

describe('page-side failures survive a reload', () => {
  test('server unreachable: kept in this browser and restored', async () => {
    install((url, init) => { if (init?.method === 'POST') throw new Error('offline'); return json({ current: '1.0.0' }) })
    await startUpgrade('2.0.0', 'en')
    expect(getFlow()).toMatchObject({ phase: 'failed', source: 'local' })
    resetFlow()
    await restoreFailedUpgrade('en')
    expect(getFlow()).toMatchObject({ phase: 'failed', source: 'local', target: '2.0.0', message: 'The server could not be reached to start the update.' })
  })
  test('a refusal is reported to the server', async () => {
    install((url, init) => url.startsWith('/api/upgrade?') ? json({ ok: false, message: 'Busy.' }, false)
      : init?.method === 'POST' ? json({ ok: true, at: 7 }) : json({ current: '1.0.0' }))
    await startUpgrade('2.0.0', 'en')
    expect(posts).toContainEqual({ url: '/api/upgrade/report', body: { kind: 'refused', version: '2.0.0', message: 'Busy.', attempt: expect.stringMatching(/^page-\d+-\d+$/) } })
  })
})

describe('the words on screen', () => {
  const html = (lang: 'pt' | 'en', over: object) => {
    setFlowForTest({ ...IDLE_FLOW, phase: 'failed', target: '2.0.0', ...over })
    return renderToStaticMarkup(<UpgradeOverlay lang={lang} isMobile />)
  }
  test('only an updater reason is attributed to the updater', () => {
    for (const [lang, prefix] of [['pt', 'O atualizador informou um erro'], ['en', 'The updater reported an error']] as const) {
      expect(html(lang, { message: 'boom happened', source: 'updater' })).toContain(`${prefix}: boom happened`)
      expect(html(lang, { message: 'boom happened', source: 'local' })).not.toContain(prefix)
    }
  })
  test('reason and next step are separate sentences, and the old body stays after the reason', () => {
    const f = html('en', { message: 'download failed: HTTP 404', source: 'updater' })
    expect(f).toContain('HTTP 404. Check your internet connection')
    expect(f.indexOf('Nothing was replaced')).toBeGreaterThan(f.indexOf('HTTP 404'))
    const t = html('pt', { phase: 'timeout', message: 'O servidor não confirmou.', source: 'local' })
    expect(t.indexOf('Seus trabalhos em andamento continuam rodando')).toBeGreaterThan(t.indexOf('não confirmou.'))
    expect(t).not.toContain('..')
  })
  test('the overlay restores the stored failure when it mounts', () => {
    // No DOM here to run effects: the wiring is pinned on the source.
    const src = readFileSync(new URL('../components/UpgradeOverlay.tsx', import.meta.url), 'utf8')
    expect(src).toMatch(/useEffect\(\(\) => \{ void restoreFailedUpgrade\([^)]*\) \}, \[\]\)/)
  })
})

const SECRET = 'token=abc123ABC456secret at /Users/alice/a'
const clean = (s: string | null | undefined) => {
  expect(s ?? '').not.toContain('abc123ABC456secret')
  expect(s ?? '').not.toContain('/Users/alice')
}
const refusal = (body: object, status: number, report: () => Response) => install((url, init) =>
  url.startsWith('/api/upgrade?') ? new Response(JSON.stringify(body), { status })
    : init?.method === 'POST' ? report() : json({ current: '1.0.0' }))

describe('r3: nothing raw reaches the screen or this browser', () => {
  test('a refusal message is redacted on screen, in the report and in localStorage when the report fails', async () => {
    refusal({ ok: false, message: SECRET }, 500, () => { throw new Error('offline') })
    await startUpgrade('2.0.0', 'en')
    clean(getFlow().message)
    clean([...local.values()].join('\n'))
    expect(local.size).toBeGreaterThan(0)
    clean(JSON.stringify(posts))
    expect(getFlow().message).toContain('~/a')
  })
  test('a raw record from the server or from an older bundle in localStorage is redacted on restore', async () => {
    server(failed({ reason: SECRET }))
    await restoreFailedUpgrade('en')
    clean(getFlow().message)
    resetFlow(); server(null)
    local.set('agentistics-upgrade-failure', JSON.stringify(failed({ kind: 'refused', attempt: 'page', reason: SECRET })))
    await restoreFailedUpgrade('en')
    expect(getFlow().phase).toBe('failed')
    clean(getFlow().message)
  })
  test('the updater reason read while polling is redacted', async () => {
    install((url, init) => url.startsWith('/api/upgrade?') ? json({ ok: true })
      : url.startsWith('/api/upgrade/status') ? json({ progress: { stage: 'failed', version: '2.0.0', at: Date.now() + 1000, reason: SECRET } })
        : init?.method === 'POST' ? json({ ok: true }) : json({ current: '1.0.0' }))
    await startUpgrade('2.0.0', 'en')
    expect(getFlow().phase).toBe('failed')
    clean(getFlow().message)
  }, 15_000)
})

describe('r3: a page attempt does not expire', () => {
  test.each(['page', '1759000000000'])('an undismissed failure of attempt %s survives beyond 24 hours', async attempt => {
    server(failed({ at: Date.now() - 25 * HOUR, attempt }))
    await restoreFailedUpgrade('en')
    expect(getFlow().phase).toBe('failed')
  })
})

/** A server whose `/report` answers only when released; the record is written at that moment. */
function slowReport() {
  let release!: () => void, entered!: () => void
  const gate = new Promise<void>(r => { release = r })
  const reported = new Promise<void>(r => { entered = r })
  const srv: { record: any } = { record: null }
  let attempts = 0
  globalThis.fetch = (async (u: any, init?: RequestInit) => {
    const url = String(u)
    const body = init?.body ? JSON.parse(String(init.body)) : null
    if (init?.method === 'POST') posts.push({ url, body })
    if (url.startsWith('/api/upgrade?')) return json({ ok: false, message: `refusal ${++attempts}` }, false)
    if (url === '/api/upgrade/report') {
      const first = body.message === 'refusal 1'
      if (first) { entered(); await gate }
      const record = { stage: 'failed', version: body.version, kind: body.kind, reason: body.message, attempt: body.attempt ?? 'page', at: Date.now() + (first ? 10 : 1000) }
      srv.record = record
      return json({ ok: true, at: record.at })
    }
    return json(url.startsWith('/api/upgrade/status') ? { progress: srv.record } : { current: '1.0.0' })
  }) as typeof fetch
  return { srv, release: () => release(), reported }
}
const dismisses = () => posts.filter(p => p.url === '/api/upgrade/dismiss').map(p => p.body.at)
const closePending = async () => {
  install(() => json({}))
  const s = slowReport()
  const running = startUpgrade('2.0.0', 'en')
  await s.reported
  dismissFlow()
  return { ...s, running }
}

describe('r4: Close while the report is still pending', () => {
  test('a late unseen record is not dismissed on the server', async () => {
    const s = await closePending()
    await new Promise(r => setTimeout(r, 20))
    s.release(); await s.running
    expect(dismisses()).toEqual([])
    resetFlow()
    await restoreFailedUpgrade('en')
    expect(getFlow().phase).toBe('failed')
  })
  test('an unseen record remains visible when the server keeps no dismissal', async () => {
    const s = await closePending()
    await new Promise(r => setTimeout(r, 20))
    s.release(); await s.running
    s.srv.record = { ...s.srv.record, attempt: 'page' }
    resetFlow()
    await restoreFailedUpgrade('en')
    expect(getFlow().phase).toBe('failed')
  })
  test('an unseen record remains visible if the page reloads before the answer', async () => {
    const s = await closePending()
    // The server takes the report after the click; this page never reads the answer.
    await new Promise(r => setTimeout(r, 20))
    const report = posts.find(p => p.url === '/api/upgrade/report')!.body
    s.srv.record = { stage: 'failed', version: '2.0.0', kind: 'refused', reason: 'refusal 1', attempt: report.attempt, at: Date.now() + 5000 }
    resetFlow()
    await restoreFailedUpgrade('en')
    expect(getFlow().phase).toBe('failed')
    s.release(); await s.running
  })
  test('a late answer never touches a later attempt', async () => {
    install(() => json({}))
    const s = slowReport()
    const first = startUpgrade('2.0.0', 'en')
    await s.reported
    await startUpgrade('2.0.0', 'en')
    const second = getFlow().recordAt
    expect(second).toBeDefined()
    s.release(); await first
    expect(getFlow()).toMatchObject({ phase: 'failed', message: 'refusal 2', recordAt: second })
    expect(dismisses()).toEqual([])
  })
})

// LEADER DECISION (04/12, QA r3 finding 1): an automatic/CLI failure that is old or names no
// version stays history. QA r1 M1: such a record must never reopen the full-screen overlay on load.
describe('r4: automatic/CLI failures are not restored when old or versionless', () => {
  test.each([['25 h old', { at: Date.now() - 25 * HOUR }], ['no version', { version: '', reason: 'version check failed', at: Date.now() }]] as const)('%s', async (_n, over) => {
    server(failed(over))
    await restoreFailedUpgrade('en')
    expect(getFlow().phase).toBe('idle')
  })
})

describe('r3: a refusal without a message still says something concrete', () => {
  test.each([['en', 'The server refused to start the update (HTTP 502).'], ['pt', 'O servidor recusou iniciar a atualização (HTTP 502).']] as const)('%s, now and after a reload', async (lang, text) => {
    refusal({}, 502, () => { throw new Error('offline') })
    await startUpgrade('2.0.0', lang)
    expect(getFlow().message).toBe(text)
    resetFlow(); server(null)
    await restoreFailedUpgrade(lang)
    expect(getFlow().message).toBe(text)
  })
})
