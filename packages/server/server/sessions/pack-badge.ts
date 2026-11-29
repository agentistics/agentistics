/**
 * pack-badge.ts — J.7 0.2 §C: the small Agentiskills badge on a fleet row (the sidebar and Live), so a person sees at a
 * glance which sessions run a pack. `fleetRow` is pure and synchronous; the engine's `packs.activeAll()` is too (it is
 * in-memory), so the loaded engine REGISTERS its reader here (`engine/load.ts`) and a row asks without importing the
 * engine. No engine, no reader: no badge — never a guess.
 *
 * Public fields only (id, title, done): the badge names the pack, it never carries anything of its text.
 */

export interface FleetPackBadge { packId: string; title: string; done: boolean }

type Reader = () => Record<string, unknown[]>
let reader: Reader | null = null
let cache: { at: number; all: Record<string, unknown[]> } | null = null
const TTL_MS = 2000

export function setPackActiveReader(r: Reader | null): void { reader = r; cache = null }

/** The packs a row runs (managed id first, then its conversation id), or undefined when none / no engine. */
export function packBadgeOf(id: string, conversationId?: string, now: number = Date.now()): FleetPackBadge[] | undefined {
  if (!reader) return undefined
  if (!cache || now - cache.at > TTL_MS) {
    let all: Record<string, unknown[]> = {}
    try { const v = reader(); if (v && typeof v === 'object') all = v } catch { /* a broken engine is no badge */ }
    cache = { at: now, all }
  }
  const list = cache.all[id] ?? (conversationId ? cache.all[conversationId] : undefined)
  if (!Array.isArray(list) || list.length === 0) return undefined
  const out = list.flatMap((a): FleetPackBadge[] => {
    if (!a || typeof a !== 'object') return []
    const r = a as Record<string, unknown>
    if (typeof r.packId !== 'string' || !/^[a-z0-9][a-z0-9-]{1,39}$/.test(r.packId)) return []
    return [{ packId: r.packId, title: typeof r.title === 'string' ? r.title.slice(0, 120) : r.packId, done: r.done === true }]
  })
  return out.length ? out : undefined
}
