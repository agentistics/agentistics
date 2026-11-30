import { describe, expect, test } from 'bun:test'
import {
  criteriaChipsLine, criteriaScope, criterionTextHash, isEngineOnlyMetKey, isStaleTestCriterion, normalizeCriteria,
  manualReviewerRefusal, openCriteria, reportVerdictPasses, unverifiedKeys, waiverRoleFor, waiversToConfirm, type Criterion,
} from './taskCriteria'

const c = (key: string, over: Partial<Criterion> = {}): Criterion => ({
  id: `ac-${key}`, key, text: `${key} text`, verify: { kind: 'test' }, reqKeys: [], state: 'open', textHash: criterionTextHash(`${key} text`), ...over,
})

describe('normalizeCriteria — total, never repairs a half-read record', () => {
  test('keeps valid criteria and drops malformed ones', () => {
    const out = normalizeCriteria([
      c('AC-1'),
      { id: 'ac-x', key: '', text: 'no key', verify: { kind: 'test' }, state: 'open' },
      { id: 'ac-y', key: 'AC-2', text: 't', verify: { kind: 'nope' }, state: 'open' },
      { id: 'ac-z', key: 'AC-3', text: 't', verify: { kind: 'print', ref: '390' }, state: 'weird' },
      c('AC-4', { state: 'met', met: { by: 'me', at: 'x', evidenceIds: ['ev-1'], headSha: 'abc', rerunId: 'r-1' } }),
    ])
    expect(out.map(x => x.key)).toEqual(['AC-1', 'AC-4'])
    expect(out[1]!.met?.rerunId).toBe('r-1')
  })
  test('a non-array reads as no criteria', () => {
    expect(normalizeCriteria(undefined)).toEqual([])
    expect(normalizeCriteria({})).toEqual([])
  })
  test('a missing textHash is derived from the text', () => {
    const [x] = normalizeCriteria([{ id: 'ac-1', key: 'AC-1', text: 'hello', verify: { kind: 'manual' }, state: 'open' }])
    expect(x!.textHash).toBe(criterionTextHash('hello'))
    expect(criterionTextHash('hello')).not.toBe(criterionTextHash('hello!'))
  })
})

describe('criteriaScope — what must be met before a piece is done', () => {
  const subtasks = [
    { id: 's-loose', status: 'todo', criteria: [c('AC-1')] },
    { id: 'g-1', status: 'todo', isGroup: true, criteria: [c('AC-2')] },
    { id: 's-m1', status: 'todo', parentGroupId: 'g-1', criteria: [c('AC-3')] },
    { id: 's-m2', status: 'abandoned', parentGroupId: 'g-1', criteria: [c('AC-4')] },
    { id: 's-gone', status: 'abandoned', criteria: [c('AC-5')] },
  ]
  test('a loose subtask and a member: their own criteria only', () => {
    expect(criteriaScope({ kind: 'subtask', id: 's-loose' }, { subtasks }).map(x => x.criterion.key)).toEqual(['AC-1'])
    expect(criteriaScope({ kind: 'subtask', id: 's-m1' }, { subtasks }).map(x => x.criterion.key)).toEqual(['AC-3'])
  })
  test('a group: its own plus every NON-abandoned member', () => {
    const scope = criteriaScope({ kind: 'subtask', id: 'g-1' }, { subtasks })
    expect(scope.map(x => [x.criterion.key, x.subtaskId])).toEqual([['AC-2', 'g-1'], ['AC-3', 's-m1']])
  })
  test('a task: Task.criteria plus every non-abandoned subtask, group and member', () => {
    const scope = criteriaScope({ kind: 'task', criteria: [c('AC-0')] }, { subtasks })
    expect(scope.map(x => x.criterion.key)).toEqual(['AC-0', 'AC-1', 'AC-2', 'AC-3'])
    expect(scope[0]!.subtaskId).toBeUndefined()
  })
  test('the post-patch membership overrides the stored one', () => {
    const scope = criteriaScope({ kind: 'subtask', id: 'g-1' }, { subtasks: subtasks.map(s => s.id === 's-m1' ? { ...s, parentGroupId: undefined } : s) })
    expect(scope.map(x => x.criterion.key)).toEqual(['AC-2'])
  })
})

describe('openCriteria — open, failed, and a stale test (O-4)', () => {
  const scope = [
    { criterion: c('AC-1', { state: 'open' }) },
    { criterion: c('AC-2', { state: 'failed', failed: { by: 'qa', at: 'x', reason: 'red', evidenceIds: [] } }), subtaskId: 's-1' },
    { criterion: c('AC-3', { state: 'met', met: { by: 'w', at: 'x', evidenceIds: ['e'], headSha: 'old' } }), subtaskId: 's-1' },
    { criterion: c('AC-4', { state: 'waived', waiver: { by: 'owner', role: 'owner', away: false, reason: 'r', at: 'x' } }) },
    { criterion: c('AC-5', { state: 'met', verify: { kind: 'print' }, met: { by: 'w', at: 'x', evidenceIds: ['e'], headSha: 'old' } }), subtaskId: 's-1' },
  ]
  test('open and failed count; waived and met do not when no head is known', () => {
    expect(openCriteria(scope, () => null).map(x => x.key)).toEqual(['AC-1', 'AC-2'])
  })
  test('O-4: a met `test` criterion whose evidence head is older than the piece head counts as open', () => {
    const open = openCriteria(scope, piece => (piece === 's-1' ? 'new' : null))
    expect(open.map(x => x.key)).toEqual(['AC-1', 'AC-2', 'AC-3'])
    expect(open.find(x => x.key === 'AC-3')!.stale).toBe(true)
  })
  test('O-4 only for `test`: a met print stays met at another head', () => {
    expect(isStaleTestCriterion(scope[4]!.criterion, 'new')).toBe(false)
    expect(isStaleTestCriterion(scope[2]!.criterion, 'old')).toBe(false)
    expect(isStaleTestCriterion(scope[2]!.criterion, null)).toBe(false)
  })
  test('the refusal carries id, key, text, state and subtaskId', () => {
    const [, failed] = openCriteria(scope, () => null)
    expect(failed).toEqual({ id: 'ac-AC-2', key: 'AC-2', text: 'AC-2 text', state: 'failed', kind: 'test', subtaskId: 's-1' })
  })
  test('unverifiedKeys: test/evidence/print open block review; manual does not', () => {
    const open = openCriteria([
      { criterion: c('AC-1', { verify: { kind: 'print' } }) },
      { criterion: c('AC-2', { verify: { kind: 'manual' } }) },
      { criterion: c('AC-3', { verify: { kind: 'evidence' } }) },
    ], () => null)
    expect(unverifiedKeys(open)).toEqual(['AC-1', 'AC-3'])
  })
})

describe('waiver roles — derived by the server, never taken from the request', () => {
  test('owner always; leader only while the owner is away; nobody else', () => {
    expect(waiverRoleFor('owner', false)).toBe('owner')
    expect(waiverRoleFor('owner', true)).toBe('owner')
    expect(waiverRoleFor('leader', true)).toBe('leader')
    expect(waiverRoleFor('leader', false)).toBeNull()
    for (const who of ['worker', 'piece', 'unattributed', 'flow'] as const) expect(waiverRoleFor(who, true)).toBeNull()
  })
  test('leader and system waivers are listed for the owner to confirm', () => {
    const list = waiversToConfirm([
      { criterion: c('AC-1', { state: 'waived', waiver: { by: 'l', role: 'leader', away: true, reason: 'r', at: 'x' } }), subtaskId: 's-1' },
      { criterion: c('AC-2', { state: 'waived', waiver: { by: 'o', role: 'owner', away: false, reason: 'r', at: 'x' } }) },
      { criterion: c('AC-3', { state: 'waived', waiver: { by: 'system', role: 'system', away: true, reason: 'removed in spec v2', at: 'x' } }) },
    ])
    expect(list.map(x => x.key)).toEqual(['AC-1', 'AC-3'])
  })
})

describe('O-5: PR-rerun keys are met only by the engine op', () => {
  test('the rerun key is engine-only, others are not', () => {
    expect(isEngineOnlyMetKey('PR-rerun')).toBe(true)
    expect(isEngineOnlyMetKey('PR-7')).toBe(false)
    expect(isEngineOnlyMetKey('AC-1')).toBe(false)
  })
})

describe('criteriaChipsLine — the §8.2 text fallback', () => {
  test('n met / total and one chip per criterion', () => {
    const line = criteriaChipsLine([
      c('AC-1', { state: 'met', met: { by: 'w', at: 'x', evidenceIds: [] } }),
      c('AC-2', { verify: { kind: 'print' } }),
      c('AC-3', { state: 'failed', failed: { by: 'q', at: 'x', reason: 'r', evidenceIds: [] } }),
      c('AC-4', { state: 'waived', waiver: { by: 'o', role: 'owner', away: false, reason: 'r', at: 'x' } }),
    ])
    expect(line).toBe('Critérios 2/4: AC-1 ✓ · AC-2 aberto (print) · AC-3 falhou (test) · AC-4 renunciado')
  })
  test('no criteria → an empty string', () => {
    expect(criteriaChipsLine([])).toBe('')
  })
})

describe('M2 — a manual criterion is approved by a reviewer on another model, never by the piece itself', () => {
  test('reportVerdictPasses reads the verdict line; REPROVADO never approves', () => {
    expect(reportVerdictPasses('# QA\n\nVeredito: APROVADA\n')).toBe(true)
    expect(reportVerdictPasses('Verdict: approved')).toBe(true)
    expect(reportVerdictPasses('**Veredito**: REPROVADA — M1')).toBe(false)
    expect(reportVerdictPasses('Veredito: não aprovado')).toBe(false)
    expect(reportVerdictPasses('Result: fail')).toBe(false)
    expect(reportVerdictPasses('Veredito: talvez')).toBe(null)
    expect(reportVerdictPasses('no verdict here')).toBe(null)
  })
  test('manualReviewerRefusal: own session, unknown model and same model are refused; another model and the owner pass', () => {
    const authors = [{ id: 'work', model: 'claude-opus-5-5' }]
    expect(manualReviewerRefusal({ by: 'work', model: 'claude-sonnet-5-5' }, authors)).toBe('manual_self_review')
    expect(manualReviewerRefusal({ by: 'qa', model: null }, authors)).toBe('manual_reviewer_unknown')
    expect(manualReviewerRefusal({ by: 'qa', model: 'Claude-Opus-5-5' }, authors)).toBe('manual_same_model')
    expect(manualReviewerRefusal({ by: 'qa', model: 'claude-sonnet-5-5' }, authors)).toBe(null)
    expect(manualReviewerRefusal({ by: 'owner' }, authors)).toBe(null)
  })
})
