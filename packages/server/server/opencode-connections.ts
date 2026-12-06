/**
 * opencode-connections.ts — OPENCODE.PROVEDOR-COMO-CONTA r2. A provider can reach OpenCode two ways:
 *
 *   1. OpenCode's own `auth.json` (a key pasted in OpenCode, or in Settings → OpenCode);
 *   2. an AGENTISTICS provider connection (HARNESS.CONFIG, `engine.harnessProviders`) with `useIn.opencode`: the
 *      key is SEALED in agentistics' store and only exists inside the child's environment — the engine's
 *      `spawnEnv('opencode')` puts it under `AGX_OC_<ID>_KEY` and its `OPENCODE_CONFIG_CONTENT` says
 *      `provider.<id>.options.apiKey = "{env:AGX_OC_<ID>_KEY}"` (plus the model whitelist).
 *
 * The first deliveries read only (1), so a DeepSeek connected through agentistics was neither an account in the
 * wizard nor a balance. This module reads (2) through the same engine seam a spawn uses, so what the wizard offers
 * is what the session will really see. Everything but `readOpencodeConnections` is PURE; no key leaves
 * `sealedKeyOf`'s caller (provider-balance.ts), and nothing here logs, caches or returns one.
 */
import type { HpConnection, HpModelSummary, HpResult } from '@agentistics/engine-api'

/** The slice of engine-api `harnessProviders` this module calls (the host hands it in; null = community build). */
export interface OpencodeConnectionsEngine {
  connections(): Promise<HpConnection[]>
  models(harness: 'opencode', providerId: string): Promise<HpResult<HpModelSummary[]>>
  spawnEnv(harness: 'opencode', base: Readonly<Record<string, string>>): Promise<Record<string, string>>
}

/** An agentistics connection OpenCode uses — ids, labels and model ids only, never a key. */
export interface OpencodeConnectionAccount {
  /** The provider id in OpenCode (`deepseek`), i.e. the prefix of its `provider/model` ids. */
  id: string
  label: string
  /** `provider/model` ids the session can run (the connection's whitelist, else the provider's catalogue). */
  models: { id: string; label: string }[]
  source: 'agentistics'
}

/** PURE. The connections OpenCode really uses: `useIn.opencode` and a provider id in OpenCode's catalogue. */
export function opencodeConnectionsIn(conns: readonly HpConnection[]): HpConnection[] {
  return conns.filter(c => !!c.useIn?.opencode && typeof c.harnessIds?.opencode === 'string' && c.harnessIds.opencode !== '')
}

/**
 * PURE. The model ids a session on this connection sees: the whitelist when there is one (the engine writes it as
 * `provider.<id>.whitelist`), else every model the provider's catalogue lists. Always `provider/model`.
 */
export function connectionModels(c: HpConnection, catalogue: readonly HpModelSummary[] | null): { id: string; label: string }[] {
  const pid = c.harnessIds.opencode!
  const enabled = c.models?.opencode?.enabled
  const names = new Map((catalogue ?? []).map(m => [m.id, m.name]))
  const ids = enabled && enabled.length ? enabled : (catalogue ?? []).map(m => m.id)
  const seen = new Set<string>()
  return ids.flatMap(raw => {
    const bare = raw.startsWith(`${pid}/`) ? raw.slice(pid.length + 1) : raw
    if (!bare || seen.has(bare)) return []
    seen.add(bare)
    return [{ id: `${pid}/${bare}`, label: names.get(bare) || bare }]
  })
}

/**
 * The agentistics connections OpenCode uses, with their models. Never throws: no engine, or an engine that fails,
 * is `[]` (the wizard then lists what OpenCode itself knows, exactly as before).
 */
export async function readOpencodeConnections(hp: OpencodeConnectionsEngine | null): Promise<OpencodeConnectionAccount[]> {
  if (!hp) return []
  let conns: HpConnection[]
  try { conns = opencodeConnectionsIn(await hp.connections()) } catch { return [] }
  return Promise.all(conns.map(async c => {
    const pid = c.harnessIds.opencode!
    // Asked even with a whitelist: it carries the models' display names.
    let catalogue: HpModelSummary[] | null = null
    try { const r = await hp.models('opencode', pid); catalogue = r.ok ? r.value : null } catch { catalogue = null }
    return { id: pid, label: c.name || pid, models: connectionModels(c, catalogue), source: 'agentistics' as const }
  }))
}

/**
 * PURE. The key a spawn env carries for OpenCode provider `pid`: the variable named by
 * `OPENCODE_CONFIG_CONTENT.provider.<pid>.options.apiKey = "{env:NAME}"`, read from the same env. Null when the env
 * names no key for it (no connection, or a sealed key the store could not open right now).
 */
export function sealedKeyOf(env: Readonly<Record<string, string>>, pid: string): string | null {
  const raw = env.OPENCODE_CONFIG_CONTENT
  if (!raw) return null
  let content: unknown
  try { content = JSON.parse(raw) } catch { return null }
  const apiKey = (content as { provider?: Record<string, { options?: { apiKey?: unknown } }> })?.provider?.[pid]?.options?.apiKey
  if (typeof apiKey !== 'string') return null
  const m = /^\{env:([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(apiKey)
  if (!m) return apiKey || null
  const v = env[m[1]!]
  return typeof v === 'string' && v ? v : null
}

/**
 * Per OpenCode provider that has an agentistics connection with a key field set: its opened key, or `null` when the
 * store could not hand it over (locked vault, failed open). Providers with no connection are absent. Never throws.
 * The map lives only for the caller's request — never cached, logged or returned.
 */
export async function sealedOpencodeKeys(hp: OpencodeConnectionsEngine | null, providers: readonly string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>()
  if (!hp) return out
  let conns: HpConnection[]
  try { conns = opencodeConnectionsIn(await hp.connections()) } catch { return out }
  const wanted = conns.filter(c => providers.includes(c.harnessIds.opencode!) && c.fields.some(f => f.key === 'key' && f.set))
  if (!wanted.length) return out
  let env: Record<string, string> = {}
  try { env = await hp.spawnEnv('opencode', {}) } catch { env = {} }
  for (const c of wanted) out.set(c.harnessIds.opencode!, sealedKeyOf(env, c.harnessIds.opencode!))
  return out
}
