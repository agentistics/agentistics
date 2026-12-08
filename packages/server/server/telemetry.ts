import { join } from 'node:path'
import { tmpdir, platform } from 'node:os'
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import {
  acceptsUsageEvent, addUsageEvent, addUsageHarness, readUsageDays, usagePayload,
  type FeatureName, type SessionMeta, type UsageControls, type UsageDays, type UsagePayload, type UsageSurface,
} from '@agentistics/core'
import { AGENTISTICS_DATA_DIR, HOME_DIR } from './config'
import { defaultDataDir } from './data-dir'
/** One reference to the data dir (the doors lint pins how many modules and sites name it); everything here reads this alias. */
const STORE_DIR = AGENTISTICS_DATA_DIR
import { readPreferences } from './preferences'
import { CURRENT_VERSION } from './version'
import { failureCategory } from './telemetry-tick'

export const TELEMETRY_URL = process.env.AGENTISTICS_TELEMETRY_URL ?? 'https://telemetry.agentistics.com.br/v1/ping'
/** The pre-2.254 home of the install id: inside the disposable data dir. Read for migration only, never written. */
export const LEGACY_TELEMETRY_STATE_FILE = join(STORE_DIR, 'telemetry.json')
/**
 * Where the install id lives: OUTSIDE the data dir, so wiping or copying the store does not mint a new id. A relocated
 * data dir (`AGENTISTICS_DIR`: tests, containers, throwaways) keeps it inside, because that setup is isolated on purpose.
 * `AGENTISTICS_ID_DIR` overrides the folder (never inherited by a throwaway run: it is not on the `isRunEnvAllowed` allowlist).
 */
export function telemetryIdPath(input: { env: NodeJS.ProcessEnv; os: string; home: string; dataDir: string; relocated: boolean }): string {
  const { env } = input
  if (env.AGENTISTICS_ID_DIR) return join(env.AGENTISTICS_ID_DIR, 'telemetry-id.json')
  if (input.relocated) return join(input.dataDir, 'telemetry.json')
  const base = input.os === 'win32' ? (env.APPDATA ?? join(input.home, 'AppData', 'Roaming'))
    : input.os === 'darwin' ? join(input.home, 'Library', 'Application Support')
    : (env.XDG_CONFIG_HOME ?? join(input.home, '.config'))
  return join(base, 'agentistics', 'telemetry-id.json')
}
export const TELEMETRY_STATE_FILE = telemetryIdPath({ env: process.env, os: platform(), home: HOME_DIR, dataDir: STORE_DIR, relocated: STORE_DIR !== defaultDataDir(HOME_DIR) })
export const TELEMETRY_TEXT = 'Além do sinal diário, enviaremos contagens anônimas de telas, comandos, blocos de 5 minutos de uso e assistentes. Nunca enviamos textos, prompts, arquivos, projetos ou sessões. Você pode desligar nas Preferências, ver o que será enviado e apagar seus dados.'
/** `previousId`: an older id of this same install, sent once with the next ping. `legacyHandled`: the legacy-file id already dealt with. */
export interface TelemetryState { id: string; lastSentDay?: string; previousId?: string; legacyHandled?: string }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
export const isInstallId = (v: unknown): v is string => typeof v === 'string' && UUID.test(v)
export interface TelemetryPayload { id: string; version: string; os: 'linux' | 'darwin' | 'win32'; arch: string; harnesses: string[]; previousId?: string }
export function utcDay(now = new Date()): string { return now.toISOString().slice(0, 10) }
export function shouldSendToday(lastSentDay: string | undefined, day: string): boolean { return lastSentDay !== day }
export interface TelemetryDecisionInput {
  isCompiled: boolean
  env: NodeJS.ProcessEnv
  dataDir: string
  tmpDir: string
}
function isUnder(dataDir: string, tmpDir: string): boolean {
  const normalise = (value: string) => value.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()
  const data = normalise(dataDir)
  const tmp = normalise(tmpDir)
  return data === tmp || data.startsWith(`${tmp}/`)
}
export function shouldSendTelemetry(input: TelemetryDecisionInput): boolean {
  if (!input.isCompiled) return false
  if (input.env.AGENTISTICS_TELEMETRY === '0' || input.env.DO_NOT_TRACK === '1' || input.env.CI !== undefined
    || input.env.NODE_ENV === 'test' || !!input.env.AGENTISTICS_THROWAWAY) return false
  return !isUnder(input.dataDir, input.tmpDir)
}
export function makePayload(input: Omit<TelemetryPayload, 'harnesses'> & { harnesses: readonly string[] }): TelemetryPayload {
  const base: TelemetryPayload = { id: input.id, version: input.version, os: input.os, arch: input.arch, harnesses: [...new Set(input.harnesses)].sort() }
  // The receiver wants a UUID v4 different from `id`; anything else is left out rather than risking a 400.
  const previous = input.previousId?.toLowerCase()
  return isInstallId(previous) && previous !== input.id.toLowerCase() ? { ...base, previousId: previous } : base
}
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000
function activityTimes(session: SessionMeta): number[] {
  const times = [
    ...(session.daily ? Object.keys(session.daily).map(day => Date.parse(`${day}T23:59:59.999Z`)) : []),
    ...(session.user_message_timestamps ?? []).map(timestamp => typeof timestamp === 'number' ? timestamp : Date.parse(timestamp)),
    session.end_time ? Date.parse(session.end_time) : NaN,
    session.start_time ? Date.parse(session.start_time) : NaN,
  ]
  return times.filter(Number.isFinite)
}
export function activeHarnesses(sessions: readonly SessionMeta[], now: number): string[] {
  const cutoff = now - SEVEN_DAYS_MS
  const active = new Set<string>()
  for (const session of sessions) {
    if (activityTimes(session).some(time => time >= cutoff)) active.add(session.harness ?? 'claude')
  }
  return [...active].sort()
}
async function readState(path: string): Promise<TelemetryState | null> {
  try {
    const p = JSON.parse(await readFile(path, 'utf8')) as Partial<TelemetryState>
    if (typeof p.id !== 'string') return null
    return { id: p.id, ...(typeof p.lastSentDay === 'string' ? { lastSentDay: p.lastSentDay } : {}), ...(isInstallId(p.previousId) ? { previousId: p.previousId } : {}), ...(typeof p.legacyHandled === 'string' ? { legacyHandled: p.legacyHandled } : {}) }
  } catch { return null }
}
/** The ONE writer of every telemetry file (identity and usage counters): temp file, 0600, rename. */
async function saveState(path: string, state: unknown): Promise<void> { await mkdir(join(path, '..'), { recursive: true }); const tmp = `${path}.tmp-${process.pid}`; await writeFile(tmp, JSON.stringify(state), { mode: 0o600 }); await rename(tmp, path) }
/** The legacy file is consulted only for the default identity path; an explicit path (tests, relocated store) has none. */
const legacyFor = (path: string): string | undefined => path === TELEMETRY_STATE_FILE && path !== LEGACY_TELEMETRY_STATE_FILE ? LEGACY_TELEMETRY_STATE_FILE : undefined
/**
 * Reads (or mints) the identity. Migration from the data-dir file: with no id at the new path the legacy id is ADOPTED (same
 * install, same id, no link needed). With an id at the new path and a DIFFERENT legacy id that was never handled, the legacy
 * id is an older id of this same install: it becomes `previousId`, carried by the next ping once (cleared when the receiver accepts).
 */
export async function ensureTelemetryId(path = TELEMETRY_STATE_FILE, legacyPath = legacyFor(path)): Promise<TelemetryState> {
  const legacy = legacyPath ? await readState(legacyPath) : null
  const old = await readState(path)
  if (old) {
    if (legacy && legacy.id !== old.id && legacy.id !== old.legacyHandled && isInstallId(legacy.id)) {
      const next = { ...old, previousId: legacy.id.toLowerCase(), legacyHandled: legacy.id }; await saveState(path, next); return next
    }
    return old
  }
  const state: TelemetryState = legacy && isInstallId(legacy.id)
    ? { id: legacy.id, ...(legacy.lastSentDay ? { lastSentDay: legacy.lastSentDay } : {}), legacyHandled: legacy.id }
    : { id: crypto.randomUUID() }
  await saveState(path, state); return state
}
/** Called inside the shared identity lock; replace atomically so a failed write keeps the old id. A reset is a privacy act: it never links to the id it replaces. */
export async function replaceTelemetryId(path = TELEMETRY_STATE_FILE, legacyPath = legacyFor(path)): Promise<TelemetryState> {
  const legacy = legacyPath ? await readState(legacyPath) : null
  const state: TelemetryState = { id: crypto.randomUUID(), ...(legacy ? { legacyHandled: legacy.id } : {}) }
  await saveState(path, state); return state
}
function runningCompiledBinary(): boolean {
  return /^\/\$bunfs\//.test(Bun.main) || /^B:\/~BUN\//i.test(Bun.main)
}
let identityChain: Promise<unknown> = Promise.resolve()
export function withTelemetryIdentityLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = identityChain.then(fn, fn); identityChain = next.catch(() => {}); return next
}
export type SendTelemetryOptions = { enabled?: boolean; env?: NodeJS.ProcessEnv; statePath?: string; dataDir?: string; tmpDir?: string; isCompiled?: boolean; now?: Date; sessions?: readonly SessionMeta[]; loadSessions?: () => Promise<readonly SessionMeta[]>; fetchFn?: typeof fetch }
export function sendTelemetry(options: SendTelemetryOptions = {}): Promise<boolean> { return withTelemetryIdentityLock(() => sendTelemetryLocked(options)) }
async function sendTelemetryLocked(options: SendTelemetryOptions): Promise<boolean> {
  const env = options.env ?? process.env; if (env.AGENTISTICS_TELEMETRY === '0' || options.enabled === false) return false
  if (!shouldSendTelemetry({ isCompiled: options.isCompiled ?? runningCompiledBinary(), env, dataDir: options.dataDir ?? STORE_DIR, tmpDir: options.tmpDir ?? tmpdir() })) return false
  const statePath = options.statePath ?? TELEMETRY_STATE_FILE; const now = options.now ?? new Date(); const day = utcDay(now); const state = await ensureTelemetryId(statePath); if (!shouldSendToday(state.lastSentDay, day)) return false
  const sessions = options.sessions ?? await options.loadSessions?.() ?? []
  const payload = makePayload({ id: state.id, version: CURRENT_VERSION, os: process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux', arch: process.arch, harnesses: activeHarnesses(sessions, now.getTime()), previousId: state.previousId })
  const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 5000)
  try { const response = await (options.fetchFn ?? fetch)(env.AGENTISTICS_TELEMETRY_URL ?? TELEMETRY_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal: controller.signal }); if (!response.ok) return false; const { previousId: _sent, ...kept } = state; await saveState(statePath, { ...kept, lastSentDay: day }); return true } catch { return false } finally { clearTimeout(timer) }
}

export type ByeOptions = { env?: NodeJS.ProcessEnv; statePath?: string; dataDir?: string; tmpDir?: string; isCompiled?: boolean; enabled?: boolean; fetchFn?: typeof fetch; timeoutMs?: number }
/**
 * The goodbye of an uninstall: `POST /v1/bye {id, reason:"uninstall"}`, best effort. It never mints an id (an install that never
 * pinged has nothing to say goodbye as), obeys the same switches as the ping, has a short timeout and swallows every failure:
 * an uninstall must work offline. Returns whether the receiver accepted it.
 */
export async function sendByeTelemetry(options: ByeOptions = {}): Promise<boolean> {
  try {
    const env = options.env ?? process.env
    if (options.enabled === false || !shouldSendTelemetry({ isCompiled: options.isCompiled ?? runningCompiledBinary(), env, dataDir: options.dataDir ?? STORE_DIR, tmpDir: options.tmpDir ?? tmpdir() })) return false
    const path = options.statePath ?? TELEMETRY_STATE_FILE
    const state = await readState(path) ?? (legacyFor(path) ? await readState(LEGACY_TELEMETRY_STATE_FILE) : null)
    if (!state || !isInstallId(state.id)) return false
    const url = new URL(env.AGENTISTICS_TELEMETRY_URL ?? TELEMETRY_URL); url.pathname = '/v1/bye'
    const response = await (options.fetchFn ?? fetch)(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: state.id.toLowerCase(), reason: 'uninstall' }), signal: AbortSignal.timeout(options.timeoutMs ?? 3000) })
    return response.ok
  } catch { return false }
}

export interface UsageOptions {
  dataDir?: string; tmpDir?: string; env?: NodeJS.ProcessEnv; isCompiled?: boolean
  preferences?: () => Promise<{ telemetryEnabled?: boolean; usageApprovedAt?: string }>
  now?: () => Date; fetchFn?: typeof fetch; version?: string; log?: (line: string) => void; statePath?: string
}
export interface UsageTelemetry extends UsageControls {
  path: string
  captureHarness(sessions: readonly SessionMeta[]): Promise<void>
  sendClosedDays(): Promise<number>
  /** The current UTC day as it stands: the receiver replaces it on every resend, and it is never marked sent. */
  sendToday(): Promise<boolean>
  /** Closed days still waiting to be accepted. */
  pendingClosed(): Promise<number>
  clear(): Promise<void>
}
/**
 * The anonymous usage counters. All operations, including disable/delete and network sends, share one queue and the
 * identity lock, so a slow response cannot restore data after an identity change. The pure rules live in
 * `@agentistics/core` (`telemetry/usage.ts`); "discard" overwrites the file with no days through the same writer.
 */
export function createUsageTelemetry(options: UsageOptions = {}): UsageTelemetry {
  const dir = options.dataDir ?? STORE_DIR
  const path = join(dir, 'telemetry-usage.json')
  // An explicit data dir (tests) keeps the id inside it; the default install uses the id file outside the store.
  const statePath = options.statePath ?? (options.dataDir ? join(dir, 'telemetry.json') : TELEMETRY_STATE_FILE)
  const env = options.env ?? process.env
  const clock = options.now ?? (() => new Date())
  const prefs = options.preferences ?? readPreferences
  let chain: Promise<unknown> = Promise.resolve()
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(() => withTelemetryIdentityLock(fn), () => withTelemetryIdentityLock(fn))
    chain = next.catch(() => {}); return next
  }
  const text = () => readFile(path, 'utf8').catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return null; throw e })
  const save = (days: UsageDays) => saveState(path, { v: 1, days })
  /** Drops every pending count. Never creates a file that was not there. */
  const discard = async () => {
    const current = await text()
    if (current !== null && current !== JSON.stringify({ v: 1, days: {} })) await save({})
  }
  const load = async (): Promise<UsageDays> => {
    try { return readUsageDays(JSON.parse(await readFile(path, 'utf8')), clock().getTime()) } catch { return {} }
  }
  async function enabled() {
    const p = await prefs()
    // OFF until the person said yes in the consent modal: a notice merely painted by an older version is not an approval.
    const on = p.telemetryEnabled !== false && typeof p.usageApprovedAt === 'string' && Number.isFinite(Date.parse(p.usageApprovedAt)) && Date.parse(p.usageApprovedAt) <= clock().getTime()
      && shouldSendTelemetry({ env, isCompiled: options.isCompiled ?? runningCompiledBinary(), dataDir: dir, tmpDir: options.tmpDir ?? tmpdir() })
    if (!on) await discard()
    return on
  }
  const payload = (day: string, days: UsageDays, id: string): UsagePayload => usagePayload(day, days[day]!, id, options.version ?? CURRENT_VERSION, process.platform)
  const usageUrl = (suffix: string) => { const url = new URL(env.AGENTISTICS_TELEMETRY_URL ?? TELEMETRY_URL); url.pathname = suffix; return url }
  // A closed day already sent can become pending again: a late harness capture drops `sent` (`addUsageHarness`), and
  // it is resent on purpose, since the receiver replaces `(day, id)` and the newer figures correct the day.
  const pendingDays =(days: UsageDays) => Object.keys(days).filter(d => d < utcDay(clock()) && !days[d]!.sent).sort()
  /** Nothing leaves on the day of the approval, closed or partial. */
  const mayUpload = async () => await enabled() && utcDay(new Date((await prefs()).usageApprovedAt!)) < utcDay(clock())
  /** `null` when the receiver accepted it, else a fixed category: never the body, the id, a URL or the error's own words. */
  const post = async (body: UsagePayload): Promise<string | null> => {
    try {
      const response = await (options.fetchFn ?? fetch)(usageUrl('/v1/usage'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) })
      return response.ok ? null : failureCategory({ status: response.status })
      // Only `fetch` can throw here, so anything that is not a timeout is the network.
    } catch (err) { return failureCategory(err) === 'timeout' ? 'timeout' : 'network' }
  }
  return {
    path,
    captureHarness(sessions) {
      return serial(async () => {
        if (!await enabled()) return
        const days = await load()
        addUsageHarness(days, sessions, Date.parse((await prefs()).usageApprovedAt!), clock().getTime(), s => createHash('sha256').update(s).digest('hex'))
        if (Object.keys(days).length) await save(days)
      })
    },
    track(name: FeatureName, surface: UsageSurface, count = 1, activeOnly = false) {
      return serial(async () => {
        if (!acceptsUsageEvent(name, surface, count) || !await enabled()) return false
        const days = await load()
        addUsageEvent(days, name, surface, count, activeOnly, clock().getTime())
        await save(days); return true
      })
    },
    preview() {
      return serial(async () => {
        if (!await enabled()) return []
        const days = await load(), state = await ensureTelemetryId(statePath), today = utcDay(clock())
        return [...pendingDays(days), ...(days[today] ? [today] : [])].map(d => payload(d, days, state.id))
      })
    },
    pendingClosed() {
      return serial(async () => await enabled() ? pendingDays(await load()).length : 0)
    },
    sendToday() {
      return serial(async () => {
        if (!await mayUpload()) return false
        const days = await load(), today = utcDay(clock())
        if (!days[today]) return false
        const failure = await post(payload(today, days, (await ensureTelemetryId(statePath)).id))
        if (failure) (options.log ?? console.warn)(`[telemetry] usage partial send failed: ${failure}`)
        return !failure
      })
    },
    sendClosedDays() {
      return serial(async () => {
        if (!await mayUpload()) return 0
        const days = await load(), state = await ensureTelemetryId(statePath)
        let sent = 0
        // One line per run.
        let failure: string | undefined
        for (const day of pendingDays(days)) {
          if (!await enabled()) return sent
          const refused = await post(payload(day, days, state.id))
          if (refused) failure = refused
          else { days[day]!.sent = true; sent++ }
        }
        if (failure) (options.log ?? console.warn)(`[telemetry] usage send failed: ${failure}; will retry`)
        await save(days); return sent
      })
    },
    clear() { return serial(discard) },
    // Explicit privacy controls are available even when telemetry is disabled.
    rotate(erase = false) {
      return serial(async () => {
        const old = await readState(statePath)
        if (erase && old?.id) {
          const response = await (options.fetchFn ?? fetch)(usageUrl(`/v1/usage/${old.id}`), { method: 'DELETE', signal: AbortSignal.timeout(5000) })
          if (!response.ok) throw new Error('Could not erase sent data; identity retained for retry')
        }
        await discard()
        await replaceTelemetryId(statePath)
      })
    },
  }
}
export const usageTelemetry = createUsageTelemetry()
