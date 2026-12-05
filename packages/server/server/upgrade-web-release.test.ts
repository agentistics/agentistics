import { expect, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { UPGRADE_PROGRESS_FILE, writeProgress } from './upgrade'
import { parseUpgradeProgress } from './upgrade-progress'
import { markUpgradeRunningForTest, recordChildFailure, releaseOnFailure, upgradeInFlight } from './upgrade-web'

test('a failed upgrade child clears the busy flag', () => {
  const c = new EventEmitter()
  markUpgradeRunningForTest()
  releaseOnFailure(c)
  expect(upgradeInFlight()).toBe(true)
  c.emit('exit', 1)
  expect(upgradeInFlight()).toBe(false)
})
test('a successful exit keeps it', () => {
  const c = new EventEmitter()
  markUpgradeRunningForTest()
  releaseOnFailure(c)
  c.emit('exit', 0)
  expect(upgradeInFlight()).toBe(true)
})

test('spawn error and failed child record a reason without erasing a more specific updater failure', () => {
  const messages: string[] = []
  const child = new EventEmitter()
  releaseOnFailure(child, reason => messages.push(reason))
  child.emit('error', new Error('permission denied'))
  child.emit('exit', 3)
  expect(messages).toHaveLength(2)
  expect(messages[0]).toContain('permission denied')
  expect(messages[1]).toContain('3')
})

test('child failure persists while a specific failure from the same attempt takes precedence', () => {
  const started = Date.now() - 100
  writeProgress({ stage: 'checking', version: '9.0.0' })
  recordChildFailure('9.0.0', started, 'updater stopped: exit 3')
  expect(parseUpgradeProgress(readFileSync(UPGRADE_PROGRESS_FILE, 'utf8'))?.reason).toBe('updater stopped: exit 3')
  writeProgress({ stage: 'failed', version: '9.0.0', reason: 'permission denied' })
  recordChildFailure('9.0.0', started, 'updater stopped: exit 3')
  expect(parseUpgradeProgress(readFileSync(UPGRADE_PROGRESS_FILE, 'utf8'))?.reason).toBe('permission denied')
})
