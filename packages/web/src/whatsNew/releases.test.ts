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
// Owner, 2026-12-17: nothing about the Cloud reaches a user until it launches. The old pattern let
// "Nuvem", "Rodar em…" and "outro dos seus computadores" through in 2.263–2.265. From 2.263.0 on any
// line that mentions it, in either language, fails. (Older entries predate the rule; "Ollama Cloud"
// and a "remote repository" there are not about our Cloud.)
const CLOUD_ANNOUNCEMENT = /agentistics cloud|agentop cloud|backup --to cloud|backup na nuvem|cloud backup/i
const CLOUD_ANYWHERE = /nuvem|\bcloud\b|remot[eao]|rodar em|run on|visor|viewer|outros? (dos seus )?computadore?s?|other (of your )?computers?/i
const STRICT_FROM = [2, 263, 0]
const isStrict = (v: string): boolean => {
  const n = v.split('.').map(Number)
  for (let i = 0; i < 3; i++) if (n[i] !== STRICT_FROM[i]) return (n[i] ?? 0) > STRICT_FROM[i]!
  return true
}

test('no release line announces an Agentistics Cloud feature', () => {
  const offending: string[] = []
  for (const [version, notes] of Object.entries(RELEASES)) {
    for (const l of [...notes.features, ...notes.fixes]) {
      for (const text of [l.pt, l.en]) {
        if (CLOUD_ANNOUNCEMENT.test(text) || (isStrict(version) && CLOUD_ANYWHERE.test(text))) offending.push(`${version}: ${text}`)
      }
    }
  }
  expect(offending).toEqual([])
})

test('the Cloud pattern catches the lines that leaked in 2.265.0', () => {
  for (const t of ['Comece uma sessão em um dos seus computadores a partir da Nuvem ("Rodar em…").', 'Correções no visor remoto.',
    'Start a session on one of your computers from the Cloud ("Run on…").', 'Remote viewer fixes.', 'Open a session on another of your computers.']) {
    expect(CLOUD_ANYWHERE.test(t)).toBe(true)
  }
})

test('an internal entry carries no lines', () => {
  for (const notes of Object.values(RELEASES)) {
    if (notes.internal) expect(notes.features.length + notes.fixes.length).toBe(0)
  }
})
