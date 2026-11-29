/**
 * useSessionPacks.ts — J.7 0.2 §B/§C: one session's Agentiskill suggestion cards and running packs
 * (`GET /api/fleet/packs`). Asked ONLY while the catalog says this is an official build with packs (a community build
 * never asks), re-asked when the conversation moves (`tick`) and otherwise every few seconds while mounted — the pill's
 * stage moves between turns. A failed read keeps the last answer.
 */
import { useEffect, useRef, useState } from 'react'
import { parseSessionPacks, type SessionPacks } from './agentiskills'

const POLL_MS = 6000
const EMPTY: SessionPacks = { suggestions: [], active: [] }

export function useSessionPacks(sessionId: string, conversationId: string | undefined, enabled: boolean, tick: number): [SessionPacks, () => void] {
  const [state, setState] = useState<SessionPacks>(EMPTY)
  const [nudge, setNudge] = useState(0)
  const key = useRef('')
  useEffect(() => {
    if (!enabled || !sessionId) { setState(EMPTY); return }
    let alive = true
    const ask = async () => {
      try {
        const q = new URLSearchParams({ id: sessionId, ...(conversationId ? { conversation: conversationId } : {}) })
        const res = await fetch(`/api/fleet/packs?${q}`)
        if (!res.ok) return
        const next = parseSessionPacks(await res.json().catch(() => null))
        const k = JSON.stringify(next)
        if (alive && k !== key.current) { key.current = k; setState(next) }
      } catch { /* keep the last answer */ }
    }
    void ask()
    const t = setInterval(() => { if (typeof document === 'undefined' || document.visibilityState !== 'hidden') void ask() }, POLL_MS)
    return () => { alive = false; clearInterval(t) }
  }, [sessionId, conversationId, enabled, tick, nudge])
  return [state, () => setNudge(n => n + 1)]
}
