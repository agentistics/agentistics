/**
 * harness-provider-env.ts — the provider env (engine-api 1.33 `harnessProviders.spawnEnv`) for the OpenCode / Hermes
 * children the HOST starts: terminal panes (tmux) and structured children relayed through `StructuredSpawn.transport`
 * (the engine leaves those alone because a relayed pipe is replayed).
 *
 * The engine's answer is split in two:
 *   - `plain`: `OPENCODE_CONFIG_CONTENT` — our providers/whitelist/default model with `apiKey: "{env:AGX_OC_…}"`
 *     references, never a value. Merged into whatever config content the child already carries (ours wins on a clash).
 *   - `secret`: every other variable (the keys). They go ONLY into the child's environment: the tmux launcher exports
 *     them from a private self-deleting file, a relay gets them in its own process environment (never in `launch.json`).
 *     Never an argv, a log line or a record.
 *
 * The value is computed asynchronously before a spawn (`prepareHarnessProviderEnv`) and kept in memory so the
 * synchronous launch paths (a structured driver's `transport.launch`) can read it (`harnessProviderEnvSync`).
 * No engine, an older engine, or a failed call: nothing is added and the harness starts as before.
 *
 * PURE of host capability (r8, ENTREGA.GARANTIDA's `doors.lint`): this module imports no writer, no engine loader and
 * no spawn table. The CALLERS (backend-tmux / structured-backend, already pinned in the guard's helper ceiling) hand
 * it the engine's `harnessProviders` and the spawn specs' binary names.
 */
import type { HarnessId } from '@agentistics/engine-api'

export type ProviderEnvHarness = 'opencode' | 'hermes'
export interface SplitProviderEnv { plain: Record<string, string>; secret: Record<string, string> }
type Source = (harness: ProviderEnvHarness, base: Readonly<Record<string, string>>) => Promise<Record<string, string>>
/** The slice of engine-api 1.33 `harnessProviders` this module calls. */
export interface ProviderEnvEngine { spawnEnv(harness: ProviderEnvHarness, base: Readonly<Record<string, string>>): Promise<Record<string, string>> }

const PLAIN = new Set(['OPENCODE_CONFIG_CONTENT'])
const cache = new Map<ProviderEnvHarness, SplitProviderEnv>()
let source: Source | null | undefined

export const isProviderEnvHarness = (h: HarnessId | string | null | undefined): h is ProviderEnvHarness => h === 'opencode' || h === 'hermes'

/**
 * PURE. The provider-env harness an argv starts (by its binary's base name, the spawn specs' rule), or null. `bins`
 * is the spawn specs' binary per harness, passed by the caller (an absent one never matches).
 */
export function providerHarnessOfArgv(argv: readonly string[], bins: Readonly<Partial<Record<ProviderEnvHarness, string | undefined>>>): ProviderEnvHarness | null {
  const bin = (argv[0] ?? '').split(/[\\/]/).pop() ?? ''
  if (!bin) return null
  for (const h of ['opencode', 'hermes'] as const) if (bins[h] === bin) return h
  return null
}

/** Test seam. `undefined` = use the engine the caller passed. */
export function __setProviderEnvSource(s: Source | null | undefined): void { source = s; cache.clear() }

function resolveSource(hp: ProviderEnvEngine | null | undefined): Source | null {
  if (source !== undefined) return source
  return hp ? (h, base) => hp.spawnEnv(h, base) : null
}

/** PURE. The engine's env → config content (plain) and keys (secret). */
export function splitProviderEnv(full: Readonly<Record<string, string>>): SplitProviderEnv {
  const plain: Record<string, string> = {}, secret: Record<string, string> = {}
  for (const [k, v] of Object.entries(full)) {
    if (typeof v !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) continue
    if (PLAIN.has(k)) plain[k] = v; else secret[k] = v
  }
  return { plain, secret }
}

function mergeDeep(a: Record<string, unknown>, b: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...a }
  for (const [k, v] of Object.entries(b)) {
    const prev = out[k]
    out[k] = prev && v && typeof prev === 'object' && typeof v === 'object' && !Array.isArray(prev) && !Array.isArray(v)
      ? mergeDeep(prev as Record<string, unknown>, v as Record<string, unknown>) : v
  }
  return out
}

/** PURE. Our `OPENCODE_CONFIG_CONTENT` merged over the child's own (an unreadable one of theirs is kept as-is under ours). */
export function mergeConfigContent(theirs: string | undefined, ours: string | undefined): string | undefined {
  if (!ours) return theirs
  if (!theirs) return ours
  try {
    const a = JSON.parse(theirs), b = JSON.parse(ours)
    if (!a || typeof a !== 'object' || Array.isArray(a) || !b || typeof b !== 'object' || Array.isArray(b)) return ours
    return JSON.stringify(mergeDeep(a, b))
  } catch { return ours }
}

/** PURE. A child's own env with our plain part merged in (the secret part travels separately). */
export function withPlainProviderEnv(env: Readonly<Record<string, string>> | undefined, split: SplitProviderEnv | null): Record<string, string> | undefined {
  if (!split || Object.keys(split.plain).length === 0) return env ? { ...env } : undefined
  const out: Record<string, string> = { ...(env ?? {}) }
  const merged = mergeConfigContent(out.OPENCODE_CONFIG_CONTENT, split.plain.OPENCODE_CONFIG_CONTENT)
  if (merged) out.OPENCODE_CONFIG_CONTENT = merged
  return out
}

/** Ask the engine now (before a spawn). Null when there is nothing to add. Never throws. `hp` = the loaded engine's `harnessProviders`. */
export async function prepareHarnessProviderEnv(harness: HarnessId | string | null | undefined, hp?: ProviderEnvEngine | null): Promise<SplitProviderEnv | null> {
  if (!isProviderEnvHarness(harness)) return null
  const s = resolveSource(hp)
  if (!s) { cache.delete(harness); return null }
  try {
    const split = splitProviderEnv(await s(harness, {}))
    const empty = Object.keys(split.plain).length === 0 && Object.keys(split.secret).length === 0
    if (empty) { cache.delete(harness); return null }
    cache.set(harness, split)
    return split
  } catch {
    // A failed call keeps the last known env: a key that worked a minute ago still does.
    return cache.get(harness) ?? null
  }
}

/**
 * PURE. The keys a relay must carry in its OWN process environment for the child it starts (`spec.bin`), from the
 * last value `prepareHarnessProviderEnv` got (the harness the spec names wins over its binary). Never written to
 * `launch.json`: `relayEnv` adds them at spawn time.
 */
export function providerSecretsForBin(bin: string | undefined, bins: Readonly<Partial<Record<ProviderEnvHarness, string | undefined>>>, harness?: string): Record<string, string> | null {
  const h = isProviderEnvHarness(harness) ? harness : providerHarnessOfArgv([bin ?? ''], bins)
  const secret = harnessProviderEnvSync(h)?.secret
  return secret && Object.keys(secret).length ? { ...secret } : null
}

/** The last value `prepareHarnessProviderEnv` got (for a synchronous launch). */
export function harnessProviderEnvSync(harness: HarnessId | string | null | undefined): SplitProviderEnv | null {
  return isProviderEnvHarness(harness) ? cache.get(harness) ?? null : null
}
