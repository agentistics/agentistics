import { readPreferences, updatePreferences } from '../preferences'
import { join } from 'node:path'
import { AGENTISTICS_DATA_DIR } from '../config'
import { promptEligibility } from './prompt-eligibility'
import { createPromptOutbox, type DeliveryState } from './prompt-outbox'
import { normalizeHandoffConfig, handoffCut } from '@agentistics/core'
/**
 * fleet-web.ts — the WEB dashboard's window onto the session fleet.
 *
 * It owns no rules. The fleet is read through the very `ControlHost` the cockpit drives
 * (`createControlHost`), the rows are mapped by the very `toControlSession` the cockpit and
 * `agentop session ls` map with, and which verbs a row may take is the very `sessionActions` the
 * cockpit resolves every keypress against. What is added is the transport and nothing else.
 *
 * That indirection is the point rather than an accident. `answerSession` re-reads the frame
 * immediately before sending, re-parses the options, and REFUSES a numbered dialog on a harness
 * with no verified way to select by number — because the confirm key takes whichever row is
 * highlighted, which on "only my fix / promote everything / stop here" is choosing for somebody. A
 * browser-side copy of that would be a button that quietly picks. So the browser asks the host.
 *
 * The host is built ONCE per language and kept: constructing one fires a version check, and a fresh
 * host per request would fire one per poll.
 */

import { bounded } from './bounded'
import { sessionActionError } from './action-error'
import { PROMPT_ACK_MS, withDeadline } from './prompt-deadline'
import type { CanonicalMode, HarnessId, KillEndReason, ProjectKind } from '@agentistics/core'
import type { StartHost } from '../cli-start'
import type { CliLang } from '../cli-lang'
import { recordPrompt } from './pending-prompts'
import { recordComposerMessage } from './composer-message'
import { isExternalRowId, planContinueHere } from './external-continue'
import { SPAWN_SPECS } from './spawn-spec'
import { cliStrings } from '../cli-i18n'
import { conversationOfRow } from './row-conversation'
import { attachmentMessageOf, recordAttachmentMessage } from './attachment-web'
import { controlStrings } from '@agentistics/tui/control/i18n'
import type { ControlSession } from '@agentistics/tui/control/session-fleet'
import type { ProjectSearchResult, SpawnSessionResult, SpawnSessionRequest } from '@agentistics/tui/control'
import { sessionRunning } from '@agentistics/tui/control/session-dimensions'
import { fleetRow, type FleetActionRequest, type FleetRow } from './fleet-row'
import { planFleetSpawn, type FleetSpawnBody } from './fleet-spawn'
import { isAccountRefusal, type SpawnAccountRefusal } from './spawn-account'
import type { AdmissionRefusal } from './spawn-admission'
import { arrangeFleet, type FleetArrangement, type FleetViewRequest } from './fleet-arrange'
import { markFleetPhase, timeFleetPhase } from './fleet-profile'
import { processSessionHub, type SessionHub } from './session-hub'
import { liveRowsSignature, planLiveFleetRead } from './live-fleet-plan'
import { liveFleetRows } from './live-fleet-rows'
import { forceRowScreen } from './adapter-state-host'
import {
  buildFleetFrame, closedPage, compactFleetRows, compactFleetSession, compactGetBody, fleetEventsResponse, type FleetFrame,
} from './fleet-events'
import { fleetBaseline } from './fleet-baseline'
import { loadConsolidated } from '../consolidate'
import { readHarnessSkills, skillsReason, type HarnessSkill } from './harness-skills'
import { HARNESS_CAPABILITIES, HARNESS_LABELS, HARNESS_ORDER, type ModelOption, type Baseline } from '@agentistics/core'
import { catalogFields } from '../model-catalog-fields'
import { artifactPathsFromTurns, type AllowedArtifact } from './artifact-file'
import type { ArtifactResponse } from './artifact-web'
import { readRegistry, patchSession } from './registry'
import { loadConversations } from './conversations'
import { nativeHarnessVisible } from '@agentistics/core'
import { nativeExperimentalOn } from '../native-gate'
import { createHandoffQuotaSampler, handoffMetrics, type HandoffQuotaRate } from './handoff-panel'
import { readAccounts } from '../harness-accounts'
import { handoffSessionLimit, artifactReplyCounts, readBilledReplies, refreshArtifactReplies, windowQuotaRate, retainedQuotaRate, readQuotaRates, saveQuotaRates, countBilledReplies, replyKey } from './handoff-usage'
import type { SessionSnapshot } from './sessions-host'
import type { ManagedSession } from './types'
import { computeHandoffWhy, findHandoffFile, HANDOFF_RAMP_CALLS, hintCandidates, isLeaderRow, sendHandoffHints, type HandoffHintRow } from './handoff-hint'
import { startFailureSentence } from './account-switch'
import { harnessOutOfScope, type RuntimeProfile, type Services } from '../runtime-profile'
import { provisionMark, withProvisionTrace } from './provision-trace'

// The REQUEST shape lives in the leaf `fleet-row.ts` so `index.ts` can name it without naming
// this module — see the note there.
export type { FleetRow, FleetVerb, FleetActionId, FleetActionRequest } from './fleet-row'
export type { FleetSpawnBody } from './fleet-spawn'
export type {
  FleetArrangement, FleetGroup, FleetViewRequest, Facet, FacetValue,
} from './fleet-arrange'


export interface FleetPayload {
  historyLoading?: boolean
  sessions: FleetRow[]
  /**
   * The SAME rows, unshaped — what the cockpit itself arranges.
   *
   * `FleetRow` is the presentation half: a state already turned into a word, the verbs already
   * decided. The browser needs the other half too, because grouping, ordering, the cascade and the
   * filters are `session-fleet.ts`'s job and it operates on `ControlSession`. Sending only
   * `FleetRow` would have forced the browser to re-derive them, which is the one thing this whole
   * bridge exists to prevent — the same argument `fleet-row.ts` makes about the verbs.
   *
   * It carries the same conversation metadata as `FleetRow`. The list is localChat; terminal
   * screen/input routes still require localShell, and external rows are filtered at the hub.
   */
  rows: ControlSession[]
  /** How many are waiting on a person — the same count the cockpit's header carries. */
  attention: number
  /** Already-localized reason this list may not be the whole truth. Never an empty list alone. */
  unavailable?: string
  /** The tasks that already exist here, so filing a session is a pick rather than a spelling test. */
  tasks: string[]
  /**
   * The tasks the user marked FINISHED — a statement about the work, not about any session.
   * ALWAYS present, `[]` when there are none: the web client reads it as a list, and a field omitted
   * when empty took the Sessions page down for everyone who had never finished a task (v2.65.0,
   * `TypeError: … reading 'includes'`).
   */
  finishedTasks: string[]
  /**
   * The fall: how many, and when.
   *
   * WHICH rows is not repeated here — they are in `sessions`, each marked `fell`, and shipping the
   * set twice is two things that can disagree about it. The count is what a summary line needs; the
   * marks are what a list somebody ticks needs.
   */
  fell?: { count: number; atMs: number }
  /**
   * The same fleet, ARRANGED as the caller asked (`fleet-arrange.ts`).
   *
   * Beside `sessions` rather than instead of it: a client that wants the flat list — the dashboard's
   * session drawer, anything matching a stored row to a live one — should not have to walk bands to
   * find one id.
   */
  view?: FleetArrangement
  /** This machine's 30-day behaviour baseline. Absent when the store could not be read at all. */
  baseline?: Baseline
}


export interface FleetActionResponse {
  ok: boolean
  delivery?: DeliveryState
  messageId?: string
  /** Already localized, and always present: a refusal that says nothing is a broken control. */
  message: string
  /**
   * The id of the session an action CREATED, when it created one.
   *
   * `resume` is the only one today. A reopen mints a new managed row and retires the row it was
   * asked about, so a caller that stays where it was is looking at a dead session — which is
   * exactly how "the reopen did nothing" was reported, about an action the server had performed
   * correctly. The spawn is the only place that knows the id; asking the registry afterwards would
   * be a guess between two rows of the same conversation.
   */
  id?: string
  /**
   * EXT.OPEN: the write needs a YES first (it would end an external process). `message` is the
   * question; resend with `confirm: true` to go ahead.
   */
  confirm?: boolean
  /** Present on a failed pane write; the browser offers the matching recovery action. */
  failure?: 'prompt' | 'ended' | 'unconfirmed'
  /**
   * PLAN.ACCOUNTS D3: refused by the account rule (a reopen, a group reopen, an external
   * continuation); `index.ts` answers it with `spawnAccountStatus` (403/409/422).
   */
  code?: SpawnAccountRefusal
  /**
   * `resume` refused by the MEMORY GATE: the browser offers "reopen anyway" (re-sent with `force: true`,
   * after a confirmation). Kept apart from `code` — that one maps to an HTTP status for the account rule.
   */
  memoryBudget?: true
  /** `kill` refused: the session is in use right now. The surface asks "end anyway?" and re-sends with `force: true`. */
  held?: true
  /** A refused fork's queue entry (`/api/resources/queue/:id`): "start anyway" cancels it first so no twin starts later. */
  queuedId?: string
  /** A group reopen's partial result (opened / already running / every refused row with its code). */
  fell?: { opened: string[]; already: string[]; refused: { id: string; reason: SpawnAccountRefusal; message: string }[] }
}

/**
 * `suspend` exists for the one action that needs a real terminal (a setup question). Nothing the
 * web routes call goes near it, and it throws rather than silently running a prompt against a
 * stdin no browser owns.
 */
const NO_TERMINAL = {
  async suspend<T>(_fn: () => Promise<T>): Promise<T> {
    throw new Error('fleet-web: this action needs a terminal and cannot run from the dashboard')
  },
}

const HOSTS = new Map<CliLang, StartHost>()

/** Tests install a recording host; `null` drops it so the next call builds the real one. */
export function __setFleetHostForTest(lang: CliLang, host: StartHost | null): void {
  if (host) HOSTS.set(lang, host)
  else HOSTS.delete(lang)
}

/** Exported so sibling routes share the ONE host — building a second fires a second version check. */
export async function hostForFleet(lang: CliLang): Promise<StartHost> {
  return hostFor(lang)
}

/**
 * The small fleet slice used by Live Delivery. It deliberately stops at the host's already
 * memoized session rows: building FleetPayload also reads preferences, task names, baselines and
 * every presentation field needed by the full dashboard, although Live Delivery only needs the
 * row identity/state/parent relationship. Keeping this door beside hostForFleet makes it impossible
 * for the live route to accidentally grow a second fleet poller.
 */
export async function readLiveFleet(lang: CliLang): Promise<ControlSession[]> {
  const hub = await fleetSessionHub()
  const snapshot = hub.last()
  // LIVE.12S r2: rows younger than `LIVE_FLEET_MAX_STALE_MS` answer at once while ONE refresh runs behind
  // them (`live-fleet-plan.ts`) — the hub snapshot changes every poll, so keying the cache on it alone made
  // almost every Live read pay a full `host.sessions()` rebuild. Only this door is stale-tolerant.
  const plan = planLiveFleetRead({ lang, snapshot, nowMs: Date.now(), signature: liveRowsSignature(snapshot as SessionSnapshot | null), cache: liveFleetCache, inFlight: liveFleetInFlight })
  if (plan.kind === 'fresh') return liveFleetCache!.rows
  if (plan.kind === 'stale') {
    if (plan.refresh) void startLiveFleetBuild(lang, hub, snapshot).catch(() => { /* the next read retries */ })
    return liveFleetCache!.rows
  }
  if (plan.kind === 'join') return liveFleetInFlight!.promise
  return startLiveFleetBuild(lang, hub, snapshot)
}

async function startLiveFleetBuild(lang: CliLang, hub: SessionHub, snapshot: unknown): Promise<ControlSession[]> {
  const promise = (async () => {
    // LIVE.COLD-START: mapped off the hub's snapshot (`live-fleet-rows.ts`), never through `host.sessions()`,
    // whose repo facts and crash offer the Live never reads and which cost 6-8 s on the first read after a start.
    // `read()` is the same read `host.sessions()` made: it holds the hub's lease and answers a fresh tick at once.
    const read = await hub.read()
    const { loadNativeFleet } = await import('./native-fleet')
    const native = await loadNativeFleet(lang).catch(() => [])
    const rows = liveFleetRows(read, cliStrings(lang), native)
    // The rows are EXACTLY `read`'s, so its signature vouches for them (the r3/r4 straddle cannot happen here).
    liveFleetCache = { lang, snapshot: read, rows, atMs: Date.now(), signature: liveRowsSignature(read) }
    return rows
  })()
  liveFleetInFlight = { lang, snapshot, promise }
  try { return await promise } finally {
    if (liveFleetInFlight?.promise === promise) liveFleetInFlight = null
  }
}

let liveFleetCache: { lang: CliLang; snapshot: unknown; rows: ControlSession[]; atMs: number; signature: string | null } | null = null
let liveFleetInFlight: { lang: CliLang; snapshot: unknown; promise: Promise<ControlSession[]> } | null = null

/** How long one fleet snapshot serves every route that only needs to find a row in it. */
const SNAPSHOT_TTL_MS = 1_000

async function hostFor(lang: CliLang): Promise<StartHost> {
  const cached = HOSTS.get(lang)
  if (cached) return cached
  // Dynamic: `cli-start` reaches `@agentistics/tui/control`, which pulls in Ink and React. The HTTP
  // server must not carry that in its own import graph for the machines that never open this page.
  // See `fleet-profile.ts`: this import is one of the untested candidates for the cold `/api/fleet`
  // cost, split out from `createControlHost` so a profile run says which of the two it actually is.
  const importStart = performance.now()
  const { createControlHost } = await import('../cli-start')
  markFleetPhase('hostFor: import(cli-start)', importStart)
  const constructStart = performance.now()
  const host = createControlHost(lang, NO_TERMINAL)
  markFleetPhase('hostFor: createControlHost', constructStart)
  // ONE FLEET READ SERVES THE BURST THAT OPENS A SESSION.
  //
  // Clicking a row in the list fires several routes at once — the chat, the artifacts, the
  // subagents, the files — and every one of them needs the same thing from the fleet: WHICH ROW,
  // for its cwd, harness and conversation id. Each was paying a full `host.sessions()` for it, and
  // that walks every session and captures its pane: ~200 ms measured here, four times over, before
  // anything the person asked for is read. Reported as "quando eu clico em outra sessão... tem um
  // delay pra abrir, tá tudo local, deveria ser instantâneo" — and it is local; it was just being
  // read four times.
  //
  // So the snapshot is memoized for a moment. The window is deliberately far below the UI's own 5s
  // poll, so nothing anyone looks at gets slower to update: this only collapses calls that were
  // always going to be the same answer, made within the same gesture.
  //
  // Since the SessionHub (`session-hub.ts`), `host.sessions()` no longer POLLS — it maps the hub's last
  // snapshot. The memo is therefore also keyed on WHICH snapshot it mapped: a new hub tick (or a
  // `refresh()` after an act) is never answered with the mapping of the previous one, however recent.
  const cachedSessions = host.sessions
  if (cachedSessions) {
    let at = 0
    let mapped: unknown = undefined
    let inflight: ReturnType<typeof cachedSessions> | null = null
    host.sessions = () => {
      const now = Date.now()
      const current = lastHubSnapshot()
      // The IN-FLIGHT promise is shared too, not just the settled result: the burst arrives inside
      // one read, so a TTL alone would still start four of them.
      if (inflight && now - at < SNAPSHOT_TTL_MS && current === mapped) return inflight
      at = now
      mapped = current
      inflight = timeFleetPhase('host.sessions: map', () => cachedSessions.call(host))
      // A failed read must not be remembered as the answer for the next second.
      void inflight.catch(() => { inflight = null; at = 0 })
      return inflight
    }
  }
  // The hub is resolved with the host, so the memo above can key on its snapshot from the first call.
  await fleetSessionHub().catch(() => null)
  HOSTS.set(lang, host)
  return host
}

// ---------------------------------------------------------------------------
// The ONE poller (`session-hub.ts`), as this module reaches it.

let hubRef: SessionHub | null = null

/** The process's session hub. Through `cli-start` (dynamic: it carries Ink), resolved once. */
export async function fleetSessionHub(): Promise<SessionHub> {
  if (hubRef) return hubRef
  const { ensureSessionHub } = await import('../cli-start')
  const hub = await ensureSessionHub()
  if (!hubRef) {
    hubRef = hub
    // Passive: collect calibration while the existing fleet is ticking, without adding demand.
    hubRef.observe(snap => { void sampleHandoffQuotas(snap).catch(() => {}) })
  }
  return hubRef
}

/** The hub's last snapshot without waiting, or `undefined` before the hub exists. */
function lastHubSnapshot(): unknown {
  // The process hub too: the event producer builds it at boot, before any route here has asked.
  return (hubRef ?? processSessionHub())?.last() ?? undefined
}

/**
 * The fleet just changed under an act (a spawn, a kill, a sent prompt): poll NOW rather than at the next
 * tick, so every `/api/fleet/events` stream gets the change on the same push path as any tick, and a
 * one-shot reader right after the act is answered by a poll that started after it. Never awaited by the
 * act's own response, and never throws.
 */
export function kickFleet(id?: string): void {
  // The acted-on row's SCREEN is read on that poll even when its harness states its state
  // (`adapter-state.ts`): an act can change what only the frame shows (a mode, a dialog closing).
  if (id) forceRowScreen(id)
  void fleetSessionHub().then(h => h.refresh()).catch(() => {})
}

/** Only the two languages exist; anything else reads as English, as everywhere else. */
export function fleetLang(raw: string | null): CliLang {
  return raw === 'pt' ? 'pt' : 'en'
}

/**
 * The fleet, already shaped for the page.
 *
 * Never throws: a poll that failed comes back as the previous list plus a sentence, and a machine
 * with no session backend at all comes back as an empty list plus the reason. An empty list with no
 * reason would be a confident "nothing is running" from a machine that cannot tell — the same
 * defect `liveEmptyNotice` exists to prevent on the dashboard.
 */
export async function readFleet(lang: CliLang, view?: FleetViewRequest): Promise<FleetPayload> {
  const s = controlStrings(lang)
  const totalStart = performance.now()
  try {
    const host = await hostFor(lang)
    if (!host.sessions) return { sessions: [], rows: [], attention: 0, tasks: [], finishedTasks: [] }
    const source = await timeFleetPhase('readFleet: host.sessions()', () => host.sessions!())
    const fleet = { ...source, sessions: source.sessions.filter(s => s.harness !== 'agentistics' || nativeHarnessVisible(nativeExperimentalOn())) }
    const forgotten = (await readPreferences()).ui?.forgottenSessionRows
    if (Array.isArray(forgotten)) fleet.sessions = fleet.sessions.filter(r => !forgotten.includes(r.id))
    // Leaders get one low-noise handoff hint. It reads the RAW context numbers off the hub's
    // snapshot (the formatted `context` on a ControlSession is a label, not a count) and never holds
    // the fleet response open.
    // ONE pass at a time (OPEN-PERF): `readFleet` runs per frame key per hub tick, and overlapping
    // passes each re-read the registry for the same rows.
    if (!hintPass) hintPass = (async () => {
      const [registry, raw] = await Promise.all([readRegistry().catch(() => []), fleetSessionHub().then(h => h.read())])
      const titles = new Map(fleet.sessions.map(row => [row.id, fleetRow(row, s).title]))
      const byId = new Map(registry.map(row => [row.id, row]))
      const baseSamples = handoffBaseSamples(registry)
      const cutTokens = handoffCut(normalizeHandoffConfig((await readPreferences()).handoffConfig))
      const rows: HandoffHintRow[] = await Promise.all(hintCandidates(raw.sessions).map(async view => {
        const managed = byId.get(view.id)
        // HANDOFF.CALC: record this leader's context after its first ~15 calls — a sample of F.
        if (managed && managed.handoffBaseTokens === undefined && view.contextTokens !== undefined
          && isLeaderRow({ title: titles.get(view.id) ?? '', ...(managed.leader ? { leader: true } : {}) })
          && view.calls !== undefined && view.calls >= HANDOFF_RAMP_CALLS && view.calls <= HANDOFF_RAMP_CALLS + 10) {
          await patchSession(view.id, { handoffBaseTokens: view.contextTokens }).catch(() => false)
        }
        return {
          baseSamples, cutTokens,
          ...(view.calls !== undefined ? { calls: view.calls } : {}),
          id: view.id,
          title: titles.get(view.id) ?? '',
          ...(managed?.leader ? { leader: true } : {}),
          ...(managed?.handoffHintLevel !== undefined ? { hintedLevel: managed.handoffHintLevel } : {}),
          ...(managed?.handoffHintTokens !== undefined ? { hintedTokens: managed.handoffHintTokens } : {}),
          ...(view.contextTokens !== undefined ? { contextTokens: view.contextTokens } : {}),
          ...(view.contextWindow !== undefined ? { contextWindow: view.contextWindow } : {}),
          ...(view.model !== undefined ? { model: view.model } : {}),
          ...(view.turns !== undefined ? { turns: view.turns } : {}),
          ...(view.costUSD !== undefined ? { costUSD: view.costUSD } : {}),
          // No handoff-file lookup here: `sendHandoffHints` finds it for the one row it hints, and a
          // readdir + stat per fleet row per pass (1868 rows on the owner's machine) bought nothing.
          ...(view.cwd ? { cwd: view.cwd } : {}),
          ...(view.activity !== undefined ? { activity: view.activity, state: view.activity } : {}),
          ...((view.activity === 'working' || view.background) ? {
            workInFlight: [
              ...(view.activity === 'working' ? ['resposta principal'] : []),
              ...(view.background ? ['trabalho em segundo plano'] : []),
            ],
          } : {}),
        }
      }))
      await sendHandoffHints({
        deferUntil: HINT_DEFER,
        rows: async () => rows,
        prompt: async (id, text) => {
          const out = await runFleetAction(lang, { action: 'prompt', id, text, handoff: true })
          return { ok: out.ok }
        },
        hinted: async id => {
          const m = (await readRegistry().catch(() => [])).find(r => r.id === id)
          return { level: m?.handoffHintLevel ?? 0, ...(m?.handoffHintTokens !== undefined ? { tokens: m.handoffHintTokens } : {}) }
        },
        markHinted: (id, level, tokens) => patchSession(id, { handoffHintLevel: level, ...(tokens !== undefined ? { handoffHintTokens: tokens } : {}) }),
        ownerWaiting: id => ownerWaitingOn(id),
        awayNote: async id => {
          const { readPreferences } = await import('../preferences')
          const { awayHandoffNote, parseAwayState, sessionAwayState } = await import('@agentistics/core')
          const own = (await readRegistry().catch(() => [])).find(r => r.id === id)?.away
          return awayHandoffNote(sessionAwayState(parseAwayState((await readPreferences()).away), own, Date.now()), Date.now())
        },
      })
    })().catch(() => {}).finally(() => { hintPass = null })
    // Nay conversations are filed into "Nay › Ativas" / "Nay › Inativas" by whether they run. It
    // rides the fleet read because that is the one moment every state change is seen, and it never
    // holds the reply: a filing is a convenience, the fleet is what this route is for.
    void import('./nay-web').then(m => m.reconcileNayFolders(fleet.sessions)).catch(() => {})
    const tasks = host.sessionTasks ? await host.sessionTasks().catch(() => []) : []
    const finishedTasks = fleet.finishedTasks ?? []
    // A failed store read costs freshness, never the fleet: the fleet is what this route is for.
    const baseline = await fleetBaseline(true, async () => [...(await loadConsolidated()).values()], () => nativeExperimentalOn())
    return {
      historyLoading: fleet.historyLoading ?? false,
      sessions: fleet.sessions.map(row => fleetRow(row, s)),
      rows: fleet.sessions,
      attention: fleet.attention,
      ...(fleet.unavailable ? { unavailable: fleet.unavailable } : {}),
      tasks,
      finishedTasks: [...finishedTasks],
      // What FELL together, so a client can offer to reopen the lot — the cockpit's own grouping,
      // which errs toward excluding: a session with no evidence it was ever alive is never in it.
      ...(fleet.fell ? { fell: fleet.fell } : {}),
      // The arrangement is computed only when a caller asks for one. The dashboard does not, and
      // paying for a grouping nobody reads on every five-second poll is the kind of cost that never
      // shows up in one profile and always shows up in a battery.
      ...(view ? { view: arrangeFleet(fleet.sessions, view, s, finishedTasks) } : {}),
      ...(baseline ? { baseline } : {}),
    }
  } catch (e) {
    return {
      sessions: [],
      rows: [],
      attention: 0,
      unavailable: e instanceof Error ? e.message : String(e),
      tasks: [],
      finishedTasks: [],
    }
  } finally {
    markFleetPhase('readFleet: total', totalStart)
  }
}

/** F's samples: the newest leaders' context after their first ~15 calls (`handoffBaseTokens`). */
export function handoffBaseSamples(registry: readonly ManagedSession[], max = 10): number[] {
  return registry
    .filter(m => m.handoffBaseTokens !== undefined)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, max)
    .map(m => m.handoffBaseTokens!)
}

let hintPass: Promise<void> | null = null

/** Rows whose hint was skipped or failed, and until when (`sendHandoffHints`' retry window). */
const HINT_DEFER = new Map<string, number>()

/** The owner's latest message in this session has no reply yet (HANDOFF.RELAY's own reading). */
async function ownerWaitingOn(id: string): Promise<boolean> {
  const m = (await readRegistry().catch(() => [] as ManagedSession[])).find(r => r.id === id)
  if (!m) return false
  const { readSessionTurns } = await import('./handoff-relay-io')
  const { ownerWaitingFresh } = await import('./handoff-relay')
  const got = await readSessionTurns(m, { recent: true })
  return 'turns' in got && ownerWaitingFresh(got.turns)
}

/** The numbers behind the leader's handoff hint, for the future modal and API clients. */
export async function readHandoffWhy(lang: CliLang, id: string): Promise<ReturnType<typeof computeHandoffWhy> | null> {
  await hostFor(lang)
  const [raw, registry] = await Promise.all([fleetSessionHub().then(h => h.read()), readRegistry().catch(() => [])])
  const view = raw.sessions.find(row => row.id === id)
  if (!view) return null
  const managed = registry.find(row => row.id === id)
  const row: HandoffHintRow = {
    cutTokens: handoffCut(normalizeHandoffConfig((await readPreferences()).handoffConfig)),
    id,
    title: managed?.label ?? '',
    ...(managed?.leader ? { leader: true } : {}),
    ...(view.contextTokens !== undefined ? { contextTokens: view.contextTokens } : {}),
    ...(view.contextWindow !== undefined ? { contextWindow: view.contextWindow } : {}),
    ...(view.model !== undefined ? { model: view.model } : {}),
    ...(view.turns !== undefined ? { turns: view.turns } : {}),
    ...(view.costUSD !== undefined ? { costUSD: view.costUSD } : {}),
    ...(view.calls !== undefined ? { calls: view.calls } : {}),
    baseSamples: handoffBaseSamples(registry),
    ...(view.activity !== undefined ? { activity: view.activity, state: view.activity } : {}),
    ...((view.activity === 'working' || view.background) ? {
      workInFlight: [
        ...(view.activity === 'working' ? ['resposta principal'] : []),
        ...(view.background ? ['trabalho em segundo plano'] : []),
      ],
    } : {}),
  }
  const handoff = await findHandoffFile(view.cwd)
  return computeHandoffWhy(row, {
    model: view.model ?? managed?.model,
    ...(handoff ? { handoffPath: handoff.path, handoffBytes: handoff.bytes } : {}),
  })
}

/** Read-only panel: all screens consume this one contract; workers have no panel. */
const handoffQuotaSampler = createHandoffQuotaSampler()
let quotaSampling: Promise<Map<string, HandoffQuotaRate>> | undefined
let quotaSampleAt = -Infinity
let quotaRates = new Map<string, HandoffQuotaRate>()
let billedReplyCounts = new Map<string, number>()
let retainedRates: Record<string, HandoffQuotaRate> | undefined
/** Passive sampling is bounded to 30 seconds; open panels refresh the same calibration. */
async function sampleHandoffQuotas(raw: SessionSnapshot): Promise<Map<string, HandoffQuotaRate>> {
  if (quotaSampling) return quotaSampling
  if (Date.now() - quotaSampleAt < 30_000) return quotaRates
  quotaSampling = (async () => {
    const [registry, prefs, conversations, accountRegistry] = await Promise.all([readRegistry(), readPreferences(), loadConversations(), readAccounts()])
    const { planLimitsPayload, planAccountKey } = await import('../plan-limits')
    const limits = await planLimitsPayload(prefs.billing)
    const { engineIntegrations } = await import('../engine/load')
    const replies = await refreshArtifactReplies(await readBilledReplies(accountRegistry, registry, limits.limits), engineIntegrations(), accountRegistry, registry, limits.limits)
    billedReplyCounts = countBilledReplies(replies)
    retainedRates ??= await readQuotaRates()
    const before = JSON.stringify(retainedRates)
    const next = new Map<string, HandoffQuotaRate>()
    const byId = new Map(registry.map(m => [m.id, m]))
    for (const limit of limits.limits) {
      const key = planAccountKey(limit.harness, limit.account)
      const peers = raw.sessions.filter(v => {
        const m = byId.get(v.id)
        return v.harness === limit.harness && v.status !== 'closed' && v.activity !== 'exited'
          && handoffSessionLimit(limit.harness, m ?? {}, accountRegistry, limits.limits) === limit
      }).map(v => handoffMetrics({ ...v, title: '', conversationId: v.conversationId ?? byId.get(v.id)?.conversationId }, conversations))
      const fromWindow = windowQuotaRate(limit, replies, Date.now())
      const canSample = peers.length > 0 && peers.every(v => Number.isFinite(v.costUSD)) && Date.now() - limit.updatedAt <= 30 * 60_000
      const live = canSample ? handoffQuotaSampler.observe(key, {
        at: Date.now(), totalUSD: peers.reduce((sum, v) => sum + v.costUSD!, 0),
        population: peers.map(v => v.id).sort().join(','),
        fiveHour: limit.windows.find(w => w.kind === '5h'),
        week: limit.windows.find(w => w.kind === 'week'),
      }) : { fiveHourPctPerUSD: null, weekPctPerUSD: null }
      const rate = retainedQuotaRate(retainedQuotaRate(live, fromWindow), retainedRates[key])
      retainedRates[key] = rate
      next.set(key, {
        fiveHourPctPerUSD: limit.windows.some(w => w.kind === '5h') ? rate.fiveHourPctPerUSD : null,
        weekPctPerUSD: limit.windows.some(w => w.kind === 'week') ? rate.weekPctPerUSD : null,
      })
    }
    if (JSON.stringify(retainedRates) !== before) await saveQuotaRates(retainedRates)
    for (const key of quotaRates.keys()) if (!next.has(key)) handoffQuotaSampler.forget(key)
    quotaRates = next
    quotaSampleAt = Date.now()
    return next
  })()
  try { return await quotaSampling } finally { quotaSampling = undefined }
}
export async function readHandoffPanel(lang: CliLang, id: string, extraPercent?: number): Promise<import('@agentistics/core').HandoffPanel | null> {
  await hostFor(lang)
  const [raw, registry, prefs, accountRegistry] = await Promise.all([
    fleetSessionHub().then(h => h.read()), readRegistry().catch(() => [] as ManagedSession[]), readPreferences(), readAccounts(),
  ])
  const view = raw.sessions.find(r => r.id === id)
  const managed = registry.find(r => r.id === id)
  if (!view || !managed || view.status === 'closed' || view.activity === 'exited' || !isLeaderRow({ title: managed.label ?? '', leader: managed.leader })) return null
  const { computeHandoffPanel } = await import('./handoff-panel')
  const { planLimitsPayload } = await import('../plan-limits')
  const limits = await planLimitsPayload(prefs.billing)
  const accounts = limits.limits.filter(l => l.harness === view.harness)
  const limit = handoffSessionLimit(view.harness ?? managed.harness, managed, accountRegistry, limits.limits)
  const rates = await sampleHandoffQuotas(raw)
  const quota = { ...(limit ? rates.get(`${limit.harness}:${limit.account}`) : undefined),
    fiveHourPctPerUSD: limit ? rates.get(`${limit.harness}:${limit.account}`)?.fiveHourPctPerUSD ?? null : null,
    weekPctPerUSD: limit ? rates.get(`${limit.harness}:${limit.account}`)?.weekPctPerUSD ?? null : null,
    unavailableReason: !limit ? (accounts.length > 1 && !managed.accountId && !accountRegistry.bindings[`${view.harness}:`] ? 'account-unknown' : 'no-meter') as 'account-unknown' | 'no-meter'
      : !limit.windows.some(w => w.kind === '5h') || !limit.windows.some(w => w.kind === 'week') ? 'missing-window' as const
      : undefined,
  }
  const conversations = await loadConversations()
  const file = await findHandoffFile(view.cwd)
  const lifecycle = handoffLifecycleOf(registry, raw, managed)
  return computeHandoffPanel(handoffMetrics({
    harness: view.harness, conversationId: view.conversationId ?? managed.conversationId,
    id, title: managed.label ?? '', leader: true,
    contextTokens: view.contextTokens, contextWindow: view.contextWindow,
    model: view.model ?? managed.model, turns: view.turns, costUSD: view.costUSD, calls: view.calls || conversations.find(c => c.harness === view.harness && (c.sessionId === managed.conversationId || c.nativeId === managed.conversationId))?.calls || artifactReplyCounts.get(replyKey(view.harness ?? managed.harness, view.conversationId ?? managed.conversationId ?? '')) || billedReplyCounts.get(replyKey(view.harness ?? managed.harness, view.conversationId ?? managed.conversationId ?? '')),
    baseSamples: handoffBaseSamples(registry),
    ...(file ? { handoffPath: file.path, handoffBytes: file.bytes } : {}),
    workInFlight: [...(view.activity === 'working' ? ['main-response'] : []), ...(view.background ? ['background-work'] : [])],
  }, conversations), extraPercent !== undefined && Number.isInteger(extraPercent) && extraPercent >= 0 && extraPercent <= 100
    ? { ...normalizeHandoffConfig(prefs.handoffConfig), extraPercent } : prefs.handoffConfig, quota, Date.now(), lifecycle)
}

/** The lifecycle facts the panel and the second-request guard both read: the row, its successor, whether that successor is gone. */
function handoffLifecycleOf(registry: readonly ManagedSession[], raw: { sessions: readonly { id: string; status?: string; activity?: string }[]; unavailable?: unknown }, managed: ManagedSession): import('./handoff-panel').HandoffLifecycle {
  const successorId = managed.retire?.successorId ?? managed.handoffTo
  const successor = registry.find(r => r.id === successorId)
  const successorView = raw.sessions.find(r => r.id === successorId)
  // A successor may be born between the hub poll and the registry read. Allow its birth grace.
  const successorGone = !!successorId && !raw.unavailable && (successorView
    ? ['closed', 'lost', 'exited'].includes(successorView.status ?? '') || successorView.activity === 'exited'
    : !!successor && Date.now() > Date.parse(successor.createdAt) + 30_000)
  return { session: managed, successor, successorGone }
}

let handoffRawForTest: { sessions: readonly { id: string; status?: string; activity?: string }[]; unavailable?: unknown } | null = null
/** Test seam: the fleet snapshot the second-request guard reads (the real hub has no process behind a test's rows). */
export function __setHandoffRawForTest(raw: typeof handoffRawForTest): void { handoffRawForTest = raw }
/** J.7: the engine's one load line for the chips a message carries (null: none, a community build, or a 1.31 engine). */
async function enginePackLine(req: FleetActionRequest, lang: CliLang, sessionId: string = req.id): Promise<string | null> {
  const id = (p: unknown): p is string => typeof p === 'string' && /^[a-z0-9][a-z0-9-]{1,39}$/.test(p)
  const packs = Array.isArray(req.packs) && req.packs.length <= 8 && req.packs.every(id) ? req.packs : []
  const answer = req.packAnswer && id(req.packAnswer.packId) && typeof req.packAnswer.accepted === 'boolean' ? req.packAnswer : undefined
  if (packs.length === 0 && !answer) return null
  try {
    const load = await import('../engine/load')
    await load.loadEngine({ log: () => {} })
    const p = load.engine()?.packs
    if (!p) return null
    const l = lang === 'pt' ? 'pt' : 'en'
    // D1b: the engine records attached / declined for THIS session (no re-suggestion; `by: user` on the load)
    const lines = [
      answer ? p.userTurn(sessionId, { type: answer.accepted ? 'pack.accepted' : 'pack.declined', packId: answer.packId }, l) : null,
      packs.length ? p.userTurn(sessionId, { type: 'message', packs }, l) : null,
    ].filter((x): x is string => !!x)
    // J.7 P1: the card shows the answer, and the sent bubble shows chips instead of the load line (`packs-web.ts`).
    const pw = await import('./packs-web')
    if (answer) pw.noteAnswer(sessionId, answer.packId, answer.accepted)
    const line = lines.length ? lines.join('\n') : null
    if (line) pw.notePackLines(line, { packs, ...(answer ? { packAnswer: answer } : {}) })
    return line
  } catch { return null }
}
/** True when `id` is a leader whose hand-off already has a live successor: a second `handoff:true` prompt would start another. */
async function handoffAlreadyRunning(id: string): Promise<boolean> {
  const [registry, raw] = await Promise.all([readRegistry().catch(() => [] as ManagedSession[]), handoffRawForTest ?? fleetSessionHub().then(h => h.read()).catch(() => null)])
  const managed = registry.find(r => r.id === id)
  if (!managed) return false
  const { handoffRunning } = await import('./handoff-panel')
  return handoffRunning(handoffLifecycleOf(registry, raw ?? { sessions: [] }, managed), Date.now())
}

/**
 * PERF.SLOW: `GET /api/fleet`'s BODY, kept per (language, view) for as long as the hub's snapshot is the
 * same one. Every reader of this route (the web's fallback poll, VS Code, a bench, an assistant) used to
 * pay a whole-fleet view build and a ~0.2–0.8 MB serialization per request, while the facts underneath
 * change once per poll. The same rule as the events stream's frames (`fleetFrame`): keyed on the
 * snapshot the body was built from, so an act (`kickFleet` → a new poll) or the next tick replaces it,
 * and never older than one poll interval. A hit still READS the hub, which keeps its demand lease — a
 * reader served from here must not let the hub stop ticking under it.
 */
const BODIES = new Map<string, { snap: unknown; atMs: number; body: Promise<string> }>()
const BODY_MAX_AGE_MS = 5000

export async function readFleetBody(lang: CliLang, view?: FleetViewRequest): Promise<string> {
  const key = `${lang}|${JSON.stringify(view ?? null)}`
  const snap = lastHubSnapshot()
  const hit = BODIES.get(key)
  if (hit && snap !== undefined && hit.snap === snap && Date.now() - hit.atMs <= BODY_MAX_AGE_MS) {
    void fleetSessionHub().then(h => h.read()).catch(() => {})
    return hit.body
  }
  // Polling is an established public contract for VS Code, MCP, scripts, and older web clients:
  // keep the full `sessions` + `rows` answer here. The compact catalogue is stream-only.
  const entry = { snap, atMs: Date.now(), body: readFleet(lang, view).then(p => JSON.stringify(p)) }
  if (!BODIES.has(key) && BODIES.size >= MAX_FRAME_KEYS) BODIES.delete(BODIES.keys().next().value as string)
  BODIES.set(key, entry)
  // Keyed on the snapshot the body maps: read AFTER `readFleet`, which may itself have polled. A body
  // built while the hub had no snapshot (or that failed) is never reused.
  void entry.body.then(() => { entry.snap = lastHubSnapshot() }, () => { if (BODIES.get(key) === entry) BODIES.delete(key) })
  return entry.body
}

// ---------------------------------------------------------------------------
// The session list PUSHED (`fleet-events.ts`).

/** One frame per (language, view, closed window), rebuilt only when the hub has a new snapshot. */
const FRAMES = new Map<string, { snap: unknown; frame: Promise<FleetFrame> }>()
const MAX_FRAME_KEYS = 16

function fleetFrame(lang: CliLang, view: FleetViewRequest | undefined, closedLimit: number): Promise<FleetFrame> {
  const key = `${lang}|${closedLimit}|${JSON.stringify(view ?? null)}`
  const snap = lastHubSnapshot()
  const hit = FRAMES.get(key)
  if (hit && snap !== undefined && hit.snap === snap) return hit.frame
  const frame = readFleet(lang, view).then(p => buildFleetFrame(p, closedLimit))
  if (!FRAMES.has(key) && FRAMES.size >= MAX_FRAME_KEYS) FRAMES.delete(FRAMES.keys().next().value as string)
  // Keyed on the snapshot the frame will map: read AFTER `readFleet`, which may itself have polled.
  const entry = { snap, frame }
  FRAMES.set(key, entry)
  void frame.then(() => { entry.snap = lastHubSnapshot() }, () => { if (FRAMES.get(key) === entry) FRAMES.delete(key) })
  return frame
}

/** Opt-in compact GET shares the exact frame and version with the stream. */
export async function readCompactFleet(lang: CliLang, view: FleetViewRequest | undefined, closedLimit: number): Promise<Record<string, unknown>> {
  return compactGetBody(await fleetFrame(lang, view, closedLimit))
}

/** Minimal full-fleet identity graph for MCP parent resolution. */
export async function readFleetLinks(lang: CliLang): Promise<Record<string, unknown>> {
  const { rows } = await readFleet(lang)
  return { format: 'links-v1', rows: rows.map(r => ({ id: r.id, conversationId: r.conversationId, title: r.title, parentSessionId: r.parentSessionId, parentConversationId: r.parentConversationId })) }
}

/**
 * `GET /api/fleet/events` — the snapshot, then row deltas on every hub tick. `null` past the stream cap
 * (the client keeps polling `/api/fleet`). Holding the stream keeps the hub ticking; closing it lets the
 * hub stop when nothing else wants it.
 */
export async function openFleetEvents(
  lang: CliLang,
  view: FleetViewRequest | undefined,
  closedLimit: number,
  signal: AbortSignal,
): Promise<Response | null> {
  await hostFor(lang)
  const hub = await fleetSessionHub()
  return fleetEventsResponse({
    frame: () => fleetFrame(lang, view, closedLimit),
    onTick: cb => hub.subscribe(() => cb()),
  }, signal)
}

/** `GET /api/fleet/closed` — one page of the closed rows the stream did not send, most recent first. */
export async function readClosedFleet(lang: CliLang, offset: number, limit: number): Promise<ReturnType<typeof closedPage>> {
  const page = closedPage(await readFleet(lang), offset, limit)
  const rawSessions = page.sessions.map((session, i) => {
    const row = page.rows[i]!
    return compactFleetSession(session, row)
  })
  const { sessions, verbCatalog } = compactFleetRows(rawSessions)
  return { total: page.total, sessions, verbCatalog, rows: undefined } as unknown as ReturnType<typeof closedPage>
}

/** The sender of a typed prompt, when it is another session (`session-message.ts`). Empty for a person's composer. */
export interface PromptOrigin { from?: string; kind?: string }

/**
 * Perform one verb on one row — through the host, so every refusal the cockpit makes is made here.
 *
 * `resume` is the exception in shape rather than in principle: the host's reopen takes the
 * CONVERSATION and the directory, not the row id, so the row is looked up in the very fleet the
 * page was shown. A row whose reopen target cannot be resolved is refused by name rather than
 * spawning a session against a guess.
 */
/**
 * `sent` is who typed the prompt and as what, for the last-message record. A SERVER-side argument on purpose: it is
 * never read from the request body, so a browser cannot call its own message a notice.
 */
export function runFleetAction(lang: CliLang, req: FleetActionRequest & { action: Exclude<FleetActionRequest['action'], 'kill'> }, sent?: PromptOrigin, access?: { localShell?: boolean }): Promise<FleetActionResponse>
/** Anything that may be a `kill` states WHY the session ends — said by the SERVER's caller, never read from the request body. */
export function runFleetAction(lang: CliLang, req: FleetActionRequest, endReason: KillEndReason, access?: { localShell?: boolean }): Promise<FleetActionResponse>
export async function runFleetAction(
  lang: CliLang,
  req: FleetActionRequest,
  endReasonOrSent?: KillEndReason | PromptOrigin,
  /** The request's host powers, from the SERVER's exposure — never from the body. Without localShell only structured transports start. */
  access: { localShell?: boolean } = {},
): Promise<FleetActionResponse> {
  // A kill's reason is a string; a prompt's origin is an object. The overloads keep each to its own verb.
  const endReason = typeof endReasonOrSent === 'string' ? endReasonOrSent : undefined
  const sent = typeof endReasonOrSent === 'object' && endReasonOrSent !== null ? endReasonOrSent : {}
  try {
    const ownerComposer = req.messageId && (await import('../flows/owner-message')).isOwnerComposerRequest(req)
    const out = req.action === 'prompt' && req.messageId && ownerComposer && !sent.from && !req.handoff && !req.packAnswer
      ? await promptOutbox.submit(req, lang, access.localShell !== false,
        async explicit => {
          // Never let a replay invoke promptSession's ended-row resume or answer a dialog.
          const host = await hostFor(lang)
          const row = (await host.sessions?.())?.sessions.find(r => r.id === req.id)
          return promptEligibility({ external: isExternalRowId(req.id), explicit, row, running: sessionRunning,
            conversationId: row ? conversationOfRow(row) : '' })
        },
        () => runFleetActionOnce(lang, req, endReason, sent, access, true))
      : await runFleetActionOnce(lang, req, endReason, sent, access)
    if (!out || typeof out.ok !== 'boolean') throw new Error('Session action returned no result')
    // Every verb that worked changed something a row shows (a state, a label, a dialog that closed).
    if (out.ok) kickFleet(req.id)
    return out
  } catch (error) {
    return sessionActionError(lang, req.action, req.id, error)
  }
}

const promptOutbox = createPromptOutbox(join(AGENTISTICS_DATA_DIR, 'prompt-outbox'))
const restoredPromptProjections = new Set<string>()
/** Rebuild the display queue from durable ACK records after a restart or a failed projection write. */
export async function restorePromptOutboxProjection(ids: readonly string[], conversationId: string): Promise<void> {
  try { await promptOutbox.learnConversation(ids, conversationId) } catch { /* recovery bytes remain untouched */ }
  for (const entry of promptOutbox.confirmedFor(ids, conversationId, id => restoredPromptProjections.has(`${id}:${conversationId}`))) {
    const key = `${entry.messageId}:${conversationId}`
    const req = entry.request!
    recordPrompt(conversationId || req.id, req.text!, entry.confirmedAt ?? entry.at, req.packs)
    restoredPromptProjections.add(key)
  }
}
let drainingPrompts = false
/** Only never-attempted messages may drain automatically. The route's current policy is checked by the caller. */
export async function drainPromptOutbox(localShell: boolean): Promise<void> {
  if (drainingPrompts) return
  drainingPrompts = true
  try {
    const work = Promise.allSettled(promptOutbox.queued().map(async entry => {
      if ((await readPreferences()).chatEnabled === false || (entry.localShell && !localShell)) return
      // The outbox stores only prompts (`promptOutbox.submit` rebuilds every request as one), never a kill.
      await runFleetAction(entry.lang, entry.request! as FleetActionRequest & { action: Exclude<FleetActionRequest['action'], 'kill'> }, {}, { localShell: entry.localShell && localShell })
    }))
    // A hung pane must not hold every other row's recovery pass. Active IDs still join the same job.
    await withDeadline(work, 5000, () => {})
  } finally { drainingPrompts = false }
}

async function runFleetActionOnce(
  lang: CliLang,
  req: FleetActionRequest,
  endReason: KillEndReason | undefined,
  origin: PromptOrigin,
  access: { localShell?: boolean },
  sameSessionOnly = false,
): Promise<FleetActionResponse> {
  const s = controlStrings(lang)
  const host = await hostFor(lang)
  const text = (req.text ?? '').trim()
  /*
   * `ids` ARRIVES FROM A BROWSER, so its SHAPE is checked here and nowhere else.
   *
   * The route reads the whole body as a `FleetActionRequest`; a declared type is not a parse. A
   * bare string would iterate as CHARACTERS in the group planners, quietly turning one id into
   * dozens of one-letter ones — the planners would reject every one of them, so the failure is a
   * confusing report rather than an unsafe act, but a confusing report is what people file bugs
   * about. `undefined` survives as `undefined`: for `reopenFell` that means THE WHOLE GROUP, and
   * collapsing it into an empty array would silently turn "reopen them all" into "reopen nothing".
   */
  const ids = Array.isArray(req.ids)
    ? req.ids.filter((v): v is string => typeof v === 'string' && v.length > 0)
    : undefined

  switch (req.action) {
    case 'approve': {
      // A multi-question form's step buttons: no option is picked, the form moves (`stepDialog`).
      if (req.step === 'next' || req.step === 'back') {
        if (!host.stepDialog) return { ok: false, message: s.sessionsNoHost }
        return host.stepDialog(req.id, req.step)
      }
      if (!host.answerSession) return { ok: false, message: s.sessionsNoHost }
      // `text` rides along for the FREE-TEXT option, where picking is only the first of three
      // steps — see `answerSession`. Every other option ignores it.
      //
      // AN ANSWER'S ATTACHMENTS ARE DELIBERATELY NOT RECORDED HERE. A free-text answer lands in the
      // transcript as a pure `tool_result` under an `AskUserQuestion` — nobody's turn, and never a
      // marker turn — so a record stamped for it matches no marker, sits inside the WINDOW of the
      // next actual marker turn, and forces that turn's count to disagree with its own markers:
      // a turn that would otherwise resolve draws a chip instead. It also cost a background fleet
      // read on every text answer for a record nothing could ever use.
      // A declared type is not a parse: only a list of finite numbers is passed on.
      const choices = Array.isArray(req.choices) && req.choices.every(c => typeof c === 'number' && Number.isFinite(c))
        ? req.choices : undefined
      const answered = await host.answerSession(req.id, req.choice, req.text ?? '', choices)
      // The engine's attention producer learns the wait ended HERE, with the option index (never its
      // label) — carried on the next confirmed transition out of `waiting-approval` (`fleet-hub.ts`).
      if (answered.ok && typeof req.choice === 'number') {
        const { fleetHub } = await import('../engine/fleet-hub')
        fleetHub.noteAnswered(req.id, req.choice)
      }
      return answered
    }
    case 'prompt': {
      if (!host.promptSession) return { ok: false, message: s.sessionsNoHost }
      let taskNote: string | undefined
      let ownerNote: string | undefined
      if (req.asTask !== undefined) {
        if (access.localShell === false) return { ok: false, message: 'Task registration requires localShell.' }
        const { registerComposerTask } = await import('../flows/composer-task')
        const registered = await registerComposerTask(req, lang)
        if (!registered.ok) return registered
        taskNote = registered.note
        ownerNote = registered.ownerNote
      }
      // EXT.OPEN: an EXTERNAL row has no pane to type into. The first write CONTINUES its conversation
      // here (`external-continue.ts`): asked once, then the existing takeover ends the process and the
      // same id is resumed with this message as its first prompt.
      if (isExternalRowId(req.id)) return continueExternal(lang, req, text)
      // A second hand-off request while the first has a live successor would start another successor. While it is only
      // `preparing` the request can still be repeated — that is how an ignoring leader is asked again.
      if (req.handoff === true && await handoffAlreadyRunning(req.id)) return { ok: false, message: s.sessionsHandoffRunning }
      // J.7: chips attached → the engine's ONE load line in front (ids only; the engine knows which exist). The
      // person's own text is what `recordComposerMessage` records, so the bubble shows the chips, not this line.
      const packLine = await enginePackLine(req, lang)
      const noted = taskNote ? `${text}\n\n[agentistics · ${taskNote}]` : text
      const deliveredText = packLine ? `${packLine}\n${noted}` : noted
      // Taken BEFORE the message is typed, so the record can never be stamped later than the turn
      // the harness writes for it — the resolver refuses a record from after the turn it is asked
      // about, and a submit that waits on the pane takes hundreds of milliseconds.
      const sentAtMs = Date.now()
      // Runs only on a CONFIRMED delivery (now or late, see the race below). Besides the display
      // queue it records the composer fingerprint, so the chat shows this turn as the person's own
      // message even when the harness stored it as a paste (`recordComposerMessage`).
      const record = async () => {
        // The common CONFIRMED send path: web, TUI and late acknowledgements all record the request once.
        try {
          const m = await import('../flows/owner-message')
          if (req.asTask === undefined) await m.emitOwnerMessage(req, m.defaultOwnerMessageDeps(), { at: new Date(sentAtMs).toISOString() })
        } catch { console.warn('[owner-request] confirmed message could not be recorded; check the official request flows') }
        if (req.handoff === true) await patchSession(req.id, { handoffRequestedAt: new Date(sentAtMs).toISOString() })
        // FLUXO.AVISOS: the newest message typed INTO this session (host op `ultima-mensagem-sessao`).
        // It CARRIES the sender and kind: this entry is newer than the one `session-message` noted, so a bare
        // one here would erase `notice` and the receiver would read "needs you" again.
        try { (await import('./last-message')).noteMessageTo(req.id, sentAtMs, origin) } catch { /* a view, never the record */ }
        await recordComposerMessage(req.id, text)
        if (taskNote || packLine) await recordComposerMessage(req.id, deliveredText)
        const project = async () => {
          try {
            const row = (await host.sessions?.())?.sessions.find(r => r.id === req.id || r.conversationId === req.id)
            const conv = row ? conversationOfRow(row) : ''
            // No link yet (codex, gemini, kimi, antigravity before their first message is claimed):
            // hold the echo (and any attachment record) under the ROW id; `readSessionChat` migrates the echo and reads the record under both keys once the link lands.
            // PACKS.BALAO-PENDENTE: the chips ride the pending entry (ids only) so an unread bubble shows them too.
            const packs = packLine ? (await import('./packs-web')).packIdsOfLine(packLine) : []
            if (conv) {
              await recordComposerMessage(conv, text)
              if (taskNote || packLine) await recordComposerMessage(conv, deliveredText)
              recordPrompt(conv, text, Date.now(), packs)
            } else if (row) recordPrompt(row.id, text, Date.now(), packs)
            const carried = attachmentMessageOf(conv || row?.id || '', sentAtMs, text)
            if (carried) await recordAttachmentMessage(carried)
          } catch { /* the message went; the queue is a view of it, not the record */ }
          const { wakeChat } = await import('./chat-stream')
          wakeChat(req.id)
        }
        if (req.messageId) await project()
        else void project()
      }
      // THE RESPONSE IS NOT HELD FOR A SLOW PANE. `promptSession` is a chain of tmux spawns under
      // the pane's write lock; past `PROMPT_ACK_MS` the keys are in flight, so the browser is told
      // the message was accepted and a LATE failure is raised as a notification instead.
      const delivery = host.promptSession(req.id, deliveredText, { ...access, ...(sameSessionOnly ? { sameSessionOnly: true } : {}) })
      // Durable clients keep the record until the host ACK, even if HTTP disconnects meanwhile.
      if (req.messageId) {
        const out = await delivery
        if (out.ok) await record()
        return out.ok && ownerNote ? { ...out, message: ownerNote } : out
      }
      const raced = await withDeadline(delivery, PROMPT_ACK_MS, late => {
        if ('value' in late && late.value.ok) { void record(); return }
        const message = 'value' in late ? late.value.message : (lang === 'pt' ? 'A mensagem não foi entregue.' : 'The message was not delivered.')
        void import('../sse').then(m => m.broadcastNotification({ type: 'error', title: 'Message not delivered', message })).catch(() => {})
      })
      if (!raced.settled) {
        // The write continues after this acknowledgement. Preserve navigation for a prompt sent
        // through an ended row even when delivery is slower than the acknowledgement deadline.
        let redirectedId: string | undefined
        try {
          const row = (await readRegistry()).find(r => r.id === req.id)
          if (row?.conversationId) {
            const [{ resolveBackend }, { liveConversationHolders }, { conversationHeldBy }] = await Promise.all([
              import('./index'), import('./live-claims'), import('./conversation-claim'),
            ])
            const holder = conversationHeldBy(await liveConversationHolders(await resolveBackend()), row.conversationId, req.id)
            if (holder?.kind === 'managed') redirectedId = holder.id
          }
        } catch { /* delivery still owns the outcome and reports a late failure above */ }
        return { ok: true, message: ownerNote ?? (lang === 'pt' ? 'Mensagem enviada.' : 'Message sent.'), ...(redirectedId ? { id: redirectedId } : {}) }
      }
      const out = raced.value
      if (out.ok) await record()
      return out.ok && ownerNote ? { ...out, message: ownerNote } : out
    }
    case 'cycleMode':
      if (!host.cycleSessionMode) return { ok: false, message: s.sessionsNoHost }
      return await host.cycleSessionMode(req.id, text || undefined)
    case 'setMode':
      if (!host.setSessionMode) return { ok: false, message: s.sessionsNoHost }
      return await host.setSessionMode(req.id, text)
    case 'setModel':
      if (!host.setSessionModel) return { ok: false, message: s.sessionsNoHost }
      return await host.setSessionModel(req.id, text)
    case 'rename':
      if (!host.renameSession) return { ok: false, message: s.sessionsNoHost }
      return await host.renameSession(req.id, text)
    case 'note':
      if (!host.noteSession) return { ok: false, message: s.sessionsNoHost }
      return await host.noteSession(req.id, text)
    case 'task':
      if (!host.taskSession) return { ok: false, message: s.sessionsNoHost }
      return await host.taskSession(req.id, text)
    case 'forget': {
      // Forget the row only: neither transcript deletion nor process termination needs to succeed.
      const row = (await host.sessions?.())?.sessions.find(r => r.id === req.id)
      if (!row || row.harness === 'agentistics') return { ok: false, message: s.sessionsRowGone }
      if (!fleetRow(row, s).verbs.some(v => v.action === 'forget' && v.enabled)) return { ok: false, message: s.sessionsForgetLive }
      await updatePreferences(cur => ({ ui: { ...cur.ui, forgottenSessionRows: [...new Set([
        ...(Array.isArray(cur.ui?.forgottenSessionRows) ? cur.ui.forgottenSessionRows.filter((v): v is string => typeof v === 'string') : []), req.id,
      ])] } }))
      BODIES.clear(); FRAMES.clear()
      return { ok: true, message: lang === 'pt' ? 'Sessão removida da lista.' : 'Session removed from list.' }
    }
    case 'kill':
      if (isExternalRowId(req.id)) {
        const row = (await host.sessions?.())?.sessions.find(r => r.id === req.id)
        if (!row || row.pid === undefined) return { ok: false, message: s.sessionsRowGone }
        const { endExternalProcess } = await import('./external-end')
        const ok = await endExternalProcess(row.pid)
        const name = row.title || row.project || req.id
        return { ok, message: ok ? cliStrings(lang).sessKilled(name) : cliStrings(lang).sessKillUnconfirmed(name) }
      }
      if (!host.killSession) return { ok: false, message: s.sessionsNoHost }
      // The overloads make a reason mandatory; this only answers a caller that lied to them.
      if (!endReason) throw new Error('a kill must say why the session ends')
      return await host.killSession(req.id, req.force === true, endReason, access)
    // Only a NATIVE session has a store to archive or delete from (`native-fleet.ts`); any other id is
    // refused in words rather than reaching a host verb that does not exist.
    case 'archive':
    case 'delete': {
      const { isNativeSessionId, runNativeVerb } = await import('./native-fleet')
      if (!isNativeSessionId(req.id)) return { ok: false, message: s.sessionsNativeOnly }
      return await runNativeVerb(req.id, req.action, lang)
    }
    case 'rewind': {
      if (!host.rewindSession) return { ok: false, message: s.sessionsNoHost }
      // The prompt is the ANCHOR, compared against the harness's own menu row by row — not an index,
      // which the harness's list (it scrolls, and a queued turn can join it) cannot be trusted to keep.
      const raw = req.text ?? ''
      if (!raw.trim()) return { ok: false, message: s.sessionsNoHost }
      const occ = Number.isInteger(req.occurrence) && (req.occurrence ?? 0) >= 0 ? req.occurrence! : 0
      // J.7: a message sent with chips opens with the engine's load line in the harness, so THAT line is the anchor
      // (the client counts `occurrence` among messages with the same chips — `promptHistory.ts`).
      const packIds = Array.isArray(req.packs) && req.packs.length <= 8 && req.packs.every(p => typeof p === 'string') ? req.packs : []
      let anchor = raw
      if (packIds.length > 0) {
        const [pw, load] = await Promise.all([import('./packs-web'), import('../engine/load')])
        anchor = pw.packRewindAnchor(packIds, lang === 'pt' ? 'pt' : 'en', pw.packTurnBook().entries(), load.engine()?.packs) ?? raw
      }
      return await host.rewindSession(req.id, anchor, occ)
    }
    case 'sendNow': {
      if (!host.sendQueuedNow) return { ok: false, message: s.sessionsNoHost }
      return await host.sendQueuedNow(req.id, access)
    }
    case 'terminal':
      if (!host.openInTerminal) return { ok: false, message: s.sessionsNoHost }
      return await host.openInTerminal(req.id)
    case 'fork':
      if (!host.forkSession) return { ok: false, message: s.sessionsNoHost }
      {
        const out = await host.forkSession(req.id, req.callerVerified === true, req.force === true, access)
        // The memory gate refused: the browser offers "start anyway" (re-sent with `force: true`), taking the queue entry off first.
        return out.memoryRefusal ? { ...out, memoryBudget: true as const, ...(out.memoryRefusal.queuedId ? { queuedId: out.memoryRefusal.queuedId } : {}) } : out
      }
    case 'structured':
      if (!host.backToStructured) return { ok: false, message: s.sessionsNoHost }
      return await host.backToStructured(req.id, access)
    case 'interrupt': {
      // Only meaningful on a session that is actually doing something: pressing Escape into an idle
      // prompt closes whatever the harness has open, which is not what "stop" means.
      if (!host.interruptSession) return { ok: false, message: s.sessionsNoHost }
      return await host.interruptSession(req.id)
    }
    /**
     * Acts on the GROUP that fell together, not on a row. `ids` can only NARROW that group: the
     * server computes it with `planCrashGroup` and `selectFell` intersects, so a caller naming
     * arbitrary ids resurrects nothing — which is what the older "the caller names nothing" rule
     * was protecting, kept by construction rather than by refusing to listen.
     *
     * ABSENT is the whole group (the cockpit's `R`); an EMPTY ARRAY is nothing. Never collapsed.
     */
    case 'reopenFell':
      if (!host.reopenFell) return { ok: false, message: s.sessionsNoHost }
      // PLAN.ACCOUNTS D3: the verified caller reaches every spawn of the group, like `resume`.
      {
        const { accountRefusal, ...out } = await host.reopenFell(ids, { ...access, ...(req.callerVerified === true ? { callerVerified: true } : {}) })
        return { ...out, ...(accountRefusal ? { code: accountRefusal } : {}) }
      }
    /**
     * ONE PROMPT, SEVERAL SESSIONS. The ids narrow the fleet's own live rows, and every send still
     * goes through `promptSession`, which re-reads that session's screen as it types — see
     * `broadcastPrompt`. Nothing here bypasses a single-session rule.
     */
    case 'broadcast':
      if (!host.broadcastPrompt) return { ok: false, message: s.sessionsNoHost }
      return await host.broadcastPrompt(ids ?? [], text, req.confirm === true, access)
    // The one action whose subject is a NAME rather than a row: a task is not a session.
    case 'deleteTask':
      if (!host.deleteTask) return { ok: false, message: s.sessionsNoHost }
      if (!text) return { ok: false, message: s.taskNone }
      return await host.deleteTask(text)
    /*
     * The two TASK verbs — `openTask` and `finishTask` — used to be handled here and are GONE from
     * the wire entirely, not merely hidden. They were standing verbs about a DELIVERY on a row
     * about a SESSION, and the browser now answers both questions where they belong: finishing is
     * asked at the moment a session is STOPPED and written through `/api/tasks`, which is where a
     * delivery's status lives; reopening a whole task is `agentop session open`.
     *
     * Removing the ids rather than the buttons is what makes it true: a hidden button is not a
     * closed door.
     */
    case 'resume': {
      if (!host.resumeSession || !host.sessions) return { ok: false, message: s.sessionsNoHost }
      // Read from the fleet rather than trusted from the browser: the reopen target is a
      // conversation id and a directory, and taking either from a request body would let a caller
      // start an assistant anywhere on this machine.
      const fleet = await host.sessions()
      const row = fleet.sessions.find(r => r.id === req.id)
      // TWO DIFFERENT FACTS, and collapsing them sent people to the wrong place.
      //
      // `sessionsReopenNone` says "nothing on this machine resolves this row" — a statement about
      // the CONVERSATION, and the honest answer when the row is here and has no reopen target. It
      // was also being given when the row was simply GONE from the list, which happens routinely:
      // `claimResume` hands each conversation to at most one row, so reopening one closed row can
      // drop a sibling that was showing the same conversation, and any list a person is looking at
      // is up to one poll old. Measured on a real fleet of 326: a row whose `resume` was ENABLED in
      // the list refused on the click, with a sentence that reads as "this conversation is lost".
      //
      // A stale row is RECOVERABLE — refresh and the list is right — so it gets its own sentence
      // saying so. Reported as "reabro as sessões pela UI e elas não reabrem".
      if (!row) return { ok: false, message: s.sessionsRowGone }
      if (!row.resume) return { ok: false, message: s.sessionsReopenNone }
      const out = await host.resumeSession({
        localShell: access.localShell,
        sessionId: row.resume.sessionId,
        harness: row.harness,
        cwd: row.cwd,
        // The user's own name wins over the conversation's derived one — the same precedence the
        // cockpit's reopen applies, or a reopen renames the row back to whatever the transcript
        // called it and undoes the rename every time.
        label: row.named ? row.title : row.resume.title,
        // Only a MANAGED row is replaced: an external process's id is synthetic and a closed
        // conversation's is the harness's own, so retiring either would name a registry row that
        // does not exist.
        ...(row.actionable ? { replaces: row.id } : {}),
        // A reopen pressed in the browser is a web-born spawn of that conversation: structured again
        // where the harness has a driver (and the flag is on); terminal fallback requires localShell.
        origin: 'web',
        attach: false,
        // PLAN.ACCOUNTS D3: a verified agent may not reopen a row whose account is off for agents.
        ...(req.callerVerified === true ? { callerVerified: true } : {}),
        // "Reopen anyway", confirmed by the person after the memory gate refused (`memoryBudget` below).
        ...(req.force === true ? { force: true } : {}),
      })
      if (!out) throw new Error('resumeSession returned no result')
      // THE NEW ID TRAVELS. A reopen mints a new managed row and retires the old one, so a caller
      // that stays on the id it asked about is looking at a dead session — which is exactly how
      // "reopen does nothing" was reported, on an action the server had performed correctly.
      return {
        ok: out.ok, message: out.message, ...(out.id ? { id: out.id } : {}), ...(out.accountRefusal ? { code: out.accountRefusal } : {}),
        ...(!out.ok && out.admission ? { memoryBudget: true as const } : {}),
      }
    }
    default:
      // The body is untrusted JSON, even though TypeScript names a closed action union.
      return { ok: false, message: lang === 'pt' ? 'Esta ação de sessão não é suportada. Atualize a página e tente novamente.' : 'This session action is not supported. Refresh the page and try again.' }
  }
}

// ---------------------------------------------------------------------------
// Attaching, and starting something new.
//
// Both are the SAME indirection as the two above: the host answers, and this module carries the
// answer over the wire. Neither adds a rule.

/** Everything a client needs to enter a session in a terminal IT owns. */
export interface FleetAttachTicket {
  /** The command, already split. Run it with the caller's own stdio — nothing here spawns it. */
  argv: string[]
  /** The REAL detach keystroke, read from the backend, never assumed to be `Ctrl-b`. */
  detachHint: string
  /** What is being attached to, for the sentence printed on the way in. */
  label: string
}

/**
 * What it takes to attach to one session, or `null` when this machine cannot attach to it.
 *
 * Returned rather than PERFORMED, exactly as it is for the cockpit — and for the same reason, one
 * step further out: attaching needs a real tty, and an HTTP server has none to give. A client with
 * a terminal of its own (the VS Code extension's integrated terminal, a shell) runs the argv; a
 * client without one (a browser tab) has the row's `attachCommand` to copy instead.
 *
 * The DETACH KEY travels with it because it is the one fact the user cannot recover alone: a tmux
 * prefix they rebound makes a guessed hint actively wrong, and someone who cannot get out is
 * stranded in a buffer that hides their shell.
 */
export async function readAttachTicket(
  lang: CliLang,
  id: string,
): Promise<FleetAttachTicket | null> {
  const host = await hostFor(lang)
  if (!host.attachSession || !host.sessions) return null

  // SCOPE, checked here and not left to the backend. `attachSession` composes the command from the
  // id it is given — it does not ask whether that session exists — so an id off the wire came back
  // as a perfectly well-formed ticket for nothing, and the client opened a terminal that printed
  // `no such session` and sat there. The same check `/api/fleet/stream` makes for the same reason:
  // the row must be one this machine manages AND be running, or there is nothing to attach TO. An
  // external row is refused on `actionable`: agentop did not start it, so it owns no pane to enter.
  const fleet = await host.sessions()
  const row = fleet.sessions.find(r => r.id === id)
  if (!row || !row.actionable || !sessionRunning(row)) return null

  const ticket = await host.attachSession(id)
  if (!ticket) return null
  return { argv: [...ticket.argv], detachHint: ticket.detachHint, label: ticket.label }
}

/** What the skills picker is handed for one session. */
export interface FleetSkills {
  skills: HarnessSkill[]
  /**
   * Why the list is empty — a harness with no verified command, or a row this machine cannot name.
   * Absent when the list is genuinely just empty, which is a different fact and reads differently.
   */
  reason?: string
}

/**
 * The skills for ONE session, resolved from the row's own harness and cwd.
 *
 * SCOPE IS CHECKED FIRST, like `readAttachTicket`: an unknown id must not be answered with a
 * plausible list assembled from this server's own home directory. `readHarnessSkills` is given the
 * ROW's cwd, so a project's own `.claude/skills` is the project the session is actually in.
 *
 * Never throws — the picker's whole job is to save typing, and it must not be the thing that takes
 * the composer's menu down.
 */
export async function readFleetSkills(lang: CliLang, id: string): Promise<FleetSkills> {
  const s = controlStrings(lang)
  try {
    const host = await hostFor(lang)
    if (!host.sessions) return { skills: [], reason: s.sessionsNoHost }
    const fleet = await host.sessions()
    const row = fleet.sessions.find(r => r.id === id || r.conversationId === id)
    if (!row) {
      return {
        skills: [],
        reason: lang === 'pt'
          ? 'Esta máquina não conhece essa sessão.'
          : 'This machine does not know that session.',
      }
    }
    const reason = skillsReason(row.harness, lang === 'pt' ? 'pt' : 'en')
    if (reason) return { skills: [], reason }
    return { skills: await readHarnessSkills(row.harness, row.cwd) }
  } catch (e) {
    return { skills: [], reason: e instanceof Error ? e.message : String(e) }
  }
}

/**
 * ONE skill, with its own text.
 *
 * The panel lists skills and can now OPEN one, which means showing the `SKILL.md` behind it. The
 * request names the SKILL, never a path: the name is resolved back through the very list the panel
 * was given, so the only files this can ever open are ones `readHarnessSkills` already found. A
 * path from a client is not narrowed here, it is never accepted.
 */
export async function readFleetSkillBody(
  lang: CliLang, id: string, name: string,
): Promise<
  | { ok: true; name: string; description: string; scope: string; text: string; truncated: boolean }
  | { ok: false; message: string }
> {
  const pt = lang === 'pt'
  const list = await readFleetSkills(lang, id)
  if (list.reason && list.skills.length === 0) return { ok: false, message: list.reason }
  const skill = list.skills.find(sk => sk.name === name)
  if (!skill) {
    return {
      ok: false,
      message: pt
        ? 'Essa skill não está entre as que esta sessão pode invocar.'
        : 'That skill is not among the ones this session can invoke.',
    }
  }
  const MAX = 64 * 1024
  try {
    const { readFile } = await import('node:fs/promises')
    const raw = await readFile(skill.path, 'utf8')
    const truncated = raw.length > MAX
    return {
      ok: true,
      name: skill.name,
      description: skill.description,
      scope: skill.scope,
      text: truncated ? raw.slice(0, MAX) : raw,
      truncated,
    }
  } catch {
    return {
      ok: false,
      message: pt
        ? 'O arquivo dessa skill não pôde ser lido.'
        : 'That skill’s file could not be read.',
    }
  }
}

/**
 * The pull requests of the repository a session is working in.
 *
 * Resolved against the SESSION's directory, never the server's: a machine running agentop for
 * something else would otherwise be asked about agentop.
 */
/**
 * Facts about the CONVERSATION behind a row that only its transcript can answer.
 *
 * Today: how many times it has been compacted. Asked for on the session's stats card, beside the
 * context gauge, because they answer the same question from two sides — the gauge says how full
 * this window is, the count says how many windows came before it.
 *
 * `compactions` is ABSENT rather than zero whenever it could not be established: a row with no
 * linked conversation, a transcript not on this machine, a file that would not read. The card says
 * which; a confident `0` would read as a conversation that has never been compacted.
 */
/** PURE. The card's sentence for a harness that records no compactions (`HARNESS_CAPABILITIES.compaction` false). */
export function compactionAbsent(harness: string, pt: boolean): string {
  const name = (HARNESS_LABELS as Record<string, string>)[harness] ?? harness
  return pt ? `${name} não registra compactações da conversa.` : `${name} does not record conversation compactions.`
}

export async function readConversationFacts(
  lang: CliLang, id: string,
): Promise<{ compactions?: number; unavailable?: string }> {
  const pt = lang === 'pt'
  const host = await hostFor(lang)
  if (!host.sessions) return { unavailable: controlStrings(lang).sessionsNoHost }
  const fleet = await host.sessions()
  const row = fleet.sessions.find(r => r.id === id || r.conversationId === id)
  if (!row?.conversationId) {
    return {
      unavailable: row?.conversationBlind ?? (pt
        ? 'Esta sessão ainda não tem uma conversa vinculada.'
        : 'This session has no linked conversation yet.'),
    }
  }
  // Only a harness that RECORDS compactions has a count to read (`HARNESS_CAPABILITIES.compaction`:
  // Claude alone). Every other one used to fall into the Claude transcript lookup below and answer
  // "the transcript was not found on this machine" — false of an OpenCode session, whose conversation
  // is right there in opencode.db (QA OPENCODE.COMPLETO item 4).
  const capability = (HARNESS_CAPABILITIES as Record<string, { compaction?: boolean } | undefined>)[row.harness ?? '']
  if (capability && !capability.compaction) {
    return { unavailable: compactionAbsent(row.harness ?? '', pt) }
  }
  const { countCompactions, resolveClaudeTranscriptAnyAccount } = await import('./chat-tail')
  const path = await resolveClaudeTranscriptAnyAccount(row.cwd, row.conversationId).catch(() => null)
  if (!path) {
    return {
      unavailable: pt
        ? 'A transcrição desta conversa não foi encontrada nesta máquina.'
        : 'This conversation’s transcript was not found on this machine.',
    }
  }
  const n = await countCompactions(path)
  if (n === null) {
    return {
      unavailable: pt ? 'Não foi possível ler a transcrição.' : 'The transcript could not be read.',
    }
  }
  return { compactions: n }
}

export async function readFleetPullRequests(
  lang: CliLang, id: string,
): Promise<{ pulls: unknown[]; limit?: number; unavailable?: string; detail?: string }> {
  const pt = lang === 'pt'
  const host = await hostFor(lang)
  if (!host.sessions) return { pulls: [], unavailable: 'no-repo' }
  const fleet = await host.sessions()
  const row = fleet.sessions.find(r => r.id === id || r.conversationId === id)
  if (!row?.cwd) {
    return {
      pulls: [],
      unavailable: 'no-repo',
      detail: pt
        ? 'Esta sessão não tem uma pasta registrada.'
        : 'This session has no recorded folder.',
    }
  }
  const { readPullRequests } = await import('./github-prs')
  const out = await readPullRequests(row.cwd)
  return {
    pulls: out.pulls,
    // The cap the read actually used. This reply is built FIELD BY FIELD rather than spread, which
    // is right — it is the boundary between a module's shape and the wire — but it means a new
    // field is on the wire only once it is named HERE. `limit` was added to `PrList` and to the
    // browser's type and forgotten in this object, so the caption could never claim the window and
    // said the same sentence for four pull requests and for thirty.
    ...(out.limit !== undefined ? { limit: out.limit } : {}),
    ...(out.unavailable ? { unavailable: out.unavailable } : {}),
    ...(out.detail ? { detail: out.detail } : {}),
  }
}

/** The questions a start EARNS, and the places it could happen — the wizard, as data. */
/** What a search that could not run answers: no rows, and no claim about how many there are. */
const EMPTY_PROJECT_SEARCH: ProjectSearchResult = {
  options: [],
  totals: { repo: 0, worktree: 0, project: 0, folder: 0 },
}

export interface FleetNewOptions {
  /**
   * Derived by the host from the spawn specs, so a harness with no spec is ABSENT rather than
   * offered and failing — the same rule the cockpit's wizard and the CLI already follow.
   */
  harnesses: {
    id: string
    label: string
    /** Suggestions to OFFER, never a validation list — see `planFleetSpawn`. */
    modelSuggestions: string[]
    /**
     * The same ids, each with the NAME the harness itself prints — `harnessModels.ts`, which
     * carries the command that established every pair. Empty exactly where `modelSuggestions` is.
     *
     * Both fields travel because they answer different questions and one of them is on the wire
     * already: `modelSuggestions` is what a client SENDS, `models` is what a person READS. A client
     * on an older build keeps working off the first and simply prints ids.
     */
    models: ModelOption[]
    /**
     * Where `models` came from — `model-catalog.ts`. `cli`: the harness's own list (the account's
     * real set). `table`: the verified fallback, which cannot name every id the CLI accepts. Optional
     * so a client reading an older server still parses; absent reads as `table`.
     */
    modelsSource?: 'cli' | 'table'
    /** Account selected by the same routing rule as a new session, or null for the default root. */
    modelsAccount?: string | null
    /** The picker must also accept a typed id — true exactly when the list is the table. */
    modelFreeText?: boolean
    /**
     * What this CLI uses when no `--model` is passed, and ONLY where the CLI publishes it. Absent
     * for every harness today — see the defaults block in `spawn-spec.ts`. A client renders the
     * name when it is here and its own "the assistant's default" when it is not; it may never
     * invent one.
     */
    defaultModel?: string
    supportsModel: boolean
    /** A genuine closed enum, printed by the CLI itself. Empty means it has no effort flag. */
    efforts: string[]
    /** The effort used when none is passed, under exactly `defaultModel`'s rule. */
    defaultEffort?: string
    /** MODE.EVERYWHERE — the permission modes a session of it can start in here; absent = default only. */
    modes?: CanonicalMode[]
  }[]
  /** Ranked places, from the LOCAL store — so the picker answers with no network and a cold cache.
   *  CAPPED per kind: what fits on screen, never how many there are. See `projectTotals`. */
  projects: {
    path: string; label: string; repo?: string; detail: string; source: string
    /** True only for a LINKED worktree — never its own main checkout. See `ProjectKind`. */
    worktree?: boolean
  }[]
  /**
   * How many places of each kind MATCHED, before the cap — the number the tabs carry.
   *
   * Optional so a client reading an older server still parses; absent means "this server does not
   * say", and the wizard then counts its rows and stops claiming a total it cannot know.
   */
  projectTotals?: Record<ProjectKind, number>
  /** True while a configured disk is being indexed in the background. */
  projectIndexing?: boolean
  /** Progress for each configured disk; present while and after indexing for the wizard note. */
  projectIndexProgress?: { root: string; visited: number; queued: number; candidates: number; complete: boolean }[]
  projectDisks?: { id: string; label: string; letter?: string; install: boolean; count: number }[]
  projectDisk?: string
  /** Where "Novo projeto" creates a folder by default (`exists: false` = made along with the project). */
  newProjectParent?: { path: string; exists: boolean }
  /** The tasks that already exist here, so filing the new session is a pick, not a spelling test. */
  tasks: string[]
  /**
   * This machine cannot start sessions at all (no backend on this platform, or a host that does not
   * implement it). Said in words: an empty harness list on its own reads as a broken wizard.
   */
  unavailable?: string
}

/**
 * The wizard's own data. Never throws — a machine that cannot answer says so in a sentence, and an
 * empty list is only ever a real "there is nothing here".
 */
/** How long the wizard waits on anything but the harness list itself. */
const NEW_OPTIONS_BUDGET_MS = 3_000

export async function readNewOptions(lang: CliLang, query: string, disk?: string, account?: string, accountHarness?: string): Promise<FleetNewOptions> {
  const s = controlStrings(lang)
  try {
    const host = await hostFor(lang)
    if (!host.startableHarnesses || !host.spawnSession) {
      return { harnesses: [], projects: [], tasks: [], unavailable: s.sessionsNoHost }
    }
    const { readHarnessDefaults } = await import('./harness-defaults')
    type Defaults = Awaited<ReturnType<typeof readHarnessDefaults>>
    const [harnesses, projects, tasks, newParent] = await Promise.all([
      bounded(host.startableHarnesses(), NEW_OPTIONS_BUDGET_MS * 2, [] as Awaited<ReturnType<NonNullable<typeof host.startableHarnesses>>>),
      host.searchProjects
        ? bounded(host.searchProjects(query, disk), NEW_OPTIONS_BUDGET_MS, EMPTY_PROJECT_SEARCH)
        : Promise.resolve(EMPTY_PROJECT_SEARCH),
      host.sessionTasks ? bounded(host.sessionTasks(), NEW_OPTIONS_BUDGET_MS, []) : Promise.resolve([]),
      import('./project-source').then(m => bounded(m.newProjectParent(lang === 'pt'), NEW_OPTIONS_BUDGET_MS, undefined)).catch(() => undefined),
    ])
    // What each CLI will actually do here with no flags, read from THIS MACHINE's own settings
    // files. `spawn-spec.ts` publishes none — no CLI prints its default in `--help` — but the
    // picker offering "Default" without naming it is naming a thing without naming it, which is
    // what was reported. Never a guess: an unreadable file or a missing key yields nothing and the
    // picker keeps its plain "Default". See `harness-defaults.ts`.
    const configured = new Map(await Promise.all(harnesses.map(async h =>
      [h.id, await bounded(readHarnessDefaults(h.id as HarnessId), NEW_OPTIONS_BUDGET_MS, {} as Defaults)] as const,
    )))
    // The models each harness offers HERE — its own list where it publishes one, the verified
    // table where it does not. Never waits on a command (`agy models` goes to the network).
    const { accountModelCatalog } = await import('../model-catalog')
    const catalogs = new Map(await Promise.all(HARNESS_ORDER.map(async id =>
      [id, await bounded(accountModelCatalog(id, id === accountHarness ? account : undefined), NEW_OPTIONS_BUDGET_MS, undefined)] as const,
    )))
    // An EMPTY list with a reason is a fault the wizard must say out loud — see `harnessNotice`.
    const notice = harnesses.length === 0 ? host.harnessNotice?.() : undefined
    // Harnesses with an official one-click installer stay listed (greyed, with Install) when missing.
    const labels: Record<string, string> = { claude: HARNESS_LABELS.claude, codex: HARNESS_LABELS.codex, gemini: HARNESS_LABELS.gemini, copilot: HARNESS_LABELS.copilot }
    type NewHarness = { id: string; label: string; modelSuggestions: string[]; supportsModel: boolean; efforts: string[]; installed?: boolean; defaultModel?: string; defaultModelStale?: true; defaultEffort?: string; modes?: CanonicalMode[] }
    const missing: NewHarness[] = Object.keys(labels).filter(id => !harnesses.some(h => h.id === id)).map(id => ({
      id, label: labels[id]!, modelSuggestions: [], supportsModel: false, efforts: [], installed: false,
    }))
    const visibleHarnesses: NewHarness[] = [...harnesses as NewHarness[], ...missing]
    return {
      ...(notice ? { unavailable: notice } : {}),
      harnesses: visibleHarnesses.map(h => {
        const here = configured.get(h.id) ?? {}
        // The tool's own published default outranks the machine's, on the rare day one publishes
        // one: it is a fact about every machine, where this is a fact about ours.
        const defaultModel = h.defaultModel ?? here.model
        const defaultEffort = h.defaultEffort ?? here.effort
        return {
          id: h.id,
          label: h.label,
          ...catalogFields(h.modelSuggestions, catalogs.get(h.id as HarnessId), { harness: h.id, keep: defaultModel }),
          ...(catalogs.get(h.id as HarnessId) ? { modelsAccount: catalogs.get(h.id as HarnessId)!.account } : {}),
          ...(defaultModel ? { defaultModel } : {}),
          ...(here.modelStale && !h.defaultModel ? { defaultModelStale: true as const } : {}),
          supportsModel: h.supportsModel,
          efforts: [...h.efforts],
          ...(h.installed === false ? { installed: false } : { installed: true }),
          ...(defaultEffort ? { defaultEffort } : {}),
          ...(h.modes && h.modes.length > 1 ? { modes: [...h.modes] } : {}),
        }
      }),
      projects: projects.options.map(p => ({
        path: p.path,
        label: p.label,
        ...(p.repo ? { repo: p.repo } : {}),
        detail: p.detail,
        source: p.source,
        ...(p.worktree ? { worktree: true } : {}),
      })),
      /**
       * HOW MANY of each kind matched, which is NOT how many rows came back.
       *
       * The rows are capped per kind so a tab can never be emptied by another kind's budget; the
       * tabs then counted the rows and read `12 · 12 · 12` on a machine with twenty repositories.
       * A cap shown as a count is a number that can never be anything but the cap.
       */
      projectTotals: projects.totals,
      ...(projects.indexing ? { projectIndexing: true } : {}),
      ...(projects.indexProgress ? { projectIndexProgress: projects.indexProgress } : {}),
      ...(projects.disks ? { projectDisks: projects.disks } : {}),
      ...(disk !== undefined ? { projectDisk: disk } : {}),
      ...(newParent ? { newProjectParent: newParent } : {}),
      tasks,
    }
  } catch (e) {
    return {
      harnesses: [],
      projects: [],
      tasks: [],
      unavailable: e instanceof Error ? e.message : String(e),
    }
  }
}

export interface FleetSpawnResponse {
  ok: boolean
  /** Already localized, and always present. */
  message: string
  /** 1.20 — the update the harness's own version asks for, when that is why the start was refused. */
  action?: { kind: 'update-harness'; harness: string; need: string } | { kind: 'connect-provider'; harness: string }
  /** RES.1 — refused by the memory gate and queued; it starts by itself when room frees. */
  queued?: { id: string; position: number }
  /** The id of the session that was started, so the caller can attach to the very one it created. */
  id?: string
  /**
   * Present ONLY on `ok: false` when this was refused by the memory budget — or (PLAN.ACCOUNTS D3) by
   * the account check, whose code `index.ts` answers as 403/409/422 (`spawnAccountStatus`). Every
   * other refusal (an unknown harness, a relative path, …) is `ok: false` with `message` alone.
   * `code` is fixed so a client can tell this refusal apart from every other one without parsing
   * `message`; `refusal` is the DATA behind it, so a client can offer "start anyway" (re-post with
   * `force: true`) without composing its own sentence. `index.ts` answers this shape with HTTP 409.
   * See `spawn-admission.ts`'s `AdmissionRefusalBody`.
   */
  code?: 'memory_budget' | 'harness_out_of_scope' | SpawnAccountRefusal
  /** Set with `code: 'harness_out_of_scope'`: the harness that was asked for. */
  harness?: string
  refusal?: AdmissionRefusal
  /**
   * `ok: true` and this is set exactly when the request carried `force: true` and the budget had, in
   * fact, refused — so the caller knows this session exists ONLY because it insisted. `note` is the
   * sentence saying what was overridden, kept separate from `message` ("session X started") for the
   * same reason `SpawnSessionResult` keeps them separate on the host side.
   */
  overridden?: boolean
  note?: string
}

/**
 * Start one session on this machine.
 *
 * This is the one fleet call that takes a DIRECTORY from the request rather than reading it off a
 * row — `resume` above refuses to, and says why. The difference is the question being asked:
 * reopening names an existing conversation, so a directory in the body could only ever contradict
 * it, while STARTING is the act of choosing where work happens and has nothing else to read it
 * from. The power that comes with it is real and is bounded by exposure rather than by wording:
 * `capability-guard.ts` maps this route to `localChat`; the server-only localShell context forbids
 * terminal fallback on public, through every spawn and recovery path.
 *
 * The request is read by the pure `planFleetSpawn` against the harnesses THIS host says it can
 * start, so the checks the wizard makes by construction are made here explicitly, and the refusal
 * is a sentence naming the offending value. Nothing is repaired: a request asking for a model on a
 * harness with no model flag is refused rather than started without it, because a session that is
 * not the one asked for is worse than no session.
 *
 * `attach` is forced false by the plan and cannot be requested: this process has no tty to hand
 * over. A caller that wants to enter what it started asks `readAttachTicket` for the id that comes
 * back here.
 */
export async function runFleetSpawn(
  lang: CliLang,
  body: FleetSpawnBody,
  /** In-process only (never read from a request body): engine-api 1.31 — the OWNER's own session an engine opens, see `SpawnSessionRequest.ownerSession`. */
  extra?: { ownerSession?: SpawnSessionRequest['ownerSession']; localShell?: boolean; services?: Services; profile?: RuntimeProfile },
): Promise<FleetSpawnResponse> {
  // SESSAO.PROVISIONAMENTO-VISIVEL — every browser spawn is timed step by step (`provision-trace.ts`).
  return withProvisionTrace(
    { origin: 'web', ...(typeof body.harness === 'string' ? { harness: body.harness } : {}) },
    () => runFleetSpawnTraced(lang, body, extra),
    out => out.ok,
  )
}

async function runFleetSpawnTraced(
  lang: CliLang,
  body: FleetSpawnBody,
  extra?: { ownerSession?: SpawnSessionRequest['ownerSession']; localShell?: boolean; services?: Services; profile?: RuntimeProfile },
): Promise<FleetSpawnResponse> {
  const s = controlStrings(lang)
  // E-PUB-1: the runtime's harness list gates EVERY start (`/api/fleet/new`, Nay, a hand-off), at the
  // one function they all pass through — the route checks it too, this is the layer that cannot be skipped.
  if (harnessOutOfScope(body.harness, extra?.services, extra?.profile)) {
    const asked = typeof body.harness === 'string' ? body.harness : ''
    return {
      ok: false, code: 'harness_out_of_scope', harness: asked,
      message: lang === 'pt'
        ? `Este servidor não inicia o assistente "${asked}": só os do seu perfil de execução.`
        : `This server does not start the "${asked}" assistant: only the ones its runtime profile serves.`,
    }
  }
  const host = await hostFor(lang)
  if (!host.spawnSession || !host.startableHarnesses) return { ok: false, message: s.sessionsNoHost }

  // PLAN.ACCOUNTS D3 — the registry/flag/router context, read once (the router only when the asked
  // harness has several accounts and none was named).
  const { spawnAccountContext } = await import('./spawn-account-io')
  // CONTA.AUTO (B) — a leader hand-off that names no account takes the router's account with room, never the predecessor's
  // while it is limit-blocked (`spawn-account-io.ts` `handoffAccountChoice`); an explicit account wins.
  if (body.handoff === true && body.account === undefined && typeof body.parent === 'string' && body.parent && typeof body.harness === 'string') {
    const { handoffAccountChoice } = await import('./spawn-account-io')
    const { readRegistry } = await import('./registry')
    const predecessor = (await readRegistry().catch(() => [])).find(r => r.id === body.parent)
    const pick = await handoffAccountChoice({ harness: body.harness as HarnessId, ...(predecessor ? { predecessor } : {}), agentCaller: body.callerVerified === true })
    if (pick) {
      body = { ...body, account: pick.id }
      if (!pick.room) {
        const { broadcastNotification } = await import('../sse')
        broadcastNotification({
          type: 'warning', code: 'account.handoff_no_room', meta: { id: String(body.parent) },
          title: lang === 'pt' ? 'Passagem sem conta com folga' : 'Hand-off with no account that has room',
          message: lang === 'pt' ? 'Nenhuma conta tem folga agora: a passagem do líder abriu na conta com a janela que reabre primeiro, nunca na conta limitada do antecessor.' : 'No account has room right now: the leader hand-off opened on the account whose window reopens first, never on the predecessor\'s limit-blocked one.',
        })
      }
    }
  }
  const asked = HARNESS_ORDER.filter(h => h === body.harness && body.account === undefined)
  const decision = planFleetSpawn(body, await host.startableHarnesses(), await spawnAccountContext(asked))
  provisionMark('account', 'harnesses + account context')
  // A harness refused as unknown because the host's PATH reaches NO assistant at all is the PATH's
  // fault, and "no spawn spec for it here" would send someone looking for a bug in agentop.
  const blindNotice = !decision.ok && decision.reason === 'unknown_harness' ? host.harnessNotice?.() : undefined
  if (blindNotice) return { ok: false, message: blindNotice }
  if (!decision.ok) {
    const detail = decision.detail ?? ''
    const message =
      decision.reason === 'unknown_harness' ? s.spawnUnknownHarness(detail)
      : decision.reason === 'cwd_missing' ? s.spawnCwdMissing
      : decision.reason === 'cwd_relative' ? s.spawnCwdRelative(detail)
      : decision.reason === 'unknown_effort' ? s.spawnUnknownEffort(detail)
      : decision.reason === 'unknown_mode' ? s.spawnUnknownMode(detail)
      : decision.reason === 'bad_away' ? (lang === 'pt' ? `"away" aceita true, false ou "inherit", não "${detail}".` : `"away" takes true, false or "inherit", not "${detail}".`)
      : isAccountRefusal(decision.reason) ? await (await import('./spawn-account-io')).spawnRefusalText({ reason: decision.reason, detail, lang: lang === 'pt' ? 'pt' : 'en', agentCaller: body.callerVerified === true, harness: body.harness as HarnessId })
      : s.spawnModelUnsupported(detail)
    return { ok: false, message, ...(isAccountRefusal(decision.reason) ? { code: decision.reason } : {}) }
  }

  // F2.0: born in the browser — with `adapter-chat` on and a ready driver it runs structured.
  const out = await host.spawnSession({ ...decision.plan, origin: 'web', localShell: extra?.localShell, ...(extra?.ownerSession ? { ownerSession: extra.ownerSession } : {}) })
  if (out.ok) kickFleet()
  return spawnResponse(out, lang)
}

/** The browser's answer for a finished spawn. Pure, so the wording rules are testable without a host. */
export function spawnResponse(out: SpawnSessionResult, lang: CliLang): FleetSpawnResponse {
  return {
    ok: out.ok,
    // A refusal is a reason, never the CLI's "Started <name> in the background" status line that can ride on its tail.
    message: out.ok ? out.message : startFailureSentence(out.message, lang === 'pt' ? 'pt' : 'en') || out.message,
    ...(out.id ? { id: out.id } : {}),
    // Flattened rather than nested — `out.admission` is `{code, refusal, message}` and this
    // response already carries its own `message`, so nesting it again would give the client two
    // routes to the same sentence.
    ...(out.admission ? { code: out.admission.code, refusal: out.admission.refusal } : {}),
    // The host's final account recheck (a root removed after planning) keeps its code too.
    ...(out.accountRefusal ? { code: out.accountRefusal } : {}),
    ...(out.overridden ? { overridden: true as const, note: out.note } : {}),
    ...(out.queued ? { queued: out.queued } : {}),
    // What the surface can OFFER next (the harness's own version refused the start: update it in one click).
    ...(!out.ok && out.action ? { action: out.action } : {}),
  }
}

/**
 * Read one artifact of ONE session.
 *
 * SCOPE IS CHECKED FIRST, exactly as `readAttachTicket` checks it: an unknown id must not be
 * answered with a file assembled from anything this server happens to have. And the ALLOWLIST is
 * REBUILT here from the session's own transcript — the browser's list is not sent and would not be
 * believed if it were. A client asking for a path is asking a question; the answer comes from what
 * the session actually did on this machine.
 *
 * A row with NO `cwd` is refused in its own sentence rather than passed on with an empty one. The
 * containment gate is the whole second half of the rule, and a session whose folder was never
 * recorded gives it nothing to contain against — handing `''` down would resolve to an
 * `unreadable`, whose sentence ("it may have been moved or deleted") describes something else
 * entirely.
 */
export async function readFleetArtifact(
  lang: CliLang,
  id: string,
  path: string,
): Promise<ArtifactResponse> {
  const host = await hostFor(lang)
  if (!host.sessions) return { ok: false, message: controlStrings(lang).sessionsNoHost }

  const fleet = await host.sessions()
  const row = fleet.sessions.find(r => r.id === id || r.conversationId === id)
  if (!row) {
    return {
      ok: false,
      message: lang === 'pt'
        ? 'Essa sessão não está na lista desta máquina.'
        : 'That session is not in this machine’s list.',
    }
  }
  if (!row.cwd) {
    return {
      ok: false,
      message: lang === 'pt'
        ? 'Esta sessão não tem uma pasta registrada, então não há contra o que resolver um caminho.'
        : 'This session has no recorded folder, so there is nothing to resolve a path against.',
    }
  }

  const { readSessionChat } = await import('./chat-web')
  const chat = await readSessionChat(host, lang, row.id)
  // The allowlist is resolved against the session's own directory, because a shell write is
  // recorded AS WRITTEN and after a `cd` that is relative. Both forms are admitted: the browser
  // asks with whichever string the transcript gave it.
  const { resolveArtifactPath } = await import('./artifact-list')
  const raw = artifactPathsFromTurns(chat.turns)
  const allowed = [...new Set(raw.flatMap(p => {
    const r = resolveArtifactPath(p, row.cwd!)
    return r ? [p, r] : [p]
  }))]
  const { readArtifact } = await import('./artifact-web')
  const asked = resolveArtifactPath(path, row.cwd) ?? path
  return await readArtifact(lang, row.cwd, allowed, allowed.includes(path) ? asked : path)
}

/**
 * The BYTES of one media file a session produced — a screenshot, a diagram, a PDF.
 *
 * A second route rather than a flag on `/api/fleet/file`, because that one answers JSON with text
 * in it and deliberately refuses binaries. This one answers the file.
 *
 * IT REUSES THE SAME ALLOWLIST, and that is the whole safety of it: the path must be one this
 * session actually wrote, resolved inside the session's own directory, symlinks and all — the exact
 * `planArtifactRead` the text route goes through. What is added here is a CONTENT decision
 * (`artifact-media.ts`), and it is a closed table: an extension it does not know is refused rather
 * than served as `application/octet-stream`, or this becomes a general download for anything a
 * session ever touched.
 */
export async function readFleetArtifactMedia(
  lang: CliLang, id: string, path: string,
): Promise<
  | { ok: true; bytes: Uint8Array; mime: string; name: string }
  | { ok: false; message: string; status: number }
> {
  const { mediaTypeFor, MAX_MEDIA_BYTES, REFUSED_EXT, extensionOf } = await import('./artifact-media')
  const pt = lang === 'pt'
  const type = mediaTypeFor(path)
  if (!type) {
    const refused = REFUSED_EXT.has(extensionOf(path))
    return {
      ok: false, status: 415,
      message: refused
        ? (pt
          ? 'Esse formato pode carregar script, então não é exibido aqui. Abra o arquivo pela aba de arquivos.'
          : 'That format can carry script, so it is not displayed here. Open it from the files tab.')
        : (pt
          ? 'Esse arquivo não é uma imagem nem um PDF.'
          : 'That file is not an image or a PDF.'),
    }
  }

  const host = await hostFor(lang)
  if (!host.sessions) return { ok: false, status: 404, message: controlStrings(lang).sessionsNoHost }
  const fleet = await host.sessions()
  const row = fleet.sessions.find(r => r.id === id || r.conversationId === id)
  if (!row?.cwd) {
    return {
      ok: false, status: 404,
      message: pt
        ? 'Essa sessão não está na lista desta máquina, ou não tem uma pasta registrada.'
        : 'That session is not in this machine’s list, or has no recorded folder.',
    }
  }

  const { readSessionChat } = await import('./chat-web')
  const chat = await readSessionChat(host, lang, row.id)
  const { resolveArtifactPath } = await import('./artifact-list')
  const { realpath } = await import('node:fs/promises')
  const real = async (p: string): Promise<string | null> => {
    try { return await realpath(p) } catch { return null }
  }
  /**
   * RESOLVED, LIKE THE TEXT ROUTE. This used to hand `planArtifactRead` lexical paths — the same
   * string as both `named` and `real` — which is exactly the shape that turns the escape gate off:
   * a file inside the cwd that is a link to somewhere else was served without anything following
   * the link. The pure module now takes both forms per entry so a caller cannot make that mistake
   * silently; this is the caller that was making it.
   */
  const cwdReal = await real(row.cwd)
  if (cwdReal === null) {
    return { ok: false, status: 404, message: pt ? 'Não é um arquivo.' : 'Not a file.' }
  }
  const { planArtifactRead } = await import('./artifact-file')
  const allowed: AllowedArtifact[] = []
  for (const raw of artifactPathsFromTurns(chat.turns)) {
    const named = resolveArtifactPath(raw, cwdReal)
    if (!named) continue
    const r = await real(raw)
    if (r !== null) allowed.push({ named, real: r })
  }
  const askedReal = await real(resolveArtifactPath(path, cwdReal) ?? path)
  const plan = planArtifactRead({ path: askedReal ?? '', cwd: cwdReal, allowed })
  if (!plan.ok) {
    return {
      ok: false, status: 403,
      message: pt
        ? 'Esse arquivo não está entre os que esta sessão escreveu.'
        : 'That file is not among the ones this session wrote.',
    }
  }

  const { stat, readFile } = await import('node:fs/promises')
  try {
    const st = await stat(plan.path)
    if (!st.isFile()) return { ok: false, status: 404, message: pt ? 'Não é um arquivo.' : 'Not a file.' }
    if (st.size > MAX_MEDIA_BYTES) {
      return {
        ok: false, status: 413,
        message: pt
          ? 'Esse arquivo é grande demais para ser exibido aqui.'
          : 'That file is too large to display here.',
      }
    }
    const buf = await readFile(plan.path)
    return {
      ok: true, bytes: new Uint8Array(buf), mime: type.mime,
      name: plan.path.split('/').pop() ?? 'file',
    }
  } catch {
    return {
      ok: false, status: 404,
      message: pt ? 'Esse arquivo não está mais no disco.' : 'That file is no longer on disk.',
    }
  }
}

/**
 * The bytes of a file this session VIEWED (or wrote) — the gallery's "viewed by the session" tile.
 * The allowlist is the session's own transcript, looked up HERE, never taken from the query; every
 * other rule is `viewed-file.ts`'s. "No longer on disk" is said only when the file really is gone.
 */
export async function readFleetViewedMedia(
  lang: CliLang, id: string, path: string,
): Promise<
  | { ok: true; bytes: Uint8Array; mime: string; name: string }
  | { ok: false; message: string; status: number }
> {
  const pt = lang === 'pt'
  const host = await hostFor(lang)
  if (!host.sessions) return { ok: false, status: 404, message: controlStrings(lang).sessionsNoHost }
  const fleet = await host.sessions()
  const row = fleet.sessions.find(r => r.id === id || r.conversationId === id)
  if (!row?.cwd) {
    return { ok: false, status: 404, message: pt ? 'Essa sessão não está na lista desta máquina.' : 'That session is not in this machine’s list.' }
  }
  const { readSessionChat } = await import('./chat-web')
  const chat = await readSessionChat(host, lang, row.id)
  const { realpath, stat, readFile } = await import('node:fs/promises')
  const { resolveArtifactPath } = await import('./artifact-list')
  const { planViewedRead, readPathsFromTurns } = await import('./viewed-file')
  const { MAX_MEDIA_BYTES } = await import('./artifact-media')
  const { AGENTISTICS_DATA_DIR } = await import('../config')
  const real = async (p: string): Promise<string | null> => { try { return await realpath(p) } catch { return null } }

  const cwdReal = (await real(row.cwd)) ?? row.cwd
  const allowed: { named: string; real: string }[] = []
  for (const raw of [...readPathsFromTurns(chat.turns), ...artifactPathsFromTurns(chat.turns)]) {
    const named = resolveArtifactPath(raw, cwdReal)
    if (!named) continue
    const r = await real(named)
    if (r !== null) allowed.push({ named, real: r })
  }
  const askedNamed = resolveArtifactPath(path, cwdReal) ?? path
  const askedReal = await real(askedNamed)
  // A path that is simply gone is "gone" only when the transcript did name it.
  if (askedReal === null) {
    const named = [...readPathsFromTurns(chat.turns), ...artifactPathsFromTurns(chat.turns)]
      .some(raw => resolveArtifactPath(raw, cwdReal) === askedNamed)
    return named
      ? { ok: false, status: 404, message: pt ? 'Esse arquivo não está mais no disco.' : 'That file is no longer on disk.' }
      : { ok: false, status: 403, message: pt ? 'Esse arquivo não foi aberto por esta sessão.' : 'This session did not open that file.' }
  }
  const plan = planViewedRead({ path: askedReal, asked: askedNamed, allowed, dataDir: AGENTISTICS_DATA_DIR })
  if (!plan.ok) {
    const msg = plan.reason === 'not-in-transcript'
      ? (pt ? 'Esse arquivo não foi aberto por esta sessão.' : 'This session did not open that file.')
      : plan.reason === 'forbidden'
        ? (pt ? 'Esse arquivo não pode ser exibido.' : 'That file cannot be displayed.')
        : (pt ? 'Esse arquivo não é uma imagem, vídeo ou PDF.' : 'That file is not an image, video or PDF.')
    return { ok: false, status: plan.reason === 'wrong-type' ? 415 : 403, message: msg }
  }
  try {
    const st = await stat(plan.path)
    if (!st.isFile()) return { ok: false, status: 404, message: pt ? 'Não é um arquivo.' : 'Not a file.' }
    if (st.size > MAX_MEDIA_BYTES) {
      return { ok: false, status: 413, message: pt ? 'Esse arquivo é grande demais para ser exibido aqui.' : 'That file is too large to display here.' }
    }
    const buf = await readFile(plan.path)
    return { ok: true, bytes: new Uint8Array(buf), mime: plan.type.mime, name: plan.path.split('/').pop() ?? 'file' }
  } catch {
    return { ok: false, status: 404, message: pt ? 'Esse arquivo não está mais no disco.' : 'That file is no longer on disk.' }
  }
}

/**
 * The panel's LIST: what this session wrote that is still a readable file with content.
 *
 * Answered by the server because only it can look at the disk. The browser keeps deriving the kind,
 * the touch count and which file is being written now from the same turns it already renders — this
 * says which of those rows can actually be opened, and the panel shows no others.
 */
export async function listSessionArtifacts(
  host: StartHost, lang: CliLang, id: string,
): Promise<{ files: { raw: string; path: string; bytes: number }[]; unavailable?: string; outside?: string }> {
  if (!host.sessions) return { files: [] }
  const fleet = await host.sessions()
  const row = fleet.sessions.find(r => r.id === id)
  if (!row?.cwd) return { files: [] }
  const { readSessionChat } = await import('./chat-web')
  const chat = await readSessionChat(host, lang, row.id)
  if (chat.unavailable) return { files: [], unavailable: chat.unavailable }
  const { listArtifactsWithOutside } = await import('./artifact-list')
  const { files, outside } = await listArtifactsWithOutside(artifactPathsFromTurns(chat.turns), row.cwd)
  // Already localized, and a COUNT rather than the paths — see `listArtifactsWithOutside`. It is
  // present only when there is something to say: an absent field draws no line, which is the
  // ordinary case and must cost nothing.
  const pt = lang === 'pt'
  return {
    files,
    ...(outside > 0
      ? {
          outside: pt
            ? `${outside} arquivo(s) que esta sessão escreveu estão fora da pasta dela e não podem ser abertos aqui.`
            : `${outside} file(s) this session wrote are outside its own folder and cannot be opened here.`,
        }
      : {}),
  }
}

/** The route's entry point: resolve the host, then list. Mirrors `readFleetArtifact`. */
export async function listFleetArtifacts(
  lang: CliLang, id: string,
): Promise<{ files: { raw: string; path: string; bytes: number }[]; unavailable?: string; outside?: string }> {
  const host = await hostFor(lang)
  return await listSessionArtifacts(host, lang, id)
}

/**
 * EXT.OPEN — the first write to an EXTERNAL session (`external-continue.ts` for the rule). The row
 * is read from the fleet, never trusted from the browser: the conversation id and the directory a
 * resume runs in come from what this machine observed.
 */
async function continueExternal(lang: CliLang, req: FleetActionRequest, text: string): Promise<FleetActionResponse> {
  const cli = cliStrings(lang)
  const s = controlStrings(lang)
  const host = await hostFor(lang)
  if (!host.resumeSession || !host.sessions) return { ok: false, message: s.sessionsNoHost }
  const fleet = await host.sessions()
  const row = fleet.sessions.find(r => r.id === req.id)
  if (!row) return { ok: false, message: s.sessionsRowGone }
  const harness = row.harness as HarnessId
  const plan = planContinueHere({
    conversationId: row.conversationId,
    resumable: SPAWN_SPECS[harness]?.resume !== undefined,
    confirmed: req.confirm === true,
  })
  if (plan.kind === 'refuse') return { ok: false, message: cli.sessContinueRefused(plan.reason, row.harness) }
  if (plan.kind === 'confirm') return { ok: false, confirm: true, message: cli.sessContinueConfirm(row.harness, row.pid) }
  // J.7: the chips ride the CONFIRMED resume exactly like a normal prompt — the engine's one load line in front, the
  // engine records `attached` under the conversation id (the resumed row's link), and the bubble shows chips. Never on
  // the `confirm` round trip: nothing is delivered there, and the engine must not record a load that did not happen.
  const packLine = await enginePackLine(req, lang, plan.conversationId)
  const deliveredText = packLine ? `${packLine}\n${text}` : text
  const out = await host.resumeSession({
    sessionId: plan.conversationId,
    harness: row.harness,
    cwd: row.cwd,
    label: row.title,
    attach: false,
    prompt: deliveredText,
    ...(req.callerVerified === true ? { callerVerified: true } : {}),
  })
  if (out.ok) {
    recordPrompt(plan.conversationId, text, Date.now(), packLine ? (await import('./packs-web')).packIdsOfLine(packLine) : [])
    await recordComposerMessage(req.id, text)
    await recordComposerMessage(plan.conversationId, text)
    if (out.id) await recordComposerMessage(out.id, text)
    if (packLine) {
      await recordComposerMessage(req.id, deliveredText)
      await recordComposerMessage(plan.conversationId, deliveredText)
      if (out.id) await recordComposerMessage(out.id, deliveredText)
    }
  }
  return { ok: out.ok, message: out.ok ? cli.sessContinuedHere : out.message, ...(out.id ? { id: out.id } : {}), ...(out.accountRefusal ? { code: out.accountRefusal } : {}) }
}
