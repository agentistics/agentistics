/**
 * useOpencodeAccounts — the providers configured in OpenCode (`GET /api/opencode/auth` → `connected`:
 * ids and labels, never a key), for the new-session wizard's account field. Idle until `enabled`; a
 * read that fails leaves `[]`, and the field still lists the providers the model list carries.
 */
import { useEffect, useState } from 'react'
import type { OpencodeConnected } from '../lib/opencodeAccounts'

export function useOpencodeAccounts(enabled: boolean): OpencodeConnected[] | null {
  const [connected, setConnected] = useState<OpencodeConnected[] | null>(null)
  useEffect(() => {
    if (!enabled) return
    let live = true
    fetch('/api/opencode/auth')
      .then(r => (r.ok ? r.json() : null))
      .then((b: { connected?: { id?: unknown; label?: unknown }[] } | null) => {
        if (!live) return
        const list = Array.isArray(b?.connected) ? b!.connected : []
        setConnected(list.flatMap(c => (typeof c.id === 'string' ? [{ id: c.id, label: typeof c.label === 'string' ? c.label : c.id }] : [])))
      })
      .catch(() => { if (live) setConnected([]) })
    return () => { live = false }
  }, [enabled])
  return connected
}
