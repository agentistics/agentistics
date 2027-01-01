import { parseISO } from 'date-fns'
import type { SessionMeta, StatsCache } from '@agentistics/core'

/**
 * fleetDates.ts — PURE. The two standing dates of the dashboard's "Stats" popover.
 *
 * `stats-cache.json` is Claude Code's own file: Claude-only, and updated when Claude Code feels like
 * it (observed months stale). Reading it alone printed "Updated Jul 19" over data from today, and a
 * "Since" later than the first session of another assistant. Both dates are therefore taken from the
 * cache AND every session on record.
 */

export interface FleetDates {
  /** The first day anything is on record. */
  since: Date | null
  /** The newest day anything happened. */
  updated: Date | null
}

type Cache = Pick<StatsCache, 'firstSessionDate' | 'lastComputedDate' | 'dailyActivity'>

/** A date-only string is a LOCAL day (`parseISO`), never UTC midnight — `new Date` would shift it. */
function parse(value: string | undefined): number | null {
  if (!value) return null
  const t = parseISO(value).getTime()
  return Number.isNaN(t) ? null : t
}

/**
 * @param cache Claude's stats cache, or `null` when the scope is an assistant other than Claude
 * @param sessions every session in the scope, unfiltered
 */
export function fleetDates(cache: Cache | null, sessions: readonly Pick<SessionMeta, 'start_time' | 'daily'>[]): FleetDates {
  let first: number | null = null
  let last: number | null = null
  const see = (t: number | null, asFirst: boolean, asLast: boolean) => {
    if (t === null) return
    if (asFirst && (first === null || t < first)) first = t
    if (asLast && (last === null || t > last)) last = t
  }

  if (cache) {
    see(parse(cache.firstSessionDate), true, false)
    see(parse(cache.lastComputedDate), false, true)
    for (const d of cache.dailyActivity ?? []) see(parse(d.date), false, true)
  }
  for (const s of sessions) {
    see(parse(s.start_time), true, true)
    for (const day in s.daily ?? {}) see(parse(day), false, true)
  }

  return {
    since: first === null ? null : new Date(first),
    updated: last === null ? null : new Date(last),
  }
}
