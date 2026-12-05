/**
 * model-catalog-parse.ts — PURE: what each harness's OWN model list says, read off the file or the
 * command output the CLI itself writes. See docs/superpowers/specs/2026-09-29-harness-model-catalog-design.md.
 *
 * Every reader answers `null` for "this source said nothing usable" — a missing file, junk, an
 * unexpected shape or an empty list. `null` is never an error here: the caller falls back to the
 * verified table (`HARNESS_MODELS`), because a catalog is only ever a BETTER list, never a
 * precondition. Several of these are undocumented caches, so an unexpected shape is the expected
 * failure and must never throw.
 */

import type { ModelOption } from '@agentistics/core'

/** Provenance stamped onto every discovered model — the day it was read and where from. */
export interface CatalogProvenance {
  verifiedAt: string
  source: string
}

function option(id: string, label: string, p: CatalogProvenance): ModelOption {
  return { id, label: label || id, verifiedAt: p.verifiedAt, source: p.source }
}

function nonEmpty(list: ModelOption[]): ModelOption[] | null {
  return list.length > 0 ? list : null
}

function parseJson(text: string): unknown {
  try { return JSON.parse(text) } catch { return undefined }
}

/**
 * `opencode.jsonc` allows line comments, block comments and trailing commas. Strips both WITHOUT touching
 * a string's content (a URL such as "https://x" holds `//`), so the result is plain JSON or junk.
 */
export function stripJsonc(text: string): string {
  let out = ''
  let i = 0
  while (i < text.length) {
    const c = text[i]!
    const n = text[i + 1]
    if (c === '"') {
      let j = i + 1
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1
      out += text.slice(i, j + 1)
      i = j + 1
    } else if (c === '/' && n === '/') {
      while (i < text.length && text[i] !== '\n') i++
    } else if (c === '/' && n === '*') {
      const end = text.indexOf('*/', i + 2)
      i = end < 0 ? text.length : end + 2
    } else {
      out += c
      i++
    }
  }
  // A comma followed (after whitespace) by a closer is a trailing comma. Strings were already
  // copied whole above, so re-scan with the same string guard rather than a blind regex.
  let res = ''
  for (let k = 0; k < out.length; k++) {
    const c = out[k]!
    if (c === '"') {
      let j = k + 1
      while (j < out.length && out[j] !== '"') j += out[j] === '\\' ? 2 : 1
      res += out.slice(k, j + 1)
      k = j
    } else if (c === ',' && /^\s*[}\]]/.test(out.slice(k + 1))) {
      continue
    } else {
      res += c
    }
  }
  return res
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** Dedupe by id, first occurrence wins. */
function uniq(list: ModelOption[]): ModelOption[] {
  const seen = new Set<string>()
  return list.filter(m => (seen.has(m.id) ? false : (seen.add(m.id), true)))
}

/**
 * Claude Code's `~/.claude/cache/model-catalog/*.json` — its own cache of what the signed-in
 * account may run. Several files can exist (one per account/org); the one fetched most recently
 * describes the account in use now. A corrupt file is skipped, never allowed to hide a good one.
 * `main` rows (what `/model` shows first) are listed before `overflow`.
 */
export function parseClaudeModelCatalog(texts: string[], p: CatalogProvenance): ModelOption[] | null {
  let best: { at: number; models: unknown[] } | null = null
  for (const text of texts) {
    const doc = parseJson(text)
    if (!isRecord(doc) || !isRecord(doc.catalog) || !isRecord(doc.catalog.config)) continue
    const models = doc.catalog.config.models
    if (!Array.isArray(models)) continue
    const at = typeof doc.fetchedAt === 'number' ? doc.fetchedAt : 0
    if (!best || at > best.at) best = { at, models }
  }
  if (!best) return null
  const rows = best.models.filter(isRecord).flatMap(m => {
    const id = typeof m.id === 'string' ? m.id.trim() : ''
    if (!id) return []
    return [{ id, label: typeof m.name === 'string' ? m.name.trim() : '', main: m.section !== 'overflow' }]
  })
  const ordered = [...rows.filter(r => r.main), ...rows.filter(r => !r.main)]
  return nonEmpty(uniq(ordered.map(r => option(r.id, r.label, p))))
}

/**
 * The `models` of Claude Code's `initialize` control response: what THIS account is offered, aliases
 * and full ids. `default` is dropped (the picker has its own "Default"). Each alias is labelled with
 * the model it points at, and that model's full id is listed too. An answer with no full id of its own
 * (a signed-out CLI states only the aliases, unversioned) is not a list: `null`.
 */
export function parseClaudeInitialize(models: unknown, p: CatalogProvenance): ModelOption[] | null {
  if (!Array.isArray(models)) return null
  const rows = models.filter(isRecord).flatMap(m => {
    const id = typeof m.value === 'string' ? m.value.trim() : ''
    if (!id || id === 'default') return []
    const label = typeof m.displayName === 'string' ? m.displayName.trim() : ''
    const target = typeof m.resolvedModel === 'string' ? m.resolvedModel.trim() : ''
    return [{ id, label, target }]
  })
  if (!rows.some(r => r.id.startsWith('claude-'))) return null
  const aliases = rows.filter(r => !r.id.startsWith('claude-'))
  const full = rows.filter(r => r.id.startsWith('claude-'))
  const targets = aliases.filter(a => a.target.startsWith('claude-')).map(a => ({ id: a.target, label: a.label }))
  return nonEmpty(uniq([...aliases, ...targets, ...full].map(r => option(r.id, r.label, p))))
}

/**
 * Codex's `~/.codex/models_cache.json`. Only `visibility: 'list'` is offered: `hide` rows are
 * internal models (`codex-auto-review`, `gpt-reserve`) the CLI's own picker does not show either.
 */
export function parseCodexModelsCache(text: string, p: CatalogProvenance): ModelOption[] | null {
  const doc = parseJson(text)
  if (!isRecord(doc) || !Array.isArray(doc.models)) return null
  const list = doc.models.filter(isRecord).flatMap(m => {
    const id = typeof m.slug === 'string' ? m.slug.trim() : ''
    if (!id || m.visibility !== 'list') return []
    return [option(id, typeof m.display_name === 'string' ? m.display_name.trim() : '', p)]
  })
  return nonEmpty(uniq(list))
}

/** `agy models`: `<id>\t<display name>` per line, after a `Fetching available models...` banner. */
export function parseAgyModels(stdout: string, p: CatalogProvenance): ModelOption[] | null {
  const list = stdout.split('\n').flatMap(line => {
    const tab = line.indexOf('\t')
    if (tab <= 0) return []
    const id = line.slice(0, tab).trim()
    if (!id || /\s/.test(id)) return []
    return [option(id, line.slice(tab + 1).trim(), p)]
  })
  return nonEmpty(uniq(list))
}

/** An id is one token with no spaces — an error sentence is not a model. */
const MODEL_ID = /^[\w.:@-]+(?:\/[\w.:@[\]-]+)+$/

/**
 * `opencode models`: one `provider/model` id per line, no display name. Lines that are not an id are
 * DROPPED, not fatal: opencode prints update notices and warnings beside the list, and voiding the
 * whole answer for one of them sent the picker to the free-only fallback table even though the CLI
 * had listed every model of the connected subscription. A line that is not an id can never become a
 * model, so an answer with NO id in it is still no answer (an error sentence alone yields null).
 */
export function parseOpencodeModels(stdout: string, p: CatalogProvenance): ModelOption[] | null {
  const lines = stdout.split('\n').map(l => l.trim()).filter(l => MODEL_ID.test(l))
  return nonEmpty(uniq(lines.map(id => option(id, id, p))))
}

/**
 * `opencode.json`: what the USER declared — the top-level `model` (the default) and every
 * `provider.<id>.models.<name>` key, as `provider/name`. It is the FALLBACK of `opencode models`
 * (which also lists the connected and free providers): a list built from it is partial by
 * nature, so the caller keeps the typed-id box open. A custom provider such as `upx` lives ONLY
 * here, which is why this beats an empty picker when the CLI cannot be run.
 */
export function parseOpencodeConfigModels(json: string, p: CatalogProvenance): ModelOption[] | null {
  const doc = parseJson(json) ?? parseJson(stripJsonc(json))
  if (!isRecord(doc)) return null
  const ids: string[] = []
  if (typeof doc.model === 'string' && MODEL_ID.test(doc.model.trim())) ids.push(doc.model.trim())
  // `provider` is the legacy key and `providers` the newer one; a config may carry either or both.
  for (const key of ['provider', 'providers'] as const) {
    const block = doc[key]
    if (!isRecord(block)) continue
    for (const [prov, def] of Object.entries(block)) {
      if (!isRecord(def) || !isRecord(def.models)) continue
      for (const name of Object.keys(def.models)) {
        const id = `${prov}/${name}`
        if (MODEL_ID.test(id)) ids.push(id)
      }
    }
  }
  return nonEmpty(uniq(ids.map(id => option(id, id, p))))
}

/**
 * Kimi's `~/.kimi-code/config.toml`. `kimi -m` takes a model ALIAS the user configured, so the
 * `[models."<alias>"]` table headers ARE the list. Read by pattern rather than a TOML parser: only
 * the header lines are needed, and all three key spellings TOML allows are accepted.
 */
export function parseKimiModelAliases(toml: string, p: CatalogProvenance): ModelOption[] | null {
  const list = toml.split('\n').flatMap(line => {
    const m = /^\s*\[models\.(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\]\s*$/.exec(line)
    const id = m ? (m[1] ?? m[2] ?? m[3] ?? '').trim() : ''
    return id ? [option(id, id, p)] : []
  })
  return nonEmpty(uniq(list))
}

/**
 * A model id that may be handed to a CLI as an argv VALUE. One token, no spaces, and never
 * beginning with `-` — a value that looks like a flag is how `--model --something` turns a picker
 * into a way of passing an option nobody chose.
 */
export function isSafeModelId(id: string): boolean {
  return id.length > 0 && id.length <= 200 && /^[\w.:@/[\]-]+$/.test(id) && !id.startsWith('-')
}

/**
 * The model a chat request actually runs. A listed id is taken as asked; an UNLISTED id is taken
 * only where the list is the incomplete fallback table (`freeText`) and it is a safe argv value;
 * anything else falls back to the caller's default, and `''` means "pass no --model at all" —
 * the CLI's own default, never an invented one.
 */
export function resolveChatModel(
  requested: string | undefined,
  catalog: { models: { id: string }[]; freeText: boolean },
  fallback: string,
): string {
  const want = requested?.trim() ?? ''
  if (want && catalog.models.some(m => m.id === want)) return want
  if (want && catalog.freeText && isSafeModelId(want)) return want
  return isSafeModelId(fallback) ? fallback : ''
}
