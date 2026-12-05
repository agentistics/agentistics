/**
 * harnessModels.ts — PURE: the models each harness offers, and the NAME each one goes by.
 *
 * `spawn-spec.ts` already holds the ids `--model` accepts, and its rule is the one this file
 * inherits verbatim: A VALUE APPEARS HERE ONLY IF THE CLI ITSELF NAMES IT — in `--help`, in a
 * listing subcommand, or by answering with it when driven. A plausible id sourced from anywhere
 * else is a guess, and a guess here fails after the session has already started.
 *
 * What this file adds is the second half of the pair. The picker used to print `opus` while the
 * harness's own `/model` prints `Opus 5`, so the two surfaces named the same model differently.
 * The LABEL is what a person reads; the ID is what is sent, always.
 *
 * The direction matters and has bitten before. `modelSwitch.ts` records it: `/model` matches the
 * id, so a display label typed into a live session answers `Model 'Opus 5' not found` — a silent
 * no-op the user reads as the switch having worked. Never send `label`.
 *
 * This is a convenience and never a validation set: `planSpawn` does not check membership, because
 * every one of these CLIs also accepts a full model name and several scope what is available to
 * the signed-in account.
 *
 * `SPAWN_SPECS_MODEL_IDS` must equal `SPAWN_SPECS[h].modelSuggestions` for every harness — pinned
 * by `spawn-spec.test.ts`. Where the two disagree, `spawn-spec.ts` is the authority on which ids
 * exist; this file supplies the label and the source for each.
 */

import type { HarnessId } from './types'

export interface ModelOption {
  /** What the CLI accepts. Sent verbatim. */
  id: string
  /** What the harness itself calls it on screen. Displayed, never sent. */
  label: string
  /** When the pair was established, `YYYY-MM-DD`. */
  verifiedAt: string
  /** The exact command or output that established it. */
  source: string
  /** The other ids of the same model folded into this row (`foldAliases`). Still accepted. */
  also?: string[]
}

/**
 * A `Record`, never an array or a partial: TypeScript accepts an array literal with a member
 * missing, and CLAUDE.md records five surfaces that silently lost a harness exactly that way.
 */
export const HARNESS_MODELS: Record<HarnessId, ModelOption[]> = {
  // What `initialize` announced to a signed-in account: the four aliases (labelled with the model each
  // points at that day) and the full ids. The account's own answer replaces this (`model-catalog.ts`).
  claude: [
    { id: 'fable', label: 'Fable 5.2', verifiedAt: '2026-12-04', source: 'claude `initialize` models (Claude Code 2.1.332)' },
    { id: 'opus', label: 'Opus 5.5', verifiedAt: '2026-12-04', source: 'claude `initialize` models (Claude Code 2.1.332)' },
    { id: 'sonnet', label: 'Sonnet 5.5', verifiedAt: '2026-12-04', source: 'claude `initialize` models (Claude Code 2.1.332)' },
    { id: 'haiku', label: 'Haiku 5.5', verifiedAt: '2026-12-04', source: 'claude `initialize` models (Claude Code 2.1.332)' },
    { id: 'claude-fable-5-2', label: 'Fable 5.2', verifiedAt: '2026-12-04', source: 'claude `initialize` models (Claude Code 2.1.332)' },
    { id: 'claude-opus-5-5', label: 'Opus 5.5', verifiedAt: '2026-12-04', source: 'claude `initialize` models (Claude Code 2.1.332)' },
    { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', verifiedAt: '2026-12-04', source: 'claude `initialize` models (Claude Code 2.1.332)' },
    { id: 'claude-haiku-5-5', label: 'Haiku 5.5', verifiedAt: '2026-12-04', source: 'claude `initialize` models (Claude Code 2.1.332)' },
    { id: 'claude-fable-5-1', label: 'Fable 5.1', verifiedAt: '2026-12-04', source: 'claude `initialize` models (Claude Code 2.1.332)' },
    { id: 'claude-haiku-4-5-20251001', label: 'Haiku 4.5', verifiedAt: '2026-12-04', source: 'claude `initialize` models (Claude Code 2.1.332)' },
    { id: 'claude-sonnet-5', label: 'Sonnet 5', verifiedAt: '2026-12-04', source: 'claude `initialize` models (Claude Code 2.1.332)' },
    { id: 'claude-opus-5', label: 'Opus 5', verifiedAt: '2026-12-04', source: 'claude `initialize` models (Claude Code 2.1.332)' },
    { id: 'claude-fable-5', label: 'Fable 5', verifiedAt: '2026-12-04', source: 'claude `initialize` models (Claude Code 2.1.332)' },
    { id: 'claude-opus-4-8', label: 'Opus 4.8', verifiedAt: '2026-12-04', source: 'claude `initialize` models (Claude Code 2.1.332)' },
    { id: 'claude-opus-4-7', label: 'Opus 4.7', verifiedAt: '2026-12-04', source: 'claude `initialize` models (Claude Code 2.1.332)' },
    { id: 'claude-opus-4-6', label: 'Opus 4.6', verifiedAt: '2026-12-04', source: 'claude `initialize` models (Claude Code 2.1.332)' },
    { id: 'claude-sonnet-4-6', label: 'Sonnet 4.6', verifiedAt: '2026-12-04', source: 'claude `initialize` models (Claude Code 2.1.332)' },
  ],
  // `model/list` of codex-cli 0.161.0 (the visible rows). The fallback of `models_cache.json`.
  codex: [
    { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', verifiedAt: '2026-12-04', source: 'codex app-server model/list (codex-cli 0.161.0)' },
    { id: 'gpt-6.1-sol', label: 'GPT-6.1-Sol', verifiedAt: '2026-12-04', source: 'codex app-server model/list (codex-cli 0.161.0)' },
    { id: 'gpt-6-astra', label: 'GPT-6-Astra', verifiedAt: '2026-12-04', source: 'codex app-server model/list (codex-cli 0.161.0)' },
    { id: 'gpt-6-sol', label: 'GPT-6-Sol', verifiedAt: '2026-12-04', source: 'codex app-server model/list (codex-cli 0.161.0)' },
    { id: 'gpt-6-luna', label: 'GPT-6-Luna', verifiedAt: '2026-12-04', source: 'codex app-server model/list (codex-cli 0.161.0)' },
    { id: 'gpt-5.6-luna', label: 'GPT-5.6-Luna', verifiedAt: '2026-12-04', source: 'codex app-server model/list (codex-cli 0.161.0)' },
  ],
  // `gemini --help` (0.55.1) prints `-m, --model  Model  [string]` and no listing subcommand exists.
  gemini: [],
  copilot: [
    { id: 'auto', label: 'Auto', verifiedAt: '2026-09-04', source: "copilot --help (1.0.82): \"use 'auto' to let Copilot pick automatically\"; the only id accepted when driven" },
  ],
  // `agy models` prints `<id>\t<display name>`, one per line, and the names below are that second
  // column VERBATIM — including the capitalised effort suffix, which an earlier pass lower-cased.
  antigravity: [
    { id: 'gemini-3.8-flash-high', label: 'Gemini 3.8 Flash (High)', verifiedAt: '2026-09-04', source: 'agy models (agy 1.1.25)' },
    { id: 'gemini-3.8-flash-medium', label: 'Gemini 3.8 Flash (Medium)', verifiedAt: '2026-09-04', source: 'agy models (agy 1.1.25)' },
    { id: 'gemini-3.8-flash-low', label: 'Gemini 3.8 Flash (Low)', verifiedAt: '2026-09-04', source: 'agy models (agy 1.1.25)' },
    { id: 'gemini-3.7-flash-high', label: 'Gemini 3.7 Flash (High)', verifiedAt: '2026-09-04', source: 'agy models (agy 1.1.25)' },
    { id: 'gemini-3.7-flash-medium', label: 'Gemini 3.7 Flash (Medium)', verifiedAt: '2026-09-04', source: 'agy models (agy 1.1.25)' },
    { id: 'gemini-3.7-flash-low', label: 'Gemini 3.7 Flash (Low)', verifiedAt: '2026-09-04', source: 'agy models (agy 1.1.25)' },
    { id: 'gemini-3.6-flash-high', label: 'Gemini 3.6 Flash (High)', verifiedAt: '2026-09-04', source: 'agy models (agy 1.1.25)' },
    { id: 'gemini-3.6-flash-medium', label: 'Gemini 3.6 Flash (Medium)', verifiedAt: '2026-09-04', source: 'agy models (agy 1.1.25)' },
    { id: 'gemini-3.6-flash-low', label: 'Gemini 3.6 Flash (Low)', verifiedAt: '2026-09-04', source: 'agy models (agy 1.1.25)' },
    { id: 'gemini-3.5-flash-high', label: 'Gemini 3.5 Flash (High)', verifiedAt: '2026-09-04', source: 'agy models (agy 1.1.25)' },
    { id: 'gemini-3.5-flash-medium', label: 'Gemini 3.5 Flash (Medium)', verifiedAt: '2026-09-04', source: 'agy models (agy 1.1.25)' },
    { id: 'gemini-3.5-flash-low', label: 'Gemini 3.5 Flash (Low)', verifiedAt: '2026-09-04', source: 'agy models (agy 1.1.25)' },
    { id: 'gemini-3.1-pro-low', label: 'Gemini 3.1 Pro (Low)', verifiedAt: '2026-09-04', source: 'agy models (agy 1.1.25)' },
    { id: 'gemini-3.1-pro-high', label: 'Gemini 3.1 Pro (High)', verifiedAt: '2026-09-04', source: 'agy models (agy 1.1.25)' },
  ],
  // `kimi --help` (0.38.0) documents `-m, --model <model>` as "LLM model alias … Defaults to
  // default_model in config.toml" — the aliases are the USER'S, configured per machine, so there is
  // no published set to label here.
  kimi: [],
  // No SPAWN_SPECS entry either (CLAUDE.md step 4, skipped by scope) — this table exists to label
  // SPAWN_SPECS[h].modelSuggestions, and opencode has none of those to label.
  opencode: [],
  // `hermes acp` states each session's own `provider:model` list in `session/new` (it depends on the
  // providers the person signed in to) and there is no listing subcommand; the one recorded frame is
  // sanitized (`provider:model-a`). Nothing to label; prices go through `hermesModelId`.
  hermes: [],
}

/** The ids only, keyed by harness — what `spawn-spec.ts`'s `modelSuggestions` must equal. */
export const SPAWN_SPECS_MODEL_IDS: Record<HarnessId, string[]> = Object.fromEntries(
  Object.entries(HARNESS_MODELS).map(([h, opts]) => [h, opts.map(o => o.id)]),
) as Record<HarnessId, string[]>

/** Total: an unknown harness has no models, which is not the same as an error. */
export function modelsFor(harness: string): ModelOption[] {
  return HARNESS_MODELS[harness as HarnessId] ?? []
}

/** The row an id names: its own, or the one that folded it in. A saved pick of either still resolves. */
export function findModel<T extends { id: string; also?: string[] }>(models: readonly T[], id: string): T | undefined {
  return models.find(m => m.id === id) ?? models.find(m => m.also?.includes(id))
}

/**
 * ONE row per model for a picker. Claude lists an alias (`opus`) beside the id it points at, under the
 * same name, which reads as two identical rows where the id is not drawn (a phone). The row keeps
 * `keep` (the harness's configured default) when it is one of the two, else the full id. Only what is
 * DRAWN is folded: validation still reads the whole catalog, so both ids go on being accepted.
 */
export function foldAliases(harness: string, models: readonly ModelOption[], keep?: string): ModelOption[] {
  if (harness !== 'claude') return [...models]
  const byLabel = new Map<string, ModelOption[]>()
  for (const m of models) byLabel.set(m.label, [...(byLabel.get(m.label) ?? []), m])
  return [...byLabel.values()].map(same => {
    const row = same.find(m => m.id === keep) ?? same.find(m => m.id.startsWith('claude-')) ?? same[0]!
    return same.length > 1 ? { ...row, also: same.filter(m => m !== row).map(m => m.id) } : row
  })
}

/**
 * The name to show for an id.
 *
 * Falls back to the ID ITSELF, never to an invented name: a session can legitimately run a full
 * model name this table does not list, and printing a guessed label over it would be the confident
 * -zero defect in words.
 */
export function modelLabel(harness: string, id: string): string {
  return modelsFor(harness).find(m => m.id === id)?.label ?? id
}
