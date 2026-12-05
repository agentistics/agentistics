import { describe, expect, it } from 'bun:test'
import { HARNESS_MODELS, modelLabel, modelsFor } from './harnessModels'
import { SPAWN_SPECS_MODEL_IDS } from './harnessModels'

describe('HARNESS_MODELS', () => {
  it('gives claude the aliases, labelled with their target, and every full id', () => {
    const ids = modelsFor('claude').map(m => m.id)
    expect(ids.slice(0, 4)).toEqual(['fable', 'opus', 'sonnet', 'haiku'])
    expect(ids.filter(i => i.startsWith('claude-'))).toHaveLength(13)
    expect(modelLabel('claude', 'opus')).toBe('Opus 5.5')
    expect(modelLabel('claude', 'haiku')).toBe('Haiku 5.5')
    expect(modelLabel('claude', 'claude-opus-4-8')).toBe('Opus 4.8')
  })

  it('carries provenance on every entry — a pair with no source may not exist', () => {
    for (const [harness, options] of Object.entries(HARNESS_MODELS)) {
      for (const o of options) {
        expect(o.id, `${harness} id`).not.toBe('')
        expect(o.label, `${harness} label`).not.toBe('')
        expect(o.verifiedAt, `${harness}/${o.id} verifiedAt`).toMatch(/^\d{4}-\d{2}-\d{2}$/)
        expect(o.source, `${harness}/${o.id} source`).not.toBe('')
      }
    }
  })

  it('names every harness, so adding one breaks the build here', () => {
    for (const h of ['claude', 'codex', 'gemini', 'copilot', 'antigravity', 'kimi', 'opencode']) {
      expect(HARNESS_MODELS[h as keyof typeof HARNESS_MODELS]).toBeDefined()
    }
  })

  it("prints agy's names exactly as `agy models` does, capitalised suffix included", () => {
    // `agy models` prints `gemini-3.8-flash-high\tGemini 3.8 Flash (High)`. An earlier pass
    // lower-cased the suffix, which is a name the harness never shows.
    expect(modelLabel('antigravity', 'gemini-3.8-flash-high')).toBe('Gemini 3.8 Flash (High)')
    expect(modelLabel('antigravity', 'gemini-3.1-pro-low')).toBe('Gemini 3.1 Pro (Low)')
    expect(modelsFor('antigravity')).toHaveLength(14)
  })

  it('has no entry for a harness whose CLI publishes no list', () => {
    // Re-measured 2026-09-04 against codex-cli 0.113.0, gemini 0.55.1 and kimi 0.38.0: none of
    // the three names a model anywhere in its own output. See the comments beside each entry.
    expect(modelsFor('gemini')).toEqual([])
    expect(modelsFor('kimi')).toEqual([])
  })

  it('falls back to the id when a label is unknown, never to an invented name', () => {
    expect(modelLabel('claude', 'claude-opus-5-20260101')).toBe('claude-opus-5-20260101')
    expect(modelLabel('nope', 'x')).toBe('x')
  })

  it('exports exactly the ids the spawn specs accept, so one list feeds both surfaces', () => {
    expect(SPAWN_SPECS_MODEL_IDS.claude).toEqual(modelsFor('claude').map(m => m.id))
    expect(SPAWN_SPECS_MODEL_IDS.codex).toHaveLength(6)
  })
})
