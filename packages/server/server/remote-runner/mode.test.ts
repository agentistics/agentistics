import { expect, test } from 'bun:test'
import { checkRemoteMode } from './mode'

test('plan, ask and accept-edits are accepted; absent is ask', () => {
  expect(checkRemoteMode('plan')).toEqual({ ok: true, mode: 'plan' })
  expect(checkRemoteMode('ask')).toEqual({ ok: true, mode: 'ask' })
  expect(checkRemoteMode('accept-edits')).toEqual({ ok: true, mode: 'accept-edits' })
  expect(checkRemoteMode(undefined)).toEqual({ ok: true, mode: 'ask' })
})
test('bypass is refused, not clamped', () => {
  expect(checkRemoteMode('bypass')).toEqual({ ok: false, reason: 'bypass_refused' })
})
test('an unknown mode is refused', () => {
  expect(checkRemoteMode('yolo')).toEqual({ ok: false, reason: 'unknown_mode' })
})
