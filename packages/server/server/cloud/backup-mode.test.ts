// PV.9c — the pure rules: the destination table of the spec's §5, the consent rule, the 413 floor, the words notice.
import { describe, expect, test } from 'bun:test'
import {
  backupDestinations, cloudDestination, consentNeeded, oldestToRemove, readToCloud, wordsNotice, wordsToastDue,
  type CloudFacts,
} from './backup-mode'

const live: CloudFacts = { connected: true, flowBackup: true, localKey: true, cloudKey: true }

describe('toCloud is three-state', () => {
  test('absent reads as auto; legacy booleans keep their meaning', () => {
    expect(readToCloud(undefined)).toBe('auto')
    expect(readToCloud('auto')).toBe('auto')
    expect(readToCloud(true)).toBe('on')
    expect(readToCloud(false)).toBe('off')
    expect(readToCloud('off')).toBe('off')
    expect(readToCloud('nonsense')).toBe('auto')
  })
})

describe('the destination (spec §5, row by row)', () => {
  test('signed out (never, logout, removed machine): disk + GitHub when configured', () => {
    expect(backupDestinations('auto', { ...live, connected: false, localKey: false }, true)).toEqual({ disk: true, cloud: false, github: true, reason: 'logged-out' })
    expect(backupDestinations('auto', { ...live, connected: false }, false)).toMatchObject({ cloud: false, github: false })
  })
  test('signed in, flow on, key here: disk + Cloud, GitHub stops', () => {
    expect(backupDestinations('auto', live, true)).toEqual({ disk: true, cloud: true, github: false })
    expect(backupDestinations('on', live, true).cloud).toBe(true)
  })
  test('signed in but turned off (--to disk): disk + GitHub', () => {
    expect(backupDestinations('off', live, true)).toEqual({ disk: true, cloud: false, github: true, reason: 'off' })
  })
  test('second computer waiting for its key: disk only, GitHub does NOT come back', () => {
    const d = backupDestinations('auto', { ...live, localKey: false }, true)
    expect(d).toEqual({ disk: true, cloud: false, github: false, reason: 'waiting-for-key' })
  })
  test('flow off in the Cloud: not Cloud; the key missing everywhere: no-key', () => {
    expect(cloudDestination('auto', { ...live, flowBackup: false })).toEqual({ cloud: false, reason: 'flow-off' })
    expect(cloudDestination('auto', { ...live, localKey: false, cloudKey: false })).toEqual({ cloud: false, reason: 'no-key' })
  })
})

describe('consent', () => {
  const dest = 'https://c|ws|fp'
  test('a key born here at sign-in: the sign-in is the consent for the first destination', () => {
    expect(consentNeeded({ origin: 'born-here', confirmed: null, dest })).toBe('none')
    expect(consentNeeded({ origin: 'born-here', confirmed: dest, dest })).toBe('none')
  })
  test('a changed destination or an external key needs the gesture', () => {
    expect(consentNeeded({ origin: 'born-here', confirmed: 'https://other|ws|fp', dest })).toBe('gesture')
    expect(consentNeeded({ origin: 'external', confirmed: null, dest })).toBe('gesture')
    expect(consentNeeded({ origin: undefined, confirmed: null, dest })).toBe('gesture')
  })
})

describe('413: the oldest of this machine goes, never below three', () => {
  const snap = (n: number) => ({ id: `ab-${n}`, committedAt: `2026-11-${String(10 + n).padStart(2, '0')}T10:00:00Z` })
  test('removes the oldest by commit time', () => {
    expect(oldestToRemove([snap(3), snap(1), snap(4), snap(2)])?.id).toBe('ab-1')
  })
  test('keeps at least three', () => {
    expect(oldestToRemove([snap(1), snap(2), snap(3)])).toBeNull()
    expect(oldestToRemove([])).toBeNull()
  })
})

describe('the unsaved-words notice', () => {
  test('on until the words are confirmed; a tested active passkey only relaxes it to monthly', () => {
    expect(wordsNotice({ pending: false })).toBe('none')
    expect(wordsNotice({ pending: true })).toBe('persistent')
    expect(wordsNotice({ pending: true, passkey: { active: true, tested: false } })).toBe('persistent')
    expect(wordsNotice({ pending: true, passkey: { active: false, tested: true } })).toBe('persistent')
    expect(wordsNotice({ pending: true, passkey: { active: true, tested: true } })).toBe('monthly')
  })
  test('toast cadence: at once, then weekly (monthly with a passkey)', () => {
    const day = 86_400_000
    expect(wordsToastDue({ notice: 'none', lastToastMs: null, nowMs: 0 })).toBe(false)
    expect(wordsToastDue({ notice: 'persistent', lastToastMs: null, nowMs: 0 })).toBe(true)
    expect(wordsToastDue({ notice: 'persistent', lastToastMs: 0, nowMs: 6 * day })).toBe(false)
    expect(wordsToastDue({ notice: 'persistent', lastToastMs: 0, nowMs: 7 * day })).toBe(true)
    expect(wordsToastDue({ notice: 'monthly', lastToastMs: 0, nowMs: 29 * day })).toBe(false)
    expect(wordsToastDue({ notice: 'monthly', lastToastMs: 0, nowMs: 30 * day })).toBe(true)
  })
})
