import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import {
  acceptsUsageEvent, addUsageEvent, addUsageHarness, readUsageDays, usagePayload,
  type FeatureName, type SessionMeta, type UsageControls, type UsageDays, type UsagePayload, type UsageSurface,
} from '@agentistics/core'
import { AGENTISTICS_DATA_DIR } from './config'
import { readPreferences } from './preferences'
import { CURRENT_VERSION } from './version'
import { failureCategory } from './telemetry-tick'

export const TELEMETRY_URL = process.env.AGENTISTICS_TELEMETRY_URL ?? 'https://telemetry.agentistics.com.br/v1/ping'
export const TELEMETRY_STATE_FILE = join(AGENTISTICS_DATA_DIR, 'telemetry.json')
export const TELEMETRY_TEXT = 'Além do sinal diário, enviaremos contagens anônimas de telas, comandos, blocos de 5 minutos de uso e assistentes. Nunca enviamos textos, prompts, arquivos, projetos ou sessões. Você pode desligar nas Preferências, ver o que será enviado e apagar seus dados.'
export interface TelemetryState { id: string; lastSentDay?: string }
export interface TelemetryPayload { id: string; version: string; os: 'linux' | 'darwin' | 'win32'; arch: string; harnesses: string[] }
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
    || input.env.NODE_ENV === 'test' || input.env.AGENTISTICS_THROWAWAY === '1') return false
  return !isUnder(input.dataDir, input.tmpDir)
}
export function makePayload(input: Omit<TelemetryPayload, 'harnesses'> & { harnesses: readonly string[] }): TelemetryPayload {
  return { id: input.id, version: input.version, os: input.os, arch: input.arch, harnesses: [...new Set(input.harnesses)].sort() }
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
async function readState(path: string): Promise<TelemetryState | null> { try { const p = JSON.parse(await readFile(path, 'utf8')) as Partial<TelemetryState>; return typeof p.id === 'string' ? { id: p.id, lastSentDay: typeof p.lastSentDay === 'string' ? p.lastSentDay : undefined } : null } catch { return null } }
/** The ONE writer of every telemetry file (identity and usage counters): temp file, 0600, rename. */
async function saveState(path: string, state: unknown): Promise<void> { await mkdir(join(path, '..'), { recursive: true }); const tmp = `${path}.tmp-${process.pid}`; await writeFile(tmp, JSON.stringify(state), { mode: 0o600 }); await rename(tmp, path) }
export async function ensureTelemetryId(path = TELEMETRY_STATE_FILE): Promise<TelemetryState> { const old = await readState(path); if (old) return old; const state = { id: crypto.randomUUID() }; await saveState(path, state); return state }
/** Called inside the shared identity lock; replace atomically so a failed write keeps the old id. */
export async function replaceTelemetryId(path = TELEMETRY_STATE_FILE): Promise<TelemetryState> { const state = { id: crypto.randomUUID() }; await saveState(path, state); return state }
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
  if (!shouldSendTelemetry({ isCompiled: options.isCompiled ?? runningCompiledBinary(), env, dataDir: options.dataDir ?? AGENTISTICS_DATA_DIR, tmpDir: options.tmpDir ?? tmpdir() })) return false
  const statePath = options.statePath ?? TELEMETRY_STATE_FILE; const now = options.now ?? new Date(); const day = utcDay(now); const state = await ensureTelemetryId(statePath); if (!shouldSendToday(state.lastSentDay, day)) return false
  const sessions = options.sessions ?? await options.loadSessions?.() ?? []
  const payload = makePayload({ id: state.id, version: CURRENT_VERSION, os: process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux', arch: process.arch, harnesses: activeHarnesses(sessions, now.getTime()) })
  const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 5000)
  try { const response = await (options.fetchFn ?? fetch)(env.AGENTISTICS_TELEMETRY_URL ?? TELEMETRY_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal: controller.signal }); if (!response.ok) return false; await saveState(statePath, { ...state, lastSentDay: day }); return true } catch { return false } finally { clearTimeout(timer) }
}

export interface UsageOptions {
  dataDir?: string; tmpDir?: string; env?: NodeJS.ProcessEnv; isCompiled?: boolean
  preferences?: () => Promise<{ telemetryEnabled?: boolean; usageNoticeSeenAt?: string }>
  now?: () => Date; fetchFn?: typeof fetch; version?: string; log?: (line: string) => void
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
  const dir = options.dataDir ?? join(TELEMETRY_STATE_FILE, '..')
  const path = join(dir, 'telemetry-usage.json')
  const statePath = join(dir, 'telemetry.json')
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
    const on = p.telemetryEnabled !== false && typeof p.usageNoticeSeenAt === 'string' && Number.isFinite(Date.parse(p.usageNoticeSeenAt)) && Date.parse(p.usageNoticeSeenAt) <= clock().getTime()
      && shouldSendTelemetry({ env, isCompiled: options.isCompiled ?? runningCompiledBinary(), dataDir: dir, tmpDir: options.tmpDir ?? tmpdir() })
    if (!on) await discard()
    return on
  }
  const payload = (day: string, days: UsageDays, id: string): UsagePayload => usagePayload(day, days[day]!, id, options.version ?? CURRENT_VERSION, process.platform)
  const usageUrl = (suffix: string) => { const url = new URL(env.AGENTISTICS_TELEMETRY_URL ?? TELEMETRY_URL); url.pathname = suffix; return url }
  // A closed day already sent can become pending again: a late harness capture drops `sent` (`addUsageHarness`), and
  // it is resent on purpose, since the receiver replaces `(day, id)` and the newer figures correct the day.
  const pendingDays =(days: UsageDays) => Object.keys(days).filter(d => d < utcDay(clock()) && !days[d]!.sent).sort()
  /** Nothing leaves on the day the notice was seen, closed or partial. */
  const mayUpload = async () => await enabled() && utcDay(new Date((await prefs()).usageNoticeSeenAt!)) < utcDay(clock())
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
        addUsageHarness(days, sessions, Date.parse((await prefs()).usageNoticeSeenAt!), clock().getTime(), s => createHash('sha256').update(s).digest('hex'))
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
