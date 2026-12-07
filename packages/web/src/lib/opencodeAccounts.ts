/**
 * opencodeAccounts.ts — OPENCODE.PROVEDOR-COMO-CONTA, PURE. Each provider configured in OpenCode
 * (a key in its `auth.json`, a custom provider in `opencode.json`) is offered in the new-session
 * wizard the way an account is: pick "DeepSeek" and the session runs on DeepSeek's models, with the
 * key OpenCode already holds.
 *
 * OpenCode has ONE model list for every provider (`opencode models`: `provider/model` ids), so before
 * this a configured DeepSeek was a couple of rows lost among dozens of `opencode-go/*` and `opencode/*`
 * ones — next to a FREE homonym (`opencode/deepseek-…-free`) that runs on OpenCode's own provider and
 * never touches the person's credit. The provider is the first token of the id, so choosing one is
 * filtering the list; the id sent at spawn is unchanged (`provider/model`).
 */
import type { HarnessAnswer } from './wizardSteps'

export const OPENCODE_HARNESS_ID = 'opencode'

/**
 * A provider with a credential, as `GET /api/opencode/auth` lists it (ids and labels only — never a key): its
 * `connected` (OpenCode's `auth.json`) and its `agentistics` (a provider connected in agentistics and injected at
 * spawn; `models` = what that session can run).
 */
export interface OpencodeConnected { id: string; label: string; models?: { id: string; label: string }[] }

/** PURE. `auth.json` providers first, then agentistics connections; one entry per id, models kept from either. */
export function unionConnected(auth: readonly OpencodeConnected[], agentistics: readonly OpencodeConnected[]): OpencodeConnected[] {
  const out = auth.map(c => ({ ...c }))
  for (const a of agentistics) {
    const hit = out.find(c => c.id === a.id)
    if (hit) { if (a.models?.length) hit.models = a.models } else out.push({ ...a })
  }
  return out
}

export interface OpencodeAccountOption {
  id: string
  label: string
  /** Holds a credential here (a key the person put in) — false for a provider listed only by its models. */
  connected: boolean
}

/** The provider of a `provider/model` id, or `''` for an id with no provider. */
export function providerOf(modelId: string): string {
  const i = modelId.indexOf('/')
  return i > 0 ? modelId.slice(0, i) : ''
}

const KNOWN: Record<string, string> = {
  'opencode-go': 'OpenCode Go',
  opencode: 'OpenCode Zen',
}

/**
 * The "accounts" of OpenCode: the providers holding a credential first (the person's own, in the
 * order `auth.json` keeps them), then any other provider the model list carries (OpenCode's free
 * tier, a custom provider declared in `opencode.json`). A connected provider with no model in the
 * list is still offered — its models are typed — because hiding the provider the person just
 * configured is the defect this module exists to fix.
 */
export function opencodeAccounts(
  models: readonly { id: string; label: string }[],
  connected: readonly OpencodeConnected[] | null,
): OpencodeAccountOption[] {
  const out: OpencodeAccountOption[] = []
  const seen = new Set<string>()
  for (const c of connected ?? []) {
    if (!c.id || seen.has(c.id)) continue
    seen.add(c.id)
    out.push({ id: c.id, label: c.label || KNOWN[c.id] || c.id, connected: true })
  }
  for (const m of models) {
    const p = providerOf(m.id)
    if (!p || seen.has(p)) continue
    seen.add(p)
    out.push({ id: p, label: KNOWN[p] ?? p, connected: false })
  }
  return out
}

/**
 * The OpenCode harness as the wizard sees it once a provider is chosen: only that provider's models.
 * `''` = every provider (the list as it always was). When the assistant's default model belongs to
 * ANOTHER provider, leaving the model unset would start the session there — so a model becomes
 * required and the unset row stops naming a default that is not this account's.
 */
export function withOpencodeAccount(h: HarnessAnswer, provider: string, connected: readonly OpencodeConnected[] | null = null): HarnessAnswer {
  if (h.id !== OPENCODE_HARNESS_ID || !provider) return h
  const prefix = `${provider}/`
  const listed = (h.models ?? h.modelSuggestions.map(id => ({ id, label: id }))).filter(m => m.id.startsWith(prefix))
  // An agentistics connection's models (its whitelist, as the spawn's injected config carries it) join the list:
  // OpenCode's own `opencode models` ran without that config and does not know them.
  const have = new Set(listed.map(m => m.id))
  const extra = (connected?.find(c => c.id === provider)?.models ?? []).filter(m => m.id.startsWith(prefix) && !have.has(m.id))
  const models = [...listed, ...extra]
  const defaultHere = !!h.defaultModel && h.defaultModel.startsWith(prefix)
  const { defaultModel: _d, defaultModelStale: _s, ...rest } = h
  return {
    ...rest,
    models,
    modelSuggestions: [...h.modelSuggestions.filter(id => id.startsWith(prefix)), ...extra.map(m => m.id)],
    ...(defaultHere ? { defaultModel: h.defaultModel!, ...(h.defaultModelStale ? { defaultModelStale: true } : {}) } : { modelRequired: true }),
    // No listed model for a provider the person configured: the id is typed (checked on the server).
    ...(models.length === 0 || h.modelFreeText ? { modelFreeText: true } : {}),
  }
}

/** The model to land on when an account is picked: the default when it is this account's, else its first model. */
export function firstModelOf(h: HarnessAnswer, provider: string, connected: readonly OpencodeConnected[] | null = null): string {
  const scoped = withOpencodeAccount(h, provider, connected)
  if (scoped.defaultModel) return ''
  return scoped.models?.[0]?.id ?? ''
}
