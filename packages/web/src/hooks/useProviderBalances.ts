/**
 * useProviderBalances — `GET /api/opencode/balance` (amounts and codes only, never a key), refreshed
 * every minute while mounted and whenever `refreshKey` changes (the server caches for a minute too,
 * so many surfaces cost the provider one request). Idle until `enabled`.
 */
import { useEffect, useState } from 'react'
import { BALANCE_POLL_MS, balancesFrom, type ProviderBalance } from '../lib/providerBalance'

export function useProviderBalances(enabled: boolean, refreshKey: unknown = 0): ProviderBalance[] {
  const [rows, setRows] = useState<ProviderBalance[]>([])
  useEffect(() => {
    if (!enabled) return
    let live = true
    const load = () => {
      fetch('/api/opencode/balance')
        .then(r => (r.ok ? r.json() : null))
        .then(b => { if (live) setRows(balancesFrom(b)) })
        .catch(() => { /* offline: keep what was shown */ })
    }
    load()
    const t = setInterval(load, BALANCE_POLL_MS)
    return () => { live = false; clearInterval(t) }
  }, [enabled, refreshKey])
  return rows
}
