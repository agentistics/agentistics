import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { UPGRADE_PROGRESS_FILE, writeProgress } from './upgrade'
import { handleUpgradeRoute } from './upgrade-web'

test('every failed write gets a new identifier', () => {
  const first = writeProgress({ stage: 'failed', version: '2.0.0', attempt: 'page' })
  const second = writeProgress({ stage: 'failed', version: '2.0.0', attempt: 'page' })
  expect(first.failureId).toMatch(/^[0-9a-f-]{36}$/)
  expect(second.failureId).not.toBe(first.failureId)
  expect(JSON.parse(readFileSync(UPGRADE_PROGRESS_FILE, 'utf8')).failureId).toBe(second.failureId)
})

test('late close cannot hide a different failure at the same millisecond', async () => {
  mkdirSync(dirname(UPGRADE_PROGRESS_FILE), { recursive: true })
  rmSync(`${UPGRADE_PROGRESS_FILE}.dismissed`, { force: true })
  const at = Date.now()
  writeFileSync(UPGRADE_PROGRESS_FILE, JSON.stringify({ stage: 'failed', version: '2.0.0', at, attempt: 'page', failureId: 'new', reason: 'new failure' }))
  const close = new URL('http://localhost/api/upgrade/dismiss')
  const dismissed = await handleUpgradeRoute(new Request(close, { method: 'POST', body: JSON.stringify({ at, attempt: 'page', failureId: 'old' }) }), close, 'en', 'ip')
  expect((await dismissed!.json() as any).ignored).toBe(true)
  expect(existsSync(`${UPGRADE_PROGRESS_FILE}.dismissed`)).toBe(false)
  const status = new URL('http://localhost/api/upgrade/status')
  const response = await handleUpgradeRoute(new Request(status), status, 'en', 'ip')
  expect((await response!.json() as any).progress.dismissed).not.toBe(true)
})
