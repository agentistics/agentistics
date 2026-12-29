import { describe, expect, test } from 'bun:test'
import {
  AUTHOR_TIER_RULE, AUTHOR_TIER_RULE_PT, LEADER_HANDOFF_BRIEF, LEADER_HANDOFF_RULE, LEADER_HANDOFF_RULE_PT, LEADER_HANDOFF_RULE_PT_FULL,
  LEADER_RULE_ITEMS, QA_LOOP_RULE, QA_LOOP_RULE_PT, QA_ROUTING_RULE, QA_ROUTING_RULE_PT,
  leaderRulesText, missingLeaderItems, roleBrief, roleChangeNote,
} from '@agentistics/core'
import { briefingSkills, briefingText, PLAN_LIMITS_TOOL } from './briefing'
import { contextText } from './sessions/agentistics-context'

const skill = (name: string) => briefingSkills().find(s => s.name === name)!.body
const VENDOR_WORDS = /\b(claude|anthropic|opus|sonnet|haiku|fable|gpt|codex|openai|gemini|kimi|muse|copilot|opencode|hermes|antigravity|qwen)\b/i

/** Every piece of rule text a session can be handed, as BUILT (not the constants it is built from). */
function builtTexts(): Array<[string, string]> {
  const out: Array<[string, string]> = []
  for (const lang of ['en', 'pt'] as const) {
    out.push([`leaderRulesText(${lang})`, leaderRulesText(lang)])
    out.push([`briefingText(${lang})`, briefingText(lang)])
    out.push([`briefingText(${lang}, limits+away)`, briefingText(lang, { planLimitsAvailable: true, away: true })])
    for (const role of ['leader', 'worker', null] as const) {
      out.push([`roleBrief(${String(role)}, ${lang})`, roleBrief(role, lang)])
      out.push([`roleChangeNote(${String(role)}, ${lang})`, roleChangeNote(role, lang)])
    }
  }
  for (const withLimits of [false, true]) for (const s of briefingSkills({ planLimitsAvailable: withLimits })) out.push([`skill ${s.name} limits=${withLimits}`, s.body])
  return out
}

describe('leadership and QA rules ship in the product, for every harness', () => {
  test('the QA skill carries the one-pass loop and the risk routing, once', () => {
    const qa = skill('agentistics-qa-releases')
    expect(qa).toContain(QA_LOOP_RULE)
    expect(qa).toContain(QA_ROUTING_RULE)
    expect(qa.split(QA_LOOP_RULE).length - 1).toBe(1)
    for (const piece of ['ONE pass', 'P1/P2/P3', 'nothing more to report', 'SAME reviewer model', 'previous list plus regressions', 'resumes the AUTHOR session', '3rd rejection', 'One slice per piece']) {
      expect(QA_LOOP_RULE).toContain(piece)
    }
    expect(QA_ROUTING_RULE).toContain('light-tier model or another provider')
    expect(QA_ROUTING_RULE).toContain('never the author model')
    expect(QA_ROUTING_RULE).toContain('top tier only for security or architecture')
  })

  test('the leader context carries every rule; the hand-offs skill only points at them (no leader rules for workers)', () => {
    const leader = roleBrief('leader')
    expect(leader).toContain(QA_ROUTING_RULE)
    expect(leader).toContain(QA_LOOP_RULE)
    expect(leader).toContain(AUTHOR_TIER_RULE)
    expect(leader).toContain(LEADER_HANDOFF_RULE)
    expect(missingLeaderItems(leader)).toEqual([])
    expect(roleBrief('worker')).not.toContain(QA_LOOP_RULE)
    const handoffs = skill('agentistics-sessions-hand-offs')
    expect(handoffs).not.toContain(QA_LOOP_RULE)
    expect(handoffs).not.toContain(QA_ROUTING_RULE)
    expect(handoffs).not.toContain('Leader rules:')
    expect(handoffs).toContain('arrive with the leader role')
  })

  test('the hand-off rule is ~60% of the window or the Settings hand-off threshold, whichever comes first, in every wording and both languages', () => {
    for (const t of [LEADER_HANDOFF_RULE, LEADER_HANDOFF_BRIEF, LEADER_HANDOFF_RULE_PT, LEADER_HANDOFF_RULE_PT_FULL]) {
      expect(t).toContain('60%')
      expect(t).not.toContain('150k')
      expect(t).toMatch(/Settings|Ajustes/)
    }
    expect(LEADER_HANDOFF_RULE).toContain('whichever comes first')
    expect(LEADER_HANDOFF_BRIEF).toContain('whichever comes first')
    expect(LEADER_HANDOFF_RULE_PT).toContain('o que vier primeiro')
    expect(LEADER_HANDOFF_RULE_PT_FULL).toContain('o que vier primeiro')
    expect(LEADER_HANDOFF_RULE).toContain('file plus grep or a cheap worker')
    expect(briefingText('en')).toContain(LEADER_HANDOFF_BRIEF)
    expect(briefingText('pt')).toContain(LEADER_HANDOFF_RULE_PT)
    expect(briefingText('en', { away: true })).toContain(LEADER_HANDOFF_BRIEF)
  })

  test('harness-neutral: no vendor or model name in ANY built text (constants, leader items, role briefs, skill bodies, briefings)', () => {
    for (const [name, text] of builtTexts()) {
      expect(text.match(VENDOR_WORDS)?.[0] ?? null, name).toBeNull()
    }
    for (const item of LEADER_RULE_ITEMS) {
      expect(item.text.match(VENDOR_WORDS)?.[0] ?? null, `item ${item.id} en`).toBeNull()
      expect(item.pt.match(VENDOR_WORDS)?.[0] ?? null, `item ${item.id} pt`).toBeNull()
      expect(item.text).not.toMatch(/["\n]/)
      expect(item.pt).not.toMatch(/["\n]/)
    }
    expect(AUTHOR_TIER_RULE).toContain('top tier only for design and hard bugs')
    expect(AUTHOR_TIER_RULE).toContain('mid tier')
  })

  test('the detector is real: a vendor name in a literal leader item is caught', () => {
    expect('Close with a Codex handback'.match(VENDOR_WORDS)).not.toBeNull()
    expect('Use a Haiku model for QA'.match(VENDOR_WORDS)).not.toBeNull()
  })
})

describe('Portuguese renders the Portuguese rules, English renders the English ones', () => {
  const input = { sessionId: 's1', cwd: '/w', toolNames: [PLAN_LIMITS_TOOL], role: 'leader' as const }

  test('every item has a Portuguese twin that differs from the English one', () => {
    for (const i of LEADER_RULE_ITEMS) {
      expect(i.pt.length, i.id).toBeGreaterThan(20)
      expect(i.pt, i.id).not.toBe(i.text)
    }
    expect(leaderRulesText('pt').startsWith('Regras do líder:')).toBe(true)
    expect(leaderRulesText().startsWith('Leader rules:')).toBe(true)
    expect(missingLeaderItems(leaderRulesText('pt'), 'pt')).toEqual([])
    expect(missingLeaderItems(leaderRulesText('pt'))).toHaveLength(LEADER_RULE_ITEMS.length)
  })

  test('a PT leader context carries the PT QA, author-tier and hand-off rules and no EN rule sentence', () => {
    const t = contextText({ ...input, lang: 'pt' })
    for (const pt of [QA_LOOP_RULE_PT, QA_ROUTING_RULE_PT, AUTHOR_TIER_RULE_PT, LEADER_HANDOFF_RULE_PT_FULL]) expect(t).toContain(pt)
    for (const i of LEADER_RULE_ITEMS) expect(t, `EN ${i.id}`).not.toContain(i.text)
    expect(t).not.toContain(LEADER_HANDOFF_BRIEF)
    expect(t).toContain(LEADER_HANDOFF_RULE_PT)
  })

  test('an EN leader context carries the EN rules and no PT rule sentence', () => {
    const t = contextText({ ...input, lang: 'en' })
    for (const i of LEADER_RULE_ITEMS) {
      expect(t, `EN ${i.id}`).toContain(i.text)
      expect(t, `PT ${i.id}`).not.toContain(i.pt)
    }
  })

  test('the role-change note follows the language', () => {
    expect(roleChangeNote('leader', 'pt')).toContain(QA_LOOP_RULE_PT)
    expect(roleChangeNote('leader', 'pt')).not.toContain(QA_LOOP_RULE)
    expect(roleChangeNote('leader')).toContain(QA_LOOP_RULE)
  })
})

describe('size pins', () => {
  test('the plain general briefing stays under 1900 chars', () => {
    expect(briefingText('en').length).toBeLessThan(1900)
    expect(briefingText('pt').length).toBeLessThan(1900)
  })

  test('the INJECTED briefing with plan limits stays under 2200 chars in both languages', () => {
    expect(briefingText('en', { planLimitsAvailable: true }).length).toBeLessThan(2200)
    expect(briefingText('pt', { planLimitsAvailable: true }).length).toBeLessThan(2200)
  })
})
