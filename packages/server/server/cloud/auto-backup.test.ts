// PV.9c — what a sign-in does for backups, with the service stubbed: first computer, second computer, kept choices.
import { describe, expect, test } from 'bun:test'
import { autoBackupAfterLogin, type AutoBackupDeps } from './auto-backup'
import type { CloudReply } from './ops'

function harness(outcome: string | CloudReply, over: Partial<AutoBackupDeps> & { prefs?: Record<string, unknown>; github?: string | null } = {}) {
  const out: string[] = []
  const writes: Record<string, unknown>[] = []
  const notes: string[] = []
  let started = 0
  const asked: string[] = []
  const deps: AutoBackupDeps = {
    ask: async req => {
      asked.push(req.op)
      if (req.op === 'cloud-keys-auto') return typeof outcome === 'string' ? { ok: true, outcome, fingerprint: 'ff' } : outcome
      return { ok: true, plan: { id: 'free' } }
    },
    out: l => out.push(l), interactive: false,
    readBackup: async () => over.prefs ?? {},
    writeBackup: async p => { writes.push(p) },
    startBackup: () => { started++ },
    githubRepo: async () => over.github ?? null,
    notify: c => notes.push(c),
    ...over,
  }
  return { deps, out, writes, notes, asked, started: () => started }
}

describe('first computer (the key is born here)', () => {
  test('daily 10:00 when the schedule was off, auto destination, one backup now, the words notice', async () => {
    const h = harness('created')
    expect(await autoBackupAfterLogin(h.deps)).toBe('created')
    expect(h.writes[0]).toMatchObject({ schedule: 'daily', atHour: 10, toCloud: 'auto' })
    expect(h.started()).toBe(1)
    expect(h.out.join('\n')).toContain('24 recovery words')
    expect(h.notes).toContain('backup.cloud_words_unsaved')
  })
  test('a schedule chosen before is kept', async () => {
    const h = harness('created', { prefs: { schedule: 'weekly' } })
    await autoBackupAfterLogin(h.deps)
    expect(h.writes[0]).not.toHaveProperty('schedule')
    expect(h.started()).toBe(1)
  })
  test('someone who turned the Cloud copy off keeps it off and nothing is sent', async () => {
    const h = harness('created', { prefs: { toCloud: 'off' } })
    await autoBackupAfterLogin(h.deps)
    expect(h.writes[0]).not.toHaveProperty('toCloud')
    expect(h.started()).toBe(0)
  })
  test('asked to show the words now, it does', async () => {
    let shown = 0
    const h = harness('created', { interactive: true, yes: async () => true, showWords: async () => { shown++; return 0 } })
    await autoBackupAfterLogin(h.deps)
    expect(shown).toBe(1)
  })
})

describe('second computer (the account already has a key this machine lacks)', () => {
  test('"waiting for your key": schedule on, destination auto, NO immediate backup, the way to unlock offered', async () => {
    const h = harness('waiting_for_key')
    expect(await autoBackupAfterLogin(h.deps)).toBe('waiting-for-key')
    expect(h.writes[0]).toMatchObject({ schedule: 'daily', toCloud: 'auto' })
    expect(h.started()).toBe(0)
    expect(h.out.join('\n')).toContain('cloud keys recover')
    expect(h.notes).toContain('backup.cloud_waiting_for_key')
    expect(h.notes).not.toContain('backup.cloud_words_unsaved')
  })
})

describe('signing in again with the key already here', () => {
  test('same account: no words notice, a backup starts', async () => {
    const h = harness('already_local')
    expect(await autoBackupAfterLogin(h.deps)).toBe('existing')
    expect(h.notes).not.toContain('backup.cloud_words_unsaved')
    expect(h.started()).toBe(1)
  })
})

describe('GitHub to Cloud migration notice', () => {
  test('shown once to someone with GitHub configured', async () => {
    const h = harness('created', { github: 'me/backups' })
    await autoBackupAfterLogin(h.deps)
    expect(h.out.join('\n')).toContain('me/backups')
    expect(h.notes).toContain('backup.github_migration')
    expect(h.writes.some(w => typeof w.githubMigrationNoticeAt === 'string')).toBe(true)
    const again = harness('already_local', { github: 'me/backups', prefs: { githubMigrationNoticeAt: '2026-11-01T00:00:00Z' } })
    await autoBackupAfterLogin(again.deps)
    expect(again.notes).not.toContain('backup.github_migration')
  })
  test('nothing about GitHub for someone without it', async () => {
    const h = harness('created')
    await autoBackupAfterLogin(h.deps)
    expect(h.notes).not.toContain('backup.github_migration')
  })
})

describe('a failed set-up never fails the sign-in', () => {
  test('a refusal is said and nothing else happens', async () => {
    const h = harness({ ok: false, code: 'unreachable', sentence: 'The Cloud could not be reached.' })
    expect(await autoBackupAfterLogin(h.deps)).toBe('skipped')
    expect(h.started()).toBe(0)
    expect(h.writes).toEqual([])
    expect(h.out[0]).toContain('could not be reached')
  })
})
