import { describe, expect, test } from 'bun:test'
import { WARN_INITIAL, expiryTitle, nextWarn, warnBeforeMs, warnDue } from './vaultExpiry'

const MIN = 60_000
const P30 = 30 * MIN

describe('warnBeforeMs — 20% of the period, between 1 and 5 minutes (SPEC §6)', () => {
  test('the table', () => {
    expect([5, 10, 15, 30, 60, 480].map(m => warnBeforeMs(m * MIN) / MIN)).toEqual([1, 2, 3, 5, 5, 5])
  })
})

describe('warnDue', () => {
  test('a 5-minute lock just after unlocking does NOT warn (the owner bug)', () => {
    expect(warnDue(5 * MIN, 5 * MIN)).toBe(false)
    expect(warnDue(5 * MIN - 1000, 5 * MIN)).toBe(false)
    expect(warnDue(MIN + 1, 5 * MIN)).toBe(false)
    expect(warnDue(MIN, 5 * MIN)).toBe(true)
  })
  test('each period: nothing before the window, warns inside it', () => {
    for (const m of [5, 10, 15, 30, 60, 480]) {
      const period = m * MIN
      expect(warnDue(warnBeforeMs(period) + 1000, period)).toBe(false)
      expect(warnDue(warnBeforeMs(period), period)).toBe(true)
      expect(warnDue(period, period)).toBe(false)
    }
  })
  test('never before half the period has gone by, even inside the 60 s floor', () => {
    // 90 s lock: the floor says "warn at 60 s left", half the period says "not before 45 s left".
    expect(warnDue(60_000, 90_000)).toBe(false)
    expect(warnDue(46_000, 90_000)).toBe(false)
    expect(warnDue(45_000, 90_000)).toBe(true)
  })
  test('locked, already due or unknown period never warns', () => {
    expect(warnDue(null, P30)).toBe(false)
    expect(warnDue(0, P30)).toBe(false)
    expect(warnDue(MIN, null)).toBe(false)
  })
})

describe('nextWarn', () => {
  test('warns once when the countdown enters the window, not before, not again', () => {
    let s = WARN_INITIAL
    const fires: boolean[] = []
    for (const ms of [20 * MIN, 6 * MIN, 5 * MIN, 4 * MIN, 2 * MIN, 30_000]) {
      const r = nextWarn(s, ms, P30); s = r.state; fires.push(r.fire)
    }
    expect(fires).toEqual([false, false, true, false, false, false])
  })
  test('an extension (countdown back up) re-arms the next warning', () => {
    let s = nextWarn(WARN_INITIAL, 4 * MIN, P30).state
    s = nextWarn(s, 30 * MIN, P30).state
    expect(nextWarn(s, 4 * MIN, P30).fire).toBe(true)
  })
  test('a 5-minute lock warns at 1 minute, not at unlock', () => {
    const first = nextWarn(WARN_INITIAL, 5 * MIN, 5 * MIN)
    expect(first.fire).toBe(false)
    expect(nextWarn(first.state, 55_000, 5 * MIN).fire).toBe(true)
  })
  test('locked (null), already due (0) or unknown period never warns', () => {
    expect(nextWarn(WARN_INITIAL, null, P30).fire).toBe(false)
    expect(nextWarn(WARN_INITIAL, 0, P30).fire).toBe(false)
    expect(nextWarn(WARN_INITIAL, MIN, null).fire).toBe(false)
  })
})

describe('expiryTitle — the real time left, never a fixed "5 min"', () => {
  test('minutes, then seconds, in both languages', () => {
    expect(expiryTitle(3 * MIN, true)).toBe('Seu cofre tranca em 3 min')
    expect(expiryTitle(3 * MIN, false)).toBe('Your vault locks in 3 min')
    expect(expiryTitle(MIN, true)).toBe('Seu cofre tranca em 1 min')
    expect(expiryTitle(MIN - 5, true)).toBe('Seu cofre tranca em 1 min')
    expect(expiryTitle(45_000, true)).toBe('Seu cofre tranca em 45 s')
    expect(expiryTitle(200, false)).toBe('Your vault locks in 1 s')
  })
})

import { confirmSentence, extendLabel, isLoopbackHost } from './vaultExpiry'
describe('device up front', () => {
  test('loopback hosts are the machine; anything else is a phone', () => {
    for (const h of ['localhost', '127.0.0.1', '[::1]', 'x.localhost']) expect(isLoopbackHost(h)).toBe(true)
    for (const h of ['192.168.0.7', 'remote.example.com', '100.64.0.2']) expect(isLoopbackHost(h)).toBe(false)
  })
  test('a phone never gets the Hello sentence', () => {
    expect(confirmSentence(true, true)).not.toContain('Hello')
    expect(confirmSentence(true, false)).not.toContain('Hello')
    expect(confirmSentence(false, true)).toContain('Hello')
  })
  test('the busy label replaces the text but keeps a label', () => {
    expect(extendLabel(true, true)).toBe('Confirmando…')
    expect(extendLabel(false, false)).toBe('Keep open')
  })
})
