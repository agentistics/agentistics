import { describe, expect, test } from 'bun:test'
import { applyRecommendedDefaults, runSetup, SETUP_USAGE } from './cli-setup'
import { PREFERENCES_FILE, readPreferences, writePreferences, migrateArchiveMode, archiveModeMigration, resolveArchiveMode, getArchiveMode } from './preferences'
import { ARCHIVE_PROJECTS_DIR } from './config'
import { rmSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

describe('runSetup --help', () => {
  for (const flag of ['--help', '-h']) {
    test(`${flag} prints the usage and exits 0 without a TTY`, async () => {
      const chunks: string[] = []
      const orig = process.stdout.write.bind(process.stdout)
      process.stdout.write = ((c: string | Uint8Array) => { chunks.push(String(c)); return true }) as typeof process.stdout.write
      try {
        expect(await runSetup([flag])).toBe(0)
      } finally {
        process.stdout.write = orig
      }
      expect(chunks.join('')).toBe(SETUP_USAGE)
    })
  }

  test('setup no longer asks for a metrics mode', () => {
    expect(SETUP_USAGE).not.toContain('archive mode')
    expect(SETUP_USAGE).toContain('always saved')
  })
})

describe('the single metrics mode', () => {
  const reset = () => rmSync(PREFERENCES_FILE, { force: true })

  test('resolves to consolidate whatever the file says', async () => {
    expect(resolveArchiveMode({})).toBe('consolidate')
    expect(resolveArchiveMode({ archiveMode: 'off' })).toBe('consolidate')
    expect(resolveArchiveMode({ archiveMode: 'full' })).toBe('consolidate')
    expect(resolveArchiveMode({ archiveSessions: false })).toBe('consolidate')
    expect(await getArchiveMode()).toBe('consolidate')
  })

  test('the pure migration patch: nothing once on consolidate, a rewrite otherwise', () => {
    expect(archiveModeMigration({ archiveMode: 'consolidate' })).toBeUndefined()
    for (const p of [{}, { archiveMode: 'off' as const }, { archiveMode: 'full' as const }, { archiveSessions: true }]) {
      expect(archiveModeMigration(p)).toMatchObject({ archiveMode: 'consolidate' })
    }
  })

  test('off -> consolidate on the first boot, and a second run changes nothing', async () => {
    reset()
    await writePreferences({ archiveMode: 'off', theme: 'light' })
    await migrateArchiveMode()
    const after = await readPreferences()
    expect(after.archiveMode).toBe('consolidate')
    expect(after.theme).toBe('light') // the rest of the document is untouched
    const bytes = readFileSync(PREFERENCES_FILE, 'utf8')
    await migrateArchiveMode()
    expect(readFileSync(PREFERENCES_FILE, 'utf8')).toBe(bytes)
    reset()
  })

  test('the legacy boolean goes with it', async () => {
    reset()
    writeFileSync(PREFERENCES_FILE, JSON.stringify({ archiveSessions: true }))
    await migrateArchiveMode()
    const raw = JSON.parse(readFileSync(PREFERENCES_FILE, 'utf8'))
    expect(raw.archiveMode).toBe('consolidate')
    expect('archiveSessions' in raw).toBe(false)
    reset()
  })

  test('full -> consolidate WITHOUT deleting what the raw mirror already stored', async () => {
    reset()
    mkdirSync(ARCHIVE_PROJECTS_DIR, { recursive: true })
    const kept = join(ARCHIVE_PROJECTS_DIR, 'migration-keeps-me.jsonl')
    writeFileSync(kept, '{"type":"user"}\n')
    await writePreferences({ archiveMode: 'full' })
    await migrateArchiveMode()
    expect((await readPreferences()).archiveMode).toBe('consolidate')
    expect(existsSync(kept)).toBe(true)
    expect(readFileSync(kept, 'utf8')).toBe('{"type":"user"}\n')
    rmSync(kept, { force: true })
    reset()
  })
})

describe('applyRecommendedDefaults', () => {
  const reset = () => rmSync(PREFERENCES_FILE, { force: true })

  test('an absent mode is written as consolidate, and a second run changes nothing', async () => {
    reset()
    expect(await applyRecommendedDefaults()).toContain('always saved')
    expect((await readPreferences()).archiveMode).toBe('consolidate')
    expect(await applyRecommendedDefaults()).toContain('nothing to change')
    reset()
  })

  for (const mode of ['off', 'full'] as const) {
    test(`an old '${mode}' is moved onto consolidate (setup asks nothing)`, async () => {
      reset()
      await writePreferences({ archiveMode: mode })
      await applyRecommendedDefaults()
      expect((await readPreferences()).archiveMode).toBe('consolidate')
      reset()
    })
  }
})
