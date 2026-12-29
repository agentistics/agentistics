import { describe, expect, it } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The raw `full` archive mirror is gone (consolidate is the only mode). Its copy used to run on EVERY
 * watcher event for nothing, because `archiveEnabled()` had answered `false` for a long time. What an
 * old mirror already wrote to disk is only READ now (`data.ts`, the one-time absorption).
 */
describe('the retired archive mirror stays retired', () => {
  const sse = readFileSync(join(import.meta.dir, 'sse.ts'), 'utf8')

  it('has no module left to copy transcripts into the archive', () => {
    expect(existsSync(join(import.meta.dir, 'archive.ts'))).toBe(false)
  })

  it('the watcher does not copy a changed file anywhere', () => {
    expect(sse).not.toMatch(/from '\.\/archive'/)
    expect(sse).not.toMatch(/mirrorFile|fullSync|snapshotStatsCache/)
  })
})
