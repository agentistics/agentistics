/** r7 (QA r6): a delayed Close never lands on a newer failure; a signal is always in the reason. */
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { rename } from 'node:fs/promises'
import { dirname } from 'node:path'
import { __setDurableOpsForTest } from './durable-file'
import { UPGRADE_PROGRESS_FILE } from './upgrade'
import { parseUpgradeProgress } from './upgrade-progress'
import { handleUpgradeRoute, recordChildFailure, runUpgradeUi } from './upgrade-web'

const record = () => parseUpgradeProgress(readFileSync(UPGRADE_PROGRESS_FILE, 'utf8'))!
const seed = (o: object) => { mkdirSync(dirname(UPGRADE_PROGRESS_FILE), { recursive: true }); writeFileSync(UPGRADE_PROGRESS_FILE, JSON.stringify(o)) }
const post = async (path: string, body: object) => {
  const url = new URL(`http://x${path}`)
  return (await handleUpgradeRoute(new Request(url, { method: 'POST', body: JSON.stringify(body) }), url, 'en', 'ip'))!
}
afterEach(() => { __setDurableOpsForTest(null); rmSync(UPGRADE_PROGRESS_FILE, { force: true }) })

/** Holds the Close's rename until `open()`. */
function holdRename() {
  let open!: () => void, entered!: () => void
  const gate = new Promise<void>(r => { open = r })
  const waiting = new Promise<void>(r => { entered = r })
  __setDurableOpsForTest({ rename: async (from, to) => { entered(); await gate; return rename(from, to) } })
  return { open, waiting }
}
const settle = () => new Promise(r => setTimeout(r, 30))

describe('a delayed Close never lands on a newer record', () => {
  test('a delayed Close cannot overwrite a newer report', async () => {
    seed({ stage: 'failed', version: '1.0.0', at: 100, attempt: 'page-100-1', failureId: 'old', reason: 'old' })
    const h = holdRename()
    const close = post('/api/upgrade/dismiss', { failureId: 'old' })
    await h.waiting
    const report = post('/api/upgrade/report', { kind: 'refused', version: '2.0.0', attempt: 'page-200-1', message: 'new' })
    await settle()
    h.open()
    expect((await report).status).toBe(200)
    await close
    expect(record()).toMatchObject({ reason: 'new', attempt: 'page-200-1' })
  })
  test('a delayed Close cannot overwrite the updater supervisor\'s failure', async () => {
    seed({ stage: 'failed', version: '1.0.0', at: 100, attempt: '100', failureId: 'old', reason: 'old' })
    const h = holdRename()
    const close = post('/api/upgrade/dismiss', { failureId: 'old' })
    await h.waiting
    const child = recordChildFailure('2.0.0', Date.now(), 'newer', '200')
    await settle()
    h.open()
    await close; await child
    expect(record()).toMatchObject({ reason: 'newer', attempt: '200' })
  })
  test('a Close that waited behind a newer record does nothing', async () => {
    seed({ stage: 'failed', version: '1.0.0', at: 100, attempt: 'page-100-1', failureId: 'old', reason: 'old' })
    const h = holdRename()
    const first = post('/api/upgrade/dismiss', { failureId: 'old' })
    await h.waiting
    const report = post('/api/upgrade/report', { kind: 'refused', version: '2.0.0', attempt: 'page-200-1', message: 'new' })
    await settle()
    const second = post('/api/upgrade/dismiss', { failureId: 'old' })
    await settle()
    h.open()
    await first; await report
    expect(await (await second).json()).toEqual({ ok: false, ignored: true })
    expect(record()).toMatchObject({ reason: 'new' })
  })
})

describe('a signal is part of the reason', () => {
  const run = async (script: string) => {
    seed({ stage: 'checking', version: '9.0.0', at: 1 })
    await runUpgradeUi('9.0.0', false, 'page-100-1', ['sh', '-c', script])
    return record().reason!
  }
  test('with output printed before it', async () => {
    expect(await run('echo starting; kill -KILL $$')).toBe('starting — updater stopped: signal SIGKILL')
  })
  test('even when the output is longer than the record holds', async () => {
    expect(await run('i=0; while [ $i -lt 40 ]; do echo "step number $i of the update"; i=$((i+1)); done; printf "%0900d\\n" 7; kill -KILL $$')).toEndWith('signal SIGKILL')
  })
  test('added to a failure already recorded during the attempt', async () => {
    seed({ stage: 'checking', version: '9.0.0', at: 1 })
    const started = Date.now() - 10
    await recordChildFailure('9.0.0', started, 'permission denied', 'a')
    await recordChildFailure('9.0.0', started, 'x', 'a', 'updater stopped: signal SIGTERM')
    expect(record().reason).toBe('permission denied — updater stopped: signal SIGTERM')
  })
  test('a spawn error is named', async () => {
    seed({ stage: 'checking', version: '9.0.0', at: 1 })
    await runUpgradeUi('9.0.0', false, 'page-100-1', ['/nonexistent/agentop'])
    expect(record().reason).toContain('could not start updater')
  })
})
