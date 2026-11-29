import { expect, test } from 'bun:test'
import { RELEASES } from './releases'

test('2.228.1 announces the Mac vault setup fix in both languages', () => {
  const r = RELEASES['2.228.1']
  expect(r).toBeDefined()
  expect(r!.fixes.length).toBeGreaterThan(0)
  for (const l of r!.fixes) { expect(l.pt).toContain('Mac'); expect(l.en).toContain('Mac') }
})

// Cloud pieces ship a little at a time and are not usable until the Cloud launches, so none of them
// may be announced to a person before that (owner, 2026-11-29). A Cloud-only release uses an
// `internal: true` entry. Ollama Cloud is a third-party model and is not matched.
const CLOUD_ANNOUNCEMENT = /agentistics cloud|agentop cloud|backup --to cloud|backup na nuvem|cloud backup/i

test('no release line announces an Agentistics Cloud feature', () => {
  const offending: string[] = []
  for (const [version, notes] of Object.entries(RELEASES)) {
    for (const l of [...notes.features, ...notes.fixes]) {
      for (const text of [l.pt, l.en]) if (CLOUD_ANNOUNCEMENT.test(text)) offending.push(`${version}: ${text}`)
    }
  }
  expect(offending).toEqual([])
})

test('an internal entry carries no lines', () => {
  for (const notes of Object.values(RELEASES)) {
    if (notes.internal) expect(notes.features.length + notes.fixes.length).toBe(0)
  }
})
