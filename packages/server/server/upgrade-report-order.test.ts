/** r5 (QA r4 MEDIUM): a late report from an older attempt never replaces a later attempt's record. */
import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { EventEmitter } from 'node:events'
import { UPGRADE_PROGRESS_FILE } from './upgrade'
import { parseUpgradeProgress } from './upgrade-progress'
import { handleUpgradeRoute, markUpgradeRunningForTest, releaseOnFailure } from './upgrade-web'
import { dismissFlow, getFlow, resetFlow, restoreFailedUpgrade, startUpgrade } from '../../web/src/lib/upgradeFlow'

const record = () => parseUpgradeProgress(readFileSync(UPGRADE_PROGRESS_FILE, 'utf8'))!
const seed = (o: object) => { mkdirSync(dirname(UPGRADE_PROGRESS_FILE), { recursive: true }); writeFileSync(UPGRADE_PROGRESS_FILE, JSON.stringify(o)) }
const route = async (path: string, init: RequestInit) => {
  const url = new URL(`http://x${path}`)
  return (await handleUpgradeRoute(new Request(url, init), url, 'en', 'ip'))!
}
const report = (body: object) => route('/api/upgrade/report', { method: 'POST', body: JSON.stringify(body) })
/** The module's in-flight flag is process-wide: free it the way a failed updater does. */
const release = () => { const c = new EventEmitter(); releaseOnFailure(c); c.emit('error', new Error('x')) }

const keys = ['window', 'sessionStorage', 'localStorage'] as const
const real = Object.fromEntries(keys.map(k => [k, (globalThis as any)[k]]))
const realFetch = globalThis.fetch
const local = new Map<string, string>()

beforeEach(() => { release(); resetFlow(); local.clear(); rmSync(UPGRADE_PROGRESS_FILE, { force: true }) })
afterAll(() => {
  release(); resetFlow(); rmSync(UPGRADE_PROGRESS_FILE, { force: true })
  globalThis.fetch = realFetch
  for (const k of keys) { if (real[k] === undefined) delete (globalThis as any)[k]; else (globalThis as any)[k] = real[k] }
})

describe('the server ignores a report that is not the newest attempt\'s', () => {
  test('an old wait report while a later attempt downloads', async () => {
    seed({ stage: 'downloading', version: '2.0.0', attempt: '200', at: Date.now() })
    markUpgradeRunningForTest('200')
    const res = await report({ kind: 'wait', version: '2.0.0', attempt: 'page-100-1' })
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ ok: false, ignored: true })
    expect(record()).toMatchObject({ stage: 'downloading', attempt: '200' })
  })
  test.each(['refused', 'unreachable', 'wait'])('an old %s report after a later attempt was recorded', async kind => {
    seed({ stage: 'failed', version: '2.0.0', reason: 'later', attempt: 'page-200-2', at: 5 })
    for (const attempt of ['page-100-1', 'page-200-1']) expect((await report({ kind, version: '2.0.0', attempt })).status).toBe(409)
    expect(record()).toMatchObject({ reason: 'later', attempt: 'page-200-2', at: 5 })
  })
  test('a report of a later attempt than the one in flight does not touch it either', async () => {
    seed({ stage: 'downloading', version: '2.0.0', attempt: 'page-200-1', at: Date.now() })
    markUpgradeRunningForTest('page-200-1')
    expect((await report({ kind: 'wait', version: '2.0.0', attempt: 'page-300-1' })).status).toBe(409)
    expect(record().stage).toBe('downloading')
  })
  test('the in-flight attempt still reports its own timeout', async () => {
    seed({ stage: 'downloading', version: '2.0.0', attempt: 'page-200-1', at: Date.now() })
    markUpgradeRunningForTest('page-200-1')
    expect((await report({ kind: 'wait', version: '2.0.0', attempt: 'page-200-1' })).status).toBe(200)
    expect(record()).toMatchObject({ stage: 'failed', kind: 'wait', attempt: 'page-200-1' })
  })
  test('a later attempt replaces an older record, server-numbered or not', async () => {
    for (const attempt of ['100', 'page-100-1']) {
      seed({ stage: 'failed', version: '2.0.0', attempt, at: 5 })
      expect((await report({ kind: 'refused', version: '2.0.0', attempt: 'page-200-1' })).status).toBe(200)
      expect(record().attempt).toBe('page-200-1')
    }
  })
})

/** A browser whose `/report`, `/status` and `/dismiss` are the REAL handler. POST 1 is held back. */
function browser() {
  let release1!: () => void, entered!: () => void, answered!: () => void, answer!: () => void
  const gate = new Promise<void>(r => { release1 = r })
  const reported = new Promise<void>(r => { entered = r })
  const handled = new Promise<void>(r => { answered = r })
  const reply = new Promise<void>(r => { answer = r })
  const starts: string[] = []
  const opt = { holdReply: false }
  const store = { getItem: (k: string) => local.get(k) ?? null, setItem: (k: string, v: string) => { local.set(k, v) }, removeItem: (k: string) => { local.delete(k) } }
  ;(globalThis as any).localStorage = store
  ;(globalThis as any).sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} }
  ;(globalThis as any).window = { location: { pathname: '/', search: '', hash: '', reload() {} }, scrollY: 0 }
  globalThis.fetch = (async (u: any, init: RequestInit = {}) => {
    const url = String(u)
    if (url.startsWith('/api/version')) return Response.json({ current: '1.0.0' })
    if (url.startsWith('/api/upgrade?')) {
      starts.push(url)
      return Response.json({ ok: false, message: `refusal ${starts.length}` }, { status: 409 })
    }
    const first = url === '/api/upgrade/report' && String(init.body).includes('refusal 1')
    if (first) { entered(); await gate }
    const res = await route(url, init)
    if (first && opt.holdReply) { answered(); await reply }
    return res
  }) as typeof fetch
  return { starts, opt, release1: () => release1(), reported, handled, answer: () => answer() }
}
const tick = () => new Promise(r => setTimeout(r, 20))

describe('the page and the real handler, with refusal 1 late', () => {
  test('POST 1 arriving after refusal 2 leaves refusal 2 there after a reload', async () => {
    const b = browser()
    const first = startUpgrade('2.0.0', 'en')
    await b.reported
    dismissFlow()
    await tick()
    await startUpgrade('2.0.0', 'en')
    expect(record().reason).toBe('refusal 2')
    const closedAt = local.get('agentistics-upgrade-dismissed')
    await tick()
    b.release1(); await first; await tick()
    expect(record()).toMatchObject({ reason: 'refusal 2' })
    expect(local.get('agentistics-upgrade-dismissed')).toBe(closedAt)
    resetFlow()
    await restoreFailedUpgrade('en')
    expect(getFlow()).toMatchObject({ phase: 'failed', message: 'refusal 2' })
  })
  test('a late ANSWER to attempt 1 never moves the dismiss marker once attempt 2 started', async () => {
    const b = browser()
    b.opt.holdReply = true
    const first = startUpgrade('2.0.0', 'en')
    await b.reported
    dismissFlow()
    const closedAt = local.get('agentistics-upgrade-dismissed')
    await tick()
    // The server takes report 1 only now, after the click, so its `at` is newer than the marker.
    b.release1(); await b.handled
    await tick()
    await startUpgrade('2.0.0', 'en')
    await tick()
    b.answer(); await first; await tick()
    expect(local.get('agentistics-upgrade-dismissed')).toBe(closedAt)
    resetFlow()
    await restoreFailedUpgrade('en')
    expect(getFlow()).toMatchObject({ phase: 'failed', message: 'refusal 2' })
  })
  test('the page names its attempt on the start request, so every record of that run carries it', async () => {
    const b = browser()
    b.release1()
    await startUpgrade('2.0.0', 'en')
    expect(b.starts[0]).toMatch(/&attempt=page-\d+-\d+$/)
    expect(b.starts[0]).toContain(record().attempt!)
  })
})
