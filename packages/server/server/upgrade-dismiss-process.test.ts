/** r8 (QA r7): Close never writes the progress record, so a failure written by another process stays. */
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { rename } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { __setDurableOpsForTest } from './durable-file'
import { UPGRADE_PROGRESS_FILE, writeProgress } from './upgrade'
import { handleUpgradeRoute } from './upgrade-web'

const DISMISSED = `${UPGRADE_PROGRESS_FILE}.dismissed`
const seed = (o: object) => { mkdirSync(dirname(UPGRADE_PROGRESS_FILE), { recursive: true }); writeFileSync(UPGRADE_PROGRESS_FILE, JSON.stringify(o)) }
const old = { stage: 'failed', version: '1.0.0', at: 100, attempt: 'page-100-1', failureId: 'old-id', reason: 'old' }
const call = async (path: string, body?: object) => {
  const url = new URL(`http://x${path}`)
  const init = body ? { method: 'POST', body: JSON.stringify(body) } : {}
  return (await (await handleUpgradeRoute(new Request(url, init), url, 'en', 'ip'))!.json()) as any
}
/** What a freshly loaded page is told. */
const shown = async () => (await call('/api/upgrade/status')).progress
afterEach(() => {
  __setDurableOpsForTest(null)
  rmSync(UPGRADE_PROGRESS_FILE, { force: true })
  rmSync(DISMISSED, { force: true })
})

describe('Close and the record', () => {
  test('a failure written by the detached updater during a Close stays visible', async () => {
    seed(old)
    let release!: () => void, entered!: () => void
    const gate = new Promise<void>(r => { release = r })
    const waiting = new Promise<void>(r => { entered = r })
    __setDurableOpsForTest({ rename: async (from, to) => { entered(); await gate; return rename(from, to) } })
    try {
      const close = call('/api/upgrade/dismiss', { failureId: 'old-id' })
      await waiting
      const module = resolve(import.meta.dir, 'upgrade.ts')
      // Bun.spawn's default env is the one the process STARTED with; the isolated data dir is exported later.
      const child = Bun.spawn([process.execPath, '-e', `import {writeProgress} from ${JSON.stringify(module)}; writeProgress({stage:'failed',version:'2.0.0',reason:'child failure',attempt:'page-200-1'})`], { stdout: 'pipe', stderr: 'pipe', env: { ...process.env } })
      expect(await child.exited).toBe(0)
      release()
      await close
    } finally { release() }
    const p = await shown()
    expect(p).toMatchObject({ stage: 'failed', reason: 'child failure' })
    expect(p.dismissed).toBeUndefined()
  })
  test('Close hides the current failure across reloads and leaves the record untouched', async () => {
    seed(old)
    const before = readFileSync(UPGRADE_PROGRESS_FILE, 'utf8')
    expect(await call('/api/upgrade/dismiss', { failureId: 'old-id' })).toEqual({ ok: true })
    expect(readFileSync(UPGRADE_PROGRESS_FILE, 'utf8')).toBe(before)
    expect(statSync(DISMISSED).mode & 0o777).toBe(0o600)
    expect((await shown()).dismissed).toBe(true)
    expect((await shown()).dismissed).toBe(true)
  })
  test('a later failure shows again', async () => {
    seed(old)
    await call('/api/upgrade/dismiss', { failureId: 'old-id' })
    writeProgress({ stage: 'failed', version: '2.0.0', reason: 'next', attempt: 'page-100-1' })
    expect((await shown()).dismissed).toBeUndefined()
  })
  test('the same stamp from another attempt is another failure', async () => {
    seed(old)
    await call('/api/upgrade/dismiss', { failureId: 'old-id' })
    seed({ ...old, attempt: 'page-200-1', failureId: 'new-id' })
    expect((await shown()).dismissed).toBeUndefined()
  })
  test('legacy record without an attempt cannot be closed by timestamp alone', async () => {
    seed({ stage: 'failed', version: '1.0.0', at: 100, reason: 'cli' })
    await call('/api/upgrade/dismiss', { at: 100 })
    expect((await shown()).dismissed).toBeUndefined()
  })
  test('legacy record requires both attempt and timestamp', async () => {
    seed({ stage: 'failed', version: '1.0.0', at: 100, attempt: 'page' })
    expect((await call('/api/upgrade/dismiss', { at: 100 })).ignored).toBe(true)
    expect((await call('/api/upgrade/dismiss', { at: 100, attempt: 'page' })).ok).toBe(true)
    expect((await shown()).dismissed).toBe(true)
  })
  test('an unreadable dismissal file hides nothing', async () => {
    seed(old)
    writeFileSync(DISMISSED, 'null')
    expect((await shown()).dismissed).toBeUndefined()
  })
})
