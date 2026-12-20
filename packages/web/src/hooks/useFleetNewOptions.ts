/**
 * useFleetNewOptions — the new-session wizard's own data source: what `/api/fleet/new` answers,
 * searched as the person types.
 *
 * Pulled out of `NewSessionModal` so a second dialog that only needs "which assistant, which
 * folder" (the staged-session compose panel, t-918cc82233) does not restate the fetch, the
 * debounce or the per-kind budget reading — see `formBits.tsx`'s own note on what happens when a
 * second dialog restates a piece instead of importing it.
 *
 * Harness AUTO-SELECTION is deliberately NOT done here: `NewSessionModal` wants to pre-pick a
 * preset's harness or the sole one available, while the staged-session compose panel wants neither
 * (a staged draft is allowed to sit with no harness chosen at all, asked at fire time). That
 * decision stays with each caller, over the `harnesses` this hook returns.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ProjectKind } from '@agentistics/core'
import { SEARCH_DEBOUNCE_MS } from '../lib/projectTabs'
import type { HarnessAnswer } from '../lib/wizardSteps'
import { fetchFleetNewWithRetry } from '../lib/fleetNewRetry'
import { createSharedPref, PERSONAL_PREFS } from '../lib/sharedPref'
import { projectDiskAfterResponse } from '../lib/projectDisks'

/** How often the wizard re-asks while a disk index is still running. */
const INDEX_REFRESH_MS = 3_000

const projectDiskPref = createSharedPref<string>({
  key: 'agentistics-project-disk-v1', prefKey: 'projectDisk', endpoint: PERSONAL_PREFS,
  fallback: '', adoptLocalWhenAbsent: true,
  parse: raw => typeof raw === 'string' ? raw : null,
})

export interface FleetProjectOption {
  path: string
  label: string
  repo?: string
  detail: string
  source: string
  /** True only for a LINKED worktree — never its own main checkout. See `ProjectKind`. */
  worktree?: boolean
}

export interface FleetNewOptions {
  /** `null` while the first fetch is in flight — a "checking what is installed" state, not an
   *  empty list. */
  harnesses: HarnessAnswer[] | null
  projects: FleetProjectOption[]
  /** How many places of each kind MATCHED, before the server's per-kind cap. `undefined` means this
   *  server does not say. */
  projectTotals: Record<ProjectKind, number> | undefined
  projectIndexing: boolean
  projectIndexProgress: { root: string; visited: number; queued: number; complete: boolean }[]
  projectDisks: { id: string; label: string; letter?: string; install: boolean; count: number }[]
  projectDisk: string
  /** Where "Novo projeto" creates a folder by default; `undefined` = this server does not say. */
  newProjectParent: { path: string; exists: boolean } | undefined
  setProjectDisk: (disk: string) => void
  /** The field's own value — answers instantly, one keystroke behind the actual search. */
  query: string
  setQuery: (q: string) => void
  /** A search is in flight for a query the list has not caught up with yet. */
  searching: boolean
  /** The server's sentence for why it cannot offer anything (`FleetNewOptions.unavailable`). */
  unavailable: string | undefined
  retry: () => void
  retryable: boolean
}

export function useFleetNewOptions(lang: 'pt' | 'en'): FleetNewOptions {
  const [harnesses, setHarnesses] = useState<HarnessAnswer[] | null>(null)
  const [projects, setProjects] = useState<FleetProjectOption[]>([])
  const [projectTotals, setProjectTotals] = useState<Record<ProjectKind, number> | undefined>(undefined)
  const [projectIndexing, setProjectIndexing] = useState(false)
  const [projectIndexProgress, setProjectIndexProgress] = useState<{ root: string; visited: number; queued: number; complete: boolean }[]>([])
  const projectDisk = useSyncExternalStore(projectDiskPref.subscribe, projectDiskPref.get, projectDiskPref.serverSnapshot)
  const [projectDisks, setProjectDisks] = useState<{ id: string; label: string; letter?: string; install: boolean; count: number }[]>([])
  const [newProjectParent, setNewProjectParent] = useState<{ path: string; exists: boolean } | undefined>(undefined)
  const [query, setQuery] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [unavailable, setUnavailable] = useState<string | undefined>(undefined)
  const [retryNumber, setRetryNumber] = useState(0)
  const [retryable, setRetryable] = useState(false)

  useEffect(() => {
    if (query === debouncedQuery) return
    setSearching(true)
    const t = window.setTimeout(() => setDebouncedQuery(query), SEARCH_DEBOUNCE_MS)
    return () => window.clearTimeout(t)
  }, [query, debouncedQuery])

  // While a disk is still being indexed, re-ask every few seconds so the count grows on screen
  // (QA 08/10: it froze at the first answer until the person typed). A refresh keeps what is shown.
  const [indexTick, setIndexTick] = useState(0)
  const refreshRef = useRef(false)
  useEffect(() => {
    if (!projectIndexing) return
    const t = window.setTimeout(() => { refreshRef.current = true; setIndexTick(n => n + 1) }, INDEX_REFRESH_MS)
    return () => window.clearTimeout(t)
  }, [projectIndexing, indexTick])

  useEffect(() => {
    let alive = true
    const controller = new AbortController()
    const refresh = refreshRef.current
    refreshRef.current = false
    if (!refresh) {
      setUnavailable(undefined)
      setRetryable(false)
      setHarnesses(null)
    }
    const load = async () => {
      try {
        const json = await fetchFleetNewWithRetry<{
          harnesses?: HarnessAnswer[]; projects: FleetProjectOption[]
          projectTotals?: Record<ProjectKind, number>
          projectIndexing?: boolean
          projectIndexProgress?: { root: string; visited: number; queued: number; complete: boolean }[]
          projectDisks?: { id: string; label: string; letter?: string; install: boolean; count: number }[]
          projectDisk?: string
          newProjectParent?: { path: string; exists: boolean }
          unavailable?: string
        }>(`/api/fleet/new?lang=${lang}&q=${encodeURIComponent(debouncedQuery)}${projectDisk ? `&disk=${encodeURIComponent(projectDisk)}` : ''}`, { signal: controller.signal })
        if (!alive) return
        setHarnesses(json.harnesses ?? [])
        setProjects(json.projects)
        setProjectTotals(json.projectTotals)
        setNewProjectParent(json.newProjectParent)
        setProjectIndexing(json.projectIndexing === true)
        setProjectIndexProgress(json.projectIndexProgress ?? [])
        // The first response establishes the install-disk default when no personal choice exists.
        const disks = json.projectDisks ?? []
        setProjectDisks(disks)
        if (json.projectDisk !== undefined) projectDiskPref.set(json.projectDisk)
        const next = projectDiskAfterResponse(projectDisk, disks.map(d => ({ path: d.id, isInstallDisk: d.install })))
        if (disks.length > 0 && next !== projectDisk) projectDiskPref.set(next)
        setUnavailable(json.unavailable)
      } catch {
        if (alive && !refresh) {
          setHarnesses([])
          setProjects([])
          setProjectTotals(undefined)
          setProjectIndexing(false)
          setProjectIndexProgress([])
          setProjectDisks([])
          setUnavailable(lang === 'pt'
            ? 'Não consegui ver o que está instalado.'
            : 'I could not see what is installed.')
          setRetryable(true)
        }
      } finally {
        if (alive) setSearching(false)
      }
    }
    void load()
    return () => { alive = false; controller.abort() }
  }, [lang, debouncedQuery, retryNumber, projectDisk, indexTick])

  return { harnesses, projects, projectTotals, projectIndexing, projectIndexProgress, projectDisks, projectDisk, newProjectParent,
    setProjectDisk: (disk: string) => projectDiskPref.set(disk), query, setQuery, searching, unavailable,
    retry: () => setRetryNumber(n => n + 1), retryable }
}
