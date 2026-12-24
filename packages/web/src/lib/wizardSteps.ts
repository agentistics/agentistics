/**
 * wizardSteps.ts — PURE: what the new-session wizard asks, in what order, and when it may advance.
 *
 * Separated from the rendering so "can I continue", "what is missing" and "what did they choose"
 * are answerable without a DOM. A wizard whose gating lives in JSX is a wizard nothing can check,
 * and this one gates the most powerful act the server performs.
 *
 * TWO RULES CARRIED OVER FROM THE TERMINAL WIZARD, both load-bearing:
 *
 * - The assistants offered are the ones `availableHarnesses()` found ON PATH. Anything else starts
 *   a tmux session that dies on `command not found` behind a screen nobody is watching.
 * - `model` and `effort` are SKIPPED, not shown-and-disabled, where the harness cannot take them.
 *   `efforts` is a closed set read from each CLI's own `--help`. A model question is skipped where
 *   the harness NAMES no models, even if it accepts `--model`: a dropdown whose only entry is "the
 *   assistant's default" is a control that cannot be used, while an absent one says "we cannot name
 *   these for you".
 *
 * ONE SCREEN, ONE VALIDATION. The four-step wizard is gone: `newSessionReady` answers "may this
 * start" in one place — an assistant that is installed here and a folder to run in (and a model, where
 * the harness has no default). THE TITLE NEVER BLOCKS (leader decision, 2026-12-23): it is derived
 * from the message (`sessionTitle.ts`), editable on the header's pencil, and a session is found again
 * by what it is called — but a button greyed out over a field below the fold was the defect.
 */
import { findModel, isCanonicalMode, type CanonicalMode } from '@agentistics/core'

export interface WizardHarness {
  id: string
  label: string
  models: { id: string; label: string; also?: string[] }[]
  /**
   * The list is the server's incomplete fallback TABLE (the CLI publishes none of its own), so the
   * picker also takes a typed id — a closed list there would forbid models the CLI accepts.
   */
  modelFreeText?: boolean
  supportsModel: boolean
  /** A model must be chosen (the native harness: the engine has no default model to fall back on). */
  modelRequired?: boolean
  efforts: string[]
  /** What the CLI itself publishes as its default, where it publishes one. See `unsetAnswer`. */
  defaultModel?: string
  /** The saved default is no longer offered by the CLI; `defaultModel` is the first one it lists. */
  defaultModelStale?: boolean
  defaultEffort?: string
  /** MODE.EVERYWHERE — the permission modes a session of it can start in here (default included). */
  modes?: CanonicalMode[]
  /** `false` = the machine knows the assistant but it is not on PATH here: it cannot be started. */
  installed?: boolean
}

export interface WizardDraft {
  harness: string
  cwd: string
  task: string
  model: string
  effort: string
  prompt: string
  /**
   * The session's TITLE — optional here (derived when blank; see the header).
   *
   * The field keeps the server's own name for it: `ManagedSession.label` is what
   * `POST /api/fleet/new` takes and what every verb renames. "Title" is what a person reads; a
   * second name for one value on the wire is how the two drift.
   */
  label: string
  /** Paths already stored on the machine by `POST /api/fleet/attach`. */
  attachments: { name: string; path: string }[]
}

/** What a blocked start is waiting for. A closed set: the footer owns a sentence for each. */
export type MissingAnswer = 'assistant' | 'model' | 'cwd'

export interface StepState {
  ok: boolean
  /** What is missing, when it is not. Never absent when `ok` is false. */
  missing?: MissingAnswer
}

export function visibleQuestions(harness: WizardHarness | null): { model: boolean; effort: boolean; mode: boolean } {
  if (!harness) return { model: false, effort: false, mode: false }
  return {
    // MODE.EVERYWHERE — asked whenever there is a choice to make (more than the harness's default).
    mode: (harness.modes?.length ?? 0) > 1,
    // A harness that names no model is still asked when a typed id is accepted — otherwise the
    // CLI's `--model` would be unreachable from the wizard for every harness with no list.
    model: harness.supportsModel && (harness.models.length > 0 || harness.modelFreeText === true),
    effort: harness.efforts.length > 0,
  }
}

/** The single validation: may this session start now, and if not, what is missing. */
export function newSessionReady(draft: WizardDraft, harness: WizardHarness | null): StepState {
  if (!harness || draft.harness === '' || harness.installed === false) return { ok: false, missing: 'assistant' }
  if (harness.modelRequired && draft.model.trim() === '') return { ok: false, missing: 'model' }
  return draft.cwd !== '' ? { ok: true } : { ok: false, missing: 'cwd' }
}

/**
 * How a chosen model is SHOWN: the name the harness's own CLI prints, and its id only when that is
 * a different string.
 *
 * Two surfaces ask this — the picker and the review — and they must answer identically, or the
 * same choice reads as two things one step apart. `opus` and `Opus 5` are one model under two
 * names: the name is what a person recognises, the id is what the CLI reports back and what a
 * `/model` typed into the live session has to match, so both are worth showing. Where the harness
 * publishes no name, `harnessModels.ts` sets `label` to the id itself and the id is dropped rather
 * than printed twice.
 *
 * `null` for an unset model: that is the assistant's default, which is a sentence, not a value.
 */
export function modelDisplay(
  models: { id: string; label: string; also?: string[] }[],
  id: string,
): { label: string; id: string | null } | null {
  if (id === '') return null
  // An id the list does not carry is still a legitimate choice — every one of these CLIs accepts a
  // full model name — so it is shown as itself rather than dropped.
  const label = findModel(models, id)?.label ?? id
  return { label, id: label === id ? null : id }
}

/**
 * What to say for a question left UNSET.
 *
 * "The assistant's default" names a thing without saying what it is, which leaves the reader with
 * no way to tell whether leaving the field alone was the right call. Where the CLI publishes the
 * answer, the wizard says it — "Default (sonnet)". Where it does not, the vague sentence is the
 * only honest one available, and naming a default we could not read out of the tool's own output
 * would be the confident-wrong-answer this product refuses everywhere else.
 *
 * Every harness reports `known: false` today; `spawn-spec.ts` records what was checked, per CLI,
 * and how. The blank string is treated as ABSENT rather than as a default named "": a field that
 * arrived empty is a field nobody filled in.
 */
export type UnsetAnswer = { known: true; value: string } | { known: false }

export function unsetAnswer(published: string | undefined | null): UnsetAnswer {
  const value = (published ?? '').trim()
  return value === '' ? { known: false } : { known: true, value }
}

/**
 * The `/api/fleet/new` answer's own shape for one harness — what the server actually sends, before
 * it is collapsed into the wizard's `WizardHarness`. Named so a SECOND caller (the staged-session
 * compose panel) can build a `WizardHarness` through the exact same mapping `NewSessionModal` uses,
 * rather than restating it — see `toWizardHarness`.
 */
export interface HarnessAnswer {
  id: string
  label: string
  /** The ids `--model` accepts. What is SENT. */
  modelSuggestions: string[]
  /** The same ids, each with the name the harness's own CLI prints. Absent from an older server's
   *  answer, which is why callers fall back to the ids rather than to nothing. */
  models?: { id: string; label: string; also?: string[] }[]
  /** Where `models` came from — see `WizardHarness.modelFreeText`. Absent on an older server. */
  modelFreeText?: boolean
  supportsModel: boolean
  /** A model must be chosen — the native harness (`nativeSession.ts`). */
  modelRequired?: boolean
  efforts: string[]
  /** What the CLI uses when the flag is not passed, and ONLY where the CLI publishes it. */
  defaultModel?: string
  defaultModelStale?: boolean
  defaultEffort?: string
  installed?: boolean
  /** MODE.EVERYWHERE — absent from an older server: the field is then not asked. */
  modes?: string[]
}

/**
 * The one mapping from what the server sent to what the wizard's gating and pickers read.
 *
 * Two dialogs build a `WizardHarness` from a `HarnessAnswer` (the ordinary new-session wizard and
 * the staged-session compose panel) — this is the single place that mapping lives, so a harness
 * cannot be described one way in the wizard's review and another way in the compose panel's model
 * picker.
 */
export function toWizardHarness(h: HarnessAnswer): WizardHarness {
  return {
    id: h.id,
    label: h.label,
    // The server's labelled list when it sent one; the bare ids otherwise. A missing label is
    // rendered AS THE ID — never as an invented name.
    models: h.models ?? h.modelSuggestions.map(m => ({ id: m, label: m })),
    ...(h.modelFreeText ? { modelFreeText: true } : {}),
    supportsModel: h.supportsModel,
    ...(h.modelRequired ? { modelRequired: true } : {}),
    efforts: h.efforts,
    ...(h.defaultModel ? { defaultModel: h.defaultModel } : {}),
    ...(h.defaultModelStale ? { defaultModelStale: true } : {}),
    ...(h.defaultEffort ? { defaultEffort: h.defaultEffort } : {}),
    ...(h.modes && h.modes.filter(isCanonicalMode).length > 1 ? { modes: h.modes.filter(isCanonicalMode) } : {}),
    ...(h.installed === false ? { installed: false } : {}),
  }
}

/**
 * What to say for a model/effort question left UNSET, in words — see `unsetAnswer`'s own note for
 * why a vague sentence is the honest one where the CLI publishes no default. Shared so the wizard's
 * step 1 and the staged-session compose panel can never word the same unset state two ways.
 */
export function unsetText(published: string | undefined, pt: boolean, stale = false): string {
  const answer = unsetAnswer(published)
  return answer.known
    ? (stale
      ? (pt ? `Padrão (${answer.value}) — o modelo salvo não existe mais` : `Default (${answer.value}) — the saved model no longer exists`)
      : (pt ? `Padrão (${answer.value})` : `Default (${answer.value})`))
    : (pt ? 'Padrão do assistente' : "The assistant's default")
}

/**
 * Drop only the answers the NEW assistant cannot accept.
 *
 * Carrying `effort: 'high'` across to a harness whose set does not contain it would send a flag
 * the CLI rejects at spawn. Everything else — the directory, the task, the message, the title —
 * belongs to any assistant and going back a step must not silently discard it.
 */
export function clearForHarness(draft: WizardDraft, harness: WizardHarness | null): WizardDraft {
  const q = visibleQuestions(harness)
  const keepModel = q.model && !!findModel(harness!.models, draft.model)
  const keepEffort = q.effort && harness!.efforts.includes(draft.effort)
  return { ...draft, model: keepModel ? draft.model : '', effort: keepEffort ? draft.effort : '' }
}
