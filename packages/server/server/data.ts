import { createBuildTimer } from './build-timer'
import { join } from 'path'
import { readFile } from 'fs/promises'
import type { HistoricalUsage, StatsCache, SessionMeta, ProjectGitStats, HealthIssue, SurfaceHarnessId, WorkflowRun } from '@agentistics/core'
import { mergeStatsCaches, sessionDay, sanitizeStatsCache, normalizeSessionTimes, sessionTokenTotal, coerceLanguages, withoutHiddenNative } from '@agentistics/core'
import { nativeExperimentalOn } from './native-gate'
import { AGENTISTICS_DATA_DIR, PROJECTS_DIR, SESSION_META_DIR, ARCHIVE_PROJECTS_DIR, ARCHIVE_SESSION_META_DIR, STATS_CACHE_FILE, ARCHIVE_STATS_DIR, ARCHIVE_ENABLED, HOME_DIR, PARSE_CACHE_ENABLED, JOURNAL_ENABLED, harnessRoots } from './config'

import { archiveMirrorPending, markArchiveMirrorAbsorbed } from './preferences'
import { writeConsolidated, loadConsolidated } from './consolidate'
import { shadowIngest } from './journal/shadow'
import { engine, engineIntegrations, loadEngine } from './engine/load'
import { redactPackStrings, redactSessionLabels } from './pack-redact'
import { planProjectFacts, applyProjectFacts, type ResolvedFacts } from './project-facts'
import { sessionKey } from './session-merge'
import { writeWorkflowRuns, loadWorkflowRuns } from './workflow-store'
import { createLimiter, safeReadDir, safeReadJson, safeStat } from './utils'
import { withTimeout } from './with-timeout'
import { softDeadline } from './soft-deadline'
import { SNAPSHOT_FORMAT, SNAPSHOT_MIN_INTERVAL_MS, decodeSnapshot, encodeSnapshot, readSnapshotFile, snapshotPath, writeSnapshotFile } from './data-snapshot'
import { UUID_RE, decodeProjectDir, getProjectGitStats, getGitRemote, gcGitStatsCache } from './git'
// `activeMinutesFromClaudeJsonl` / `contextTokensFromClaudeJsonl` are no longer called
// here — the meta-session enrichment they served now runs inside `cachedEnrich`, which
// reads the transcript once per file VERSION instead of once per build.
import { parseSessionJsonl } from './jsonl'
import { runHealthChecks, runHealthChecksCached, analyzeToolHealthIssues, analyzeCacheStaleness } from './health'
import { openParseCache, NOOP_PARSE_CACHE, type ParseCache } from './parse-cache'
import { cachedParseSession, cachedEnrich } from './parse-cache-jsonl'

/** Extract the model ID from a JSONL file by reading only the first assistant message.
 *  Skips `<synthetic>` — Claude Code sentinel for system-generated turns, not a real model. */
async function extractModelFromJsonl(filePath: string): Promise<string | undefined> {
  try {
    const content = await readFile(filePath, 'utf-8')
    for (const raw of content.split('\n').slice(0, 200)) {
      const line = raw.trim()
      if (!line) continue
      try {
        const e = JSON.parse(line)
        const m = e.message?.model
        if (e.type === 'assistant' && typeof m === 'string' && m && m.startsWith('claude-')) {
          return m as string
        }
      } catch { /* skip */ }
    }
  } catch { /* skip */ }
  return undefined
}

/** Server-side project shape — sessions carry only the subset the API needs */
export interface ServerProject {
  path: string
  name: string
  sessions: { sessionId: string; created: string }[]
  git_stats?: ProjectGitStats
  /** Normalized git remote (`host/org/repo`, no protocol) of this project's repo, when known. */
  gitRemote?: string
}

export interface ApiResponse {
  statsCache: StatsCache
  projects: ServerProject[]
  allSessions: []
  sessions: SessionMeta[]
  healthIssues: HealthIssue[]
  homeDir: string
  harnesses: SurfaceHarnessId[]
  workflows?: WorkflowRun[]
  /** Hidden historical spend (`withoutHiddenNative`): amounts for totals, never sessions. */
  historicalUsage?: HistoricalUsage[]
  /** Set ONLY on an answer served before the first fresh build finished (`/api/data?partial=1`):
   *  `quick` is the cheap subset (stats cache + stored sessions, no project scan, no git), `snapshot`
   *  the previous run's full build read back from disk. The web app renders it and keeps asking
   *  until an answer arrives without this flag. A full build never carries it. */
  partial?: boolean
  partialReason?: 'quick' | 'snapshot' | 'slim'
  /** Project paths whose git facts did not answer within the build's soft deadline. Their walk
   *  keeps running and lands in git.ts's cache; a rebuild follows when it does. */
  deferredRepos?: string[]
}

export interface ScanResult {
  projects: ServerProject[]
  extraSessions: SessionMeta[]
  workflowRuns: WorkflowRun[]
}

export async function loadSessionMetas(roots: string[] = [SESSION_META_DIR]): Promise<Map<string, SessionMeta>> {
  const map = new Map<string, SessionMeta>()
  const limit = createLimiter(20)

  // Roots are in priority order (live first). A session already loaded from a
  // higher-priority root is never overwritten by the archive copy.
  for (const dir of roots) {
    const files = await safeReadDir(dir)
    await Promise.all(
      files
        .filter(f => f.endsWith('.json'))
        .map(f =>
          limit(async () => {
          const data = await safeReadJson<Record<string, unknown>>(join(dir, f))
          if (!data) return

          const sessionId = (data.session_id as string) ?? f.replace(/\.json$/, '')
          if (!sessionId) return
          if (map.has(sessionId)) return

          // Normalise languages: may arrive as Record<string,number> or string[]
          const languages = coerceLanguages(data.languages)

          const meta: SessionMeta = {
            session_id: sessionId,
            project_path: (data.project_path as string) ?? '',
            start_time: (data.start_time as string) ?? '',
            duration_minutes: (data.duration_minutes as number) ?? 0,
            // Present only on records written by US (the consolidate store / a team push).
            // Claude's own session-meta files have no per-turn timing — for those it stays
            // undefined here and is filled from the transcript in scanProjectDir.
            active_minutes: typeof data.active_minutes === 'number' ? data.active_minutes : undefined,
            user_message_count: (data.user_message_count as number) ?? 0,
            assistant_message_count: (data.assistant_message_count as number) ?? 0,
            tool_counts: (data.tool_counts as Record<string, number>) ?? {},
            tool_output_tokens: (data.tool_output_tokens as Record<string, number>) ?? {},
            agent_file_reads: (data.agent_file_reads as Record<string, number>) ?? {},
            languages,
            git_commits: (data.git_commits as number) ?? 0,
            git_pushes: (data.git_pushes as number) ?? 0,
            // Present only on records WE wrote (the consolidate store); Claude's own session-meta never has it.
            ...(typeof data.test_runs === 'number' ? { test_runs: data.test_runs } : {}),
            input_tokens: (data.input_tokens as number) ?? 0,
            output_tokens: (data.output_tokens as number) ?? 0,
            first_prompt: (data.first_prompt as string) ?? '',
            title: (data.title as string) ?? (data.summary as string) ?? undefined,
            user_interruptions: (data.user_interruptions as number) ?? 0,
            user_response_times: (data.user_response_times as number[]) ?? [],
            tool_errors: (data.tool_errors as number) ?? 0,
            tool_error_categories: (data.tool_error_categories as Record<string, number>) ?? {},
            uses_task_agent: (data.uses_task_agent as boolean) ?? false,
            uses_mcp: (data.uses_mcp as boolean) ?? false,
            uses_web_search: (data.uses_web_search as boolean) ?? false,
            uses_web_fetch: (data.uses_web_fetch as boolean) ?? false,
            lines_added: (data.lines_added as number) ?? 0,
            lines_removed: (data.lines_removed as number) ?? 0,
            files_modified: (data.files_modified as number) ?? 0,
            message_hours: (() => {
              const timestamps = (data.user_message_timestamps as string[]) ?? []
              if (timestamps.length > 0) {
                return timestamps.flatMap(ts => {
                  try { return [new Date(ts).getHours()] } catch { return [] }
                })
              }
              return (data.message_hours as number[]) ?? []
            })(),
            user_message_timestamps: (data.user_message_timestamps as string[]) ?? [],
            harness: 'claude',
            git_remote: (data.git_remote as string) || undefined,
            _source: 'meta',
          }

          map.set(sessionId, meta)
        })
        )
    )
  }

  return map
}

async function scanProjectDir(
  projDir: string,
  rootDirPaths: string[],
  knownIds: Set<string>,
  metaMap: Map<string, SessionMeta>,
  fileLimit: ReturnType<typeof createLimiter>,
  cache: ParseCache
): Promise<{ project: ServerProject; extraSessions: SessionMeta[]; workflowRuns: WorkflowRun[] } | null> {
  // Fallback path (ambiguous for dir names that contain dashes)
  const fallbackPath = decodeProjectDir(projDir)

  const projectSessions: { sessionId: string; created: string }[] = []
  const extraSessions: SessionMeta[] = []
  const workflowRuns: WorkflowRun[] = []
  // Count CWD occurrences to pick the canonical project path (majority wins)
  const cwdCounts: Record<string, number> = { [fallbackPath]: 0 }
  // Dedup sessions across roots — a session present in the live root is never
  // re-processed from the archive root (roots are scanned live-first).
  const seen = new Set<string>()
  // Sibling dedup for workflow discovery, which (per the NOTE below) must run
  // BEFORE `seen` is checked/set for Format B — so it needs its own guard to
  // avoid re-reading + re-extracting the same session's workflows when its
  // `<id>/subagents/workflows/` dir is mirrored across both live and archive roots.
  const seenWorkflowSessions = new Set<string>()

  // rootDirPaths is this encoded dir resolved across PROJECTS_ROOTS, live first.
  for (const projDirPath of rootDirPaths) {
    const dirStat = await safeStat(projDirPath)
    if (!dirStat?.isDirectory()) continue
    const entries = await safeReadDir(projDirPath)

    // Process all entries in this project dir in parallel (no shared limit with outer)
    await Promise.all(entries.map(async entry => {
    // ----------------------------------------------------------
    // Format A: <session-uuid>.jsonl — direct JSONL file
    // ----------------------------------------------------------
    if (entry.endsWith('.jsonl')) {
      const sessionId = entry.replace(/\.jsonl$/, '')
      if (seen.has(sessionId)) return
      seen.add(sessionId)
      const filePath = join(projDirPath, entry)

      projectSessions.push({ sessionId, created: '' })

      // If we already have this session in meta, count its project_path as a CWD vote
      const metaEntry = metaMap.get(sessionId)
      if (metaEntry?.project_path) {
        cwdCounts[metaEntry.project_path] = (cwdCounts[metaEntry.project_path] ?? 0) + 1
      }

      if (!knownIds.has(sessionId)) {
        const session = await fileLimit(() => cachedParseSession(cache, filePath, sessionId, fallbackPath, 'jsonl'))
        cwdCounts[session.project_path] = (cwdCounts[session.project_path] ?? 0) + 1
        extraSessions.push(session)
      } else if (metaEntry && (!metaEntry.model || metaEntry.active_minutes === undefined
        || metaEntry.context_tokens === undefined
        || metaEntry.compact_count === undefined
        || metaEntry.skill_uses === undefined
        || (metaEntry.uses_task_agent && !metaEntry.agentMetrics))) {
        // Meta session — model, active time, agent metrics, compaction and skill uses all come from
        // the transcript (Claude's own session-meta files carry none of them), and all five are
        // cached as one unit keyed on the file's version. Wall-clock duration is in the meta file;
        // per-turn active time only exists here, so it has to be computed or the metric is blank for
        // the path that serves MOST Claude sessions.
        await fileLimit(async () => {
          const needsModel = !metaEntry.model
          const needsAgentMetrics = metaEntry.uses_task_agent && !metaEntry.agentMetrics
          const needsActive = metaEntry.active_minutes === undefined
          // Same reason as active time, one metric later: Claude's session-meta files carry no
          // context reading, and this path serves MOST Claude sessions — a gauge computed only
          // inside `parseSessionJsonl` would be blank on nearly every row it exists for.
          const needsContext = metaEntry.context_tokens === undefined
          // `compact_count` and `skill_uses` are the same story: `parseSessionJsonl` fills them only
          // when it reads the session's OWN transcript (`source === 'jsonl'`), and a meta-backed
          // session never takes that path once it ages past Claude's cleanup window into
          // `session-meta`. Gating on `undefined` (never on `!metaEntry.compact_count`, which `0`
          // would trip) matches the field's own rule: presence IS the record of a real read, so a
          // session already carrying `compact_count: 0` must not be enriched again.
          const needsCompaction = metaEntry.compact_count === undefined
          const needsSkills = metaEntry.skill_uses === undefined
          // Same rule for the Live's test step: presence IS the record of a real read.
          const needsTestRuns = metaEntry.test_runs === undefined
          if (!needsModel && !needsAgentMetrics && !needsActive && !needsContext
            && !needsCompaction && !needsSkills && !needsTestRuns) return

          const enriched = await cachedEnrich(cache, filePath, metaEntry.model ?? '')
          if (!enriched) return

          if (needsModel && enriched.model) metaEntry.model = enriched.model
          if (needsActive) metaEntry.active_minutes = enriched.activeMinutes ?? undefined
          // `?? undefined` would be wrong here: the pre-cache code left `context_tokens`
          // ALONE when the transcript had no gauge, and writing `undefined` over an
          // existing meta value is not the same as not writing.
          if (needsContext && enriched.contextTokens !== null) metaEntry.context_tokens = enriched.contextTokens
          if (needsAgentMetrics && enriched.agentMetrics) metaEntry.agentMetrics = enriched.agentMetrics
          if (needsCompaction) {
            // `0` is written unconditionally, matching `parseSessionJsonl`'s own rule — the whole
            // point of the fix this branch exists for was that presence must mean "read", not
            // "read and found something".
            metaEntry.compact_count = enriched.compact.count
            metaEntry.compact_ms = enriched.compact.ms
            if (enriched.compact.droppedTokens !== undefined) {
              metaEntry.compact_dropped_tokens = enriched.compact.droppedTokens
            }
          }
          if (needsSkills) metaEntry.skill_uses = enriched.skillUses
          if (needsTestRuns) metaEntry.test_runs = enriched.testRuns
        })
      }
      return
    }

    // ----------------------------------------------------------
    // Format B: <uuid>/ directory with subagents/ inside
    // ----------------------------------------------------------
    if (!UUID_RE.test(entry)) return
    const entryPath = join(projDirPath, entry)
    const entryStat = await safeStat(entryPath)
    if (!entryStat?.isDirectory()) return

    const sessionId = entry
    const subagentsDir = join(entryPath, 'subagents')

    // Discover workflow runs (superpowers-style local workflows) launched from this session.
    // Requires the main session JSONL (not the subagent files) to find launch/completion events.
    // NOTE: this must run BEFORE the `seen` dedup check below — a session commonly has BOTH
    // a `<id>.jsonl` (Format A, processed earlier in this same Promise.all) AND this `<id>/`
    // directory (Format B), and Format A already marks `sessionId` as seen. If workflow
    // discovery were gated on `seen`, it would silently never run for such sessions.
    if (!seenWorkflowSessions.has(sessionId)) {
      seenWorkflowSessions.add(sessionId)
      const workflowsDir = join(subagentsDir, 'workflows')
      const wfDirs = await safeReadDir(workflowsDir)
      if (wfDirs.length > 0) {
        const mainJsonl = join(projDirPath, `${sessionId}.jsonl`)
        const mainContent = await readFile(mainJsonl, 'utf-8').catch(() => '')
        if (mainContent) {
          const { extractWorkflowRuns } = await import('./workflow-metrics')
          const runs = await extractWorkflowRuns(mainContent.split('\n'), sessionId, workflowsDir)
          workflowRuns.push(...runs)
        }
      }
    }

    if (seen.has(sessionId)) return
    seen.add(sessionId)
    let created = ''

    // If we already have this session in meta, count its project_path as a CWD vote
    const metaEntry = metaMap.get(sessionId)
    if (metaEntry?.project_path) {
      cwdCounts[metaEntry.project_path] = (cwdCounts[metaEntry.project_path] ?? 0) + 1
    }

    // Read only the FIRST agent file to get cwd/timestamp
    const agentFiles = (await safeReadDir(subagentsDir))
      .filter(f => f.endsWith('.jsonl'))
      .sort()

    if (agentFiles.length > 0) {
      const agentFilePath = join(subagentsDir, agentFiles[0]!)
      if (!knownIds.has(sessionId)) {
        const session = await fileLimit(() => cachedParseSession(cache, agentFilePath, sessionId, fallbackPath, 'subdir'))
        created = session.start_time
        cwdCounts[session.project_path] = (cwdCounts[session.project_path] ?? 0) + 1
        extraSessions.push(session)
      } else {
        // Already in meta — just grab the timestamp cheaply
        const metaCwdEntry = metaMap.get(sessionId)
        created = metaCwdEntry?.start_time ?? ''
      }
    }

    projectSessions.push({ sessionId, created })
  }))
  }

  if (projectSessions.length === 0) return null

  // Use most-common CWD as canonical project path (majority-vote resolves dash-ambiguity
  // and prevents rogue subagent CWDs from hijacking the project path)
  const projectPath = Object.entries(cwdCounts).sort((a, b) => b[1] - a[1])[0]?.[0] || fallbackPath

  // Normalize all extra sessions to the canonical project path
  for (const s of extraSessions) s.project_path = projectPath

  // Scope git stats to the period of Claude usage (earliest session date)
  const sessionDates = projectSessions
    .map(s => s.created || metaMap.get(s.sessionId)?.start_time || '')
    .filter(Boolean)
  const earliestSession = sessionDates.length > 0
    ? sessionDates.reduce((a, b) => a < b ? a : b)
    : undefined
  // Resolve the repo's origin remote once per project. This is the local-machine source of
  // the group-by-repository key; it's stamped onto every session below so it survives being
  // persisted to the consolidate store. Only the STATS walk is bounded by the build's SOFT deadline
  // (`gitBounded`): one slow repository is reported and filled in by a later build, never waited out.
  // The remote is a config read and is NOT — a session written without it would be classified as the
  // `none` bucket by a per-connection denylist naming its repository, and pushed (H1, 2.103.2 review).
  const [git_stats, gitRemote] = await Promise.all([
    gitBounded(projectPath, getProjectGitStats(projectPath, earliestSession)),
    getGitRemote(projectPath),
  ])

  // Stamp the remote onto this project's sessions so the dimension travels with each session.
  if (gitRemote) {
    for (const s of extraSessions) s.git_remote = gitRemote
    for (const ps of projectSessions) {
      const meta = metaMap.get(ps.sessionId)
      if (meta && !meta.git_remote) meta.git_remote = gitRemote
    }
  }

  return {
    project: {
      path: projectPath,
      name: projectPath.split('/').filter(Boolean).pop() ?? projDir,
      sessions: projectSessions.sort((a, b) => b.created.localeCompare(a.created)),
      git_stats,
      gitRemote,
    },
    extraSessions,
    workflowRuns,
  }
}

// ---------------------------------------------------------------------------
// Git under a SOFT deadline (fast startup).
//
// git is the slowest phase of a build on a real machine (PERF.1: 30–78 s for a first build, the
// project phase dominating), and a single huge repository could hold the whole build — and the app's
// first full payload — for as long as its walk took. Each project's git read now gets
// `GIT_SOFT_DEADLINE_MS`; past it, the build carries on without that project's git facts and lists
// the path in `deferredRepos`. The walk is NOT cancelled (soft-deadline.ts): it finishes into
// git.ts's memo and on-disk cache, and when the late ones settle a rebuild is requested, which picks
// them up from that cache in milliseconds. Nothing is lost and nothing is waited for.
// ---------------------------------------------------------------------------

const GIT_SOFT_DEADLINE_MS = Number(process.env.AGENTISTICS_GIT_SOFT_DEADLINE_MS) || 2500

/** The paths deferred by the build in flight (null between builds). */
let _deferredGit: Set<string> | null = null
let _lateGitTimer: ReturnType<typeof setTimeout> | null = null

function onLateGit(): void {
  // Coalesce: a fresh machine can defer dozens of walks, and they finish one after another.
  if (_lateGitTimer) clearTimeout(_lateGitTimer)
  _lateGitTimer = setTimeout(() => {
    _lateGitTimer = null
    import('./sse').then(m => m.triggerSseNotification()).catch(() => {})
  }, 1500)
}

async function gitBounded<T>(path: string, work: Promise<T>): Promise<T | undefined> {
  const r = await softDeadline<T | undefined>(work, GIT_SOFT_DEADLINE_MS, undefined, onLateGit)
  if (r.late) _deferredGit?.add(path)
  return r.value
}

/**
 * Read git for every project path that has not been read yet, and stamp what it finds.
 *
 * The IO half of `project-facts.ts`: the plan and the stamping are pure and tested there, this
 * only spends the processes. Reads are memoized per path by the plan itself (one entry per distinct
 * path) and bounded by a limiter — two harnesses in one directory cost one `git config`, not two.
 */
export async function resolveProjectFacts(
  sessions: SessionMeta[],
  projects: ServerProject[],
  alreadyResolved: ReadonlySet<string>,
): Promise<void> {
  const plan = planProjectFacts(sessions, projects, alreadyResolved)
  if (plan.length === 0) return

  const limit = createLimiter(8)
  const facts = new Map<string, ResolvedFacts>()
  await Promise.all(plan.map(({ path, earliest }) => limit(async () => {
    // Both are already total: a path that is gone, or is not a repo, yields '' / undefined rather
    // than throwing. Guarded anyway — one unreadable directory must not fail the whole build.
    const [remote, stats] = await Promise.all([
      gitBounded(path, getGitRemote(path)).then(r => r ?? ''),
      gitBounded(path, getProjectGitStats(path, earliest || undefined)),
    ])
    facts.set(path, { remote: remote ?? '', stats })
  })))

  applyProjectFacts(facts, sessions, projects)
}

export async function scanProjects(
  knownIds: Set<string>,
  metaMap: Map<string, SessionMeta>,
  roots: string[] = [PROJECTS_DIR],
  onProjectComplete?: (completed: number, total: number) => void,
  cache: ParseCache = NOOP_PARSE_CACHE,
): Promise<ScanResult> {
  // Separate limiter just for file reads (not project dir traversal)
  const fileLimit = createLimiter(6)

  // Union encoded project dirs across all roots (live + archive). Each maps to
  // the list of absolute paths that contain it, in root priority order (live first).
  const dirToRoots = new Map<string, string[]>()
  for (const root of roots) {
    for (const d of await safeReadDir(root)) {
      const arr = dirToRoots.get(d) ?? []
      arr.push(join(root, d))
      dirToRoots.set(d, arr)
    }
  }
  const dirEntries = [...dirToRoots.entries()]
  let completed = 0
  const total = dirEntries.length

  // Process project dirs in parallel (they mostly do readdirs + parallel file reads)
  const results = await Promise.all(
    dirEntries.map(([projDir, rootDirPaths]) =>
      scanProjectDir(projDir, rootDirPaths, knownIds, metaMap, fileLimit, cache).then(r => {
        completed++
        onProjectComplete?.(completed, total)
        return r
      })
    )
  )

  const projects: ServerProject[] = []
  const extraSessions: SessionMeta[] = []
  const workflowRuns: WorkflowRun[] = []

  for (const result of results) {
    if (!result) continue
    projects.push(result.project)
    extraSessions.push(...result.extraSessions)
    workflowRuns.push(...result.workflowRuns)
  }

  // Sort projects by session count descending
  projects.sort((a, b) => b.sessions.length - a.sessions.length)

  return { projects, extraSessions, workflowRuns }
}

export function enrichProjectSessions(projects: ServerProject[], metaMap: Map<string, SessionMeta>): void {
  for (const project of projects) {
    for (const s of project.sessions) {
      if (!s.created) {
        const meta = metaMap.get(s.sessionId)
        if (meta?.start_time) s.created = meta.start_time
      }
    }
    // Re-sort after enrichment
    project.sessions.sort((a, b) => b.created.localeCompare(a.created))
  }
}

// ---------------------------------------------------------------------------
// In-memory cache — shared Promise so concurrent requests join the same
// computation instead of spawning separate ones.
//
// State machine:
//   'idle'      → no computation, next request starts one
//   'computing' → in-flight; all requests (including invalidation) wait for it
//   'done'      → resolved; served from cache until TTL expires or invalidated
//
// invalidateCache() transitions 'done' → 'idle' so the next request recomputes.
// While 'computing', invalidations are no-ops — the current computation is used.
// ---------------------------------------------------------------------------

const CACHE_TTL_MS = 30_000
/**
 * PERF.1 step 1: in the SERVER the file watcher already rebuilds on every change
 * (`rebuild-scheduler.ts`), so the 30 s refresh-on-read was a full build every 30 s for as long as a
 * dashboard was open — with nothing changed. There it is only a safety net for the inputs no watcher
 * sees (git history, the session registry), and runs every 10 minutes at most.
 */
const WATCHED_CACHE_TTL_MS = 10 * 60_000
let _cacheTtlMs = CACHE_TTL_MS
/** Called by the server once its watcher drives rebuilds (`sse.ts` `enableRebuildOnChange`). */
export function useWatcherDrivenRefresh(): void { _cacheTtlMs = WATCHED_CACHE_TTL_MS }

type CacheStatus = 'idle' | 'computing' | 'done'

let _status: CacheStatus = 'idle'
let _promise: Promise<ApiResponse> | null = null
let _resolvedAt = 0
/** When the last SUCCESSFUL build landed. Unlike `_resolvedAt`, `invalidateCache` never clears it: a change marks the
 *  cache stale, it does not make the build any older. 0 = no build has landed yet. */
let _builtAt = 0
let _revalidating = false

/** Read an already completed build without starting or waiting for a rebuild. */
export function peekApiResponse(): Promise<ApiResponse | null> {
  return _status === 'done' && _promise ? _promise : Promise.resolve(null)
}

/** Results of builds that really read the retired raw mirror (set by the core, after its reads). */
const MIRROR_READ = new WeakSet<object>()

/** Ceiling on how long the absorption waits for other builds: builds that keep following each other
 *  without a gap must not hold it forever (its OWN build, with the mirror, is what guarantees the result). */
export const SETTLE_MAX_MS = 30_000

interface SettleSeams {
  maxMs?: number
  now?: () => number
  /** What is running or scheduled right now. Defaults to the module's own build state. */
  pending?: () => { promises: Promise<unknown>[]; revalidating: boolean }
  sleep?: (ms: number) => Promise<void>
}

/** Wait until no build is running or scheduled (a build already in flight started WITHOUT the mirror),
 *  but never longer than `maxMs`: on timeout it warns how long it waited and returns. */
export async function settleBuilds(seams: SettleSeams = {}): Promise<{ waitedMs: number; timedOut: boolean }> {
  const maxMs = seams.maxMs ?? SETTLE_MAX_MS
  const now = seams.now ?? Date.now
  const sleep = seams.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)))
  const pendingNow = seams.pending ?? (() => {
    const promises: Promise<unknown>[] = []
    if (_inflight) promises.push(_inflight.done)
    if (_status === 'computing' && _promise) promises.push(_promise)
    if (_onDemand) promises.push(_onDemand)
    return { promises, revalidating: _revalidating }
  })
  const start = now()
  for (let i = 0; i < 1000; i++) {
    const { promises, revalidating } = pendingNow()
    if (promises.length === 0 && !revalidating) return { waitedMs: now() - start, timedOut: false }
    if (now() - start >= maxMs) {
      const waitedMs = now() - start
      console.warn(`[archive] gave up waiting for running builds after ${waitedMs} ms; absorbing with its own build`)
      return { waitedMs, timedOut: true }
    }
    if (promises.length === 0) await sleep(50)
    else await Promise.allSettled(promises)
  }
  const waitedMs = now() - start
  console.warn(`[archive] gave up waiting for running builds after ${waitedMs} ms (turn limit); absorbing with its own build`)
  return { waitedMs, timedOut: true }
}

/**
 * METRICAS.CONSOLIDAR-SEMPRE: a machine that ran `full` keeps its raw mirror on disk, and the mirror
 * stops being read. This is the ONE build that reads it a last time, so whatever only the mirror
 * still holds reaches the consolidated store BEFORE it stops being read. It never reuses a build
 * ready or in flight (those started without the mirror): it waits for them to settle, then runs its
 * OWN build with the mirror roots passed as a parameter. `absorbed` is only recorded when that build
 * really read the mirror; otherwise (or on failure) the marker stays `pending` and the next boot
 * retries. Idempotent, never deletes the mirror.
 */
export async function absorbArchiveMirrorOnce(
  build: () => Promise<unknown> = () => _buildApiResponseCore(() => {}, true),
  seams: { settle?: SettleSeams; notify?: () => void } = {},
): Promise<'absorbed' | 'skipped' | 'failed'> {
  if (!(await archiveMirrorPending())) return 'skipped'
  try {
    await settleBuilds(seams.settle)
    const result = await build()
    if (!result || typeof result !== 'object' || !MIRROR_READ.has(result)) {
      console.warn('[archive] mirror absorption build did not read the mirror, will retry next boot')
      return 'failed'
    }
  } catch (err) {
    console.warn('[archive] mirror absorption failed, will retry next boot:', String(err))
    return 'failed'
  } finally {
    // The result just built read the mirror: mark it stale so the next reader gets the normal one.
    invalidateCache()
  }
  await markArchiveMirrorAbsorbed()
  // Clients hold the reduced history until something changes: tell them the store grew.
  try {
    if (seams.notify) seams.notify()
    else await (await import('./sse')).notifySseClients()
  } catch { /* the store is already written; clients recover at their next poll */ }
  return 'absorbed'
}

export function invalidateCache(): void {
  // Mark the cached result stale rather than dropping it, so the NEXT request serves the (stale)
  // cache immediately and refreshes in the background instead of blocking on a full rebuild. A true
  // blocking rebuild only ever happens for the very first build (when no result exists yet).
  if (_status === 'done') _resolvedAt = 0
  // 'computing': no-op — let the in-flight computation finish
}

/** Kick a background rebuild that swaps in the fresh result when done. Non-blocking: callers keep
 *  being served the previous (stale) result meanwhile. Guarded so only one runs at a time. */
function revalidateInBackground(): void {
  if (_revalidating || _status === 'computing') return
  _revalidating = true
  void _buildApiResponse()
    .then(result => { adoptBuild(result); _status = 'done'; onFreshBuild(result) })
    .catch(() => { /* keep serving the previous good result on failure */ })
    .finally(() => { _revalidating = false })
}

/**
 * Rebuild NOW and swap the result in (PERF.1: `rebuild-scheduler.ts` calls this when files change,
 * and tells clients `change` only after it resolves). Waits for a first build already in flight, and
 * holds the same guard as the TTL refresh so the two never build at once.
 */
export async function rebuildNow(): Promise<void> {
  if (_status === 'computing' && _promise) await _promise.catch(() => undefined)
  while (_revalidating) await new Promise(r => setTimeout(r, 50))
  _revalidating = true
  try {
    const result = await _buildApiResponse()
    adoptBuild(result)
    _status = 'done'
    onFreshBuild(result)
  } finally {
    _revalidating = false
  }
}

const SERIALIZED = new WeakMap<object, string>()

/**
 * The built response as JSON, serialized ONCE per build (PERF.1). The route used to stringify the
 * whole 10+ MB object on every request only to add a few live fields; it now appends those to this.
 */
export function serializedData(data: ApiResponse): string {
  let s = SERIALIZED.get(data)
  if (s === undefined) { s = JSON.stringify(data); SERIALIZED.set(data, s) }
  return s
}

/** Backfill `git_remote` onto remote-less sessions (and their projects) from any session/project
 *  at the same `project_path` that already carries a remote. Older consolidated sessions lack it —
 *  without this an old remote-less session at a now-linked repo shows as a duplicate "no linked
 *  repository" card. Mutates in place; returns the
 *  number of sessions stamped. */
function backfillGitRemote(sessions: SessionMeta[], projects: ServerProject[]): number {
  const pathToRemote = new Map<string, string>()
  for (const p of projects) if (p.gitRemote) pathToRemote.set(p.path, p.gitRemote)
  for (const s of sessions) {
    if (s.git_remote && s.project_path && !pathToRemote.has(s.project_path)) pathToRemote.set(s.project_path, s.git_remote)
  }
  if (pathToRemote.size === 0) return 0
  let n = 0
  for (const s of sessions) {
    if (!s.git_remote && s.project_path) {
      const r = pathToRemote.get(s.project_path)
      if (r) { s.git_remote = r; n++ }
    }
  }
  for (const p of projects) {
    if (!p.gitRemote) { const r = pathToRemote.get(p.path); if (r) p.gitRemote = r }
  }
  return n
}

/**
 * Most recent first, and a TOTAL order: sessions that started in the same instant are ordered by
 * (harness, session_id). The readers finish in whatever order their files do, so a tie left to the
 * input order made two builds over identical files differ (PERF.1: the incremental build is checked
 * byte for byte against a full one, which needs the full one to be deterministic first).
 */
function newestFirst(a: SessionMeta, b: SessionMeta): number {
  const t = b.start_time.localeCompare(a.start_time)
  if (t !== 0) return t
  const ka = sessionKey(a), kb = sessionKey(b)
  return ka < kb ? -1 : ka > kb ? 1 : 0
}

/**
 * PERF.SERVIDOR-OCIOSO — which CHANGES each build has read, counted as GENERATIONS (fase 3, QA R1).
 *
 * Every change the server's watcher sees bumps `_changeGen`; every build records the generation it started reading
 * at (`BUILD_GEN`, stamped before its first read); `_doneGen` is the generation the result in `_promise` covers. A
 * full reader (`buildApiResponse`, the REST/MCP `/api/data`) is owed every change marked BEFORE it arrived, so it
 * waits until `_doneGen` reaches the generation it saw — joining a build in flight that already covers it (whoever
 * started it: the scheduler's `rebuildNow`, `revalidateInBackground`, the first build, another reader), or else ONE
 * on-demand build that starts after it. The fase 2 boolean flag was cleared when a build STARTED and nothing told a
 * reader arriving mid-build that the build under way had started too early or too late for it (QA: a scheduler build
 * in flight, a change, a read 1 ms later -> the read got the build that had not seen the change).
 *
 * `dataDirty()` — a change no build has started reading — paces the unwatched scheduler (`sse.ts`, 30–60 s with
 * nobody connected). Only an UNWATCHED change (`markDataDirty`) makes the polling readers (`cachedApiResponse`: the
 * browser's partial read, the live-sessions poll) kick an on-demand build: with a client connected the watched
 * scheduler is already on its way, and a poll every few seconds must not bypass its 5 s gap.
 */
let _changeGen = 0
let _startedGen = 0
let _doneGen = 0
let _kickOnRead = false
let _inflight: { gen: number; done: Promise<unknown> } | null = null
const BUILD_GEN = new WeakMap<object, number>()
let _onDemand: Promise<void> | null = null
/** An unwatched change: counted, the cache marked stale, and the next polling read starts the build. */
export function markDataDirty(): void { _changeGen++; _kickOnRead = true; invalidateCache() }
/** A watched change (a client is connected and the watched scheduler rebuilds): counted, nothing else. */
export function noteDataChange(): void { _changeGen++ }
export function dataDirty(): boolean { return _changeGen > _startedGen }
/** Test seam: the three counters. */
export function dataGenerations(): { change: number; started: number; done: number } {
  return { change: _changeGen, started: _startedGen, done: _doneGen }
}
function adoptBuild(result: ApiResponse): void {
  _promise = Promise.resolve(result)
  _resolvedAt = _builtAt = Date.now()
  _doneGen = Math.max(_doneGen, BUILD_GEN.get(result) ?? 0)
}
/** One on-demand build shared by every reader that arrives while it runs. */
function rebuildOnDemand(): Promise<void> {
  _onDemand ??= rebuildNow().finally(() => { _onDemand = null })
  return _onDemand
}

/**
 * Wait until the result covers generation `need`, or `deadline` passes. True when it does; false on the deadline or
 * a failed build (the previous good result is then served). Each turn waits for ONE build that covers `need` — the
 * one in flight when it started at or after `need`, otherwise an on-demand one, which `rebuildNow` starts only after
 * whatever is in flight — so a steady stream of changes cannot keep a reader waiting for ever: it is owed the
 * changes before it arrived, not the ones after.
 */
async function awaitGeneration(need: number, deadline: number): Promise<boolean> {
  while (_doneGen < need) {
    const left = deadline - Date.now()
    if (left <= 0) return false
    const covering = _inflight && _inflight.gen >= need ? _inflight.done : null
    const p = covering ?? (_status === 'computing' && _promise ? _promise : rebuildOnDemand())
    let timer: ReturnType<typeof setTimeout> | undefined
    const outcome = await Promise.race([
      p.then(() => 'built' as const, () => 'failed' as const),
      Number.isFinite(left) ? new Promise<'late'>(r => { timer = setTimeout(() => r('late'), left) }) : new Promise<never>(() => {}),
    ]).finally(() => { if (timer) clearTimeout(timer) })
    if (outcome !== 'built') return false
  }
  return true
}

export async function buildApiResponse(): Promise<ApiResponse> {
  const need = _changeGen
  if (_status === 'computing') {
    const first = _promise!
    const result = await first
    if (_doneGen >= need) return result
  }
  // A change this reader could have seen is not in the result yet: build (or join the build that covers it) first.
  if (_status === 'done' && _promise && _doneGen < need) {
    await awaitGeneration(need, Infinity)
    return _promise
  }
  // Stale-while-revalidate: once a result exists, always serve it immediately. When it's older than
  // the TTL, refresh in the background — but never make the caller wait for that rebuild.
  if (_status === 'done' && _promise) {
    if (Date.now() - _resolvedAt >= _cacheTtlMs) revalidateInBackground()
    return _promise
  }

  // First build ever (idle) — the only path that blocks. It BROADCASTS its progress: the server
  // starts this build at boot, before any browser asks, and it used to run with a no-op progress
  // function — so a `/api/data-stream` that subscribed to it heard nothing until it ended, and the
  // boot screen's bars sat empty for the whole build (the "all bars empty" report).
  return startFirstBuild()
}

/** How long a full `/api/data` read (the MCP, VS Code, agents) waits for a build before answering stale (QA R5):
 *  a Mac measured a 69 s build, and an agent's tool call must not sit for a minute. */
export const FULL_READ_WAIT_MS = 5_000

/**
 * PERF.STORM-DATA-P95 — when a full build younger than `RECENT_BUILD_AGE_MS` exists, a full read waits at most
 * `RECENT_READ_WAIT_MS` for the build that covers its changes, then answers that recent build (flagged `stale`) while
 * the covering build keeps running. Under a rebuild storm every read lands on a dirty cache, and the wait was a build
 * in flight that did not cover the change PLUS the on-demand build after it: on a slow runner one 1.3 s build made a
 * reader wait 2.7 s (CI #1548, stormDataP95Ms 2758 against 500) while the same read took 62 ms on the same sha. A
 * result a few seconds old costs the reader nothing it could notice; without a recent build the 5 s wait stands.
 */
export const RECENT_BUILD_AGE_MS = 10_000
export const RECENT_READ_WAIT_MS = 250
/** The wait a full read is given: shortened to `RECENT_READ_WAIT_MS` once a build younger than `RECENT_BUILD_AGE_MS` exists. */
export function fullReadWaitMs(waitMs: number, builtAgeMs: number | null): number {
  return builtAgeMs !== null && builtAgeMs >= 0 && builtAgeMs < RECENT_BUILD_AGE_MS ? Math.min(waitMs, RECENT_READ_WAIT_MS) : waitMs
}

/** A full read's answer: the data, and whether it is OLDER than a change the reader could have seen. */
export interface BoundedRead { data: ApiResponse; stale: boolean; builtAt?: number }

/**
 * `buildApiResponse` with a deadline: waits at most `waitMs` for the build that covers every change marked before
 * the call; past it, answers with the LAST result (or, during the very first build, the previous run's snapshot)
 * and `stale: true` — the build keeps running and the next read gets it. With no result of any kind yet (first build
 * on a machine with no snapshot) there is nothing to answer with, and it waits for the build.
 */
const statusNow = (): CacheStatus => _status

export async function buildApiResponseWithin(waitMs: number = FULL_READ_WAIT_MS): Promise<BoundedRead> {
  const need = _changeGen
  waitMs = fullReadWaitMs(waitMs, _status === 'done' && _promise && _builtAt > 0 ? Date.now() - _builtAt : null)
  const deadline = Date.now() + waitMs
  if (_status === 'idle') void startFirstBuild().catch(() => undefined)
  if (_status === 'computing' && _promise) {
    const first = _promise
    let timer: ReturnType<typeof setTimeout> | undefined
    const early = await Promise.race([
      first.then(d => d, () => null),
      new Promise<null>(r => { timer = setTimeout(() => r(null), waitMs) }),
    ]).finally(() => clearTimeout(timer))
    if (!early) {
      const snap = await loadDataSnapshot()
      // `statusNow()`: the status moved while this waited (TS narrows `_status` across the await).
      if (snap && statusNow() !== 'done') return { data: snap, stale: true }
      if (statusNow() !== 'done') return { data: await first, stale: false }
    }
  }
  if (_status !== 'done' || !_promise) return { data: await buildApiResponse(), stale: false }
  if (_doneGen < need) {
    const fresh = await awaitGeneration(need, deadline)
    if (!fresh) {
      // The build that covers it keeps going (or is started now): the next read gets it.
      if (_doneGen < need && !(_inflight && _inflight.gen >= need)) void rebuildOnDemand().catch(() => undefined)
      return { data: await _promise, stale: true, builtAt: _builtAt }
    }
    return { data: await _promise, stale: false }
  }
  if (Date.now() - _resolvedAt >= _cacheTtlMs) revalidateInBackground()
  return { data: await _promise, stale: false }
}

/**
 * The cached result WITHOUT waiting for a change nobody has built yet: the previous build is served and the build
 * is started (its `change` reaches connected clients when it lands). For readers that poll and can take one beat of
 * staleness — the browser's `?partial=1` read and `/api/live-sessions`. Blocks only on the very first build.
 */
export async function cachedApiResponse(): Promise<ApiResponse> {
  if (_status === 'done' && _promise) {
    if (_kickOnRead && dataDirty()) void rebuildOnDemand().catch(() => undefined)
    else if (Date.now() - _resolvedAt >= _cacheTtlMs) revalidateInBackground()
    return _promise
  }
  return buildApiResponse()
}

function startFirstBuild(): Promise<ApiResponse> {
  for (const k of Object.keys(_progressSnapshot)) delete _progressSnapshot[k]
  _status = 'computing'
  _promise = _buildApiResponseCore(_broadcastProgress)
    .then(result => {
      _status = 'done'
      _resolvedAt = _builtAt = Date.now()
      _doneGen = Math.max(_doneGen, BUILD_GEN.get(result) ?? 0)
      _progressListeners.clear()
      onFreshBuild(result)
      return result
    })
    .catch(err => {
      _status = 'idle'
      _promise = null
      _progressListeners.clear()
      throw err
    })
  return _promise
}

// ---------------------------------------------------------------------------
// The first payload (fast startup).
//
// A browser opening the app used to wait for the WHOLE first build — every transcript parsed, git
// read for every project — before it could paint anything: 30–78 s on real machines, on a fresh
// install AND on every restart. `buildApiResponseForClient` answers a client that accepts a partial
// payload within `FIRST_PAYLOAD_WAIT_MS`: the full build if it is already that close, else the
// previous run's snapshot (data-snapshot.ts), else the QUICK subset below. The answer says so
// (`partial`), the app renders it and keeps asking, and clients hear `change` when the full build
// lands. Internal callers keep `buildApiResponse`, which never returns a partial answer.
// ---------------------------------------------------------------------------

const FIRST_PAYLOAD_WAIT_MS = 250
const QUICK_TIMEOUT_MS = 4000

let _servedPartial = false
let _snapshot: Promise<ApiResponse | null> | null = null
let _quick: Promise<ApiResponse> | null = null
let _snapshotWrittenAt = 0

/** The previous run's full build, read once per process. Null when absent or not servable here. */
export function loadDataSnapshot(): Promise<ApiResponse | null> {
  if (false) return Promise.resolve(null)
  _snapshot ??= (async () => {
    const text = await readSnapshotFile(snapshotPath(AGENTISTICS_DATA_DIR))
    if (text === null) return null
    const { CURRENT_VERSION } = await import('./version')
    const verdict = decodeSnapshot<ApiResponse>(text, { appVersion: CURRENT_VERSION, homeDir: HOME_DIR })
    if (!verdict.ok) {
      console.log(`[data] previous snapshot not used (${verdict.reason})`)
      return null
    }
    return { ...verdict.data, sessions: redactSessionLabels(verdict.data.sessions, engine()?.packs), workflows: redactPackStrings(verdict.data.workflows, engine()?.packs), partial: true, partialReason: 'snapshot' as const }
  })().catch(() => null)
  return _snapshot
}

function onFreshBuild(result: ApiResponse): void {
  // The snapshot read at boot has served its purpose; let it be collected.
  _snapshot = Promise.resolve(null)
  _quick = null
  if (_servedPartial) {
    _servedPartial = false
    // Clients holding a partial answer refetch now rather than at their next poll.
    import('./sse').then(m => m.notifySseClients()).catch(() => {})
  }
  if (Date.now() - _snapshotWrittenAt >= SNAPSHOT_MIN_INTERVAL_MS) {
    _snapshotWrittenAt = Date.now()
    void (async () => {
      const { CURRENT_VERSION } = await import('./version')
      const text = encodeSnapshot({ v: SNAPSHOT_FORMAT, appVersion: CURRENT_VERSION, homeDir: HOME_DIR, builtAt: new Date().toISOString() }, serializedData(result))
      await writeSnapshotFile(snapshotPath(AGENTISTICS_DATA_DIR), text)
    })().catch(err => console.warn('[data] could not write the startup snapshot:', String(err)))
  }
}

/**
 * The cheap subset: Claude's stats cache, the session-meta files and the consolidate store — no
 * transcript walk, no git, no other harness. Enough for the KPIs (the stats cache IS Claude's whole
 * history), the session lists the store remembers, and every page's chrome.
 */
/** The account bound to the DEFAULT claude root, or undefined (no binding, or no readable registry). */
async function claudeDefaultRootAccount(): Promise<string | undefined> {
  try { return (await harnessRoots('claude')).find(r => r.isDefault)?.account } catch { return undefined }
}

/** Copies stamped with `account`; the input itself when there is none (no accounts = no change). */
export function stampAccount(sessions: SessionMeta[], account: string | undefined): SessionMeta[] {
  return account ? sessions.map(s => ({ ...s, account })) : sessions
}

/**
 * PURE: a claude row read from a NON-default account root — one carrying an account other than the
 * default root's binding. Such rows stay out of `supplementStatsCache` (stats-cache.json is the
 * default root's alone, spec §4 D8) and are revived after the adapters, never before.
 */
export function fromOtherClaudeRoot(s: SessionMeta, defaultAccount: string | undefined): boolean {
  return (s.harness ?? 'claude') === 'claude' && s.account !== undefined && s.account !== defaultAccount
}

async function buildQuickResponse(): Promise<ApiResponse> {
  const t0 = performance.now()
  const mode = ARCHIVE_ENABLED ? 'consolidate' as const : 'off' as const
  const metaRoots = [SESSION_META_DIR]
  const [rawStats, metaMap, stored] = await Promise.all([
    safeReadJson<StatsCache>(STATS_CACHE_FILE),
    loadSessionMetas(metaRoots),
    mode === 'consolidate' ? loadConsolidated() : Promise.resolve(new Map<string, SessionMeta>()),
  ])
  const statsCache = sanitizeStatsCache(rawStats ?? ({} as StatsCache))
  const claudeDefaultAccount = await claudeDefaultRootAccount()
  const byId = new Map<string, SessionMeta>()
  for (const s of stampAccount([...metaMap.values()], claudeDefaultAccount)) byId.set(sessionKey(s), s)
  for (const s of stored.values()) if (!byId.has(sessionKey(s))) byId.set(sessionKey(s), s)
  const sessions = [...byId.values()]
  for (const s of sessions) normalizeSessionTimes(s)
  sessions.sort(newestFirst)

  const harnessSet = new Set<SurfaceHarnessId>(['claude'])
  const projByPath = new Map<string, ServerProject>()
  for (const s of sessions) {
    if (s.harness) harnessSet.add(s.harness)
    if (!s.project_path) continue
    let p = projByPath.get(s.project_path)
    if (!p) {
      p = { path: s.project_path, name: s.project_path.split('/').filter(Boolean).pop() ?? s.project_path, sessions: [], gitRemote: s.git_remote || undefined }
      projByPath.set(s.project_path, p)
    }
    p.sessions.push({ sessionId: s.session_id, created: s.start_time })
    if (!p.gitRemote && s.git_remote) p.gitRemote = s.git_remote
  }
  const projects = [...projByPath.values()].sort((a, b) => b.sessions.length - a.sessions.length)
  // Claude's own sessions only, exactly as the full build feeds it (stats-cache.json is Claude-only).
  supplementStatsCache(statsCache, sessions.filter(s => (s.harness ?? 'claude') === 'claude' && !fromOtherClaudeRoot(s, claudeDefaultAccount)))
  try {
    const { readRegistry } = await import('./sessions/registry')
    const { applySessionLabels, linkManagedSessions } = await import('./sessions/link-sessions')
    applySessionLabels(sessions, linkManagedSessions(await readRegistry(), sessions))
  } catch { /* labels are a nicety here; the full build applies them too */ }
  console.log(`[data] quick first payload: ${sessions.length} sessions, ${projects.length} projects in ${Math.round(performance.now() - t0)} ms`)
  // The native harness hidden (central switch or runtime gate): no reader of /api/data sees its sessions.
  return withoutHiddenNative({ statsCache, projects, allSessions: [] as [], sessions: redactSessionLabels(sessions, engine()?.packs), healthIssues: [], homeDir: HOME_DIR, harnesses: [...harnessSet], workflows: [], partial: true, partialReason: 'quick' as const }, nativeExperimentalOn())
}

/** Start the quick subset ahead of any request (the server calls this at boot when there is no
 *  snapshot): it is cheap, but once the full build is parsing transcripts the event loop is busy,
 *  and a quick payload STARTED then waits behind it. Started first, it is simply there. */
export function prepareQuickPayload(): void {
  if (_status === 'done') return
  _quick ??= buildQuickResponse()
  _quick.catch(() => { _quick = null })
}

/** What `/api/data?partial=1` answers. See the block comment above. */
export async function buildApiResponseForClient(): Promise<ApiResponse> {
  if ((_status === 'done' && _promise)) return cachedApiResponse()
  const full = buildApiResponse()
  full.catch(() => { /* surfaced through the race below or the next request */ })
  const early = await Promise.race([
    full.then(d => d),
    new Promise<null>(r => setTimeout(() => r(null), FIRST_PAYLOAD_WAIT_MS)),
  ])
  if (early) return early
  const snap = await loadDataSnapshot()
  if (snap && _status !== 'done') { _servedPartial = true; return snap }
  if (_status === 'done' && _promise) return _promise
  _quick ??= buildQuickResponse()
  const quick = await withTimeout(_quick, QUICK_TIMEOUT_MS, 'quick payload timed out').catch(err => {
    console.warn('[data] quick first payload failed:', String(err))
    _quick = null
    return null
  })
  if (quick && _status !== 'done') { _servedPartial = true; return quick }
  return full
}

/** Merge sessions newer than `statsCache.lastComputedDate` into the cache in-place.
 *  Fills gaps left by Claude Code's own stats-cache updater (e.g. activity from today
 *  that hasn't been rolled into ~/.claude/stats-cache.json yet). Only sessions whose
 *  model starts with `claude-` are counted (skips `<synthetic>` and other sentinels). */
export function supplementStatsCache(statsCache: StatsCache, sessions: SessionMeta[]): void {
  if (sessions.length === 0) return
  const lastComputed = statsCache.lastComputedDate ?? ''

  const dailyModel = new Map<string, Map<string, number>>()
  const modelTotals = new Map<string, { input: number; output: number; cacheRead: number; cacheWrite: number }>()
  const dailyActivity = new Map<string, { messageCount: number; sessionCount: number; toolCallCount: number }>()

  for (const s of sessions) {
    if (!s.start_time) continue
    // `sessionDay`, not `.slice`: an adapter that wrote the wrong shape must not be able to throw
    // here and take the whole API response with it. See sessionDay.
    const startDay = sessionDay(s.start_time)
    if (!startDay) continue

    /**
     * A DAY THE SESSION WORKED, NOT THE DAY IT STARTED — and its LIFETIME totals are not one day's.
     *
     * This filed every counter a session ever accumulated under the day it BEGAN. A conversation
     * opened on Tuesday and still running on Sunday put six days of tokens on Tuesday and NOTHING
     * on the five days after it, so the daily series was wrong in both directions at once.
     *
     * Measured on this machine, against the same sessions' own per-day records:
     *
     *   2026-09-03   cache said 3,89 B   really 1,26 B    3x too much
     *   2026-09-06   cache said    64 M  really 1,83 B   28x too little
     *   2026-09-07   cache said   550 M  really 1,77 B    3x too little
     *
     * And it is not a corner: this supplement covers every day after `lastComputedDate`, which on
     * that machine is 2026-07-19 — seven weeks of the dashboard's day series.
     *
     * The front end already learned this rule twice, for the date FILTER and for the activity
     * calendar, whose own note says it in these words: "A calendar of when work BEGAN is not a
     * calendar of when work happened." `SessionMeta.daily` is what both of them read. This is the
     * third place, and the one the other two were compensating for.
     *
     * A session with NO `daily` keeps the old treatment, for the reason it is kept everywhere else:
     * it cannot be split, and inventing a spread for it would be worse than filing it where it
     * began.
     */
    const daily = s.daily
    const lifeMsgs = (s.user_message_count ?? 0) + (s.assistant_message_count ?? 0)
    const lifeTools = Object.values(s.tool_counts ?? {}).reduce((a, b) => a + b, 0)
    const days: { day: string; msgs: number; tools: number; inp: number; out: number; cr: number; cw: number }[] = []
    if (daily) {
      for (const [day, u] of Object.entries(daily)) {
        const msgs = u.messages ?? 0
        const inp = u.input_tokens ?? 0
        const out = u.output_tokens ?? 0
        const cr = u.cache_read_input_tokens ?? 0
        const cw = u.cache_creation_input_tokens ?? 0
        // A day the session merely EXISTED through, with no turn on it, is not activity — the same
        // rule the calendar applies, so the two cannot disagree about which days it was alive on.
        if (msgs <= 0 && inp <= 0 && out <= 0 && cr <= 0 && cw <= 0) continue
        days.push({
          day, msgs, inp, out, cr, cw,
          // Tool calls are NOT recorded per day, so this is an apportionment by that day's share of
          // the session's messages — stated rather than passed off as a measurement, and the same
          // treatment the calendar already gives it for the same reason.
          tools: lifeMsgs > 0 ? Math.round((msgs / lifeMsgs) * lifeTools) : 0,
        })
      }
    }
    if (days.length === 0) {
      days.push({
        day: startDay, msgs: lifeMsgs, tools: lifeTools,
        inp: s.input_tokens ?? 0, out: s.output_tokens ?? 0,
        cr: s.cache_read_input_tokens ?? 0, cw: s.cache_creation_input_tokens ?? 0,
      })
    }

    for (const d of days) {
      // The watermark is per DAY, as it always was: a session that started before it but worked
      // after contributes only the days Claude's own updater has not rolled up yet.
      if (lastComputed && d.day <= lastComputed) continue

      const da = dailyActivity.get(d.day) ?? { messageCount: 0, sessionCount: 0, toolCallCount: 0 }
      da.messageCount += d.msgs
      // ONE PER DAY IT WORKED. "Sessions that day" is how many conversations were alive then, which
      // is the question the number answers; counting each only on its first day is what made a week
      // of work look like a single spike.
      da.sessionCount += 1
      da.toolCallCount += d.tools
      dailyActivity.set(d.day, da)

      const model = s.model
      if (!model || !model.startsWith('claude-')) continue
      const total = d.inp + d.out + d.cr + d.cw
      if (total === 0) continue

      const byModel = dailyModel.get(d.day) ?? new Map<string, number>()
      byModel.set(model, (byModel.get(model) ?? 0) + total)
      dailyModel.set(d.day, byModel)

      const mt = modelTotals.get(model) ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
      mt.input     += d.inp
      mt.output    += d.out
      mt.cacheRead += d.cr
      mt.cacheWrite += d.cw
      modelTotals.set(model, mt)
    }
  }

  if (dailyActivity.size === 0 && dailyModel.size === 0 && modelTotals.size === 0) return

  // dailyActivity — upsert by date, then sort
  statsCache.dailyActivity = statsCache.dailyActivity ?? []
  const daIndex = new Map(statsCache.dailyActivity.map((d, i) => [d.date, i]))
  for (const [date, v] of dailyActivity) {
    const idx = daIndex.get(date)
    if (idx !== undefined) statsCache.dailyActivity[idx] = { date, ...v }
    else statsCache.dailyActivity.push({ date, ...v })
  }
  statsCache.dailyActivity.sort((a, b) => a.date.localeCompare(b.date))

  // dailyModelTokens — upsert by date
  statsCache.dailyModelTokens = statsCache.dailyModelTokens ?? []
  const dmtIndex = new Map(statsCache.dailyModelTokens.map((d, i) => [d.date, i]))
  for (const [date, byModel] of dailyModel) {
    const tokensByModel: Record<string, number> = {}
    for (const [m, t] of byModel) tokensByModel[m] = t
    const idx = dmtIndex.get(date)
    if (idx !== undefined) statsCache.dailyModelTokens[idx] = { date, tokensByModel }
    else statsCache.dailyModelTokens.push({ date, tokensByModel })
  }
  statsCache.dailyModelTokens.sort((a, b) => a.date.localeCompare(b.date))

  // modelUsage — increment existing entries or create new ones
  statsCache.modelUsage = statsCache.modelUsage ?? {}
  for (const [model, t] of modelTotals) {
    const existing = statsCache.modelUsage[model]
    if (existing) {
      existing.inputTokens             += t.input
      existing.outputTokens            += t.output
      existing.cacheReadInputTokens    += t.cacheRead
      existing.cacheCreationInputTokens += t.cacheWrite
    } else {
      statsCache.modelUsage[model] = {
        inputTokens: t.input,
        outputTokens: t.output,
        cacheReadInputTokens: t.cacheRead,
        cacheCreationInputTokens: t.cacheWrite,
        webSearchRequests: 0,
        costUSD: 0,
      }
    }
  }
}

/** Recover history from the latest archive snapshot WITHOUT double-counting.
 *  Daily arrays: add only dates the live cache no longer has. Model totals:
 *  take the per-field max (monotonic — normally a no-op, restores any shrinkage
 *  if Claude ever recomputes a smaller cache after deleting sessions). */
async function mergeArchivedStatsCache(statsCache: StatsCache, enabled: boolean): Promise<void> {
  if (!enabled) return
  const snap = await safeReadJson<StatsCache>(join(ARCHIVE_STATS_DIR, 'latest.json'))
  if (!snap) return
  applyArchivedStats(statsCache, sanitizeStatsCache(snap))
}

export function applyArchivedStats(statsCache: StatsCache, snap: StatsCache): void {
  statsCache.dailyActivity = statsCache.dailyActivity ?? []
  const haveDA = new Set(statsCache.dailyActivity.map(d => d.date))
  for (const d of snap.dailyActivity ?? []) {
    if (!haveDA.has(d.date)) statsCache.dailyActivity.push(d)
  }
  statsCache.dailyActivity.sort((a, b) => a.date.localeCompare(b.date))

  statsCache.dailyModelTokens = statsCache.dailyModelTokens ?? []
  const haveDMT = new Set(statsCache.dailyModelTokens.map(d => d.date))
  for (const d of snap.dailyModelTokens ?? []) {
    if (!haveDMT.has(d.date)) statsCache.dailyModelTokens.push(d)
  }
  statsCache.dailyModelTokens.sort((a, b) => a.date.localeCompare(b.date))

  statsCache.modelUsage = statsCache.modelUsage ?? {}
  for (const [model, snapU] of Object.entries(snap.modelUsage ?? {})) {
    const live = statsCache.modelUsage[model]
    if (!live) { statsCache.modelUsage[model] = snapU; continue }
    live.inputTokens = Math.max(live.inputTokens, snapU.inputTokens)
    live.outputTokens = Math.max(live.outputTokens, snapU.outputTokens)
    live.cacheReadInputTokens = Math.max(live.cacheReadInputTokens, snapU.cacheReadInputTokens)
    live.cacheCreationInputTokens = Math.max(live.cacheCreationInputTokens, snapU.cacheCreationInputTokens)
    live.webSearchRequests = Math.max(live.webSearchRequests ?? 0, snapU.webSearchRequests ?? 0)
  }
}

type ProgressFn = (stage: string, progress: number, detail?: string) => void

async function _buildApiResponseCore(onProgress: ProgressFn, withMirror = false): Promise<ApiResponse> {
  // This build reads the files as they are now: it covers every change counted up to this line (a change that lands
  // after it is a newer generation, owed to the readers that arrive after it).
  const gen = _changeGen
  _startedGen = Math.max(_startedGen, gen)
  _kickOnRead = false
  if (_testBuildDelayMs > 0) await new Promise(r => setTimeout(r, _testBuildDelayMs))
  const timeoutMs = 300_000 // 5 minutes

  const buildPromise = async () => {
    const timer = createBuildTimer()
    const deferredGit = new Set<string>()
    _deferredGit = deferredGit
    onProgress('statsCache', 0)
    onProgress('sessions', 0)
    onProgress('health', 0)

    // The one metrics mode: live files only (the raw mirror is retired); the
    // metrics store gap-fills what Claude already deleted.
    const mode = ARCHIVE_ENABLED ? 'consolidate' as const : 'off' as const
    // The ONE exception is the single absorbing build a former `full` machine runs at boot
    // (`absorbArchiveMirrorOnce`): it reads the old mirror too, so its consolidated store holds
    // everything the mirror held BEFORE the mirror stops being read.
    const metaRoots = withMirror ? [SESSION_META_DIR, ARCHIVE_SESSION_META_DIR] : [SESSION_META_DIR]
    const projectRoots = withMirror ? [PROJECTS_DIR, ARCHIVE_PROJECTS_DIR] : [PROJECTS_DIR]

    // PERF.SERVIDOR-OCIOSO: the three reads are timed apart — a Mac reported `read 61602` and nothing said which.
    const readStart = performance.now()
    const readMs: Record<string, number> = {}
    const timedRead = <T>(name: string, p: Promise<T>): Promise<T> => p.then(v => { readMs[name] = performance.now() - readStart; return v })
    const [statsCache, metaMap, healthIssues] = await Promise.all([
      timedRead('statsCache', safeReadJson<StatsCache>(STATS_CACHE_FILE)
        .then(async v => {
          const sc = sanitizeStatsCache(v ?? ({} as StatsCache))
          await mergeArchivedStatsCache(sc, false)
          onProgress('statsCache', 1)
          return sc
        })),
      timedRead('metas', loadSessionMetas(metaRoots)
        .then(v => { onProgress('sessions', 1, String(v.size)); return v })),
      // The server reuses the checks for a minute and refreshes them in the background (`runHealthChecksCached`);
      // the list is COPIED because this build appends its own findings to it.
      timedRead('health', (_cacheTtlMs === WATCHED_CACHE_TTL_MS ? runHealthChecksCached() : runHealthChecks())
        .then(v => { onProgress('health', 1); return [...v] })),
    ])

    timer.mark('read')
    if (performance.now() - readStart >= 2_000) {
      console.log(`[data] slow read: ${Object.entries(readMs).map(([k, ms]) => `${k} ${Math.round(ms)}`).join(', ')} ms (${metaMap.size} session metas)`)
    }
    onProgress('projects', 0)
    const knownIds = new Set(metaMap.keys())
    const parseCache = PARSE_CACHE_ENABLED ? await openParseCache() : NOOP_PARSE_CACHE
    const { projects, extraSessions, workflowRuns: collectedWorkflowRuns } = await scanProjects(
      knownIds,
      metaMap,
      projectRoots,
      (done, total) => onProgress('projects', total > 0 ? done / total : 1),
      parseCache,
    )
    // Mark everything read this build as live, then drop rows for files not seen in 30
    // days — Claude deletes transcripts at 30 days by default, so their rows are dead
    // weight after that. The cache is derived state: dropping too much costs one
    // reparse, dropping too little costs disk. Neither can cost a wrong number.
    parseCache.flush()
    parseCache.gc(Date.now() - 30 * 24 * 60 * 60 * 1000)
    parseCache.close()
    // Repository statistics age out on the same clock, for the same reason: a row for a commit in
    // a repository nobody opens any more is dead weight. Rows are read-touched, so a repo that is
    // served from cache on every build keeps itself alive. Fire-and-forget — a gc that fails costs
    // disk, never a build.
    void gcGitStatsCache(Date.now() - 30 * 24 * 60 * 60 * 1000).catch(() => {})
    onProgress('projects', 1, String(projects.length))
    timer.mark('projects')
    // Every path the Claude walk has already asked git about — including the ones that turned out
    // not to be repositories. `resolveProjectFacts` below skips these rather than re-reading them.
    const gitResolvedPaths = new Set(projects.map(p => p.path))

    // Enrich project session created timestamps from meta where possible
    enrichProjectSessions(projects, metaMap)

    onProgress('finalizing', 0)

    const metaSessions = Array.from(metaMap.values())
    // The default claude root is read here, not by the adapter, so its account binding is applied
    // here too (spec §4 D8 — absent only while the default root has no binding). Copies: the meta
    // map and the parse cache hand out objects they may hand out again.
    const claudeDefaultAccount = await claudeDefaultRootAccount()
    const allSessionsRaw: SessionMeta[] = stampAccount([...metaSessions, ...extraSessions], claudeDefaultAccount)

    // Normalise at the boundary — where every harness's sessions ENTER the pipeline — before
    // anything sorts, dedups, or persists them. `start_time`/`end_time` are typed `string`, but
    // that is a compile-time promise only: an adapter can get the shape wrong (Kimi wrote an epoch
    // NUMBER; jsonl.ts's own `ts` extraction was cast, not verified). Fixing it here means every
    // downstream `.localeCompare`/`.slice`/`parseISO` — including the raw `.sort()` calls a few
    // lines down — never has to defend against it individually, and a bad session is never even
    // written to the consolidate store in the first place.
    for (const s of allSessionsRaw) normalizeSessionTimes(s)

    // Deduplicate by session_id — same UUID can appear as both .jsonl AND UUID subdir
    // Prefer: meta > jsonl > subdir
    const sourceRank: Record<string, number> = { meta: 0, jsonl: 1, subdir: 2 }
    const sessionMap = new Map<string, SessionMeta>()
    for (const s of allSessionsRaw) {
      const existing = sessionMap.get(s.session_id)
      if (!existing || (sourceRank[s._source ?? 'subdir'] ?? Infinity) < (sourceRank[existing._source ?? 'subdir'] ?? Infinity)) {
        sessionMap.set(s.session_id, s)
      }
    }
    let sessions = Array.from(sessionMap.values())

    // Persist current per-session metrics so they survive Claude's cleanup, then
    // (consolidate mode) revive sessions that already vanished from disk. Gap-fill
    // adds only ids no longer present live — never double-counts existing sessions.
    if (mode !== 'off') {
      // NOTE: this persists the Claude-only `sessions` array; non-Claude harness
      // sessions are merged in below, AFTER this call, and are intentionally NOT
      // written to the consolidate store yet. If you move this call below the merge,
      // you MUST keep the (harness, session_id) dedup at the end or codex double-counts.
      await writeConsolidated(sessions)
    }

    // Persist discovered workflow runs so they survive Claude's transcript cleanup,
    // then union with the store (live wins by runId) so revived runs from vanished
    // sessions still surface after the 30-day sweep. Gated on archive mode, same as
    // session consolidation above — 'off' means nothing is written or revived, but
    // live discovery (collectedWorkflowRuns, from scanProjects) always runs regardless.
    const liveWorkflows = collectedWorkflowRuns
    if (mode !== 'off') await writeWorkflowRuns(liveWorkflows)
    const storedWorkflows = mode !== 'off' ? await loadWorkflowRuns() : new Map<string, WorkflowRun>()
    const workflowsById = new Map(storedWorkflows)
    for (const r of liveWorkflows) workflowsById.set(r.runId, r)
    // Hide empty runs (0 agents) — including any persisted before extraction started dropping
    // them — so the Dynamic Workflows view never shows "0 agents · nothing ran" skeletons.
    let workflows: WorkflowRun[] = [...workflowsById.values()].filter(r => r.agents.length > 0)
    // Declared here rather than beside the adapter loop below because the consolidate gap-fill
    // revives sessions of EVERY harness, and a harness present only in the store must still
    // reach `AppData.harnesses` — that list is what gates the harness selector and the Compare
    // page. Consolidate mode exists precisely because the harnesses delete their own transcripts,
    // so "its raw files are gone" is the normal case, not an edge one.
    const harnessSet = new Set<SurfaceHarnessId>(['claude'])
    // Revival is in two halves. Claude's stored sessions are revived HERE, against the Claude walk.
    // Every other harness's are revived after the adapters have run (below): revived here, a LIVE
    // Codex session's stored copy — written by the PREVIOUS build — was listed before the adapter's
    // fresh one, won the final dedup, and the dashboard showed every non-Claude session one build
    // behind (an appended turn appeared only when something else changed), with the session listed
    // twice in its project. It also let a stored non-Claude session reach `supplementStatsCache`,
    // which must only ever see Claude's.
    const deferredRevival: SessionMeta[] = []
    const revive = (s: SessionMeta) => {
      const id = s.session_id
      sessions.push(s)
      harnessSet.add(s.harness)
      const existing = projByPath.get(s.project_path)
      if (existing) {
        existing.sessions.push({ sessionId: id, created: s.start_time })
      } else if (s.project_path) {
        const np: ServerProject = {
          path: s.project_path,
          name: s.project_path.split('/').filter(Boolean).pop() ?? s.project_path,
          sessions: [{ sessionId: id, created: s.start_time }],
          gitRemote: s.git_remote || undefined,
        }
        projects.push(np)
        projByPath.set(s.project_path, np)
      }
    }
    let projByPath = new Map(projects.map(p => [p.path, p]))
    if (mode === 'consolidate') {
      const liveIds = new Set(sessions.map(s => s.session_id))
      // Live ids are skipped inside the store read, before it copies them (PERF.1).
      const stored = await loadConsolidated({ skipIds: liveIds })
      for (const s of stored.values()) {
        // A claude row from ANOTHER account root is revived with the adapters, like a non-Claude
        // harness: revived here it would reach `supplementStatsCache` (a second root must never move
        // the Claude totals) and its stale stored copy would beat the fresh one in the final dedup.
        if ((s.harness ?? 'claude') === 'claude' && !fromOtherClaudeRoot(s, claudeDefaultAccount)) revive(s)
        else deferredRevival.push(s)
      }
    }

    // Backfill git_remote onto remote-less sessions from any session/project at the same path
    // (see backfillGitRemote). This pass covers every session read so far.
    const localBackfilled = backfillGitRemote(sessions, projects)
    if (localBackfilled > 0 && mode !== 'off') {
      await writeConsolidated(sessions).catch(err => console.warn('[repo] store git_remote heal failed:', String(err)))
    }

    // Sort sessions by start_time descending (most recent first)
    sessions.sort(newestFirst)

    // Post-processing health checks based on session data (tool metrics)
    analyzeToolHealthIssues(sessions, healthIssues)

    // Staleness check runs BEFORE supplementation so the warning reflects the original cache state
    analyzeCacheStaleness(statsCache, sessions, healthIssues)
    // Supplement the cache with sessions newer than lastComputedDate so UI totals stay accurate
    supplementStatsCache(statsCache, sessions)

    // --- Other harnesses (Codex, …): append their normalized sessions ---
    // MUST run AFTER supplementStatsCache so non-Claude sessions never corrupt Claude totals.
    const { getEnabledAdapters } = await import('./adapters/types')
    const extraHarnessSessions: SessionMeta[] = []
    timer.mark('consolidate')
    for (const adapter of await getEnabledAdapters()) {
      // Claude's default root is already loaded above; only its other (account) roots come from here.
      const extra = adapter.id === 'claude'
        ? await (await import('./adapters/claude')).claudeExtraRootSessions().catch(() => [] as SessionMeta[])
        : await adapter.loadSessions().catch(() => [] as SessionMeta[])
      timer.mark(adapter.id)
      for (const s of extra) {
        // Key by (harness, session_id) so IDs never collide across harnesses
        sessions.push(s)
        extraHarnessSessions.push(s)
        harnessSet.add(s.harness)
        // surface as a project too
        const existing = projects.find(p => p.path === s.project_path && p.path)
        if (existing) {
          existing.sessions.push({ sessionId: s.session_id, created: s.start_time })
          // Backfill the repo remote if the project was created from a session that lacked it.
          if (!existing.gitRemote && s.git_remote) existing.gitRemote = s.git_remote
        } else if (s.project_path) {
          projects.push({
            path: s.project_path,
            name: s.project_path.split('/').filter(Boolean).pop() ?? s.project_path,
            sessions: [{ sessionId: s.session_id, created: s.start_time }],
            gitRemote: s.git_remote || undefined,
          })
        }
      }
    }
    // --- The NATIVE Agentistics harness (`native-sessions.ts`) ---
    // Its sessions are rows like any other once the engine has stated their numbers; they join here —
    // BEFORE repository discovery, so a native session's repository resolves exactly as a Codex one does —
    // and are never persisted (`consolidate.ts`) nor fed to the shadow journal (they ARE the journal's).
    {
      const { loadNativeSessions } = await import('./native-sessions')
      // Read-only historical facts survive disabling the runtime. The final withoutHiddenNative
      // boundary carries their anonymous usage into totals and removes every session/index row.
      for (const s of await loadNativeSessions({ forTotals: true })) {
        sessions.push(s)
        harnessSet.add(s.harness)
        const existing = projects.find(p => p.path === s.project_path && p.path)
        if (existing) {
          existing.sessions.push({ sessionId: s.session_id, created: s.start_time })
        } else if (s.project_path) {
          projects.push({
            path: s.project_path,
            name: s.project_path.split('/').filter(Boolean).pop() ?? s.project_path,
            sessions: [{ sessionId: s.session_id, created: s.start_time }],
          })
        }
      }
    }
    // --- The other half of the consolidate revival (see `deferredRevival` above) ---
    // Only now is it known which non-Claude sessions are live: a stored one revives only when no
    // harness reader produced it this build. Remotes are backfilled for them the way the first
    // pass did for Claude's (a revived session's directory may be gone, so git cannot say).
    if (deferredRevival.length > 0) {
      const liveNow = new Set(sessions.map(s => s.session_id))
      projByPath = new Map(projects.map(p => [p.path, p]))
      let revived = 0
      for (const s of deferredRevival) if (!liveNow.has(s.session_id)) { revive(s); revived++ }
      if (revived > 0) backfillGitRemote(sessions, projects)
    }
    // --- Repository discovery, for every harness ---
    // A repository is a property of a DIRECTORY, not of whichever assistant happened to visit it.
    // Until this ran, `getGitRemote` was only ever called from inside the ~/.claude walk, so a repo
    // used exclusively through Codex/Gemini/Copilot was invisible until a Claude session appeared in
    // it. Measured before this change on a real machine: claude 163 sessions / 95 with a remote,
    // codex 10 / 0, copilot 8 / 1, gemini 15 / 1.
    //
    // It runs BEFORE the writeConsolidated below, so the remote reaches the store — and therefore
    // every consumer of the store.
    timer.mark('harnesses')
    await resolveProjectFacts(sessions, projects, gitResolvedPaths)
    timer.mark('projectFacts')

    // --- The user's own session names ---
    // A label someone typed in the session manager is the ONE label nothing upstream may overwrite,
    // which is the whole reason to be able to set one. It is stamped here, after every harness's
    // sessions are in one list, and only where the link is unambiguous — `linkManagedSessions`
    // refuses in both directions rather than attributing on a coin flip, because a name on the
    // WRONG conversation is a user reading someone else's work under a title they chose themselves.
    //
    // Before writeConsolidated, so the name reaches the store and survives the harness deleting its
    // transcript.
    try {
      const { readRegistry } = await import('./sessions/registry')
      const { applySessionLabels, linkManagedSessions } = await import('./sessions/link-sessions')
      applySessionLabels(sessions, linkManagedSessions(await readRegistry(), sessions))
    } catch (err) {
      // A registry that cannot be read costs some labels, never the build.
      console.warn('[session] could not apply session labels:', String(err))
    }

    // Persist non-Claude sessions to the consolidate store too. The Claude-only
    // writeConsolidated() above runs before this merge, so without this the store
    // would only ever carry Claude.
    // The store is namespaced per harness and writeConsolidated dedups by
    // (harness, session_id), so this never collides with the Claude entries.
    if (mode !== 'off' && extraHarnessSessions.length > 0) {
      await writeConsolidated(extraHarnessSessions)
    }

    sessions.sort(newestFirst)

    // Final safety net: dedup by (harness, session_id) — `sessionKey`.
    // `session_id` is a UUID — the same id on two rows is always the same session.
    const seenHarnessKeys = new Set<string>()
    const dedupedSessions = sessions.filter(s => {
      const key = sessionKey(s)
      if (seenHarnessKeys.has(key)) return false
      seenHarnessKeys.add(key)
      return true
    })

    const totalTokens = dedupedSessions.reduce((sum, s) => {
      const tokens = sessionTokenTotal(s)
      return tokens === undefined ? sum : sum + tokens
    }, 0)
    onProgress('finalizing', 1, String(totalTokens))
    timer.mark('finalize')
    console.log(`[data] ${timer.line()}`)

    // The shadow journal (P1 §5): a flagged, additional consumer of the transcripts just read. It is NOT
    // awaited — `shadowIngest` never rejects, and a build's latency must never include it — and with
    // `AGENTISTICS_JOURNAL` off it returns before doing anything at all. Its integrations are the
    // ENGINE's (`engine/load.ts`): the journal imports none, and a build without an engine feeds it
    // nothing and says so. The engine is loaded only when the journal is on — off, nothing is touched.
    try {
      if (JOURNAL_ENABLED) {
        void loadEngine()
          // The native harness is not an adapter: its sessions come FROM the journal, never into it.
          .then(() => shadowIngest(dedupedSessions.filter(s => s.harness !== 'agentistics'), { integrations: engineIntegrations() }))
          .catch(err => console.warn('[journal] shadow ingest could not start:', String(err)))
      }
    } catch (err) {
      console.warn('[journal] shadow ingest could not start:', String(err))
    }

    if (_deferredGit === deferredGit) _deferredGit = null
    if (deferredGit.size > 0) {
      console.warn(`[data] git for ${deferredGit.size} project(s) took longer than ${GIT_SOFT_DEADLINE_MS} ms; their figures follow in a later build: ${[...deferredGit].slice(0, 5).join(', ')}${deferredGit.size > 5 ? ', …' : ''}`)
    }
    // The native harness hidden (central switch or runtime gate): no reader of /api/data — web, MCP,
    // VS Code, TUI — sees its sessions or its harness entry, even an old record the store still holds.
    return withoutHiddenNative({ statsCache, projects, allSessions: [] as [], sessions: redactSessionLabels(dedupedSessions, engine()?.packs), healthIssues, homeDir: HOME_DIR, harnesses: Array.from(harnessSet), workflows: redactPackStrings(workflows, engine()?.packs), ...(deferredGit.size > 0 ? { deferredRepos: [...deferredGit] } : {}) }, nativeExperimentalOn())
  }

  // `withTimeout`, never a bare `Promise.race` against `setTimeout`: the bare form left the 5-minute
  // timer armed after every build, and its closure kept that build's whole ApiResponse reachable
  // until it fired — the leak behind the 7.4 GB OOM of 2026-09-26. See `with-timeout.ts`.
  const done = withTimeout(buildPromise(), timeoutMs, 'Request timed out after 5 minutes')
    .then(result => {
      // Adopted HERE, before anyone awaiting this build resumes: a reader woken by it must find the result it covers
      // already in `_promise` (each caller adopts again; it is idempotent).
      BUILD_GEN.set(result, gen)
      if (withMirror) MIRROR_READ.add(result)
      adoptBuild(result)
      return result
    })
  const flight = { gen, done }
  _inflight = flight
  void done.finally(() => { if (_inflight === flight) _inflight = null }).catch(() => undefined)
  return done
}

let _testBuildDelayMs = 0
/** Test seam: every build (first one included) takes this much longer, after stamping the generation it covers (a slow runner). */
export function setBuildDelayForTest(ms: number): void { _testBuildDelayMs = ms }

async function _buildApiResponse(): Promise<ApiResponse> {
  return _buildApiResponseCore(() => {})
}

// Pub/sub: multiple concurrent stream requests (e.g. React Strict Mode double-firing effects)
// share one real computation instead of fake progress timers.
const _progressListeners = new Set<ProgressFn>()
const _progressSnapshot: Record<string, { progress: number; detail?: string }> = {}

function _broadcastProgress(stage: string, progress: number, detail?: string) {
  _progressSnapshot[stage] = { progress, detail }
  for (const fn of _progressListeners) {
    try { fn(stage, progress, detail) } catch { /* subscriber disconnected */ }
  }
}

/** Streams a build with real per-stage progress. Concurrent callers share one computation. */
export async function buildApiResponseStream(onProgress: ProgressFn): Promise<ApiResponse> {
  const STAGES = ['statsCache', 'sessions', 'health', 'projects', 'finalizing'] as const

  // A result already exists (fresh OR stale) — mark every stage done and serve it instantly. If it's
  // stale, refresh in the background; the caller still gets the cached result now (no 44s wait).
  if (_status === 'done' && _promise) {
    for (const s of STAGES) onProgress(s, 1)
    if (Date.now() - _resolvedAt >= _cacheTtlMs) revalidateInBackground()
    return _promise
  }

  // Computation in flight — subscribe to real progress. Replay snapshot for already-done stages.
  if (_status === 'computing' && _promise) {
    for (const [stage, snap] of Object.entries(_progressSnapshot)) {
      onProgress(stage, snap.progress, snap.detail)
    }
    _progressListeners.add(onProgress)
    try {
      return await _promise
    } finally {
      _progressListeners.delete(onProgress)
    }
  }

  // Fresh computation — broadcast real progress to all subscribers
  _progressListeners.clear()
  _progressListeners.add(onProgress)
  return startFirstBuild()
}
