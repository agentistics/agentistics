/**
 * effective-model.ts — **pure**: the rules for the model a session is REALLY on now.
 *
 * A registry row's `model` is what the session was started with (or switched to through agentop). A
 * terminal session can be switched by typing `/model` into it, which only the transcript witnesses.
 * Precedence: the last assistant message's model when it is NEWER than what the row states, else the
 * row's model (updated by the prompt route's `/model …`), which is where a switch with no turn after
 * it lives. The transcript and registry reads live in `model-record.ts`, which already owns the row's
 * model (and keeping them there adds no new importer of the registry writer).
 *
 * Claude only. Codex and OpenCode keep the row's model (their live switch is the structured
 * `setSessionModel`, which records it; a terminal switch inside their TUI is not read back).
 *
 * Imports NOTHING, types included: `doors.lint.test.ts` counts any edge towards a capable module.
 */

export interface ObservedModel {
  model: string
  /** When that assistant message was written; 0 when the line carries no timestamp. */
  atMs: number
}

/** A Claude `--model` value: a full id or a CLI alias, optionally with the `[1m]` window suffix. */
const CLAUDE_MODEL = /^(claude-[a-z0-9.-]+|opus|sonnet|haiku|fable|opusplan)(\[1m\])?$/

/** The model a typed `/model <x>` asks for, or null (a bare `/model` opens a picker: unknown). */
export function modelCommandOf(harness: string, text: string): string | null {
  if (harness !== 'claude') return null
  const m = /^\/model[ \t]+(\S+)$/.exec(text.trim())
  return m && CLAUDE_MODEL.test(m[1]!) ? m[1]! : null
}

/** The newest main-conversation assistant model in these transcript lines. */
export function lastAssistantModel(lines: readonly string[]): ObservedModel | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!
    if (!line.includes('"assistant"')) continue
    let e: Record<string, any>
    try { e = JSON.parse(line) } catch { continue }
    // A subagent runs its own model; a synthetic API-error line answered nothing.
    if (e?.type !== 'assistant' || e.isSidechain === true || e.isApiErrorMessage === true) continue
    const model = e.message?.model
    if (typeof model !== 'string' || !model.startsWith('claude-')) continue
    const atMs = Date.parse(String(e.timestamp ?? ''))
    return { model, atMs: Number.isNaN(atMs) ? 0 : atMs }
  }
  return null
}

/** Whether `observed` is just what `recorded` asked for ("opus" → claude-opus-…, `x[1m]` → x). */
function sameModel(recorded: string, observed: string): boolean {
  const base = recorded.replace(/\[1m\]$/, '')
  if (base === observed) return true
  return /^(opus|sonnet|haiku|fable)$/.test(base) && observed.startsWith(`claude-${base}-`)
}

export function pickModel(
  row: { model?: string; modelAt?: string; createdAt: string },
  observed: ObservedModel | null,
): string | undefined {
  if (!observed) return row.model
  if (!row.model) return observed.model
  const statedMs = Date.parse(row.modelAt ?? row.createdAt)
  if (!(observed.atMs > statedMs)) return row.model
  // Keep the recorded spelling when it names the same model: the transcript drops `[1m]`.
  return sameModel(row.model, observed.model) ? row.model : observed.model
}
