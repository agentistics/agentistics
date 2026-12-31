import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

/**
 * CLAUDE.md and AGENTS.md are loaded into EVERY session, so their size is a per-session token tax
 * (the 321 KB CLAUDE.md cost ~90k tokens before any work started). They stay short indexes; detail
 * lives in docs/claude/<area>.md, read on demand.
 */
const ROOT = join(import.meta.dir, '..')
const MAX_BYTES = 25 * 1024

describe('CLAUDE.md / AGENTS.md stay short indexes', () => {
  for (const name of ['CLAUDE.md', 'AGENTS.md']) {
    test(`${name} is at most 25 KB`, () => {
      const p = join(ROOT, name)
      if (!existsSync(p)) return
      expect(statSync(p).size).toBeLessThanOrEqual(MAX_BYTES)
    })
  }

  test('every docs/claude/*.md linked from the index exists', () => {
    const text = readFileSync(join(ROOT, 'CLAUDE.md'), 'utf8')
    const links = [...text.matchAll(/\]\((docs\/claude\/[^)#\s]+)\)/g)].map((m) => m[1]!)
    expect(links.length).toBeGreaterThan(0)
    const missing = links.filter((l) => !existsSync(join(ROOT, l)))
    expect(missing).toEqual([])
  })

  test('every docs/claude/*.md file is linked from the index', () => {
    const text = readFileSync(join(ROOT, 'CLAUDE.md'), 'utf8')
    const { readdirSync } = require('node:fs') as typeof import('node:fs')
    const orphans = readdirSync(join(ROOT, 'docs', 'claude'))
      .filter((f) => f.endsWith('.md'))
      .filter((f) => !text.includes(`docs/claude/${f}`))
    expect(orphans).toEqual([])
  })
})
