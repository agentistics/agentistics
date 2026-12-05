import { expect, test } from 'bun:test'
import { sanitizeUpgradeLog, boundedUpgradeLog, createUpgradeLogFilter } from './upgrade-ui-log'

test('upgrade log removes secrets and home paths', () => {
  const text = sanitizeUpgradeLog('failed /Users/test/file token=abc123ABC456secret', '/Users/test')
  expect(text).toContain('~/file')
  expect(text).not.toContain('abc123ABC456secret')
})

test('upgrade log is bounded while retaining the latest output', () => {
  expect(boundedUpgradeLog('123456', '789', 6)).toBe('456789')
  expect(Buffer.byteLength(boundedUpgradeLog('', 'é'.repeat(20), 6))).toBeLessThanOrEqual(6)
})

test('multiline private keys never reach the log', () => {
  const filter = createUpgradeLogFilter('/Users/test')
  const out = ['-----BEGIN PRIVATE KEY-----\n', 'private-key-material\n', '-----END PRIVATE KEY-----\n', 'done\n'].map(filter).join('')
  expect(out).not.toContain('private-key-material')
  expect(out).toContain('done')
})
