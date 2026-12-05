/**
 * Pure half of the anonymous usage counters (TELEMETRIA C1): validation, folding and the payload. No file, process or
 * network access lives here; the one admitted writer (`server/server/telemetry.ts`) does the IO, so this module and the
 * HTTP routes stay outside the raw-writer capability set.
 */
import type { SessionMeta } from '../types'
import { FEATURE_BY_KEY, HARNESSES, MODELS, type FeatureName } from './catalog'

export type UsageSurface = 'web' | 'tui' | 'cli' | 'vscode' | 'agente'
export const USAGE_SURFACES: readonly UsageSurface[] = ['web', 'tui', 'cli', 'vscode', 'agente']
type Counters = Partial<Record<FeatureName, number>>
type HarnessDay = { sessions: Record<string, string>; slots: number[] }
export type UsageDayState = { slots: Record<UsageSurface, number[]>; features: Counters; featuresAgente: Counters; harness: Record<string, HarnessDay>; sent?: boolean }
export type UsageDays = Record<string, UsageDayState>
export type UsagePayload = {
  v: 1; id: string; day: string; version: string; os: string
  slots: Record<UsageSurface, number>; slotsHumanos: number
  features: Counters; featuresAgente: Counters
  harness: Record<string, { sessoes: number; janelas: number; modelos: Record<string, number> }>
}
export interface UsageControls {
  track(name: FeatureName, surface: UsageSurface, count?: number, activeOnly?: boolean): Promise<boolean>
  preview(): Promise<UsagePayload[]>
  rotate(erase?: boolean): Promise<void>
}

const DAY_MS = 86_400_000
const SLOT_MS = 300_000
const MAX_COUNT = 10_000
const MAX_PAYLOAD_BYTES = 8192
export const usageDayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10)
const slotOf = (ms: number): number => Math.floor((ms % DAY_MS) / SLOT_MS)
const cutoffDay = (now: number): string => usageDayOf(now - 7 * DAY_MS)
const validSlots = (raw: unknown): number[] => [...new Set((Array.isArray(raw) ? raw : []).filter(n => Number.isInteger(n) && n >= 0 && n < 288))]

export function blankUsageDay(): UsageDayState {
  return { slots: { web: [], tui: [], cli: [], vscode: [], agente: [] }, features: {}, featuresAgente: {}, harness: {} }
}

/** Whatever is on disk is untrusted: keep only seven closed days plus today, catalogued keys and bounded integers. */
export function readUsageDays(raw: unknown, now: number): UsageDays {
  const days: UsageDays = {}
  const stored = (raw as { days?: Record<string, UsageDayState> } | null)?.days ?? {}
  const today = usageDayOf(now), cutoff = cutoffDay(now)
  for (const [day, d] of Object.entries(stored)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < cutoff || day > today) continue
    const clean = blankUsageDay()
    if (d.sent === true) clean.sent = true
    for (const surface of USAGE_SURFACES) clean.slots[surface] = validSlots(d.slots?.[surface])
    for (const field of ['features', 'featuresAgente'] as const) {
      for (const [key, n] of Object.entries(d[field] ?? {})) {
        if (FEATURE_BY_KEY.has(key as FeatureName) && Number.isInteger(n) && n > 0 && n <= MAX_COUNT) clean[field][key as FeatureName] = n
      }
    }
    for (const [h, v] of Object.entries(d.harness ?? {})) {
      if (!HARNESSES.has(h)) continue
      clean.harness[h] = {
        sessions: Object.fromEntries(Object.entries(v.sessions ?? {}).filter(([id, model]) => /^[a-f0-9]{64}$/.test(id) && MODELS.has(model))),
        slots: validSlots(v.slots),
      }
    }
    days[day] = clean
  }
  return days
}

/** Closed catalogue, bounded count, and a surface the feature actually has. */
export function acceptsUsageEvent(name: string, surface: UsageSurface, count: number): boolean {
  const feature = FEATURE_BY_KEY.get(name as FeatureName)
  if (!feature || !USAGE_SURFACES.includes(surface) || !Number.isInteger(count) || count < 1 || count > MAX_COUNT) return false
  if (feature.agent ? surface !== 'agente' : surface === 'agente' && !name.startsWith('cli.verbo.')) return false
  return surface === 'agente' || name.startsWith(`${surface}.`)
}

export function addUsageEvent(days: UsageDays, name: FeatureName, surface: UsageSurface, count: number, activeOnly: boolean, now: number): void {
  const day = usageDayOf(now)
  const d = days[day] ?? (days[day] = blankUsageDay())
  const slot = slotOf(now)
  if (!d.slots[surface].includes(slot)) d.slots[surface].push(slot)
  if (activeOnly) return
  const field = surface === 'agente' ? 'featuresAgente' : 'features'
  d[field][name] = Math.min(MAX_COUNT, (d[field][name] ?? 0) + count)
}

/** Dedupes by a hash of day + session id; the hash and the times never leave the machine. */
export function addUsageHarness(days: UsageDays, sessions: readonly SessionMeta[], notice: number, now: number, hash: (s: string) => string): void {
  const cutoff = cutoffDay(now)
  for (const session of sessions) {
    const times = [session.start_time, session.end_time, ...(session.user_message_timestamps ?? [])]
      .map(v => typeof v === 'number' ? v : Date.parse(v ?? ''))
      .filter(t => Number.isFinite(t) && t >= notice && t <= now && usageDayOf(t) >= cutoff)
    if (!times.length) continue
    for (const day of new Set(times.map(usageDayOf))) {
      const d = days[day] ?? (days[day] = blankUsageDay())
      const rawHarness = (session.harness as string) === 'agentistics' ? 'nativo' : session.harness ?? 'claude'
      const h = HARNESSES.has(rawHarness) ? rawHarness : 'outro'
      const rawModel = String((session as unknown as { model?: string }).model ?? '')
      const model = [...MODELS].find(m => m !== 'outro' && new RegExp(`(^|[-_/])${m}([-.0-9_/]|$)`, 'i').test(rawModel)) ?? 'outro'
      const v = d.harness[h] ?? (d.harness[h] = { sessions: {}, slots: [] })
      const id = hash(day + session.session_id)
      if (v.sessions[id] !== model) { v.sessions[id] = model; delete d.sent }
      for (const t of times.filter(t => usageDayOf(t) === day)) {
        const slot = slotOf(t)
        if (!v.slots.includes(slot)) { v.slots.push(slot); delete d.sent }
      }
    }
  }
}

/** The exact body of one day (closed, or today's partial): what "see what will be sent" shows is what is sent. */
export function usagePayload(day: string, d: UsageDayState, id: string, version: string, os: string): UsagePayload {
  const result: UsagePayload = {
    v: 1, id, day, version, os: ['linux', 'darwin', 'win32'].includes(os) ? os : 'linux',
    slots: Object.fromEntries(USAGE_SURFACES.map(s => [s, d.slots[s].length])) as UsagePayload['slots'],
    slotsHumanos: new Set(USAGE_SURFACES.filter(s => s !== 'agente').flatMap(s => d.slots[s])).size,
    features: {}, featuresAgente: {}, harness: {},
  }
  for (const [h, v] of Object.entries(d.harness)) {
    const modelos: Record<string, number> = {}
    for (const model of Object.values(v.sessions)) modelos[model] = Math.min(MAX_COUNT, (modelos[model] ?? 0) + 1)
    result.harness[h] = { sessoes: Object.keys(v.sessions).length, janelas: v.slots.length, modelos }
  }
  // Worst case (every counter) exceeds 8 KiB: a deterministic bounded prefix of sorted keys.
  for (const field of ['features', 'featuresAgente'] as const) {
    for (const key of Object.keys(d[field]).sort() as FeatureName[]) {
      result[field][key] = d[field][key]
      if (new TextEncoder().encode(JSON.stringify(result)).length > MAX_PAYLOAD_BYTES) delete result[field][key]
    }
  }
  return result
}
