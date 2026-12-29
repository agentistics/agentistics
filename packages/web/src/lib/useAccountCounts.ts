import { useEffect, useState } from 'react'
import { takeWarmAccounts } from './usageWarmup'

interface ApiAccount { harness: string; id?: string; retired?: boolean }

/** Pure: how many live accounts each assistant has (a retired or unidentified one is not counted). */
export function countAccounts(accounts: readonly ApiAccount[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const a of accounts) if (!a.retired && a.id !== '') out[a.harness] = (out[a.harness] ?? 0) + 1
  return out
}

/** Accounts per assistant, read from the same `/api/accounts` answer the Accounts panel uses; `undefined` until it arrives or when it fails. */
export function useAccountCounts(enabled: boolean): Record<string, number> | undefined {
  const [counts, setCounts] = useState<Record<string, number> | undefined>(undefined)
  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    ;(takeWarmAccounts() ?? fetch('/api/accounts', { signal: AbortSignal.timeout(15_000) }))
      .then(r => (r.ok ? r.json() : null))
      .then((b: { accounts?: ApiAccount[] } | null) => { if (!cancelled && b?.accounts) setCounts(countAccounts(b.accounts)) })
      .catch(() => { /* the line just leaves the count out */ })
    return () => { cancelled = true }
  }, [enabled])
  return counts
}
