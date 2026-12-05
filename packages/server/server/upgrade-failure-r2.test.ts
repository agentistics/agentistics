/**
 * r2 of the "update failed with no reason" delivery: every exit-1 path leaves a concrete, redacted
 * reason on DISK, and the page can report its own failures and dismiss them server-side.
 */
import { describe, expect, test } from 'bun:test'
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { UPGRADE_PROGRESS_FILE, busyReason, permissionDeniedReason, writeProgress } from './upgrade'
import { parseUpgradeProgress, sanitizeUpgradeText } from './upgrade-progress'
import { handleUpgradeRoute, markUpgradeRunningForTest, recordChildFailure, releaseOnFailure, runUpgradeUi } from './upgrade-web'
import { EventEmitter } from 'node:events'

const disk = () => readFileSync(UPGRADE_PROGRESS_FILE, 'utf8')
const record = () => parseUpgradeProgress(disk())!
const post = async (path: string, body: unknown) => {
  const url = new URL(`http://x${path}`)
  const res = await handleUpgradeRoute(new Request(url, { method: 'POST', body: JSON.stringify(body) }), url, 'en', 'ip')
  return { status: res?.status, body: await res?.json() as { ok: boolean; at?: number } }
}
const seed = (o: object) => { mkdirSync(dirname(UPGRADE_PROGRESS_FILE), { recursive: true }); writeFileSync(UPGRADE_PROGRESS_FILE, JSON.stringify(o)) }

describe('redaction', () => {
  test('signed URLs, short sk- keys and any home directory', () => {
    const out = sanitizeUpgradeText(
      'GET https://h/a?X-Amz-Credential=AKcred123&X-Amz-Signature=deadbeef0123 key sk-ab12cd34 at /Users/maria/bin and /home/joao/x',
      '/root',
    )
    for (const leaked of ['deadbeef0123', 'AKcred123', 'sk-ab12cd34', 'maria', 'joao']) expect(out).not.toContain(leaked)
    expect(out).toContain('~/bin')
    expect(out).toContain('~/x')
  })
  test('ordinary words with "sk-" inside survive', () => {
    expect(sanitizeUpgradeText('task-runner failed', '/root')).toBe('task-runner failed')
  })
  test('the reason is redacted before it reaches the disk', () => {
    writeProgress({ stage: 'failed', version: '9.0.0', reason: 'token=abc123ABC456secret in /Users/maria/f' })
    expect(disk()).not.toContain('abc123ABC456secret')
    expect(disk()).not.toContain('maria')
  })
  test('recordChildFailure writes a redacted record', () => {
    seed({ stage: 'checking', version: '9.0.0', at: 1 })
    recordChildFailure('9.0.0', Date.now(), 'could not start: token=abc123ABC456secret', 'a1')
    expect(disk()).not.toContain('abc123ABC456secret')
    expect(record().attempt).toBe('a1')
  })
})

describe('concrete reasons', () => {
  test('permission denied keeps the path and the sudo mv instruction', () => {
    const r = permissionDeniedReason('/usr/local/bin/agentop.tmp-1', '/usr/local/bin/agentop')
    expect(r).toContain('permission denied')
    expect(r).toContain('sudo mv /usr/local/bin/agentop.tmp-1 /usr/local/bin/agentop')
    expect(readFileSync(new URL('./upgrade.ts', import.meta.url), 'utf8')).toContain('permissionDeniedReason(installed.keptTmp, currentBin)')
  })
  test('a busy lock says another update is running', () => {
    expect(busyReason(42)).toContain('another update is already running')
    expect(readFileSync(new URL('./upgrade.ts', import.meta.url), 'utf8')).toContain('reason: busyReason(lock.pid)')
  })
  test('a restart-only failure records what the child printed, not just the exit code', async () => {
    seed({ stage: 'checking', version: '9.0.0', attempt: 'a2', at: 1 })
    const code = await runUpgradeUi('9.0.0', true, 'a2', ['sh', '-c', 'echo "the port is held by pid 7"; exit 1'])
    expect(code).toBe(1)
    expect(record()).toMatchObject({ stage: 'failed', version: '9.0.0', attempt: 'a2' })
    expect(record().reason).toContain('the port is held by pid 7')
  })
  test('the log is on disk, private, and a signal or a missing command is named', async () => {
    const log = () => readFileSync(join(dirname(UPGRADE_PROGRESS_FILE), 'upgrade-progress.json.log'), 'utf8')
    seed({ stage: 'checking', version: '9.0.0', at: 1 })
    await runUpgradeUi('9.0.0', false, 'a4', ['sh', '-c', 'echo "env=${NO_COLOR:-none} token=abc123ABC456secret"; printf tail; kill -KILL $$'])
    expect(log()).toContain(`env=${process.env.NO_COLOR || 'none'}`)
    expect(log()).toContain('tail')
    expect(log()).not.toContain('abc123ABC456secret')
    expect(statSync(join(dirname(UPGRADE_PROGRESS_FILE), 'upgrade-progress.json.log')).mode & 0o777).toBe(0o600)
    seed({ stage: 'checking', version: '9.0.0', at: 1 })
    await runUpgradeUi('9.0.0', false, 'a5', ['sh', '-c', 'kill -KILL $$'])
    expect(record().reason).toBe('updater stopped: signal SIGKILL')
    seed({ stage: 'checking', version: '9.0.0', at: 1 })
    expect(await runUpgradeUi('9.0.0', false, 'a6', ['/nonexistent/agentop'])).toBe(1)
    expect(record().reason).toContain('could not start updater')
  })
  test('stderr of a refusal is the reason too', async () => {
    seed({ stage: 'checking', version: '9.0.0', at: 1 })
    await runUpgradeUi('9.0.0', false, 'a3', ['sh', '-c', 'echo "Refusing to upgrade: this is a source checkout" >&2; exit 1'])
    expect(record().reason).toContain('Refusing to upgrade')
  })
})

describe('page-side failures and dismissal', () => {
  test('a reported timeout is on disk for the next load', async () => {
    const r = await post('/api/upgrade/report', { kind: 'wait', version: '9.0.0' })
    expect(r.body.ok).toBe(true)
    expect(record()).toMatchObject({ stage: 'failed', kind: 'wait', version: '9.0.0', at: r.body.at })
    expect(record().attempt).toBeTruthy()
  })
  test('the page attempt id travels with the record; anything else reads as plain "page"', async () => {
    await post('/api/upgrade/report', { kind: 'wait', version: '9.0.0', attempt: 'page-1759000000000' })
    expect(record().attempt).toBe('page-1759000000000')
    await post('/api/upgrade/report', { kind: 'wait', version: '9.0.0', attempt: 'token=abc' })
    expect(record().attempt).toBe('page')
  })
  test('a refusal keeps the server sentence, redacted', async () => {
    await post('/api/upgrade/report', { kind: 'refused', version: '9.0.0', message: 'No: token=abc123ABC456secret' })
    expect(record().reason).toContain('No:')
    expect(disk()).not.toContain('abc123ABC456secret')
  })
  test('an unknown kind writes nothing', async () => {
    seed({ stage: 'done', version: '1.0.0', at: 1 })
    expect((await post('/api/upgrade/report', { kind: 'nope', version: '9.0.0' })).status).toBe(400)
    expect(record().stage).toBe('done')
  })
  test('a busy refusal never overwrites the running attempt', async () => {
    seed({ stage: 'downloading', version: '9.0.0', at: Date.now() })
    markUpgradeRunningForTest()
    expect((await post('/api/upgrade/report', { kind: 'refused', version: '9.0.0' })).body.ok).toBe(false)
    expect(record().stage).toBe('downloading')
    const c = new EventEmitter(); releaseOnFailure(c); c.emit('error', new Error('x'))
  })
  test('Close is remembered on that record only', async () => {
    seed({ stage: 'failed', version: '9.0.0', reason: 'x', at: 500, failureId: 'one' })
    const before = disk()
    expect((await post('/api/upgrade/dismiss', { at: 499 })).body.ok).toBe(false)
    expect((await post('/api/upgrade/dismiss', { failureId: 'one' })).body.ok).toBe(true)
    expect(disk()).toBe(before)
    expect(JSON.parse(readFileSync(`${UPGRADE_PROGRESS_FILE}.dismissed`, 'utf8'))).toEqual({ failureId: 'one' })
  })
})
