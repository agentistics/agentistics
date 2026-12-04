/**
 * notInstalledHarnesses.ts — which assistants are NOT installed on this machine, read from the same
 * catalog the install chips use (`/api/chat-harnesses?all=1`, via `useChatHarnesses`).
 *
 * The plan-usage popup hides the accounts of an uninstalled assistant: they still exist (Usage →
 * Accounts keeps listing them) but nothing can run on them here, so a "agents do not use this
 * account" row for them is noise. Until the catalog answers the set is EMPTY — nothing is hidden on a
 * guess.
 */
import { useEffect, useState } from 'react'
import type { HarnessChatStatus } from '../hooks/useChatHarnesses'

/** PURE. The ids the catalog says are not installed. */
export function notInstalledIds(catalog: readonly Pick<HarnessChatStatus, 'id' | 'installed'>[] | null | undefined): ReadonlySet<string> {
  return new Set((catalog ?? []).filter(h => h.installed === false).map(h => h.id))
}

/** PURE. Keep the rows whose harness is not known to be missing. */
export function withoutUninstalled<T extends { harness: string }>(rows: readonly T[], missing: ReadonlySet<string>): T[] {
  return missing.size === 0 ? [...rows] : rows.filter(r => !missing.has(r.harness))
}

const NONE: ReadonlySet<string> = new Set()

/** One catalog read each time `enabled` turns on (the popup opening). A failed read hides nothing. */
export function useNotInstalledHarnesses(enabled: boolean): ReadonlySet<string> {
  const [missing, setMissing] = useState<ReadonlySet<string>>(NONE)
  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    fetch('/api/chat-harnesses?all=1')
      .then(r => r.json() as Promise<HarnessChatStatus[]>)
      .then(data => { if (!cancelled && Array.isArray(data)) setMissing(notInstalledIds(data)) })
      .catch(() => { /* hide nothing on a guess */ })
    return () => { cancelled = true }
  }, [enabled])
  return missing
}
