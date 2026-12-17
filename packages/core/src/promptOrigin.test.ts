import { describe, expect, test } from 'bun:test'
import { promptOriginMatches, promptOriginOf, sanitizePromptOrigin } from './promptOrigin'

describe('promptOriginOf', () => {
  test('a verified parent marks the first prompt: handoff, else brief', () => {
    expect(promptOriginOf({ prompt: 'Take over\n  the work', parentSessionId: 'p1', verified: true, handoff: true }))
      .toEqual({ from: 'p1', kind: 'handoff', prefix: 'Take over the work' })
    expect(promptOriginOf({ prompt: 'Do X', parentSessionId: 'p1', verified: true })?.kind).toBe('brief')
  })
  test('no verified parent, or no prompt: nothing is marked (the owner opened it)', () => {
    expect(promptOriginOf({ prompt: 'Do X', parentSessionId: 'p1', verified: false })).toBeUndefined()
    expect(promptOriginOf({ prompt: 'Do X', verified: true })).toBeUndefined()
    expect(promptOriginOf({ parentSessionId: 'p1', verified: true })).toBeUndefined()
    expect(promptOriginOf({ prompt: '   ', parentSessionId: 'p1', verified: true })).toBeUndefined()
  })
})

describe('promptOriginMatches', () => {
  const origin = promptOriginOf({ prompt: 'Brief:  fix the bug', parentSessionId: 'p1', verified: true })
  test('matches the turn, also when the harness prepended its context block', () => {
    expect(promptOriginMatches(origin, 'Brief: fix the bug')).toBe(true)
    expect(promptOriginMatches(origin, '<agentistics-context>x\ny</agentistics-context>\n\nBrief:\nfix the bug')).toBe(true)
  })
  test('A4: the turn must START with the prompt — the words merely inside a turn do not match', () => {
    expect(promptOriginMatches(origin, 'please read this. Brief: fix the bug')).toBe(false)
    expect(promptOriginMatches(origin, '<ctx>x</ctx>\n\nBrief: fix the bug')).toBe(false)
  })
  test('A4: a prompt of normal length may be followed by more text in the turn', () => {
    const long = promptOriginOf({ prompt: 'Implement the card exactly as the spec says', parentSessionId: 'p1', verified: true })
    expect(promptOriginMatches(long, 'Implement the card exactly as the spec says\n\n(appended by the harness)')).toBe(true)
    expect(promptOriginMatches(long, 'my own note: Implement the card exactly as the spec says')).toBe(false)
  })
  test('A4: a prompt too short to tell from speech must equal the whole turn', () => {
    const short = promptOriginOf({ prompt: 'continue', parentSessionId: 'p1', verified: true })
    expect(promptOriginMatches(short, 'continue')).toBe(true)
    expect(promptOriginMatches(short, 'continue with the migration, please')).toBe(false)
    expect(promptOriginMatches(short, 'ok, continue')).toBe(false)
  })
  test('other text or no origin never matches', () => {
    expect(promptOriginMatches(origin, 'something else')).toBe(false)
    expect(promptOriginMatches(undefined, 'Brief: fix the bug')).toBe(false)
  })
})

describe('sanitizePromptOrigin', () => {
  test('keeps only the closed shape', () => {
    expect(sanitizePromptOrigin({ from: 'a', kind: 'brief', prefix: 'x' })).toEqual({ from: 'a', kind: 'brief', prefix: 'x' })
    expect(sanitizePromptOrigin({ from: 'a', kind: 'other', prefix: 'x' })).toBeUndefined()
    expect(sanitizePromptOrigin('x')).toBeUndefined()
  })
})
