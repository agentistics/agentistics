import { describe, expect, test } from 'bun:test'
import {
  backupStateWord, backupSwitchOn, banners, chipFor, cloudState, currentDestination, destinationDisabled, readCloudNotices, signInStep,
  signInDialogTitle, switchOn, switchValue, usageFraction, wordsBannerVisible, WORDS_SNOOZE_MS, type CloudStatus,
} from './cloudView'

const base: CloudStatus = {
  configured: true, connected: true, cloudUrl: 'https://c.example',
  machine: { id: 'm1', name: 'box', os: 'wsl', pairedAt: '', flows: { backup: true } },
  plan: { id: 'pro', usedBytes: 4, quotaBytes: 20 },
  key: { local: true, cloud: true, waitingForKey: false, wordsPending: false, wordsToastAt: null, unconfirmed: false },
  backup: { toCloud: 'auto', schedule: 'daily', atHour: 10, lastAt: null, cloudActive: true, reason: null, githubRepo: null },
  computers: [], paired: [], login: null, remote: false,
}
const out: CloudStatus = { ...base, connected: false, plan: undefined, key: undefined, backup: { ...base.backup, cloudActive: false, reason: 'logged-out' } }

describe('cloud state mapping', () => {
  test('one state for every surface', () => {
    expect(cloudState(null)).toBe('hidden')
    expect(cloudState({ ...base, configured: false })).toBe('hidden')
    expect(cloudState(out)).toBe('signed-out')
    expect(cloudState({ ...out, problem: 'locked' })).toBe('unknown')
    expect(cloudState({ ...out, login: { id: 'x', phase: 'code', startedAt: 0, expiresAt: 1 } })).toBe('signing-in')
    expect(cloudState(base)).toBe('connected')
    expect(cloudState({ ...base, key: { ...base.key!, waitingForKey: true } })).toBe('waiting-for-key')
    expect(cloudState({ ...base, plan: { id: 'free', usedBytes: 20, quotaBytes: 20 } })).toBe('full')
  })
  test('the chip says it', () => {
    expect(chipFor(out, 'pt')).toEqual({ label: 'Entrar na Cloud', tone: 'accent' })
    expect(chipFor(base, 'en')).toEqual({ label: 'Cloud', tone: 'ok' })
    expect(chipFor({ ...base, key: { ...base.key!, waitingForKey: true } }, 'pt')!.tone).toBe('warn')
    expect(backupStateWord({ ...base, backup: { ...base.backup, cloudActive: false } }, 'pt').text).toBe('backup no disco')
  })
  test('an unreported usage is no bar, never 0', () => {
    expect(usageFraction({ id: 'pro', usedBytes: null, quotaBytes: 20 })).toBeNull()
    expect(usageFraction(undefined)).toBeNull()
  })
})

describe('the switch and the destination are one value', () => {
  test('on writes automatic, off writes disk only, and both read back the same value', () => {
    expect(switchValue(true)).toBe('auto')
    expect(switchValue(false)).toBe('off')
    for (const v of ['auto', 'on', 'off'] as const) expect(switchOn(v)).toBe(v !== 'off')
    expect(switchOn(switchValue(true))).toBe(true)
  })
  test('the switch reads off while the backup consent is off', () => {
    expect(backupSwitchOn(base)).toBe(true)
    expect(backupSwitchOn({ ...base, machine: { ...base.machine!, flows: { backup: false } } })).toBe(false)
    expect(backupSwitchOn({ ...base, backup: { ...base.backup, toCloud: 'off' } })).toBe(false)
  })
  test('explicit Cloud needs a sign-in', () => {
    expect(destinationDisabled('on', out)).toBe(true)
    expect(destinationDisabled('on', base)).toBe(false)
    expect(destinationDisabled('auto', out)).toBe(false)
  })
  test('where backups go now', () => {
    expect(currentDestination(base, 'pt')).toBe('Cloud + disco')
    expect(currentDestination({ ...out, backup: { ...out.backup, githubRepo: 'a/b' } }, 'en')).toBe('GitHub + disk')
    expect(currentDestination({ ...base, backup: { ...base.backup, cloudActive: false, reason: 'waiting-for-key', githubRepo: 'a/b' } }, 'en')).toContain('waiting')
  })
})

describe('banners', () => {
  const words: CloudStatus = { ...base, key: { ...base.key!, wordsPending: true, wordsToastAt: 't1' } }
  test('"remind me later" hides 7 days or until the next reminder, whichever first', () => {
    const later = { wordsLater: { at: 1000, toastAt: 't1' } }
    expect(wordsBannerVisible(words, {}, 1000)).toBe(true)
    expect(wordsBannerVisible(words, later, 1000 + WORDS_SNOOZE_MS - 1)).toBe(false)
    expect(wordsBannerVisible(words, later, 1000 + WORDS_SNOOZE_MS)).toBe(true)
    expect(wordsBannerVisible({ ...words, key: { ...words.key!, wordsToastAt: 't2' } }, later, 2000)).toBe(true)
  })
  test('what is shown, and what is put away', () => {
    const s: CloudStatus = { ...words, backup: { ...words.backup, githubRepo: 'a/b' }, paired: [{ id: 'm2', name: 'mac', os: 'macos', at: '' }] }
    expect(banners(s, {}, 0)).toEqual(['newpc', 'words', 'migration'])
    expect(banners(s, { seenComputers: ['m2'], migrationClosed: true }, 0)).toEqual(['words'])
    expect(banners({ ...out, pairAgain: 'x' }, {}, 0)).toEqual(['left'])
    expect(banners(out, {}, 0)).toEqual([])
  })
  test('stored notices are read totally', () => {
    expect(readCloudNotices('junk')).toEqual({})
    expect(readCloudNotices({ wordsLater: { at: 'x' }, migrationClosed: 'yes', seenComputers: [1, 'a'] })).toEqual({ seenComputers: ['a'] })
  })
})

test('the sign-in dialog offers the code only after the hint time', () => {
  const login = { id: 'x', phase: 'browser' as const, startedAt: 0, expiresAt: 100, hintAt: 20 }
  expect(signInStep(login, 19)).toBe('opening')
  expect(signInStep(login, 20)).toBe('waiting')
  expect(signInStep({ ...login, phase: 'denied' }, 0)).toBe('denied')
})

// What the account server offers decides what the app shows.
import { accountTitle, backupOffered, recoveryUntil, waitlistUrl } from './cloudView'

describe('capabilities in the screens', () => {
  const accountOnly: CloudStatus = { ...base, account: { email: 'a@b.test', signInMethods: ['google'], capabilities: ['account', 'bugreport'], recoveryPendingUntil: null } }
  const older: CloudStatus = { ...base, account: { email: 'a@b.test', signInMethods: [] } }

  test('absent capabilities = an older server = backup as before; a list without it = no backup anywhere', () => {
    expect(backupOffered(older)).toBe(true)
    expect(backupOffered(base)).toBe(true)
    expect(backupOffered(out)).toBe(true)
    expect(backupOffered(null)).toBe(true)
    expect(backupOffered({ ...base, account: { email: null, signInMethods: [], capabilities: ['account', 'backup'] } })).toBe(true)
    expect(backupOffered(accountOnly)).toBe(false)
  })

  test('without backup: no key/full/words banners, no Cloud destination, no backup words in the chip or aside', () => {
    const loud: CloudStatus = {
      ...accountOnly, key: { local: true, cloud: true, waitingForKey: true, wordsPending: true, wordsToastAt: 'x', unconfirmed: true },
      plan: { id: 'free', usedBytes: 20, quotaBytes: 20 }, backup: { ...base.backup, githubRepo: 'a/b' },
    }
    expect(banners(loud, {}, 0)).toEqual([])
    expect(cloudState(loud)).toBe('connected')
    expect(chipFor(loud, 'en')).toEqual({ label: 'Cloud', tone: 'ok' })
    expect(backupStateWord(loud, 'pt').text).toBe('conta conectada')
    expect(destinationDisabled('on', loud)).toBe(true)
    expect(currentDestination(loud, 'en')).toBe('GitHub + disk')
    // The same machine on an older server keeps every one of them.
    expect(banners({ ...loud, account: older.account }, {}, 0).length).toBeGreaterThan(0)
  })

  test('the recovery notice shows only while pending, first of all, and only when signed in', () => {
    const now = Date.parse('2026-12-07T12:00:00Z')
    const pending: CloudStatus = { ...accountOnly, account: { ...accountOnly.account!, recoveryPendingUntil: '2026-12-08T12:00:00Z' } }
    expect(recoveryUntil(pending, now)).toBe('2026-12-08T12:00:00Z')
    expect(banners(pending, {}, now)[0]).toBe('recovery')
    expect(banners(accountOnly, {}, now)).toEqual([])
    expect(recoveryUntil({ ...pending, account: { ...pending.account!, recoveryPendingUntil: '2026-12-01T00:00:00Z' } }, now)).toBeNull()
    expect(recoveryUntil({ ...pending, connected: false }, now)).toBeNull()
    expect(recoveryUntil(older, now)).toBeNull()
  })

  test('without backup nothing is titled "Cloud" when there is no e-mail to show', () => {
    expect(accountTitle({ ...accountOnly, account: { ...accountOnly.account!, email: null } }, 'pt')).toBe('Conectado à sua conta')
    expect(accountTitle({ ...older, account: { ...older.account!, email: null } }, 'en')).toBe('Signed in to Cloud')
  })

  test('the waitlist item opens <account origin>/lista', () => {
    const acc = { email: null, signInMethods: [], capabilities: ['account'] }
    expect(waitlistUrl({ cloudUrl: 'https://login.agentistics.com.br', account: acc })).toBe('https://login.agentistics.com.br/lista')
    expect(waitlistUrl({ cloudUrl: 'https://login.example/', account: acc })).toBe('https://login.example/lista')
    // An older Cloud (no capabilities) has no waitlist page: no item.
    expect(waitlistUrl({ cloudUrl: 'https://cloud.example', account: { email: null, signInMethods: [] } })).toBeNull()
    expect(waitlistUrl({ cloudUrl: 'https://login.example' })).toBeNull()
    expect(waitlistUrl({})).toBeNull()
    expect(waitlistUrl(null)).toBeNull()
  })
})

describe('the sign-in dialog title', () => {
  const noBackup = { connected: true, account: { signInMethods: [], capabilities: ['account'] } } as unknown as Pick<CloudStatus, 'connected' | 'account'>
  test('a connected account without backups is "your account", never "Cloud"', () => {
    expect(signInDialogTitle('connected', noBackup, false)).toBe('Signed in to your account')
    expect(signInDialogTitle('connected', noBackup, true)).toBe('Conectado à sua conta')
  })
  test('with backups on offer (or nothing known yet) it stays "Cloud"', () => {
    expect(signInDialogTitle('connected', base, false)).toBe('Signed in to Cloud')
    expect(signInDialogTitle('connected', null, true)).toBe('Conectado à Cloud')
  })
  test('the other steps', () => {
    expect(signInDialogTitle('code', null, false)).toBe('Sign in with a code')
    for (const step of ['denied', 'expired', 'failed']) expect(signInDialogTitle(step, null, false)).toBe('Sign-in did not finish')
    expect(signInDialogTitle('waiting', null, true)).toBe('Entrar na Cloud')
  })
})
