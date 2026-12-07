/**
 * PLAN LIMITS — the host half. Keeps the LAST record per harness account (core `planLimits.ts`
 * parses and decides everything), persists it beside the notifier's memory, raises the threshold
 * notices once per threshold per window period, and tells the browser over the existing SSE stream
 * (`event: plan-limits`, an empty refresh signal — the stream is shared, the data is a scoped GET).
 *
 * Two taps, both reading what the harness already wrote (no request that would spend quota):
 * - claude: every stdout line a STRUCTURED (web-born) session's relay delivers
 *   (`structured-durable.ts`), cheap-filtered on the literal `rate_limit_event` before parsing;
 * - claude (TUI sessions): `claude-usage.ts` polls the subscription usage endpoint Claude Code's own
 *   `/usage` reads, with the login it already keeps — the TUI writes no stream-json to tap;
 * - codex: the tail of a rollout file the session-directory watcher saw change (`sse.ts`).
 * At boot the newest few of each are read once, so a restart does not forget the last value.
 */
import { readFile, readdir, stat, writeFile, rename, mkdir } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { watch as fsWatch } from 'node:fs'
import {
  accountProfileKey, agentVisible, alternativeWithRoom, freeSlotTotals, HARNESS_LABELS, HARNESS_ORDER, meterDiscontinuity, newerLimits, parseClaudeRateLimitEvent,
  parseCodexRateLimits, planBudget, planPace, planThresholdNotices, registeredPlanLabel, resetNoticesFor, scopeForModel, scopeIds, withPlanLabel, yieldStaleRows,
  type HarnessId,
  type LivePlanSession, type PlanLimits, type PlanNoticeState, type PlanThresholdNotice, type ScopeBudget,
} from '@agentistics/core'
import { AGENTISTICS_DATA_DIR, ANTIGRAVITY_DIR, CLAUDE_DIR, CODEX_DIR, CODEX_SESSIONS_DIR, COPILOT_DIR, GEMINI_DIR, HERMES_DIR, KIMI_DIR, OPENCODE_DIR } from './config'
import {
  accountLoginState, bind, byId, canonicalAccountId, forceProbe, sameLogin, hasIdentityProbe, listHarnessAccounts, readAccounts, startSegment, type AccountsFile,
} from './harness-accounts'
import { allHistory, dropHistory, moveHistory, pointOf, recordHistory, type HistoryPoint, __resetPlanHistoryForTest } from './plan-history'
import { withFileLock } from './sessions/file-lock'
import { spawnRowsOf } from './sessions/spawn-account-io'
import { accountCredentialBroken } from './account-credentials'
import { agentUseView, type AgentUseView } from './agent-schedule-host'
import { defaultHomeAccount, resolveSessionAccount } from './sessions/session-account'
import { readTailBytes, windowLines } from './sessions/transcript-window'
import { harnessSpawnabilities, type HarnessSpawnability } from './sessions/harness-spawnable'
import { uninstalledHarnesses, unverifiedHarnesses } from './sessions/harness-available'
import { writeFileSynced, renameSynced } from './durable-file'

let filePath: string | null = null
const FILE = (): string => filePath ?? join(AGENTISTICS_DATA_DIR, 'plan-limits.json')

interface Persisted { limits: Record<string, PlanLimits>; notices: PlanNoticeState }

let state: Persisted = { limits: {}, notices: {} }
const history = new Map<string, PlanLimits[]>()
let loaded: Promise<void> | null = null

type LiveUsageSample = { tokens: number; at: number; model: string; harness: HarnessId; account?: string }
const liveUsage = new Map<string, LiveUsageSample>()
/** The account a transcript path resolved to, per session: one root scan per session, not per request.
 *  `viaDefault`: the account came from the default home's binding (a guess), not an explicit root. */
const pathAccounts = new Map<string, { harness: HarnessId; account: string; viaDefault: boolean; registered?: string }>()
const isHarnessId = (value: string): value is HarnessId => HARNESS_ORDER.some(harness => harness === value)

/** One key for both the API's measured budgets and the sampler's resolved accounts. */
export const planAccountKey = (harness: HarnessId, account = 'default'): string => `${harness}:${account}`

const sessionHomes: Record<HarnessId, string> = {
  claude: CLAUDE_DIR, codex: CODEX_DIR, gemini: GEMINI_DIR, copilot: COPILOT_DIR,
  kimi: KIMI_DIR, antigravity: ANTIGRAVITY_DIR, opencode: OPENCODE_DIR, hermes: HERMES_DIR,
}

type LiveSessionRef = { session_id: string; harness: string; native_session_id?: string; project_path?: string }
export const resolveLiveTranscriptPath = async (s: LiveSessionRef, bindings: Record<string, string>): Promise<string | null> => {
  const readers = await import('./sessions/harness-transcript')
  const ref = { conversationId: s.native_session_id ?? s.session_id, cwd: s.project_path }
  const prefix = `${s.harness}:`
  const roots = Object.keys(bindings).filter(k => k.startsWith(prefix) && k.length > prefix.length).map(k => k.slice(prefix.length))
  const found: string[] = []
  // Search registered roots as well as the harness's normal home. No conversation content is read.
  for (const root of roots) {
    let path: string | null = null
    switch (s.harness) {
      case 'claude': {
        const { resolveChatTranscriptPath } = await import('./sessions/chat-tail')
        path = await resolveChatTranscriptPath(s.project_path ?? '', ref.conversationId, join(root, 'projects'))
        break
      }
      case 'codex': path = await readers.resolveCodexTranscript(ref, join(root, 'sessions')); break
      // GEMINI_CLI_HOME is a HOME: the store is `<root>/.gemini/tmp` (`account-transcript-roots.ts`).
      case 'gemini': path = await readers.resolveGeminiTranscript(ref, join(root, '.gemini', 'tmp')); break
      case 'copilot': path = await readers.resolveCopilotTranscript(ref, join(root, 'session-state')); break
      case 'kimi': path = await readers.resolveKimiTranscript(ref, join(root, 'sessions')); break
      case 'antigravity': path = await readers.resolveAntigravityTranscript(ref, join(root, 'brain')); break
    }
    if (path) found.push(path)
  }
  const home = await readers.transcriptReaderFor(s.harness)?.resolve(ref)
  if (home) found.push(home)
  // An account switch COPIES the transcript, so the same conversation can sit under several roots:
  // the live one is the copy written to most recently, never whichever root is listed first.
  if (found.length < 2) return found[0] ?? null
  const stamped = await Promise.all([...new Set(found)].map(async p => ({ p, m: (await stat(p).catch(() => null))?.mtimeMs ?? 0 })))
  return stamped.sort((a, b) => b.m - a.m)[0]!.p
}
let liveTranscriptPath = resolveLiveTranscriptPath
/** Tests only: avoid looking for transcripts in the owner's home. */
export function __setLiveTranscriptPathForTest(f: typeof liveTranscriptPath | null): void { liveTranscriptPath = f ?? resolveLiveTranscriptPath }

export function accountAtPath(harness: HarnessId, path: string, bindings: Record<string, string>, retired: ReadonlySet<string> = new Set()): string | undefined {
  return attributeAtPath(harness, path, bindings, retired)?.account
}

function attributeAtPath(harness: HarnessId, path: string, bindings: Record<string, string>, retired: ReadonlySet<string> = new Set()): { account: string; viaDefault: boolean } | undefined {
  const prefix = `${harness}:`
  const under = (root: string) => resolve(path).startsWith(`${resolve(root)}${sep}`)
  const root = Object.keys(bindings).filter(k => k.startsWith(prefix) && k.length > prefix.length)
    .map(k => k.slice(prefix.length)).filter(under).sort((a, b) => b.length - a.length)[0]
  if (root) { const account = bindings[`${prefix}${root}`]; return account ? { account, viaDefault: false } : undefined }
  if (!under(sessionHomes[harness])) return undefined
  // The DEFAULT home's binding is a guess about whoever signed in there last: when it names an account
  // that has since signed out it says nothing about this session, unlike an explicit per-root binding.
  const dflt = bindings[prefix]
  return dflt && !retired.has(dflt) ? { account: dflt, viaDefault: true } : undefined
}

/** Turn the live fleet's rolling token deltas into percentages of each plan's measured burn. */
export async function sampleLivePlanSessions(
  sessions: readonly { session_id: string; harness: string; native_session_id?: string; project_path?: string; model?: string; input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number }[],
  liveIds: readonly string[],
  nowMs: number,
  burnByAccount: Readonly<Record<string, number>> = {},
  working?: ReadonlySet<string>,
): Promise<LivePlanSession[]> {
  const registry = await readAccounts().catch((): AccountsFile => ({ version: 2, accounts: [], bindings: {}, segments: {} }))
  const managed = await managedLookup().catch(() => [])
  // CONTA.IDENTIDADE: one conversation has a row per restart/switch; the account in force is the
  // live, newest one (`resolveSessionAccount`), never whichever row the file happens to list last.
  // A row with no account of its own falls through to the transcript-path attribution below.
  const managedAccountOfRef = (ref: string): string | undefined => {
    const own = resolveSessionAccount(managed, { id: ref, conversationId: ref })
    return own ? canonicalAccountId(registry, own) : undefined
  }
  const wanted = new Set(liveIds)
  for (const id of liveUsage.keys()) if (!wanted.has(id)) liveUsage.delete(id)
  for (const id of pathAccounts.keys()) if (!wanted.has(id)) pathAccounts.delete(id)
  const rates = new Map<string, { session: typeof sessions[number]; rate: number; harness: HarnessId; account?: string }>()
  for (const s of sessions) {
    if (!isHarnessId(s.harness)) continue
    if (!wanted.has(s.session_id)) continue
    const registered = managedAccountOfRef(s.session_id) ?? (s.native_session_id ? managedAccountOfRef(s.native_session_id) : undefined)
    let account: string | undefined
    {
      const retiredIds = new Set(registry.accounts.filter(a => a.retired).map(a => a.id))
      let known = pathAccounts.get(s.session_id)
      // A switch keeps the conversation id but changes the registered account: the cached path answer is stale.
      if (known && known.registered !== registered) { pathAccounts.delete(s.session_id); known = undefined }
      // A default-home attribution cached while the account was active is stale once it retires.
      if (known?.viaDefault && retiredIds.has(known.account)) { pathAccounts.delete(s.session_id); known = undefined }
      if (known && known.harness === s.harness) account = known.account
      else {
        const path = await liveTranscriptPath(s, registry.bindings).catch(() => null)
        const hit = path ? attributeAtPath(s.harness, path, registry.bindings, retiredIds) : undefined
        account = hit?.account
        if (hit) pathAccounts.set(s.session_id, { harness: s.harness, account: hit.account, viaDefault: hit.viaDefault, registered })
      }
      // The ROOT the session really runs under (where its transcript sits) outranks the account it was
      // REGISTERED on: usage lands on the login that is spending it, never on a label that went stale.
      if (account && registered && account !== registered && !warnedDivergence.has(s.session_id)) {
        warnedDivergence.add(s.session_id)
        console.warn(`[plan-limits] session ${s.session_id} is registered on account ${registered} but its transcript sits under ${account}; attributing usage to ${account}`)
      }
      account ??= registered
    }
    if (!account) {
      // A managed row and an explicit transcript root were exhausted above. The only remaining
      // identity this session can have is the harness's default home binding; never guess from
      // whichever visible account happens to have a meter.
      // `default` is the pre-accounts meter key, not a guess among visible accounts. Preserve it
      // only when the registry has no account identity at all; once accounts exist, rule 4 is binding-only.
      account ??= defaultHomeAccount(s.harness, registry)
      if (!account && registry.accounts.length === 0 && registry.bindings[`${s.harness}:`] === undefined
        && burnByAccount[planAccountKey(s.harness, 'default')] !== undefined) account = 'default'
    }
    const tokens = (s.input_tokens ?? 0) + (s.output_tokens ?? 0) + (s.cache_read_input_tokens ?? 0) + (s.cache_creation_input_tokens ?? 0)
    const previous = liveUsage.get(s.session_id)
    const recent = previous && previous.harness === s.harness && (previous.account === account || previous.account === undefined) && nowMs >= previous.at && nowMs - previous.at <= 10 * 60_000
    const rate = recent ? Math.max(0, tokens - previous.tokens) : 0
    liveUsage.set(s.session_id, { tokens, at: nowMs, model: s.model ?? 'unknown', harness: s.harness, account })
    if (working?.has(s.session_id) || rate > 0) rates.set(s.session_id, { session: s, rate, harness: s.harness, account })
  }
  for (const key of new Set([...rates.values()].map(x => planAccountKey(x.harness, x.account)))) {
    const group = [...rates.entries()].filter(([, x]) => planAccountKey(x.harness, x.account) === key)
    const total = group.reduce((n, [, x]) => n + x.rate, 0)
    const burn = Math.max(0, burnByAccount[key] ?? 0)
    for (const [, x] of group) x.rate = total > 0 ? burn * x.rate / total : 0
  }
  return [...rates].map(([id, x]) => ({ id, model: x.session.model ?? 'unknown', burnPctPerHour: x.rate, harness: x.harness, ...(x.account ? { account: x.account } : {}) }))
}

const warnedDivergence = new Set<string>()
const keyOf = (l: Pick<PlanLimits, 'harness' | 'account'>): string => `${l.harness}:${l.account}`

type Sink = {
  notify: (n: PlanThresholdNotice, alt: string | null) => void
  changed: () => void
  /** Spec §5: a sharp drop the probe could not explain — this account counts from zero again. */
  segment?: (s: { harness: HarnessId; account: string; at: number }) => void
}
/**
 * Set ONLY in the server process, which makes it the OWNER: the one process that raises notices and
 * tells the browser. Other agentop processes (the watcher daemon, a CLI command, a relay host) can
 * see a record first — they store it in the shared file and nothing more, and the owner picks it up
 * from there (`syncPlanLimitsFromFile`). Holding the state only in memory was the bug: a record
 * written by another process never reached the server, so the Limits tab kept saying "not reported".
 */
let sink: Sink | null = null

/** Wired once by the server (sse.ts owns the stream and the notification path). */
export function setPlanLimitsSink(s: Sink | null): void { sink = s }

async function readFileState(): Promise<Persisted | null> {
  try {
    const raw = JSON.parse(await readFile(FILE(), 'utf8')) as Partial<Persisted>
    return {
      limits: raw.limits && typeof raw.limits === 'object' ? raw.limits : {},
      notices: raw.notices && typeof raw.notices === 'object' ? raw.notices : {},
    }
  } catch { return null }
}

function load(): Promise<void> {
  loaded ??= (async () => {
    const f = await readFileState()
    if (f) state = f
    try { fileMtime = (await stat(FILE())).mtimeMs } catch { /* absent */ }
    if (f && await migrateDefaultRecords()) persistSoon()
  })()
  return loaded
}

/**
 * Keys re-keyed to another account (legacy `<harness>:default`, or an id the registry merged away):
 * old key -> survivor account id. The persist folds whatever the FILE still holds under an old key
 * into its survivor, newest reading winning — another process may have published a newer reading
 * under the old key after this one moved its own, and deleting it unread would lose that reading.
 */
const migratedAway = new Map<string, string>()

/**
 * Step 4 of C1: a meter recorded before accounts existed (`account: 'default'`) belongs to the
 * account the DEFAULT root is bound to — a binding exists only after a CONFIRMED probe, so nothing
 * is re-keyed on a guess. With no binding the record stays where it is. Notice state moves with it.
 */
async function migrateDefaultRecords(registry?: AccountsFile): Promise<boolean> {
  let file = registry
  if (!file) try { file = await readAccounts() } catch { return false }
  const { bindings } = file
  // Also a meter under an id the registry MERGED into another (one login stored twice): it belongs
  // to the survivor, where the newer of the two readings wins — never a second row for one plan.
  const legacy = Object.entries(state.limits).filter(([, l]) => l.account === 'default' || canonicalAccountId(file, l.account) !== l.account)
  if (!legacy.length) return false
  let moved = false
  for (const [oldKey, l] of legacy) {
    const id = l.account === 'default' ? bindings[`${l.harness}:`] : canonicalAccountId(file, l.account)
    if (!id) continue
    const next = { ...l, account: id }
    const newKey = keyOf(next)
    state.limits[newKey] = state.limits[newKey] ? newerLimits(state.limits[newKey], next) : next
    delete state.limits[oldKey]
    migratedAway.set(oldKey, id)
    for (const [k, v] of Object.entries(state.notices)) {
      if (!k.startsWith(`${oldKey}:`)) continue
      const nk = `${newKey}:${k.slice(oldKey.length + 1)}`
      if (!state.notices[nk]) state.notices[nk] = v
      delete state.notices[k]
    }
    const h = history.get(oldKey)
    if (h) { history.set(newKey, [...(history.get(newKey) ?? []), ...h.map(x => ({ ...x, account: id }))]); history.delete(oldKey) }
    void moveHistory(oldKey, newKey).catch(() => {})
    moved = true
  }
  return moved
}

/**
 * Every record under a key that no longer names its account is folded into its FINAL survivor's
 * key: `moved` (this process's own migrations) and the registry's current aliases are followed
 * together until they settle, because a destination this process cached may itself have been folded
 * since (X→A cached, A→B now). Every record is then reduced into its final key from the ORIGINAL
 * snapshot, newest `updatedAt` winning — an intermediate key is never read back after it was written
 * to, so a stale snapshot of it can neither replace a newer reading nor be left behind.
 */
export function foldAliasedLimits(
  limits: Record<string, PlanLimits>,
  moved: ReadonlyMap<string, string>,
  registry: Pick<AccountsFile, 'aliases'> | null,
): void {
  const finalAccount = (l: PlanLimits): string => {
    let at = l.account
    const seen = new Set<string>()
    for (let i = 0; i < 16; i++) {
      const k = keyOf({ harness: l.harness, account: at })
      if (seen.has(k)) break
      seen.add(k)
      const next = moved.get(k) ?? (registry && at !== 'default' ? canonicalAccountId(registry, at) : at)
      if (next === at) break
      at = next
    }
    return at
  }
  const out: Record<string, PlanLimits> = {}
  for (const l of Object.values(limits)) {
    const to = finalAccount(l)
    const next = to === l.account ? l : { ...l, account: to }
    const nk = keyOf(next)
    out[nk] = newerLimits(out[nk], next)
  }
  for (const k of Object.keys(limits)) delete limits[k]
  Object.assign(limits, out)
}

let fileMtime = 0
let persistTimer: ReturnType<typeof setTimeout> | null = null
let persistOff = false
/** State not yet covered by a successful write: set on every change, cleared only by a write that covers it. */
let persistDirty = false
let persistFailures = 0
/** The write running right now (from snapshot to rename), so a test can wait for it instead of sleeping. */
let persistInFlight: Promise<void> | null = null
const PERSIST_BASE_MS = 500
const PERSIST_MAX_MS = 30_000
/** Test seams: the lock, the file operations and the base delay (production uses the real ones). */
const persistHooks = { lock: withFileLock, write: writeFileSynced, rename: renameSynced, baseMs: PERSIST_BASE_MS }
export function __setPersistHooksForTest(h: Partial<typeof persistHooks> | null): void {
  Object.assign(persistHooks, { lock: withFileLock, write: writeFileSynced, rename: renameSynced, baseMs: PERSIST_BASE_MS }, h ?? {})
}
function persistSoon(): void {
  persistDirty = true
  if (persistTimer || persistOff) return
  // Bounded exponential backoff after a failed attempt (error or contended lock).
  const delay = Math.min(persistHooks.baseMs * 2 ** persistFailures, Math.max(PERSIST_MAX_MS, persistHooks.baseMs))
  persistTimer = setTimeout(() => {
    persistTimer = null
    const run = (async () => {
      // Taken BEFORE the snapshot: a change arriving during the write sets it again and is retried.
      persistDirty = false
      let ok = false
      try {
        // The registry is read BEFORE the limits lock: never hold one file's lock while waiting on
        // another's. A registry a moment stale only folds less; the next persist folds the rest.
        const registry = await readAccounts().catch(() => null)
        // MERGE with what is on disk, under the lock every limits writer shares: a reading another
        // process publishes between our read and our rename would otherwise be overwritten.
        // Records: newer wins per account. Notices: only the owner's memory is authoritative.
        ok = await persistHooks.lock(FILE(), async ({ contended }) => {
          if (contended) return false
          const disk = await readFileState()
          const limits = { ...(disk?.limits ?? {}) }
          for (const [k, l] of Object.entries(state.limits)) limits[k] = newerLimits(limits[k], l)
          foldAliasedLimits(limits, migratedAway, registry)
          const out: Persisted = { limits, notices: sink ? state.notices : (disk?.notices ?? state.notices) }
          const tmp = `${FILE()}.${process.pid}.tmp`
          await mkdir(dirname(FILE()), { recursive: true })
          await persistHooks.write(tmp, JSON.stringify(out), { mode: 0o600 })
          await persistHooks.rename(tmp, FILE())
          try { fileMtime = (await stat(FILE())).mtimeMs } catch { /* raced */ }
          return true
        })
      } catch { /* a failed write is retried below, never abandoned */ }
      if (ok) { persistFailures = 0; return }
      // A contended lock never writes unlocked, and an I/O error keeps the reading pending: both retry.
      persistFailures++
      persistSoon()
    })()
    persistInFlight = run
    void run.finally(() => { if (persistInFlight === run) persistInFlight = null })
  }, delay)
  persistTimer.unref?.()
}

/** Last `maybeMigrateDefault` run: the registry file is read at most this often per process. */
let lastMigrateCheck = 0

/**
 * A `'default'` binding can be CONFIRMED after boot (the first probe that names the login), which
 * leaves the legacy record beside the account's own. Re-run the load migration then — throttled,
 * and only while a legacy record exists, so a machine with no binding never pays for it.
 */
async function maybeMigrateDefault(registry?: AccountsFile): Promise<void> {
  if (registry) { if (await migrateDefaultRecords(registry)) persistSoon(); return }
  if (!Object.values(state.limits).some(l => l.account === 'default')) return
  const t = Date.now()
  if (t - lastMigrateCheck < 5_000) return
  lastMigrateCheck = t
  if (await migrateDefaultRecords()) persistSoon()
}

/** One lane per harness:account: a reading waits for the one before it, so readings in flight at
 * once are judged in arrival order instead of in whichever order their awaits happen to finish. */
const ingestLanes = new Map<string, Promise<unknown>>()

/** Store `l` when it is newer than what is held; notices and the SSE signal follow a real change. */
export function ingestPlanLimits(reading: PlanLimits): Promise<boolean> {
  const lane = `${reading.harness}:${reading.account}`
  const run = (ingestLanes.get(lane) ?? Promise.resolve()).catch(() => {}).then(() => ingestPlanLimitsNow(reading))
  ingestLanes.set(lane, run)
  void run.finally(() => { if (ingestLanes.get(lane) === run) ingestLanes.delete(lane) }).catch(() => {})
  return run
}

async function ingestPlanLimitsNow(reading: PlanLimits): Promise<boolean> {
  await load()
  let l = reading
  if (l.account !== 'default') {
    // A tap may still name an id the registry merged away (a managed session started before): the
    // reading is the survivor's.
    try { const at = canonicalAccountId(await readAccounts(), l.account); if (at !== l.account) l = { ...l, account: at } } catch { /* as named */ }
  }
  const key = keyOf(l)
  if (migratedAway.has(key)) {
    // The migration moved this key's record to the default root's account. Once that binding is
    // gone (the root was removed) the legacy reading has nowhere else to live: take it back.
    let bound = true
    try { bound = Boolean((await readAccounts()).bindings[`${l.harness}:`]) } catch { /* keep dropping */ }
    if (bound) return false
    migratedAway.delete(key)
  }
  if (l.account !== 'default') await maybeMigrateDefault()
  const held = state.limits[key]
  if (held && newerLimits(held, l) === held) {
    // An identical repeat of a reading that has not reached disk yet must not lose its persist.
    if (persistDirty) persistSoon()
    return false
  }
  let newSegment = false
  if (held && l.account !== 'default' && meterDiscontinuity(held, l)) {
    const switched = await accountSwitch(l)
    // Signal 1: the root now holds ANOTHER login — the reading is that account's; the held one
    // (and its hold) is left exactly as it was.
    // Called directly: waiting on a lane from inside one could wait on itself.
    if (switched) return ingestPlanLimitsNow({ ...l, account: switched })
    // The awaits above let another reading land: judge against what is held NOW, so an older
    // reading never overwrites a newer one and one discontinuity opens one segment.
    const fresh = state.limits[key]
    if (fresh && newerLimits(fresh, l) === fresh) return false
    // Same login, or a harness that cannot say: a new segment for this account (spec §5).
    if (fresh && meterDiscontinuity(fresh, l)) {
      await startSegment(l.account, l.updatedAt).catch(() => {})
      const again = state.limits[key]
      if (again && newerLimits(again, l) === again) return false
      newSegment = true
      segmentStarts.set(l.account, l.updatedAt)
      history.delete(key)
      await dropHistory(key).catch(() => {})
      state.notices = resetNoticesFor(state.notices, l.harness, l.account)
    }
  }
  state.limits[key] = l
  const readings = history.get(key) ?? []
  readings.push(l)
  const cutoff = l.updatedAt - 7 * 24 * 3_600_000
  history.set(key, readings.filter(x => x.updatedAt >= cutoff).slice(-32))
  await recordHistory(key, l).catch(() => {})
  // Only the owner judges thresholds: a notice decided by a process that cannot raise it would be
  // recorded as told and never reach anyone.
  const notices: PlanThresholdNotice[] = []
  if (sink) {
    const r = planThresholdNotices(state.notices, l)
    state.notices = r.state
    notices.push(...r.notices)
  }
  persistSoon()
  const all = Object.values(state.limits)
  if (newSegment) sink?.segment?.({ harness: l.harness, account: l.account, at: l.updatedAt })
  for (const n of notices) sink?.notify(n, n.threshold >= 100 ? alternativeWithRoom(all, n.harness, Date.now()) : null)
  sink?.changed()
  return true
}

/** Segment starts this process knows of (the registry's `segments` is the durable copy). */
const segmentStarts = new Map<string, number>()

/**
 * A discontinuous reading: re-probe the account's root, bypassing the 60 s cache. A confirmed
 * DIFFERENT key re-binds the root and answers the account the reading belongs to; anything else
 * (same key, no probe for this harness, a probe that could not tell) answers null.
 */
async function accountSwitch(l: PlanLimits): Promise<string | null> {
  if (!hasIdentityProbe(l.harness)) return null
  try {
    const account = await byId(l.account)
    if (!account) return null
    const identity = await forceProbe(l.harness, account.root)
    if (identity.key === 'default' || identity.key === account.key) return null
    const bound = await bind(account.root, { ...identity, harness: l.harness })
    return bound.account.id === l.account ? null : bound.account.id
  } catch { return null }
}

/**
 * Take in what ANOTHER process wrote to the shared file: every record newer than the one held goes
 * through `ingestPlanLimits`, so the owner raises its notices and tells the browser. Cheap when
 * nothing changed (one `stat`). Returns how many records were new.
 */
export async function syncPlanLimitsFromFile(): Promise<number> {
  await load()
  let m = 0
  try { m = (await stat(FILE())).mtimeMs } catch { return 0 }
  if (m === fileMtime) return 0
  fileMtime = m
  const disk = await readFileState()
  if (!disk) return 0
  let n = 0
  for (const l of Object.values(disk.limits)) if (await ingestPlanLimits(l)) n++
  return n
}

/** Every record held, after taking in what another process wrote (the agent-schedule evaluator reads the weekly window). */
export async function storedPlanLimits(): Promise<PlanLimits[]> {
  await syncPlanLimitsFromFile()
  return Object.values(state.limits)
}

const fileWatchers = new Set<ReturnType<typeof fsWatch>>()

/** The server watches the shared file so a record another process wrote reaches the browser at once. */
export function watchPlanLimitsFile(): () => void {
  let t: ReturnType<typeof setTimeout> | null = null
  const kick = () => {
    if (t) return
    t = setTimeout(() => { t = null; void syncPlanLimitsFromFile().catch(() => {}) }, 200)
    t.unref?.()
  }
  let w: ReturnType<typeof fsWatch> | null = null
  try {
    w = fsWatch(dirname(FILE()), { persistent: false }, (_e, name) => {
      // PREFIX, not the exact name: every writer replaces the file by an atomic rename of
      // `plan-limits.json.<pid>.tmp`, and Bun reports that rename under the SOURCE name only.
      if (String(name).startsWith(basename(FILE()))) kick()
    })
    // Held at module level: a watcher nothing references can be collected, and then it stops firing.
    fileWatchers.add(w)
  } catch { /* no watch: the GET still syncs on read */ }
  return () => { if (w) { w.close(); fileWatchers.delete(w) } if (t) clearTimeout(t) }
}

/**
 * WHOSE meter a reading is (spec §5 "Attribution"). Parsers emit `'default'`; a tap rewrites it
 * before ingest. A reading from the DEFAULT root takes that root's binding and, with none yet,
 * stays `'default'` (exactly the pre-accounts behaviour; the load migration re-keys it once a
 * probe confirms the login). A reading from any other root takes that root's binding or is
 * DROPPED (null): a meter under the wrong account is worse than none — it lifts a hold.
 */
export async function attributeReading(harness: HarnessId, root: string | null): Promise<string | null> {
  let bindings: Record<string, string> = {}
  let retired = new Set<string>()
  try { const r = await readAccounts(); bindings = r.bindings; retired = new Set(r.accounts.filter(a => a.retired).map(a => a.id)) } catch { /* unreadable registry: as if empty */ }
  const bound = bindings[`${harness}:${root ?? ''}`]
  // The default home's binding is a guess about whoever signed in last: a retired account says nothing
  // (the sampler's `attributeAtPath` applies the same rule). An explicit root's binding always stands.
  if (bound && !(root === null && retired.has(bound))) return bound
  return root === null ? 'default' : null
}

/** Ingest a reading from `root` once attributed; dropped when the account cannot be determined. */
export async function ingestFromRoot(l: PlanLimits, root: string | null, accountId?: string): Promise<boolean> {
  const account = accountId || await attributeReading(l.harness, root)
  if (!account) return false
  return ingestPlanLimits({ ...l, account })
}

/**
 * Where each harness keeps its rollouts, per config root: a reading is attributed by the root its
 * file sits under. Only harnesses whose meter is a FILE are here; the rest have no path tap.
 */
const ROLLOUT_HOME: Record<HarnessId, { home: () => string; sub: string } | null> = {
  claude: null, codex: { home: () => CODEX_DIR, sub: 'sessions' },
  gemini: null, copilot: null, antigravity: null, kimi: null, opencode: null, hermes: null,
}

/**
 * The root a rollout path belongs to: the default home (null) or an account root the registry
 * binds. `undefined` when it sits under none of them — such a reading is dropped.
 */
export async function rolloutRoot(harness: HarnessId, path: string): Promise<string | null | undefined> {
  const spec = ROLLOUT_HOME[harness]
  if (!spec) return undefined
  const under = (dir: string) => resolve(path).startsWith(`${resolve(dir, spec.sub)}${sep}`)
  let roots: string[] = []
  try {
    const prefix = `${harness}:`
    roots = Object.keys((await readAccounts()).bindings).filter(k => k.startsWith(prefix) && k.length > prefix.length)
      .map(k => k.slice(prefix.length))
  } catch { /* unreadable registry: only the default home is known */ }
  // The longest match wins, so an account root nested under the default home is not mistaken for it.
  const hit = roots.filter(under).sort((a, b) => b.length - a.length)[0]
  if (hit) return hit
  return under(spec.home()) ? null : undefined
}

type ManagedLookup = () => Promise<readonly { id: string; harness?: string; conversationId?: string; accountId?: string; endedAt?: string; createdAt?: string }[]>
let managedLookup: ManagedLookup = async () => (await import('./sessions/registry')).readRegistry()

/**
 * The account a managed session runs on (`ManagedSession.accountId`), when it carries one — the
 * shared resolver's rules 1-3 (`session-account.ts`), deliberately WITHOUT the registry. Every caller
 * hands the answer to `ingestFromRoot` / `ingestPlanLimits`, which already do the other two steps at
 * the place the reading lands: an absent account is attributed by the ROOT the reading came from
 * (`attributeReading` — for the default home that is the default binding, rule 4; for a codex rollout
 * the root its file sits under, which is more exact than rule 4), and `ingestPlanLimits` follows the
 * merge aliases before storing. Resolving here too would answer "default binding" for a rollout that
 * provably sits under another root.
 */
export async function managedAccountOf(by: { id?: string; conversationId?: string }): Promise<string | undefined> {
  try {
    // CONTA.IDENTIDADE: the row of the process running now — not the first (oldest, ended) row
    // that happens to share the conversation id.
    return resolveSessionAccount(await managedLookup(), by) || undefined
  } catch { return undefined }
}

/**
 * The account of one managed session, looked up lazily and remembered ONLY once it is known: an
 * `undefined` (registry unreadable, row not written yet) is retried on the next line instead of
 * pinning the session to the default root for its whole life.
 */
export function sessionAccountOf(id: string): () => Promise<string | undefined> {
  let known: string | undefined
  return async () => (known ??= await managedAccountOf({ id, conversationId: id }))
}

/** Tests only: the managed-session rows attribution reads. */
export function __setManagedLookupForTest(f: ManagedLookup | null): void {
  managedLookup = f ?? (async () => (await import('./sessions/registry')).readRegistry())
}

/**
 * The config root a child launched with `spec` really runs under: `null` is the harness's default
 * home, a path is an explicit root. `env` is the launching process's environment — the child inherits
 * it, `spec.env` overrides and `spec.unsetEnv` removes (`account-switch`'s move to the default root).
 */
export function launchConfigRoot(spec: { env?: Readonly<Record<string, string>>; unsetEnv?: readonly string[] }, env: NodeJS.ProcessEnv = process.env): string | null {
  const v = spec.unsetEnv?.includes('CLAUDE_CONFIG_DIR') ? undefined : (spec.env?.CLAUDE_CONFIG_DIR ?? env.CLAUDE_CONFIG_DIR)
  return v ? v : null
}

/**
 * The account a reading belongs to when the session's REGISTERED account (`ManagedSession.accountId`)
 * and the root it really runs under may disagree. The root wins: usage lands on the login that is
 * actually spending it. A root no binding names says nothing, so the registered account stands.
 */
export async function reconcileAccount(harness: HarnessId, registered: string | undefined, root: string | null | undefined, session?: string): Promise<string | undefined> {
  if (root === undefined) return registered
  let real: string | null = null
  try { real = await attributeReading(harness, root) } catch { /* unreadable registry: keep the registered account */ }
  if (!real || real === 'default') return registered ?? (real ?? undefined)
  const warnKey = `${session ?? ''}|${registered}|${real}`
  if (registered && registered !== real && !warnedDivergence.has(warnKey)) {
    warnedDivergence.add(warnKey)
    console.warn(`[plan-limits] session${session ? ` ${session}` : ''} is registered on account ${registered} but runs under ${root ?? 'the default home'} (${real}); attributing the reading to ${real}`)
  }
  return real
}

/**
 * The claude tap: one raw stream-json line as the relay delivered it. `accountId` is the
 * structured session's `ManagedSession.accountId` (or a lookup, called only for a rate-limit
 * line); a session started before accounts existed carries none and is the default root's.
 * Never throws.
 */
export function noteStructuredLine(
  line: string, atMs: number,
  accountId?: string | Promise<string | undefined> | (() => Promise<string | undefined>),
  /** The root the session really runs under (`launchConfigRoot`); undefined = not known. */
  root?: string | null,
): void {
  if (!line.includes('rate_limit_event')) return
  let parsed: unknown
  try { parsed = JSON.parse(line) } catch { return }
  const l = parseClaudeRateLimitEvent(parsed, atMs)
  if (!l) return
  void Promise.resolve().then(() => typeof accountId === 'function' ? accountId() : accountId)
    .then(a => reconcileAccount('claude', a, root))
    .then(a => ingestFromRoot(l, root ?? null, a)).catch(() => {})
}

/** The newest `rate_limits` record in the last 256 KB of a codex rollout, or null. */
export async function latestCodexLimits(path: string): Promise<PlanLimits | null> {
  const tail = await readTailBytes(path, 256 * 1024)
  if (!tail) return null
  const lines = windowLines(tail)
  for (let i = lines.length - 1; i >= 0; i--) {
    const s = lines[i]!
    if (!s.includes('"rate_limits"')) continue
    try {
      const l = parseCodexRateLimits(JSON.parse(s))
      if (l) return l
    } catch { /* a partial line: keep looking */ }
  }
  return null
}

const codexPending = new Map<string, ReturnType<typeof setTimeout>>()
const codexInFlight = new Set<Promise<unknown>>()
const readRollout = (path: string): void => {
  codexPending.delete(path)
  const p = latestCodexLimits(path).then(l => { if (l) return ingestRollout(l, path) }).catch(() => {})
  codexInFlight.add(p)
  void p.finally(() => codexInFlight.delete(p))
}
/** The codex tap: a rollout the watcher saw change. Debounced per file (a turn writes many lines). */
export function noteCodexRollout(path: string): void {
  if (!/rollout-.*\.jsonl$/.test(path) || codexPending.has(path)) return
  const t = setTimeout(() => readRollout(path), 1000)
  t.unref?.()
  codexPending.set(path, t)
}

/** Tests only: run every debounced rollout read now and wait until each has been ingested. */
export async function __settleCodexRolloutsForTest(): Promise<void> {
  for (const [path, t] of [...codexPending]) { clearTimeout(t); readRollout(path) }
  while (codexInFlight.size) await Promise.all([...codexInFlight])
}

const CONVERSATION_IN_NAME = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i

/**
 * A rollout reading is the account of the managed session that links its conversation when there
 * is one, else the binding of the root the file sits under; under no known root it is dropped.
 */
export async function ingestRollout(l: PlanLimits, path: string): Promise<boolean> {
  const conversationId = CONVERSATION_IN_NAME.exec(basename(path))?.[1]
  const linked = conversationId ? await managedAccountOf({ conversationId }) : undefined
  if (linked) return ingestPlanLimits({ ...l, account: linked })
  const root = await rolloutRoot(l.harness, path)
  if (root === undefined) return false
  return ingestFromRoot(l, root)
}

async function newestFiles(dir: string, match: (name: string) => boolean, depth: number, limit: number): Promise<string[]> {
  // Date-named directories (codex `YYYY/MM/DD`) sort lexically; walk the newest few only.
  const out: { p: string; m: number }[] = []
  const walk = async (d: string, left: number): Promise<void> => {
    let names: string[]
    try { names = await readdir(d) } catch { return }
    if (left > 0) {
      for (const n of names.sort().reverse().slice(0, 2)) await walk(join(d, n), left - 1)
      return
    }
    for (const n of names) {
      if (!match(n)) continue
      try { out.push({ p: join(d, n), m: (await stat(join(d, n))).mtimeMs }) } catch { /* gone */ }
    }
  }
  await walk(dir, depth)
  return out.sort((a, b) => b.m - a.m).slice(0, limit).map(x => x.p)
}

/** Boot: read the newest structured streams and codex rollouts once. */
export async function seedPlanLimits(structuredDir: string): Promise<void> {
  await load()
  // structured/<id>/out.jsonl — newest five by mtime.
  let ids: string[] = []
  try { ids = await readdir(structuredDir) } catch { /* none yet */ }
  const outs: { p: string; m: number }[] = []
  for (const id of ids) {
    const p = join(structuredDir, id, 'out.jsonl')
    try { outs.push({ p, m: (await stat(p)).mtimeMs }) } catch { /* no stream */ }
  }
  outs.sort((a, b) => b.m - a.m)
  for (const { p } of outs.slice(0, 5)) {
    const account = managedAccountOf({ id: basename(dirname(p)) })
    const tail = await readTailBytes(p, 256 * 1024)
    if (!tail) continue
    const lines = windowLines(tail)
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i]!.includes('rate_limit_event')) continue
      try {
        const rec = JSON.parse(lines[i]!) as { t?: unknown; l?: unknown }
        if (typeof rec.l !== 'string' || typeof rec.t !== 'number') continue
        const l = parseClaudeRateLimitEvent(JSON.parse(rec.l), rec.t)
        if (l) { await ingestFromRoot(l, null, await account); break }
      } catch { /* keep looking */ }
    }
  }
  for (const p of await newestFiles(CODEX_SESSIONS_DIR, n => /^rollout-.*\.jsonl$/.test(n), 3, 3)) {
    const l = await latestCodexLimits(p)
    if (l) await ingestRollout(l, p)
  }
}

/** A running fleet session, as far as plan limits need it. */
export interface FleetLiveSession { id: string; harness: HarnessId; conversationId?: string; model?: string; account?: string }

/** The fleet rows that hold a slot: running, and not exited. Their account is the registry's answer for the row. */
export async function fleetLiveSessions(
  rows: readonly { id: string; harness?: string; conversationId?: string; status: string; activity?: string; model?: string }[],
): Promise<FleetLiveSession[]> {
  const registry = await readAccounts().catch((): AccountsFile => ({ version: 2, accounts: [], bindings: {}, segments: {} }))
  const managed = await managedLookup().catch(() => [])
  const out: FleetLiveSession[] = []
  for (const r of rows) {
    if (r.status !== 'running' || r.activity === 'exited' || !r.harness || !isHarnessId(r.harness)) continue
    const own = resolveSessionAccount(managed, { id: r.id, ...(r.conversationId ? { conversationId: r.conversationId } : {}) })
    out.push({ id: r.id, harness: r.harness, ...(r.conversationId ? { conversationId: r.conversationId } : {}), ...(r.model ? { model: r.model } : {}),
      ...(own ? { account: canonicalAccountId(registry, own) } : {}) })
  }
  return out
}

export type AccountBudgetRow = ReturnType<typeof planBudget> & ReturnType<typeof planPace> & HarnessSpawnability & { account: string; accountLabel: string; yieldsTo?: string; unassignedLive: number; agentUse?: AgentUseView; /** CONTAS.AVISO-LIDER: since when (epoch ms) the account is available for agents, while it is. */ availableSince?: number; /** The install detection could not run: visible, never routed to. */ installUnverified?: true }

export interface PlanLimitsPayload {
  /** Which harnesses can be spawned here; a harness hidden from agents is absent. */
  harnesses: Partial<Record<HarnessId, HarnessSpawnability>>
  /** Owner surfaces: every account observed, with the owner-only login `label`. */
  limits: PlanLimits[]
  /** Plans registered in Billing for an account that has reported no window yet. */
  registered: { harness: HarnessId; account: string; plan: string; accountLabel?: string; installUnverified?: true }[]
  budgets: AccountBudgetRow[]
  /** Visible plans with no provider measurement; held out of routing, never represented as 0%. */
  unmeasured?: { harness: HarnessId; account: string; status: 'hold'; reason: string }[]
  hiddenFromAgents: AccountBudgetRow[]
  /** Owner-only in-memory history, including accounts hidden from agents. Times are epoch ms. */
  readings: { account: string; harness: HarnessId; points: HistoryPoint[] }[]
  /** The sum of the MEASURED free slots; absent when nothing was measured (`freeSlotTotals`). */
  freeSlots?: number
  freeSlotsMeasured: boolean
  freeSlotsByHarness: Partial<Record<HarnessId, number>>
  freeSlotsByAccount: Record<string, number>
  /** Live sessions of a harness whose account could not be resolved; each is counted conservatively in every budget of that harness. */
  unassignedLive: Partial<Record<HarnessId, number>>
  liveSessions: Omit<LivePlanSession, 'harness' | 'account'>[]
  pauseUntil?: number
  now: number
}

/** What `GET /api/plan-limits` answers: one row per account observed, agent-visible ones in `budgets`. */
export async function planLimitsPayload(
  billingIn: Parameters<typeof withPlanLabel>[1],
  nowMs = Date.now(),
  sampledLive: readonly LivePlanSession[] = [],
  fleetLive: readonly FleetLiveSession[] = [],
): Promise<PlanLimitsPayload> {
  // PLAN-LIMITS.VIVOS: the sample above only holds sessions that WORK or burn tokens; a worker that
  // waits is alive and holds a slot. The fleet's running sessions are folded in (burn 0, so they
  // never dilute the measured average), each once whatever id the sample knew it by.
  const known = new Set(sampledLive.map(s => s.id))
  const liveSessions: readonly LivePlanSession[] = [
    ...sampledLive,
    ...fleetLive.filter(f => ![f.id, ...(f.conversationId ? [f.conversationId] : [])].some(i => known.has(i)))
      .map((f): LivePlanSession => ({ id: f.id, model: f.model ?? '', burnPctPerHour: 0, harness: f.harness, ...(f.account ? { account: f.account } : {}) })),
  ]
  await syncPlanLimitsFromFile()
  const registry = await readAccounts().catch((): AccountsFile => ({ version: 2, accounts: [], bindings: {}, segments: {} }))
  await maybeMigrateDefault(registry)
  // A plan registered under an id the registry merged away is the survivor's (unless it has its own).
  let billing = billingIn
  const aliasedProfiles = Object.entries(registry.aliases ?? {}).flatMap(([from]) => {
    const to = canonicalAccountId(registry, from), target = registry.accounts.find(x => x.id === to)
    const keys = (id: string) => [id, ...(target ? [accountProfileKey(target.harness, id)] : [])]
    const p = keys(from).map(k => billingIn?.accountProfiles?.[k]).find(Boolean)
    return p && !keys(to).some(k => billingIn?.accountProfiles?.[k]) ? [[target ? accountProfileKey(target.harness, to) : to, p] as const] : []
  })
  if (billingIn && aliasedProfiles.length) billing = { ...billingIn, accountProfiles: { ...billingIn.accountProfiles, ...Object.fromEntries(aliasedProfiles) } }
  const registrySegments = registry.segments
  const segmentOf = (account: string): number | undefined => {
    const starts = [segmentStarts.get(account), registrySegments[account]].filter((v): v is number => v !== undefined)
    return starts.length ? Math.max(...starts) : undefined
  }
  // An uninstalled assistant has no plan to show or route to. Only the ANSWER omits it: its meters,
  // history, accounts and billing periods stay stored, so a reinstall brings them back.
  const gone = new Set<HarnessId>(uninstalledHarnesses())
  const profileHarnesses = [...new Set([
    ...Object.keys(billing?.profiles ?? {}).filter(isHarnessId),
    ...Object.keys(billing?.accountProfiles ?? {}).flatMap(key => registry.accounts.filter(a => key === a.id || key === accountProfileKey(a.harness, a.id)).map(a => a.harness)),
  ])].filter(h => !gone.has(h))
  // The stored meters are read BEFORE the registry await: an answer never mixes a meter stored
  // while the accounts were being resolved with accounts resolved before it existed.
  const stored = Object.values(state.limits).filter(l => !gone.has(l.harness))
  const harnesses = [...new Set<HarnessId>([
    ...stored.map(l => l.harness),
    ...liveSessions.flatMap(s => s.harness && !gone.has(s.harness) ? [s.harness] : []),
    ...profileHarnesses,
  ])]
  const accounts = harnesses.length ? await listHarnessAccounts(harnesses) : []
  const accountId = (a: { id: string; harness: HarnessId }) => a.id || `${a.harness}:current`
  // Keyed by harness AND id: two assistants can both report the account `default`.
  const byAccount = new Map(accounts.map(a => [`${a.harness}:${accountId(a)}`, a]))
  const acct = (harness: HarnessId | undefined, id: string) =>
    harness ? byAccount.get(`${harness}:${id}`) : accounts.find(a => accountId(a) === id)
  const visibility = accounts.map(a => ({ id: accountId(a), harness: a.harness, available: a.available, ...(a.retired ? { retired: true } : {}) }))
  // "<Harness> #n" by firstSeen order within the harness; a nickname stands in unless it looks like an email.
  const labelOf = (harness: HarnessId, account: string): string => {
    const known = acct(harness, account)
    if (known?.nickname && !known.nickname.includes('@')) return known.nickname
    // The same rule Settings → Billing counts rows by (`foldUnnamed`): the registry's reserve row (no id)
    // and a `root:` fallback the harness cannot name are the same login as the one account beside them.
    const live = accounts.filter(a => a.harness === harness && a.available && !a.retired)
    const isFallback = (a: { key?: string; label?: string; nickname?: string }) =>
      (a.key ?? '').startsWith('root:') && /^(default account|conta padrão)$/i.test((a.label ?? '').trim()) && !a.nickname
    const named = live.filter(a => a.id && !isFallback(a))
    const ofHarness = (named.length === 1 ? named : named.length > 1 ? live.filter(a => a.id) : live.filter(a => a.id).slice(0, 1)).sort((x, y) => x.firstSeen - y.firstSeen)
    const n = ofHarness.findIndex(a => accountId(a) === account) + 1
    // Numbered per assistant, and only when it has several accounts.
    return n > 0 && ofHarness.length > 1 ? `${HARNESS_LABELS[harness]} #${n}` : HARNESS_LABELS[harness]
  }
  // A meter recorded as `default` (before its login was identified) is the ONE live account of the
  // harness when there is exactly one; with none or several it stays `default` — guessing among two
  // logins would show one plan's meter under the other. `meterKey` keeps the stored key for history.
  const liveOf = (h: HarnessId) => accounts.filter(a => a.id && a.harness === h && a.available && !a.retired)
  const meterKey = new Map<PlanLimits, string>()
  const resolvedStored = stored.map(l => l.source === 'opencode-cost-estimate'
    ? { ...l, windows: [], unmeasuredReason: l.unmeasuredReason ?? 'Go quota and reset unknown: local response costs do not measure provider availability.' } : l).map(l => {
    if (l.account !== 'default') return l
    const live = liveOf(l.harness)
    const only = live.length === 1 ? live[0]! : undefined
    if (!only || stored.some(o => o.harness === l.harness && o.account === only.id)) return l
    const next = { ...l, account: only.id }
    meterKey.set(next, keyOf(l))
    return next
  })
  const limits = resolvedStored
    .map(l => { const next = withPlanLabel(l, billing, nowMs); const k = meterKey.get(l); if (k) meterKey.set(next, k); return next })
    .map(l => { const label = acct(l.harness, l.account)?.label; if (!label) return l; const next = { ...l, label }; const k = meterKey.get(l); if (k) meterKey.set(next, k); return next })
    .sort((a, b) => a.harness.localeCompare(b.harness) || a.account.localeCompare(b.account))
  const spawnability = harnessSpawnabilities(nowMs)
  // Detection that could not run: rows stay visible and marked, and nothing routes to them.
  const unverified = new Set<HarnessId>(unverifiedHarnesses(nowMs))
  for (const h of unverified) spawnability[h] = { spawnable: false, unavailableReason: `could not check whether ${h} is installed on this computer` }
  const mark = (h: HarnessId) => unverified.has(h) ? { installUnverified: true as const } : {}
  const resolvedSessions = liveSessions.map(s => {
    if (s.account || !s.harness) return s
    const account = defaultHomeAccount(s.harness, registry)
      ?? (accounts.length === 0 && limits.some(l => l.harness === s.harness && l.account === 'default') ? 'default' : undefined)
    return account ? { ...s, account } : s
  })
  const sessionVisible = (s: LivePlanSession) => {
    const known = s.account ? acct(s.harness, s.account) : undefined
    return !known || (known.available && !known.retired && (!s.harness || known.harness === s.harness))
  }
  const belongsTo = (s: LivePlanSession, l: PlanLimits) =>
    (!s.harness || s.harness === l.harness) && s.account === l.account
  const allBudgets: AccountBudgetRow[] = limits.filter(l => !l.unmeasuredReason).map(l => {
    const budget = planBudget(l, nowMs)
    // Only measured sessions enter planSlots' per-session average. Working sessions with no
    // billed tokens remain in the public live summary, without diluting the measured burn.
    const attributed = resolvedSessions.filter(s => s.burnPctPerHour > 0 && belongsTo(s, l))
    // A live session with no resolvable account may be running on any account of its harness, so it
    // is charged to every one of them: it takes a slot and carries the average measured burn of the
    // harness's measured sessions here (0 when nothing is measured, which keeps the cadence fallback
    // and still subtracts the slot). An unbilled one therefore never dilutes the measured average.
    const unassigned = resolvedSessions.filter(s => !s.account && s.harness === l.harness)
    const measured = resolvedSessions.filter(s => s.harness === l.harness && s.burnPctPerHour > 0)
    const avgBurn = measured.length ? measured.reduce((n, s) => n + s.burnPctPerHour, 0) / measured.length : 0
    const planSessions = [...attributed, ...unassigned.map(s => ({ ...s, burnPctPerHour: avgBurn }))]
    const availability = spawnability[l.harness]!
    const past = history.get(meterKey.get(l) ?? keyOf(l)) ?? []
    // A record with model groups: the top-level row is the TIGHTEST group (never better than the worst),
    // and `scopes` carries each group on its own. A session enters a group's slots when its model is in
    // it; one with an unknown model counts in every group (conservative).
    const scopes = scopeIds(l).length ? scopeIds(l).map((id): ScopeBudget => {
      const scope = l.windows.find(w => w.scope?.id === id)!.scope!
      const model = scope.models[0]
      const mine = planSessions.filter(s => !s.model || !scopeForModel(l, s.model) || scope.models.some(m => m.toLowerCase() === s.model.toLowerCase()))
      const b = planBudget(l, nowMs, { model }), p = planPace(l, nowMs, past, mine, segmentOf(l.account), { model })
      return {
        scope, weekPct: b.weekPct, weekResetsAt: b.weekResetsAt, daysToWeekReset: b.daysToWeekReset,
        dailyBudgetPct: b.dailyBudgetPct, status: b.status, ...(p.paceStatus ? { paceStatus: p.paceStatus } : {}),
        ...(!availability.spawnable ? { freeSlots: 0, suggestedParallel: 0 }
          : { ...(p.freeSlots !== undefined ? { freeSlots: p.freeSlots } : {}), ...(p.suggestedParallel !== undefined ? { suggestedParallel: p.suggestedParallel } : {}) }),
      }
    }) : undefined
    // Every live session of this account (burning or not) holds a slot: the row lists them all and
    // freeSlots never exceeds what the suggested parallelism leaves after them. Deliberately
    // min(old, max(0, suggested − live)), not suggested − live: rows that are on hold or over pace
    // already report 0 free slots, and that must stay 0 whatever the live count is.
    const mineLive = [...resolvedSessions.filter(s => belongsTo(s, l)), ...unassigned].map(({ harness: _h, account: _a, ...x }) => x)
    const pace = planPace(l, nowMs, past, planSessions, segmentOf(l.account))
    const capped = { ...pace, liveSessions: mineLive as typeof pace.liveSessions,
      freeSlots: Math.min(pace.freeSlots, Math.max(0, pace.suggestedParallel - mineLive.length)) }
    return { ...budget, ...capped, ...availability, ...mark(l.harness),
      ...(!availability.spawnable ? { freeSlots: 0, suggestedParallel: 0 } : {}),
      ...(scopes ? { scopes } : {}),
      account: l.account, accountLabel: labelOf(l.harness, l.account), unassignedLive: unassigned.length,
    }
  })
  // Several rows of one harness must be told apart: the bare harness name (a meter of no known
  // account) beside "<Harness> #1" reads as the same plan twice.
  for (const h of new Set(allBudgets.map(b => b.harness))) {
    const rows = allBudgets.filter(b => b.harness === h)
    if (rows.length < 2) continue
    const used = new Set(rows.map(b => b.accountLabel))
    let n = 1
    for (const b of rows) {
      if (b.accountLabel !== HARNESS_LABELS[h]) continue
      while (used.has(`${HARNESS_LABELS[h]} #${n}`)) n++
      b.accountLabel = `${HARNESS_LABELS[h]} #${n}`
      used.add(b.accountLabel)
    }
  }
  const visibleBudgets = agentVisible(allBudgets, visibility)
  const shown = new Set(visibleBudgets)
  const hiddenFromAgents = allBudgets.filter(b => !shown.has(b))
  // CONTAS.AGENDA-AGENTICA: each row says WHY its account is on or off for agents (schedule, manual).
  {
    const stored = Object.values(state.limits), at = new Date(nowMs), spawnRows = spawnRowsOf(registry)
    for (const b of allBudgets) {
      const rec = registry.accounts.find(a => a.id === canonicalAccountId(registry, b.account))
      const view = rec ? agentUseView(rec, stored, at) : undefined
      if (view) b.agentUse = view
      // A login that is gone (signed out, expired, or a root whose credential file is missing / empty /
      // invalid) cannot take a session: the router must not recommend it, and the row says why.
      const row = rec ? spawnRows.find(r => r.id === rec.id) : undefined
      const login = rec ? accountLoginState(rec, row?.bound ?? false, row?.bound ? accountCredentialBroken(rec, row.root) : false) : undefined
      if (login === 'expired' || login === 'signed_out') {
        b.spawnable = false
        b.unavailableReason = login === 'expired'
          ? `${b.accountLabel}'s login expired: sign in again to use it`
          : `${b.accountLabel} has no login: sign in again to use it`
        b.freeSlots = 0
        b.suggestedParallel = 0
      }
      // CONTAS.AVISO-LIDER: the moment the leader notice saw it become available (a broken login is not).
      if (rec?.agentAvailability?.available && b.spawnable !== false && b.status !== 'hold') b.availableSince = rec.agentAvailability.since
    }
  }
  // Only rows agents may see compete, and only an account the registry says is the same login.
  const recordOf = (id: string) => registry.accounts.find(a => a.id === id)
  const sameAccount = (x: string, y: string) => {
    const cx = canonicalAccountId(registry, x), cy = canonicalAccountId(registry, y)
    if (cx === cy) return true
    const rx = recordOf(cx), ry = recordOf(cy)
    return !!rx && !!ry && sameLogin(rx, ry)
  }
  const budgets = yieldStaleRows(visibleBudgets, sameAccount)
  // The persisted, downsampled series; the in-memory raw readings only for a key it has not met.
  const persisted = await allHistory().catch(() => [] as Awaited<ReturnType<typeof allHistory>>)
  const readings: PlanLimitsPayload['readings'] = []
  const seen = new Set<string>()
  for (const [key, pts] of persisted) {
    const mine = history.get(key)?.at(-1) ?? state.limits[key]
    if (mine?.source === 'opencode-cost-estimate') continue
    const [harness, ...rest] = key.split(':')
    if (!pts.length || !harness || !isHarnessId(harness) || gone.has(mine?.harness ?? harness)) continue
    seen.add(key)
    readings.push({ account: mine?.account ?? rest.join(':'), harness: mine?.harness ?? harness, points: pts })
  }
  for (const [key, list] of history) {
    const last = list.at(-1)
    if (last?.source === 'opencode-cost-estimate') continue
    if (!last || seen.has(key) || gone.has(last.harness)) continue
    readings.push({
      account: last.account, harness: last.harness,
      points: [...list].sort((a, b) => a.updatedAt - b.updatedAt).map(l => ({
        at: l.updatedAt,
        weekPct: l.windows.find(w => w.kind === 'week')?.usedPct ?? null,
        fiveHourPct: l.windows.find(w => w.kind === '5h')?.usedPct ?? null,
        ...(pointOf(l).scopes ? { scopes: pointOf(l).scopes } : {}),
      })),
    })
  }
  // Plans registered in Settings → Billing whose account has reported no window yet: listed by
  // name with NO meters (nothing observed is not nothing used). Hidden accounts are absent.
  const registered: PlanLimitsPayload['registered'] = []
  for (const h of profileHarnesses) {
    const mine = accounts.filter(a => a.harness === h && !a.retired)
    const targets = mine.length ? mine : [{ id: '', harness: h, available: true } as const]
    for (const a of targets) {
      const plan = registeredPlanLabel(billing, h, nowMs, a.id || undefined)
      if (!plan) continue
      const account = a.id || 'default'
      // A login that already reports a meter (under its own id, an alias, or a same-login twin) is
      // not "waiting for a reading" — that row would be the same plan twice.
      if (!a.available || limits.some(l => l.harness === h && (l.account === account || (a.id && sameAccount(l.account, a.id)) || (!a.id && !acct(h, l.account))))) continue
      registered.push({ harness: h, account, plan, accountLabel: labelOf(h, account), ...mark(h) })
    }
  }
  const { total: freeSlots, measured: freeSlotsMeasured, byHarness: freeSlotsByHarness, byAccount: freeSlotsByAccount } = freeSlotTotals(budgets)
  // The payload's pause is the whole fleet's: one account's pause stays on its row while another can take work.
  const usable = budgets.filter(b => b.spawnable !== false && !b.yieldsTo && b.plan !== 'unregistered' && !b.stale)
  const pauses = usable.some(b => b.pauseUntil === undefined)
    ? []
    : budgets.map(b => b.pauseUntil).filter((v): v is number => v !== undefined)
  const pauseUntil = pauses.sort((a, b) => a - b)[0]
  const unassignedLive: Partial<Record<HarnessId, number>> = {}
  for (const s of resolvedSessions) if (!s.account && s.harness) unassignedLive[s.harness] = (unassignedLive[s.harness] ?? 0) + 1
  const publicLiveSessions = resolvedSessions
    .filter(sessionVisible)
    .map(({ harness: _harness, account: _account, ...s }) => s)
  // Hidden-from-agents wins over spawnability: a harness whose every account is off is not named.
  // Read from the REGISTRY as well as the observed rows: a harness with no meter, no live session and
  // no Billing profile reads no accounts above, and an all-OFF harness must still not be named.
  const hiddenOutright = (h: HarnessId) => {
    const ids = new Set(visibility.map(a => a.id))
    const live = [...visibility, ...registry.accounts.filter(a => !ids.has(a.id))]
      .filter(a => a.harness === h && !a.retired)
    return live.length > 0 && live.every(a => !a.available)
  }
  // F3: an all-OFF harness whose every account is off BY SCHEDULE is named, not spawnable, with the
  // reason — "nothing right now" is not "nothing exists". A manual OFF still hides it outright.
  const SCHEDULE_OFF: Partial<Record<string, string>> = {
    'outside-window': 'outside its scheduled hours', 'day-off': 'a day off in its schedule',
    'daily-cap': 'its daily ceiling was reached', 'weekly-cap': 'its weekly ceiling was reached',
  }
  const scheduleOffReason = (h: HarnessId): string | undefined => {
    const ids = new Set(visibility.map(a => a.id))
    const live = [...visibility, ...registry.accounts.filter(a => !ids.has(a.id))].filter(a => a.harness === h && !a.retired)
    const at = new Date(nowMs), stored = Object.values(state.limits)
    const reasons: string[] = []
    for (const a of live) {
      const rec = registry.accounts.find(r => r.id === a.id)
      const r = rec ? SCHEDULE_OFF[agentUseView(rec, stored, at)?.reason ?? ''] : undefined
      if (!r) return undefined
      if (!reasons.includes(r)) reasons.push(r)
    }
    return reasons.length ? `every ${h} account is off for agents right now: ${reasons.join('; ')}` : undefined
  }
  const publicHarnesses: Partial<Record<HarnessId, HarnessSpawnability>> = {}
  for (const [h, v] of Object.entries(spawnability) as [HarnessId, HarnessSpawnability][]) {
    if (!hiddenOutright(h)) { publicHarnesses[h] = v; continue }
    const why = scheduleOffReason(h)
    if (why) publicHarnesses[h] = { spawnable: false, unavailableReason: why }
  }
  const unmeasured = agentVisible(limits, visibility).filter(l => l.unmeasuredReason).map(l => ({ harness: l.harness, account: l.account, status: 'hold' as const, reason: l.unmeasuredReason! }))
  return { harnesses: publicHarnesses, limits, registered, budgets, unmeasured, hiddenFromAgents, readings, ...(freeSlots !== undefined ? { freeSlots } : {}), freeSlotsMeasured, freeSlotsByHarness, freeSlotsByAccount, unassignedLive, liveSessions: publicLiveSessions, ...(pauseUntil !== undefined ? { pauseUntil } : {}), now: nowMs }
}

/**
 * Tests only: resolve once every scheduled persist has reached disk — no timer pending, no write in
 * flight, nothing dirty — instead of sleeping a fixed time that a loaded machine can overrun.
 * Throws past `ms` so a write that never lands fails the test loudly rather than reading stale disk.
 */
export async function __settlePersistForTest(ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms
  for (;;) {
    if (persistInFlight) { await persistInFlight; continue }
    if (persistOff || (!persistTimer && !persistDirty)) return
    if (Date.now() > deadline) throw new Error('plan-limits persist did not settle')
    await new Promise(r => setTimeout(r, 10))
  }
}

/** Tests only. */
export function __resetPlanLimitsForTest(file: string | null = null): void {
  for (const t of codexPending.values()) clearTimeout(t)
  codexPending.clear()
  state = { limits: {}, notices: {} }
  history.clear()
  __resetPlanHistoryForTest(file === null ? join(AGENTISTICS_DATA_DIR, `.plan-history-test-none-${process.pid}`) : `${file}.history`)
  segmentStarts.clear()
  migratedAway.clear()
  lastMigrateCheck = 0
  // Without a file of its own, a test must never sync the REAL data dir's file (the hook runs with
  // the owner's HOME): a path that cannot exist keeps `syncPlanLimitsFromFile` empty.
  filePath = file ?? join(AGENTISTICS_DATA_DIR, `.plan-limits-test-none-${process.pid}`, 'plan-limits.json')
  liveUsage.clear()
  pathAccounts.clear()
  fileMtime = 0
  if (persistTimer) clearTimeout(persistTimer)
  persistTimer = null
  persistDirty = false
  persistFailures = 0
  persistInFlight = null
  __setPersistHooksForTest(null)
  loaded = file ? null : Promise.resolve()
  persistOff = file === null
}
