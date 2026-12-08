/**
 * useOpencodeAccounts — the providers configured for OpenCode (`GET /api/opencode/auth`): its own `auth.json`
 * (`connected`) and the providers connected in agentistics and injected at spawn (`agentistics`, with the models
 * that session can run) — ids and labels, never a key. Idle until `enabled`; a read that fails leaves `[]`, and the
 * field still lists the providers the model list carries.
 */
import { useEffect, useState } from 'react'
import { unionConnected, type OpencodeConnected } from '../lib/opencodeAccounts'

type Raw = { id?: unknown; label?: unknown; models?: unknown }

function parseList(v: unknown): OpencodeConnected[] {
  if (!Array.isArray(v)) return []
  return (v as Raw[]).flatMap(c => {
    if (typeof c?.id !== 'string') return []
    const models = Array.isArray(c.models)
      ? (c.models as Raw[]).flatMap(m => (typeof m?.id === 'string' ? [{ id: m.id, label: typeof m.label === 'string' ? m.label : m.id }] : []))
      : undefined
    return [{ id: c.id, label: typeof c.label === 'string' ? c.label : c.id, ...(models ? { models } : {}) }]
  })
}

export function useOpencodeAccounts(enabled: boolean, refreshKey: unknown = 0): OpencodeConnected[] | null {
  const [connected, setConnected] = useState<OpencodeConnected[] | null>(null)
  useEffect(() => {
    if (!enabled) return
    let live = true
    fetch('/api/opencode/auth')
      .then(r => (r.ok ? r.json() : null))
      .then((b: { connected?: unknown; agentistics?: unknown } | null) => {
        if (!live) return
        setConnected(unionConnected(parseList(b?.connected), parseList(b?.agentistics)))
      })
      .catch(() => { if (live) setConnected([]) })
    return () => { live = false }
  }, [enabled, refreshKey])
  return connected
}
