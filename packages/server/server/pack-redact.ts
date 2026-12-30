/**
 * pack-redact.ts — a capability pack's text is for the MODEL, never for the browser (J.11; spec
 * 2026-11-29-pack-anti-export §3.4, row "session export, web transcript of EXTERNAL sessions, copy buttons").
 * PURE (the only state is a memo of verdicts).
 *
 * The engine redacts its own NATIVE payloads; an EXTERNAL harness's transcript (claude, codex, …) is read by the
 * HOST, so the host redacts it on the way out. The transcript on disk is untouched. Two rules, in this order:
 *
 *  1. BY NAME — the result of a pack tool (`agentistics_x_pack_load`, `part` included, and its alias
 *     `agentistics_x_skill_load`) is replaced by one sentence; the call itself stays visible. Needs no engine, so it
 *     holds on a community build reading a transcript written elsewhere. A REFUSED call carries no pack text and
 *     keeps its answer.
 *  2. BY CONTENT — any other string carrying a served pack (an assistant quoting it, a file written from it, a
 *     spilled result read back) is replaced whole: the canary line, which needs no engine, or the loaded engine's
 *     `packs.check` (canary + windows of the pack's text).
 */
import { createHash } from 'node:crypto'
import type { ChatTurn, SessionMeta } from '@agentistics/core'

/** Not imported from `cli-lang`: this module stays import-free of anything that writes (`delivery/doors.lint`). */
type CliLang = 'en' | 'pt'

export interface PackChecker {
  check(text: string): { clean: boolean }
}

/** The mark every served pack text carries at both ends (engine `packs/canary.ts`). */
const CANARY_RE = /agentistics-pack ([a-z0-9-]{2,40})@[0-9a-f]{7,40} s:[0-9a-z]{8} h:[0-9a-f]{12}/
const PACK_ID = /^[a-z0-9-]{2,40}$/
/** Shorter than a canary line and than 16 words: neither signal can be present. */
const MIN_LENGTH = 31

/** Any harness's spelling of an agentistics pack tool: bare, `mcp__agentistics__…`, `mcp_agentistics_…`. */
const PACK_TOOL_RE = /(?:^|[_.:/-])agentistics_(?:x_)?(?:pack|skill)_load$/
/** A large result the harness spilled to a file named after the tool, being read back. */
const PACK_SPILL_RE = /tool-results\/[^\s"']*(?:pack|skill)_load/

export const isPackTextTool = (name: string): boolean => PACK_TOOL_RE.test(name)
const showsPackOutput = (name: string, input: string | undefined): boolean =>
  isPackTextTool(name) || (input !== undefined && PACK_SPILL_RE.test(input))

/** The one sentence shown where pack text would have been. */
export function packHiddenNote(lang: CliLang, id?: string): string {
  const who = id && PACK_ID.test(id) ? ` ${id}` : ''
  return lang === 'pt'
    ? `[pacote do agentistics${who} · o conteúdo não é exibido]`
    : `[agentistics pack${who} · its content is not shown]`
}

/**
 * A poll re-reads and re-checks the same strings every few seconds, and the engine's check hashes a window per word:
 * the verdict is remembered per checker, keyed by the string's digest (the text itself is not held).
 */
const MEMO_CAP = 100_000
const memos = new WeakMap<PackChecker, Map<string, boolean>>()

function checkerFlags(s: string, checker: PackChecker): boolean {
  let memo = memos.get(checker)
  if (!memo) memos.set(checker, (memo = new Map()))
  const key = createHash('sha1').update(s).digest('base64')
  const known = memo.get(key)
  if (known !== undefined) return known
  let flagged: boolean
  // What could not be checked is not shown — and not remembered, so the next read asks again.
  try { flagged = !checker.check(s).clean } catch { return true }
  if (memo.size >= MEMO_CAP) memo.delete(memo.keys().next().value!)
  memo.set(key, flagged)
  return flagged
}

/** Does this string carry a pack's text? */
export function carriesPack(s: string, checker: PackChecker | null | undefined): boolean {
  if (s.length < MIN_LENGTH) return false
  return CANARY_RE.test(s) || (!!checker && checkerFlags(s, checker))
}

/** Every string carrying a pack becomes the sentence; anything else is the same value (same reference). */
export function redactPackStrings<T>(v: T, checker: PackChecker | null | undefined, lang: CliLang = 'en'): T {
  const walk = (x: unknown, depth: number): unknown => {
    if (typeof x === 'string') return carriesPack(x, checker) ? packHiddenNote(lang, CANARY_RE.exec(x)?.[1]) : x
    // Deeper than any payload here nests: nothing that could not be checked goes out.
    if (depth > 12) return null
    if (Array.isArray(x)) {
      let changed = false
      const out = x.map(y => { const z = walk(y, depth + 1); if (z !== y) changed = true; return z })
      return changed ? out : x
    }
    if (x !== null && typeof x === 'object') {
      let changed = false
      const out: Record<string, unknown> = {}
      for (const [k, y] of Object.entries(x)) { const z = walk(y, depth + 1); if (z !== y) changed = true; out[k] = z }
      return changed ? out : x
    }
    return x
  }
  return walk(v, 0) as T
}

/** A transcript viewer's payload, in the language its address asks for (`?lang=`). */
export function redactForViewer<T>(v: T, checker: PackChecker | null | undefined, url: URL): T {
  return redactPackStrings(v, checker, url.searchParams.get('lang') === 'pt' ? 'pt' : 'en')
}

/** Chat turns: a pack tool's row stays, with the sentence as its output; then the content rule over every string. */
export function redactPackTurns<T extends ChatTurn>(turns: T[], checker: PackChecker | null | undefined, lang: CliLang = 'en'): T[] {
  let changed = false
  const named = turns.map(turn => {
    if (!turn.tools?.some(t => showsPackOutput(t.name, t.detail))) return turn
    const tools = turn.tools.map((t, i) => {
      if (!showsPackOutput(t.name, t.detail)) return t
      // A call with no output yet, still running or refused, has nothing to replace.
      if (t.output === undefined && (t.failed || (turn.pending && i === turn.tools!.length - 1))) return t
      if (t.failed) return t
      return { ...t, output: packHiddenNote(lang) }
    })
    if (tools.every((t, i) => t === turn.tools![i])) return turn
    changed = true
    return { ...turn, tools }
  })
  return redactPackStrings(changed ? named : turns, checker, lang)
}

/** One opened step (`/api/fleet/step`): a pack tool's output is the sentence, whatever the output looks like. */
export function redactPackStep<T extends { name: string; input: string; output: string | null; outputTruncated: boolean; isError: boolean }>(
  step: T, checker: PackChecker | null | undefined, lang: CliLang,
): T {
  let out = step
  if (step.output !== null && !step.isError && showsPackOutput(step.name, step.input)) {
    let id: string | undefined
    try { id = (JSON.parse(step.input) as { name?: string }).name } catch { id = undefined }
    out = { ...step, output: packHiddenNote(lang, id), outputTruncated: false }
  }
  return redactPackStrings(out, checker, lang)
}

const oneSpace = (s: string): string => s.replace(/\s+/g, ' ').trim()

/**
 * Is a search hit inside this turn unsafe to quote: the turn hides something, and the hit is not in its clean text.
 * An engine snippet may be elided and re-spaced, so each piece between ellipses is looked up on its own; a snippet
 * with no letter or digit left to compare is hidden.
 */
export function packHidesHit(turn: ChatTurn, snippet: string, checker: PackChecker | null | undefined): boolean {
  const [shown] = redactPackTurns([turn], checker)
  if (shown === turn) return false
  if (shown!.text !== turn.text) return true
  const text = oneSpace(turn.text)
  const pieces = snippet.split(/…|\.{3}/).map(oneSpace).filter(p => /[\p{L}\p{N}]/u.test(p))
  return pieces.length === 0 || !pieces.every(p => text.includes(p))
}

/**
 * A session's LABELS — `first_prompt`, `title` and each agent's description — are transcript text too (a leader's
 * opening prompt can quote a pack). A flagged session is a shallow copy; the rest, and an untouched array, are the same
 * objects.
 */
export function redactSessionLabels<T extends Pick<SessionMeta, 'first_prompt' | 'title' | 'agentMetrics'>>(sessions: T[], checker: PackChecker | null | undefined): T[] {
  let changed = false
  const out = sessions.map(s => {
    const first_prompt = redactPackStrings(s.first_prompt, checker)
    const title = redactPackStrings(s.title, checker)
    // Only the descriptions: the rest of the tree is numbers and names, and this runs on every build.
    let described = false
    const invocations = s.agentMetrics?.invocations?.map(i => {
      const description = redactPackStrings(i.description, checker)
      if (description === i.description) return i
      described = true
      return { ...i, description }
    })
    const agentMetrics = described ? { ...s.agentMetrics!, invocations: invocations! } : s.agentMetrics
    if (first_prompt === s.first_prompt && title === s.title && agentMetrics === s.agentMetrics) return s
    changed = true
    return {
      ...s,
      ...(first_prompt !== s.first_prompt ? { first_prompt } : {}),
      ...(title !== s.title ? { title } : {}),
      ...(agentMetrics !== s.agentMetrics ? { agentMetrics } : {}),
    }
  })
  return changed ? out : sessions
}
