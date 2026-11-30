/**
 * taskCriteria.ts — ACCEPTANCE CRITERIA on the board (spec-on-board §2.1, §4 · B.2 slice S1). Pure.
 *
 * A criterion is a testable sentence carried by a task (`Task.criteria`, delivery-level) or by a subtask
 * (`Subtask.criteria`). It is a GENERIC board field — no product-specific rule — and it gates `done` and
 * `in_review` on every door (browser, MCP, CLI, the cockpit, the parent auto-deliver, the delivery flow).
 *
 * The rules that live here, so every door reads the same answer:
 *  - `criteriaScope`: which criteria a move to `done` must see met/waived (a group sees its non-abandoned
 *    members; a task sees everything under it that is not abandoned);
 *  - `openCriteria`: open + failed, plus (O-4) a `test` criterion met at an OLDER head than the piece's
 *    current one — its evidence is stale, so it is open again for the gates (without rewriting the record);
 *  - `unverifiedKeys`: the open ones a worker owes BEFORE review (`test`/`evidence`/`print`; `manual`
 *    is what review is for);
 *  - `waiverRoleFor`: the waiver role is DERIVED from the caller, never taken from the request; `system`
 *    is never derivable here (only a spec re-run writes it);
 *  - `isEngineOnlyMetKey` (O-5): the `PR-rerun` key is met only by the engine's review op;
 *  - `criteriaChipsLine`: the §8.2 text fallback the board posts on every change.
 */

export type CriterionVerifyKind = 'test' | 'evidence' | 'print' | 'manual'
export const CRITERION_VERIFY_KINDS: readonly CriterionVerifyKind[] = ['test', 'evidence', 'print', 'manual']
export type CriterionState = 'open' | 'met' | 'failed' | 'waived'
export const CRITERION_STATES: readonly CriterionState[] = ['open', 'met', 'failed', 'waived']
export type WaiverRole = 'owner' | 'leader' | 'system'

export interface CriterionSpecRef { specId: string; key: string; version: number }

export interface Criterion {
  /** Server id `ac-…`. */
  id: string
  /** `AC-3`, unique per task. */
  key: string
  /** A testable sentence. */
  text: string
  /** `ref`: test name, evidence kind, viewport list. */
  verify: { kind: CriterionVerifyKind; ref?: string }
  /** `['R-2']` — copied from a spec manifest, read by the trace. */
  reqKeys: string[]
  state: CriterionState
  /** `rerunId` (O-5): the engine review run that set it — present only when the engine op set it. */
  met?: { by: string; at: string; evidenceIds: string[]; commentId?: string; headSha?: string | null; rerunId?: string }
  failed?: { by: string; at: string; reason: string; evidenceIds: string[] }
  /** `system` = a spec re-run removal (§3); never writable through the criteria door. */
  waiver?: { by: string; role: WaiverRole; away: boolean; reason: string; at: string; commentId?: string }
  /** A text change re-opens the criterion. */
  textHash: string
  specRef?: CriterionSpecRef
}

/** One criterion of a gate refusal — the shape `open_subtasks` + ids already has, with the criterion's key. */
export interface OpenCriterion {
  id: string
  key: string
  text: string
  state: CriterionState
  kind: CriterionVerifyKind
  subtaskId?: string
  /** O-4: met at an older head than the piece's current one. */
  stale?: true
}

/** FNV-1a (64 bits, as two 32-bit lanes) — deterministic, dependency-free; NOT a security hash. */
export function criterionTextHash(text: string): string {
  let h1 = 0x811c9dc5, h2 = 0x01000193 ^ 0x9e3779b9
  const s = text.trim()
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ ch ^ (i & 0xff), 0x01000193) >>> 0
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map(x => x.trim()) : [])
const isKind = (v: unknown): v is CriterionVerifyKind => typeof v === 'string' && (CRITERION_VERIFY_KINDS as readonly string[]).includes(v)
const isState = (v: unknown): v is CriterionState => typeof v === 'string' && (CRITERION_STATES as readonly string[]).includes(v)
const isRole = (v: unknown): v is WaiverRole => v === 'owner' || v === 'leader' || v === 'system'

/** Total: a malformed criterion is DROPPED, never repaired into a claim (same rule as the board's other whitelists). */
export function normalizeCriteria(raw: unknown): Criterion[] {
  if (!Array.isArray(raw)) return []
  const out: Criterion[] = []
  const keys = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    const id = str(r.id); const key = str(r.key); const text = str(r.text)
    const verify = r.verify && typeof r.verify === 'object' ? r.verify as Record<string, unknown> : null
    if (!id || !key || !text || !verify || !isKind(verify.kind) || !isState(r.state) || keys.has(key)) continue
    keys.add(key)
    const m = r.met && typeof r.met === 'object' ? r.met as Record<string, unknown> : null
    const f = r.failed && typeof r.failed === 'object' ? r.failed as Record<string, unknown> : null
    const w = r.waiver && typeof r.waiver === 'object' ? r.waiver as Record<string, unknown> : null
    const sr = r.specRef && typeof r.specRef === 'object' ? r.specRef as Record<string, unknown> : null
    out.push({
      id, key, text,
      verify: { kind: verify.kind, ...(str(verify.ref) ? { ref: str(verify.ref)! } : {}) },
      reqKeys: strList(r.reqKeys),
      state: r.state,
      ...(m && str(m.by) && str(m.at) ? { met: {
        by: str(m.by)!, at: str(m.at)!, evidenceIds: strList(m.evidenceIds),
        ...(str(m.commentId) ? { commentId: str(m.commentId)! } : {}),
        ...(m.headSha === null || str(m.headSha) ? { headSha: str(m.headSha) ?? null } : {}),
        ...(str(m.rerunId) ? { rerunId: str(m.rerunId)! } : {}),
      } } : {}),
      ...(f && str(f.by) && str(f.at) && str(f.reason) ? { failed: { by: str(f.by)!, at: str(f.at)!, reason: str(f.reason)!, evidenceIds: strList(f.evidenceIds) } } : {}),
      ...(w && str(w.by) && str(w.at) && str(w.reason) && isRole(w.role) ? { waiver: {
        by: str(w.by)!, role: w.role, away: w.away === true, reason: str(w.reason)!, at: str(w.at)!,
        ...(str(w.commentId) ? { commentId: str(w.commentId)! } : {}),
      } } : {}),
      textHash: str(r.textHash) ?? criterionTextHash(text),
      ...(sr && str(sr.specId) && str(sr.key) && typeof sr.version === 'number' ? { specRef: { specId: str(sr.specId)!, key: str(sr.key)!, version: sr.version } } : {}),
    })
  }
  return out
}

/** The subtask shape the scope rule reads — the board's `Subtask`, structurally. */
export interface CriteriaSubtask { id: string; status: string; isGroup?: boolean; parentGroupId?: string; criteria?: readonly Criterion[] }
export type CriteriaPiece = { kind: 'task'; criteria?: readonly Criterion[] } | { kind: 'subtask'; id: string }
export interface ScopedCriterion { criterion: Criterion; subtaskId?: string }

/**
 * §4 "Scope of `criteria_open`": a subtask or member — its own; a group — its own + every NON-abandoned member;
 * a task — `Task.criteria` + every non-abandoned subtask, group and member (a member of an abandoned group is out too).
 * `subtasks` is the board's list for ONE task, already carrying the post-patch membership the caller is judging.
 */
export function criteriaScope(piece: CriteriaPiece, o: { subtasks: readonly CriteriaSubtask[] }): ScopedCriterion[] {
  const own = (s: CriteriaSubtask): ScopedCriterion[] => (s.criteria ?? []).map(criterion => ({ criterion, subtaskId: s.id }))
  if (piece.kind === 'task') {
    const abandoned = new Set(o.subtasks.filter(s => s.status === 'abandoned').map(s => s.id))
    return [
      ...(piece.criteria ?? []).map(criterion => ({ criterion })),
      ...o.subtasks.filter(s => !abandoned.has(s.id) && !(s.parentGroupId && abandoned.has(s.parentGroupId))).flatMap(own),
    ]
  }
  const self = o.subtasks.find(s => s.id === piece.id)
  if (!self) return []
  if (self.isGroup !== true) return own(self)
  return [...own(self), ...o.subtasks.filter(s => s.parentGroupId === self.id && s.status !== 'abandoned').flatMap(own)]
}

/** O-4: a `test` criterion met at a head that is no longer the piece's current one. Unknown head → cannot prove stale. */
export function isStaleTestCriterion(c: Criterion, currentHead: string | null | undefined): boolean {
  if (c.verify.kind !== 'test' || c.state !== 'met' || !c.met?.headSha || !currentHead) return false
  return c.met.headSha !== currentHead
}

/** Open = `open` or `failed`, plus a stale `test` (O-4). `headOf(subtaskId | undefined)` answers the piece's current head (undefined = the task-level piece). */
export function openCriteria(scope: readonly ScopedCriterion[], headOf: (subtaskId: string | undefined) => string | null | undefined): OpenCriterion[] {
  const out: OpenCriterion[] = []
  for (const { criterion: c, subtaskId } of scope) {
    const stale = isStaleTestCriterion(c, headOf(subtaskId))
    if (c.state !== 'open' && c.state !== 'failed' && !stale) continue
    out.push({ id: c.id, key: c.key, text: c.text, state: c.state, kind: c.verify.kind, ...(subtaskId ? { subtaskId } : {}), ...(stale ? { stale: true as const } : {}) })
  }
  return out
}

/** The open criteria a worker owes before review (D-7): `test`, `evidence`, `print`. */
export function unverifiedKeys(open: readonly OpenCriterion[]): string[] {
  return open.filter(o => o.kind !== 'manual').map(o => o.key)
}

/** Does any criterion in scope need a head to be judged (a met `test`)? Lets a door skip the git read on every other board. */
export function needsHead(scope: readonly ScopedCriterion[]): boolean {
  return scope.some(s => s.criterion.verify.kind === 'test' && s.criterion.state === 'met' && !!s.criterion.met?.headSha)
}

export type CriteriaCaller = 'owner' | 'leader' | 'piece' | 'worker' | 'unattributed' | 'flow'

/** D-8 / D-25: the owner, or the task's leader while the owner is away; never anyone else, and never `system`. */
export function waiverRoleFor(caller: CriteriaCaller, ownerAway: boolean): 'owner' | 'leader' | null {
  if (caller === 'owner') return 'owner'
  if (caller === 'leader' && ownerAway) return 'leader'
  return null
}

/** "Renúncias para confirmar": leader and system waivers the owner has not confirmed. */
export function waiversToConfirm(scope: readonly ScopedCriterion[]): Array<{ id: string; key: string; subtaskId?: string; role: WaiverRole; by: string; reason: string; at: string }> {
  return scope.filter(s => s.criterion.state === 'waived' && s.criterion.waiver && s.criterion.waiver.role !== 'owner')
    .map(({ criterion: c, subtaskId }) => ({ id: c.id, key: c.key, ...(subtaskId ? { subtaskId } : {}), role: c.waiver!.role, by: c.waiver!.by, reason: c.waiver!.reason, at: c.waiver!.at }))
}

/**
 * §2.3 — what a report's verdict line says. The first `Verdict:`/`Veredito:`/`Result:`/`Resultado:` line decides:
 * `true` when it approves (APROVADO / approved / pass / ok), `false` when it refuses (REPROVADO / rejected / fail /
 * "não aprovado"), `null` when there is no such line or it says neither — a reader that cannot tell is not an approval.
 */
export function reportVerdictPasses(text: string): boolean | null {
  const m = /^\s*(?:\*\*)?(?:Verdict|Veredito|Result|Resultado)(?:\*\*)?\s*:\s*(.*)$/im.exec(text)
  if (!m) return null
  const v = m[1]!.toLowerCase()
  if (/reprovad|rejeitad|rejected|\bfail|falh|n[ãa]o\s+aprovad|not\s+approved|\bred\b|vermelh/.test(v)) return false
  if (/aprovad|approved|\bpass|\bok\b|green|verde/.test(v)) return true
  return null
}

/**
 * M2 (§2.3, §4 cond. 2) — may a report written by `reviewer` approve a `manual` criterion whose piece was written by
 * `authors`? Never by one of the piece's own sessions; and the reviewer's model must be KNOWN and differ from every
 * author model that is known (an unknown reviewer model cannot prove "another model"). `'owner'` always may.
 */
export function manualReviewerRefusal(reviewer: { by: string; model?: string | null }, authors: ReadonlyArray<{ id: string; model?: string | null }>): 'manual_self_review' | 'manual_reviewer_unknown' | 'manual_same_model' | null {
  if (reviewer.by === 'owner') return null
  if (authors.some(a => a.id === reviewer.by)) return 'manual_self_review'
  const rm = reviewer.model?.trim().toLowerCase()
  if (!rm) return 'manual_reviewer_unknown'
  if (authors.some(a => a.model?.trim().toLowerCase() === rm)) return 'manual_same_model'
  return null
}

/** O-5: only the engine's independent review run may set these keys `met`. */
export function isEngineOnlyMetKey(key: string): boolean {
  return key.trim() === 'PR-rerun'
}

/** The evidence kinds that satisfy a verify kind (§2.3). */
export function evidenceKindsFor(kind: CriterionVerifyKind): readonly string[] {
  switch (kind) {
    case 'test': return ['test-log']
    case 'evidence': return ['api-capture', 'report', 'probe']
    case 'print': return ['screenshot']
    case 'manual': return ['report']
  }
}

/** A `print` ref lists viewports (`desktop, 390`): that many screenshots are needed; no ref → one. */
export function printsNeeded(ref: string | undefined): number {
  const n = (ref ?? '').split(/[,;]/).map(s => s.trim()).filter(Boolean).length
  return Math.max(1, n)
}

/** §8.2 text fallback: "Critérios 3/5: AC-1 ✓ · AC-2 aberto (print) …". Empty string when there are none. */
export function criteriaChipsLine(criteria: readonly Criterion[]): string {
  if (criteria.length === 0) return ''
  const done = criteria.filter(c => c.state === 'met' || c.state === 'waived').length
  const chip = (c: Criterion) => c.state === 'met' ? `${c.key} ✓`
    : c.state === 'waived' ? `${c.key} renunciado`
    : c.state === 'failed' ? `${c.key} falhou (${c.verify.kind})`
    : `${c.key} aberto (${c.verify.kind})`
  return `Critérios ${done}/${criteria.length}: ${criteria.map(chip).join(' · ')}`
}
