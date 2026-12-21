import { describe, expect, test } from 'bun:test'
import { mkdirSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { absorbArchiveMirrorOnce, buildApiResponse, setBuildDelayForTest, rebuildNow, peekApiResponse } from './data'
import { PREFERENCES_FILE, readPreferences, writePreferences, migrateArchiveMode } from './preferences'
import { SESSION_META_DIR, ARCHIVE_SESSION_META_DIR } from './config'
import { loadConsolidated, clearConsolidateMemo } from './consolidate'
import { isUnconfigured } from './cli-start'

const reset = () => rmSync(PREFERENCES_FILE, { force: true })

function meta(id: string) {
  return {
    session_id: id, project_path: '/tmp/absorb-proj', start_time: '2026-12-01T10:00:00.000Z', duration_minutes: 5,
    user_message_count: 2, assistant_message_count: 2, input_tokens: 4000, output_tokens: 1000,
    cache_read_input_tokens: 0, cache_creation_input_tokens: 0, tool_counts: {}, languages: {}, git_commits: 0, git_pushes: 0,
    lines_added: 0, lines_removed: 0, files_modified: 0, first_prompt: `p ${id}`,
  }
}

describe('R1 — a former `full` machine absorbs the mirror once', () => {
  const live = ['abs-live-1', 'abs-live-2']
  const mirrored = ['abs-mirror-1', 'abs-mirror-2', 'abs-mirror-3']
  const all = [...live, ...mirrored]
  const files = [
    ...live.map(id => join(SESSION_META_DIR, `${id}.json`)),
    ...mirrored.map(id => join(ARCHIVE_SESSION_META_DIR, `${id}.json`)),
  ]
  const cleanup = () => { for (const f of files) rmSync(f, { force: true }) }

  test('the consolidated store holds all five after the migration, the mirror is never deleted, a second boot changes nothing', async () => {
    cleanup(); reset()
    mkdirSync(SESSION_META_DIR, { recursive: true })
    mkdirSync(ARCHIVE_SESSION_META_DIR, { recursive: true })
    for (const id of live) writeFileSync(join(SESSION_META_DIR, `${id}.json`), JSON.stringify(meta(id)))
    for (const id of mirrored) writeFileSync(join(ARCHIVE_SESSION_META_DIR, `${id}.json`), JSON.stringify(meta(id)))
    await writePreferences({ archiveMode: 'full' })

    await migrateArchiveMode()
    expect((await readPreferences()).archiveMirror).toBe('pending')
    expect(await absorbArchiveMirrorOnce()).toBe('absorbed')
    expect((await readPreferences()).archiveMirror).toBe('absorbed')

    // The mirror stops being read: even with it gone, the store still has everything.
    for (const id of mirrored) expect(existsSync(join(ARCHIVE_SESSION_META_DIR, `${id}.json`))).toBe(true)
    for (const id of mirrored) rmSync(join(ARCHIVE_SESSION_META_DIR, `${id}.json`), { force: true })
    clearConsolidateMemo()
    const stored = await loadConsolidated()
    const mine = all.map(id => stored.get(id)).filter(Boolean)
    expect(mine.length).toBe(5)
    expect(mine.reduce((a, s) => a + (s!.input_tokens ?? 0) + (s!.output_tokens ?? 0), 0)).toBe(25000)

    // Second boot: nothing to do, nothing rewritten.
    const bytes = readFileSync(PREFERENCES_FILE, 'utf8')
    await migrateArchiveMode()
    expect(await absorbArchiveMirrorOnce()).toBe('skipped')
    expect(readFileSync(PREFERENCES_FILE, 'utf8')).toBe(bytes)
    cleanup(); reset()
  }, 60_000)

  test('a machine that was never `full` owes no absorption', async () => {
    reset()
    await writePreferences({ archiveMode: 'off' })
    await migrateArchiveMode()
    expect((await readPreferences()).archiveMirror).toBeUndefined()
    expect(await absorbArchiveMirrorOnce()).toBe('skipped')
    reset()
  })

  test('a failed absorbing build stays pending for the next boot', async () => {
    reset()
    await writePreferences({ archiveSessions: true })
    await migrateArchiveMode()
    expect(await absorbArchiveMirrorOnce(async () => { throw new Error('boom') })).toBe('failed')
    expect((await readPreferences()).archiveMirror).toBe('pending')
    reset()
  })
})

describe('R4 — the first-run wizard survives the boot writing archiveMode', () => {
  test('a NEW user whose server already booted still sees the wizard', async () => {
    reset()
    await migrateArchiveMode() // what the server does at boot on an empty file
    expect((await readPreferences()).archiveMode).toBe('consolidate')
    expect(await isUnconfigured()).toBe(true)
    reset()
  })

  test('a user who finished the wizard does not', async () => {
    reset()
    await migrateArchiveMode()
    await writePreferences({ setupDone: true })
    expect(await isUnconfigured()).toBe(false)
    reset()
  })

  test('a user who had an archiveMode (or the legacy boolean) saved before this version is already configured', async () => {
    for (const before of [{ archiveMode: 'off' as const }, { archiveMode: 'full' as const }, { archiveMode: 'consolidate' as const }, { archiveSessions: false }]) {
      reset()
      await writePreferences(before)
      await migrateArchiveMode()
      expect(await isUnconfigured()).toBe(false)
    }
    reset()
  })
})

describe('R3 — the absorbing build starts WITH the mirror, whatever was already running', () => {
  const live = ['r3-live-1', 'r3-live-2']
  const mirrored = ['r3-mirror-1', 'r3-mirror-2', 'r3-mirror-3']
  const files = [
    ...live.map(id => join(SESSION_META_DIR, `${id}.json`)),
    ...mirrored.map(id => join(ARCHIVE_SESSION_META_DIR, `${id}.json`)),
  ]
  const cleanup = () => { for (const f of files) rmSync(f, { force: true }) }
  const seed = async () => {
    cleanup(); reset()
    mkdirSync(SESSION_META_DIR, { recursive: true })
    mkdirSync(ARCHIVE_SESSION_META_DIR, { recursive: true })
    for (const id of live) writeFileSync(join(SESSION_META_DIR, `${id}.json`), JSON.stringify(meta(id)))
    for (const id of mirrored) writeFileSync(join(ARCHIVE_SESSION_META_DIR, `${id}.json`), JSON.stringify(meta(id)))
    await writePreferences({ archiveMode: 'full' })
    await migrateArchiveMode()
  }

  test('(a) a build already in flight (started without the mirror) does not cost the mirror sessions', async () => {
    await seed()
    setBuildDelayForTest(400)
    try {
      const early = buildApiResponse() // what the telemetry schedule / an early client does
      early.catch(() => undefined)
      expect(await absorbArchiveMirrorOnce()).toBe('absorbed')
      await early
    } finally { setBuildDelayForTest(0) }
    expect((await readPreferences()).archiveMirror).toBe('absorbed')
    for (const id of mirrored) rmSync(join(ARCHIVE_SESSION_META_DIR, `${id}.json`), { force: true })
    clearConsolidateMemo()
    const stored = await loadConsolidated()
    expect([...live, ...mirrored].filter(id => stored.has(id)).length).toBe(5)
    cleanup(); reset()
  }, 60_000)

  test('(b) a build that did not read the mirror never marks `absorbed`', async () => {
    await seed()
    expect(await absorbArchiveMirrorOnce(async () => { await rebuildNow(); return peekApiResponse() })).toBe('failed')
    expect((await readPreferences()).archiveMirror).toBe('pending')
    cleanup(); reset()
  }, 60_000)
})
