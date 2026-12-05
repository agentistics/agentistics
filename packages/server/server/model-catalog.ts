/**
 * model-catalog.ts — the models each harness offers HERE, asked of the CLI wherever it publishes a
 * list, and the verified table (`HARNESS_MODELS`) wherever it does not.
 *
 * It is the ONE source every model picker reads — the new-session wizard, a session's model switch,
 * Nay's harness picker and Settings → Chat — because three hand-written lists had drifted until
 * none of them offered the model the CLI itself runs by default. See
 * docs/superpowers/specs/2026-09-29-harness-model-catalog-design.md.
 *
 * A COMMAND IS NEVER ON A HOT PATH. `agy models` goes to the network, and `/api/fleet/new` is asked
 * on every wizard step, so this is stale-while-revalidate: `peekModelCatalog` answers at once with
 * the last good list (or the table, cold) and starts a refresh when the entry is stale; a refresh in
 * flight is shared. `modelCatalog` is the awaiting form, for a caller that can afford to wait.
 */

import { hostWhich } from './host-which'
import { readdir, readFile } from 'node:fs/promises'
import { statSync } from 'node:fs'
import { join, delimiter } from 'node:path'
import { tmpdir } from 'node:os'
import { HARNESS_ORDER, modelsFor, type HarnessId, type ModelOption } from '@agentistics/core'
import { CODEX_DIR, HOME_DIR, KIMI_DIR } from './config'
import { inheritedClaudeConfigDir } from './harness-accounts'
import { opencodePaths } from './opencode-paths'
import { userSearchPath } from './sessions/user-path'
import {
  parseAgyModels,
  parseClaudeInitialize,
  parseClaudeModelCatalog,
  parseCodexModelsCache,
  parseKimiModelAliases,
  parseOpencodeConfigModels,
  parseOpencodeModels,
  type CatalogProvenance,
} from './model-catalog-parse'
import { catalogStale, type PlanEntry } from './model-catalog-plan'

export interface ModelCatalog {
  models: ModelOption[]
  /** `cli`: the harness's own list. `table`: the verified fallback, which is incomplete by nature. */
  source: 'cli' | 'table'
  /**
   * The picker must also accept a typed id. True exactly when the list is the TABLE — the CLI
   * accepts ids the table cannot name, so a closed picker there forbids models that work.
   */
  freeText: boolean
}

/**
 * The `account` value that asks for the harness's DEFAULT root: what a session with no recorded
 * account runs on. Distinct from naming no account, which asks for the router's pick for a NEW
 * session. Registry ids are `acc_<hex>`, so it can never name a real one.
 */
export const DEFAULT_ROOT_ACCOUNT = 'default'

/** HTTP refusal codes of the model-catalog routes (answered to the caller, never notified). */
export type AccountCatalogErrorCode = 'unknown_account' | 'account_signed_out'

/** Why an asked account has no catalog. Never answered with another root's list. */
export class AccountCatalogError extends Error {
  constructor(readonly code: AccountCatalogErrorCode) {
    super(code === 'account_signed_out' ? 'That account is not signed in, so it has no model list.' : 'Unknown harness account')
  }
}

/**
 * Resolve only registered account ids, never a path supplied over the wire. The ROOT comes from the
 * registry's bindings (`spawnRowsOf`): a signed-out account's `HarnessAccount.root` reads `null`
 * too, which is NOT the default login. An id of a merged account follows its alias.
 */
async function resolveCatalogAccount(harness: HarnessId, account: string): Promise<{ id: string | null; root: string | undefined }> {
  if (account === DEFAULT_ROOT_ACCOUNT) return { id: null, root: undefined }
  const [{ readAccounts, canonicalAccountId }, { spawnRowsOf }] = await Promise.all([
    import('./harness-accounts'), import('./sessions/spawn-account-io'),
  ])
  const file = await readAccounts()
  const id = canonicalAccountId(file, account)
  const row = spawnRowsOf(file).find(a => a.id === id && a.harness === harness && !a.retired)
  if (!row) throw new AccountCatalogError('unknown_account')
  if (!row.bound) throw new AccountCatalogError('account_signed_out')
  return { id, root: row.root ?? undefined }
}

/** Throws `AccountCatalogError` when the account cannot be listed. */
export async function checkCatalogAccount(harness: HarnessId, account: string): Promise<void> {
  await resolveCatalogAccount(harness, account)
}

export async function accountModelCatalog(harness: HarnessId, account?: string): Promise<ModelCatalog & { account: string | null }> {
  if (!account) {
    const [{ spawnAccountContext }, { decideSpawnAccount }] = await Promise.all([
      import('./sessions/spawn-account-io'), import('./sessions/spawn-account'),
    ])
    const decision = decideSpawnAccount({ harness, agentCaller: false, context: await spawnAccountContext([harness]) })
    if (decision.ok) account = decision.account?.id
  }
  const resolved = account ? await resolveCatalogAccount(harness, account) : { id: null, root: undefined }
  return { ...await modelCatalog(harness, resolved.root), account: resolved.id }
}

type Reader = (p: CatalogProvenance, root?: string) => Promise<ModelOption[] | null>

const FILE_TTL_MS = 60_000
const COMMAND_TTL_MS = 6 * 60 * 60_000
/** A `claude` is spawned at most this often per account, and only when somebody asks for the list. */
const CLAUDE_TTL_MS = 6 * 60 * 60_000
const CLAUDE_INITIALIZE_TIMEOUT_MS = 8_000
const COMMAND_TIMEOUT_MS = 15_000

function today(): string {
  return new Date().toISOString().slice(0, 10)
}

async function readText(path: string): Promise<string | null> {
  try { return await readFile(path, 'utf8') } catch { return null }
}

/** System directories a CLI may live in that a LaunchAgent's bare PATH lacks; APPENDED, never first. */
const SYSTEM_BIN_DIRS = ['/opt/homebrew/bin', '/usr/local/bin']

/**
 * The PATH a model-listing CLI runs with: EXACTLY the one availability, version and spawn use
 * (`userSearchPath`, `~/.local/bin` first), plus the system dirs it may lack APPENDED. A macOS
 * LaunchAgent starts with `/usr/bin:/bin:/usr/sbin:/sbin`, and opencode installed by Homebrew
 * lives in neither. Precedence matters: the list must come from the SAME binary the session will
 * spawn, or a second installation's incompatible list is cached as authoritative.
 */
export function catalogCliPath(path: string | undefined = process.env.PATH, home: string = HOME_DIR): string {
  const base = userSearchPath(path, home)
  const have = new Set(base.split(delimiter))
  const extra = [...SYSTEM_BIN_DIRS, join(home, '.npm-global', 'bin')].filter(d => !have.has(d))
  return [base, ...extra].filter(Boolean).join(delimiter)
}

/** Resolves a CLI name to the absolute binary the catalog would run (null: not installed). */
let resolveCli: (name: string) => string | null = name => hostWhich(name, { PATH: catalogCliPath() })

/** Run a CLI with the user's usual bin dirs on PATH (a sidecar's PATH is often stripped). */
async function runCli(argv: string[], extraEnv: Record<string, string> = {}): Promise<string | null> {
  try {
    const env: Record<string, string | undefined> = { ...process.env, ...extraEnv }
    env.PATH = catalogCliPath(process.env.PATH)
    // Resolve the binary ourselves: a bare name is otherwise looked up on the parent's PATH on some
    // platforms, which is exactly the one that lacks it.
    const bin = resolveCli(argv[0]!) ?? argv[0]!
    const proc = Bun.spawn([bin, ...argv.slice(1)], { stdout: 'pipe', stderr: 'ignore', stdin: 'ignore', env })
    const timer = setTimeout(() => proc.kill(), COMMAND_TIMEOUT_MS)
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
    clearTimeout(timer)
    return code === 0 ? out : null
  } catch {
    return null
  }
}

const INITIALIZE_REQUEST = JSON.stringify({ type: 'control_request', request_id: 'catalog', request: { subtype: 'initialize' } }) + '\n'

/**
 * Claude Code's `initialize` over stream-json: the account's model list, with NO user turn (nothing is
 * billed). No settings, MCP servers or saved session. `root` is the account's `CLAUDE_CONFIG_DIR`.
 */
async function askClaudeInitialize(bin: string, root: string | undefined): Promise<unknown> {
  let proc: ReturnType<typeof Bun.spawn> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const env: Record<string, string | undefined> = { ...process.env, PATH: catalogCliPath(process.env.PATH), ...(root ? { CLAUDE_CONFIG_DIR: root } : {}) }
    proc = Bun.spawn([bin, '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--no-session-persistence', '--strict-mcp-config', '--setting-sources', ''],
    { stdin: new TextEncoder().encode(INITIALIZE_REQUEST), stdout: 'pipe', stderr: 'ignore', cwd: tmpdir(), env })
    // Raced, not only killed: a grandchild holding stdout open must not outlive the limit.
    const late = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), CLAUDE_INITIALIZE_TIMEOUT_MS) })
    return await Promise.race([initializeModels(proc.stdout as ReadableStream<Uint8Array>), late])
  } catch {
    return null
  } finally {
    clearTimeout(timer)
    proc?.kill('SIGKILL') // our own child, by its handle; a no-op once it has exited
  }
}

/** The `models` of the first `control_response` line, or null when the stream ends without one. */
async function initializeModels(stdout: ReadableStream<Uint8Array>): Promise<unknown> {
  const decoder = new TextDecoder()
  let buffer = ''
  for await (const chunk of stdout as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      if (!line.includes('"control_response"')) continue
      try {
        return (JSON.parse(line) as { response?: { response?: { models?: unknown } } }).response?.response?.models
      } catch {
        return null
      }
    }
  }
  return null
}

function fileStamp(path: string): string {
  try { const st = statSync(path); return `${st.mtimeMs}:${st.size}` } catch { return '-' }
}

/**
 * What decides which opencode providers are connected: `auth.json` (a pasted key) and the
 * `opencode.json(c)` config (custom providers). Only mtime and size are read — never the contents,
 * which hold keys. The database is deliberately NOT part of it: it changes on every message.
 */
export function opencodeAuthStamp(): string {
  const dir = opencodePaths(process.env, HOME_DIR).dir
  const cfg = join(process.env.XDG_CONFIG_HOME || join(HOME_DIR, '.config'), 'opencode')
  return [join(dir, 'auth.json'), join(cfg, 'opencode.json'), join(cfg, 'opencode.jsonc')].map(fileStamp).join('|')
}

const CLAUDE_CATALOG_DIR = join(HOME_DIR, '.claude', 'cache', 'model-catalog')

/** Where each harness publishes its list, if it does. ABSENT = no such list: table + free text. */
interface Source {
  /** The CLI this list is asked of: when the binary it resolves to changes, the cached list is void. */
  cli?: string
  ttl: number
  read: Reader
  /** How long a COLD ask waits for a command before answering with the table. */
  waitMs?: number
  /** Never warmed at boot: read only when somebody asks. */
  onDemand?: true
  /**
   * A fingerprint of what the list DEPENDS ON besides the binary (opencode: which providers are
   * connected). When it changes the cached list is void — `opencode models` lists only the
   * providers that are authenticated, so a list read before a subscription was connected is a fact
   * about an account that no longer exists, and the binary-only key kept it for the full TTL.
   */
  stamp?: () => string
  /** A PARTIAL list for when `read` says nothing: offered with the typed-id box still open. */
  fallback?: Reader
}

const READERS: Partial<Record<HarnessId, Source>> = {
  claude: {
    cli: 'claude',
    ttl: CLAUDE_TTL_MS,
    waitMs: 2_500,
    onDemand: true,
    // The account's own announcement first, Claude Code's cached catalog second, the table last.
    read: async (p, root) => {
      const bin = resolveCli('claude')
      const announced = bin ? parseClaudeInitialize(await askClaudeInitialize(bin, root), { ...p, source: 'claude initialize' }) : null
      if (announced) return announced
      const dir = root ? join(root, 'cache', 'model-catalog') : CLAUDE_CATALOG_DIR
      let names: string[]
      try { names = (await readdir(dir)).filter(n => n.endsWith('.json')) } catch { return null }
      const texts = (await Promise.all(names.map(n => readText(join(dir, n))))).filter((t): t is string => t !== null)
      return parseClaudeModelCatalog(texts, { ...p, source: '~/.claude/cache/model-catalog (Claude Code\'s own catalog)' })
    },
  },
  codex: {
    cli: 'codex',
    ttl: FILE_TTL_MS,
    read: async (p, root) => {
      const text = await readText(join(root ?? CODEX_DIR, 'models_cache.json'))
      return text === null ? null : parseCodexModelsCache(text, { ...p, source: '~/.codex/models_cache.json' })
    },
    // No cache yet (never ran here): the list the installed binary carries.
    fallback: async (p, root) => {
      const out = await runCli(['codex', 'debug', 'models'], { CODEX_HOME: root ?? CODEX_DIR })
      return out === null ? null : parseCodexModelsCache(out, { ...p, source: 'codex debug models' })
    },
  },
  kimi: {
    ttl: FILE_TTL_MS,
    read: async p => {
      const text = await readText(join(KIMI_DIR, 'config.toml'))
      return text === null ? null : parseKimiModelAliases(text, { ...p, source: '~/.kimi-code/config.toml [models.*]' })
    },
  },
  antigravity: {
    cli: 'agy',
    ttl: COMMAND_TTL_MS,
    read: async p => {
      const out = await runCli(['agy', 'models'])
      return out === null ? null : parseAgyModels(out, { ...p, source: 'agy models' })
    },
  },
  opencode: {
    cli: 'opencode',
    ttl: COMMAND_TTL_MS,
    stamp: opencodeAuthStamp,
    read: async p => {
      const out = await runCli(['opencode', 'models'])
      return out === null ? null : parseOpencodeModels(out, { ...p, source: 'opencode models' })
    },
    // The user's own opencode.json: the default `model` and every custom provider's models. A custom
    // provider (`upx`) is declared ONLY here, so it is what the picker can still offer when the CLI fails.
    fallback: async p => {
      const dir = join(process.env.XDG_CONFIG_HOME || join(HOME_DIR, '.config'), 'opencode')
      for (const name of ['opencode.json', 'opencode.jsonc']) {
        const text = await readText(join(dir, name))
        const list = text === null ? null : parseOpencodeConfigModels(text, { ...p, source: `~/.config/opencode/${name}` })
        if (list) return list
      }
      return null
    },
  },
}

interface Entry extends PlanEntry { models: ModelOption[] | null; partial: ModelOption[] | null; bin: string | null; stamp: string | null }
const cache = new Map<string, Entry>()
const inflight = new Map<string, Promise<void>>()
const catalogKey = (harness: HarnessId, root?: string) => JSON.stringify([harness, root ?? null])
// The DEFAULT root, as `harness-accounts` defines it: an inherited MANAGED account dir is not it.
const effectiveRoot = (harness: HarnessId, root?: string) => root ?? (harness === 'claude'
  ? inheritedClaudeConfigDir()
  : harness === 'codex' ? process.env.CODEX_HOME : undefined)
let clock: () => number = Date.now

function tableAnswer(harness: HarnessId, partial: ModelOption[] | null = null): ModelCatalog {
  const table = modelsFor(harness)
  const extra = (partial ?? []).filter(m => !table.some(t => t.id === m.id))
  return { models: [...table, ...extra], source: 'table', freeText: true }
}

function answerFrom(harness: HarnessId, entry: Entry | undefined): ModelCatalog {
  return entry?.models ? { models: entry.models, source: 'cli', freeText: false } : tableAnswer(harness, entry?.partial ?? null)
}

/**
 * The cached entry, unless the CLI now resolves to a DIFFERENT binary than the one that produced
 * it (a second installation appeared, or `~/.local/bin` joined PATH): a list is a fact about one
 * binary, and keeping it for the TTL would answer for an installation that is no longer the one run.
 */
function currentEntry(harness: HarnessId, root?: string): Entry | undefined {
  const key = catalogKey(harness, root)
  const entry = cache.get(key)
  const cli = READERS[harness]?.cli
  const resolved = cli ? resolveCli(cli) : null
  const identity = resolved ? `${resolved}:${fileStamp(resolved)}` : null
  if (entry && cli && entry.bin !== identity) {
    cache.delete(key)
    return undefined
  }
  // The same for the account: a different set of connected providers is a different list. The
  // entry is KEPT (answered stale) when only the stamp moved — the refresh it starts replaces it —
  // but flagged due by zeroing its age, so a just-connected subscription is read at once.
  const stamp = READERS[harness]?.stamp?.() ?? null
  if (entry && stamp !== entry.stamp) {
    entry.stamp = stamp
    entry.at = Number.NEGATIVE_INFINITY
    entry.failures = 0
  }
  return entry
}

function refresh(harness: HarnessId, root?: string): Promise<void> {
  const reader = READERS[harness]
  if (!reader) return Promise.resolve()
  const key = catalogKey(harness, root)
  const running = inflight.get(key)
  if (running) return running
  const p = { verifiedAt: today(), source: '' }
  const path = reader.cli ? resolveCli(reader.cli) : null
  const bin = path ? `${path}:${fileStamp(path)}` : null
  const stamp = reader.stamp?.() ?? null
  const job = reader.read(p, root)
    .catch(() => null)
    .then(async models => {
      const prev = cache.get(key)?.bin === bin ? cache.get(key) : undefined
      // The fallback is read only when the source said nothing, and never allowed to fail the refresh.
      const partial = models || !reader.fallback ? (prev?.partial ?? null) : await reader.fallback(p, root).catch(() => null)
      // A failed read keeps the last good list rather than dropping back to the table — a CLI that
      // is offline for a minute has not stopped offering its models. It is also asked again SOON
      // (`catalogStale`): a failure is a fact about the moment, never worth six hours.
      cache.set(key, {
        at: clock(),
        ok: models !== null,
        failures: models !== null ? 0 : (prev?.failures ?? 0) + 1,
        models: models ?? prev?.models ?? null,
        partial: partial ?? prev?.partial ?? null,
        bin,
        stamp,
      })
    })
    .finally(() => inflight.delete(key))
  inflight.set(key, job)
  return job
}

function stale(harness: HarnessId, entry: Entry | undefined): boolean {
  const reader = READERS[harness]
  return !!reader && catalogStale(entry, reader.ttl, clock())
}

/** The catalog NOW, never waiting. A stale or cold entry starts a background refresh. */
export function peekModelCatalog(harness: HarnessId, root?: string): ModelCatalog {
  root = effectiveRoot(harness, root)
  const entry = currentEntry(harness, root)
  if (stale(harness, entry)) void refresh(harness, root)
  return answerFrom(harness, entry)
}

/**
 * The catalog, waiting for a read that is cheap (a FILE), and at most `waitMs` for a cold source that
 * declares one. Any other command source answers with the table this once and fills in behind it.
 */
export async function modelCatalog(harness: HarnessId, root?: string): Promise<ModelCatalog> {
  root = effectiveRoot(harness, root)
  const entry = currentEntry(harness, root)
  if (stale(harness, entry)) {
    const job = refresh(harness, root)
    const { ttl, waitMs } = READERS[harness]!
    if (ttl === FILE_TTL_MS) await job
    else if (waitMs && !entry?.models) await Promise.race([job, Bun.sleep(waitMs)])
  }
  return answerFrom(harness, currentEntry(harness, root))
}

/** Warm every command-backed source once, so the first wizard open already has the CLI's list. */
export function warmModelCatalogs(): void {
  for (const h of HARNESS_ORDER) if (READERS[h] && !READERS[h]!.onDemand) void refresh(h)
}

/** Test seam: forget everything. */
export function resetModelCatalogForTests(): void {
  cache.clear()
  inflight.clear()
  clock = Date.now
  resolveCli = name => hostWhich(name, { PATH: catalogCliPath() })
  for (const [h, src] of Object.entries(ORIGINAL_READERS) as [HarnessId, Source][]) READERS[h] = src
}

const ORIGINAL_READERS: Partial<Record<HarnessId, Source>> = { ...READERS }

/** Test seam: replace one harness's source (and the clock the TTLs are measured on). */
export function setModelReaderForTests(harness: HarnessId, read: Reader, now?: () => number, fallback?: Reader): void {
  const cli = ORIGINAL_READERS[harness]?.cli
  const stamp = ORIGINAL_READERS[harness]?.stamp
  READERS[harness] = { ttl: COMMAND_TTL_MS, read, ...(cli ? { cli } : {}), ...(stamp ? { stamp } : {}), ...(fallback ? { fallback } : {}) }
  if (now) clock = now
}

/** Test seam: the clock the TTLs are measured on, keeping every real source. */
export function setCatalogClockForTests(now: () => number): void {
  clock = now
}

/** Test seam: how a CLI name resolves to a binary (the cache is keyed on the answer). */
export function setCliResolverForTests(resolve: (name: string) => string | null): void {
  resolveCli = resolve
}
