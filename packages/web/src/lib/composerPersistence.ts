import type { ScratchStore } from './sessionScratch'
import { randomId } from './uid'

/** Each tab keeps its own draft. A fresh browser can recover the last saved draft per conversation. */
export function persistentScratch(tab: ScratchStore | null, disk: ScratchStore | null, tabId: string, failed: () => void = () => {}): ScratchStore {
  type Snapshot = Record<string, string | null>
  const recovered = new Map<string, Snapshot>()
  function group(key: string) {
    const m = key.match(/^(agentistics:)?(draft|reply|attached|echo):(.+)$/)
    const prefix = m?.[1] ?? ''
    const name = m ? `${prefix}composer:${m[3]}` : key
    const keys = m ? ['draft', 'reply', 'attached', 'echo'].map(k => `${prefix}${k}:${m[3]}`) : [key]
    return { name, keys, kind: m?.[2], own: `${name}:tab:${tabId}`, latest: `${name}:recovery` }
  }
  function parse(raw: string | null, keys: string[]): Snapshot | null {
    if (raw === null) return null
    const envelope = JSON.parse(raw) as { v?: unknown; tab?: unknown; fields?: unknown } | null
    const value = envelope?.fields
    if (envelope?.v !== 1 || typeof envelope.tab !== 'string' || !value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid composition snapshot')
    return Object.fromEntries(keys.map(key => {
      const v = (value as Record<string, unknown>)[key]
      if (v !== undefined && v !== null && typeof v !== 'string') throw new Error('Invalid composition field')
      return [key, v ?? null] as [string, string | null]
    }))
  }
  function load(g: ReturnType<typeof group>): { snapshot: Snapshot; legacy: boolean } {
    const own = parse(disk?.getItem(g.own) ?? null, g.keys)
    if (own) return { snapshot: own, legacy: false }
    let legacy: Snapshot = {}
    try { legacy = Object.fromEntries(g.keys.map(k => [k, tab?.getItem(k) ?? null])) } catch { /* sessionStorage blocked: use disk */ }
    if (Object.values(legacy).some(v => v !== null)) return { snapshot: legacy, legacy: true }
    // Freeze ONE recovered composition while it is read. A second tab writing between readDraft
    // and readReply must not splice its quote/attachment stack into this tab's words.
    let snapshot = recovered.get(g.name)
    if (!snapshot) {
      snapshot = parse(disk?.getItem(g.latest) ?? null, g.keys) ?? Object.fromEntries(g.keys.map(k => [k, null]))
      recovered.set(g.name, snapshot)
    }
    return { snapshot, legacy: false }
  }
  function save(g: ReturnType<typeof group>, snapshot: Snapshot, background = false): void {
    if (!disk) throw new Error('Browser storage unavailable')
    const raw = JSON.stringify({ v: 1, tab: tabId, fields: snapshot })
    // Each write is a complete composition, so recovery never mixes independently saved fields.
    disk.setItem(g.own, raw)
    const latest = disk.getItem(g.latest)
    // A transcript echo retiring in an older tab must not replace another tab's newer draft.
    if (!background || latest === null || (JSON.parse(latest) as { tab?: unknown }).tab === tabId) disk.setItem(g.latest, raw)
  }
  return {
    getItem(key) {
      try {
        const g = group(key)
        const { snapshot, legacy } = load(g)
        if (legacy) {
          const content = g.keys.some(k => !/(^|:)echo:/.test(k) && snapshot[k] != null && snapshot[k] !== '' && snapshot[k] !== '[]')
          save(g, snapshot, !content)
        }
        return snapshot[key] ?? null
      } catch { failed(); try { return tab?.getItem(key) ?? null } catch { return null } }
    },
    setItem(key, value) {
      try {
        const g = group(key)
        const { snapshot } = load(g)
        save(g, { ...snapshot, [key]: value }, g.kind === 'echo')
        try { tab?.setItem(key, value) } catch { /* the durable snapshot is authoritative */ }
      } catch (error) { failed(); throw error }
    },
    removeItem(key) {
      // Tombstones prevent an older tab's draft from being resurrected after a deliberate clear.
      this.setItem(key, '')
    },
    migrateComposition(from, to) {
      try {
        const source = group(`agentistics:draft:${from}`), target = group(`agentistics:draft:${to}`)
        const snapshot = load(source).snapshot
        // A different tab's recovery draft is not this tab's target. Keep a genuine owned target,
        // while filling its empty fields from the row whose live composer is being carried.
        const own = parse(disk?.getItem(target.own) ?? null, target.keys)
        let legacy: Snapshot = {}
        try { legacy = Object.fromEntries(target.keys.map(k => [k, tab?.getItem(k) ?? null])) } catch { /* no legacy */ }
        const merged: Snapshot = { ...(own ?? legacy) }
        source.keys.forEach((key, i) => {
          const into = target.keys[i]!
          if (merged[into] == null || merged[into] === '' || merged[into] === '[]') merged[into] = snapshot[key] ?? null
        })
        const content = source.keys.some(k => !/(^|:)echo:/.test(k) && snapshot[k] != null && snapshot[k] !== '' && snapshot[k] !== '[]')
        save(target, merged, !content)
      } catch (error) { failed(); throw error }
    },
  }
}

let storageFailed = false
/** Resolve after hydration; storage can also become available after an initial browser refusal. */
export function lazyPersistentScratch(resolve: () => { tab: ScratchStore | null; disk: ScratchStore | null }): ScratchStore {
  let cached: { tab: ScratchStore | null; disk: ScratchStore | null; store: ScratchStore } | undefined
  const current = () => {
    const { tab, disk } = resolve()
    if (!cached || cached.tab !== tab || cached.disk !== disk) {
      cached = { tab, disk, store: persistentScratch(tab, disk, composerTabId(tab), noteComposerStorageFailure) }
    }
    return cached.store
  }
  return {
    getItem: key => current().getItem(key),
    setItem: (key, value) => current().setItem(key, value),
    removeItem: key => current().removeItem(key),
    migrateComposition: (from, to) => current().migrateComposition!(from, to),
  }
}
const listeners = new Set<() => void>()
export function noteComposerStorageFailure(): void {
  if (storageFailed) return
  storageFailed = true; for (const l of listeners) l()
}
export const composerStorageFailed = () => storageFailed
export function onComposerStorageFailure(l: () => void): () => void { listeners.add(l); return () => { listeners.delete(l) } }
export function browserStorage(kind: 'localStorage' | 'sessionStorage'): Storage | null {
  try { return (kind === 'localStorage' ? globalThis.localStorage : globalThis.sessionStorage) ?? null } catch { return null }
}
export function composerTabId(tab: ScratchStore | null): string {
  const key = 'agentistics:composer-tab'
  try {
    const old = tab?.getItem(key)
    if (old) return old
    const id = randomId(); tab?.setItem(key, id); return id
  } catch { return randomId() }
}
