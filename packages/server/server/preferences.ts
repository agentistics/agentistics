import { join, dirname } from 'path'
import { mkdir, rename, writeFile, open, unlink, stat, readFile, utimes, chmod } from 'node:fs/promises'
import { AGENTISTICS_DATA_DIR, DEFAULT_AGENTISTICS_DATA_DIR, CLAUDE_DIR } from './config'
import type { AccessibilityPrefs, AwayState, BillingSettings, SavedComparison, SessionPreset } from '@agentistics/core'
// TYPE-only, and the allowed direction: `server -> tui`. The arrangements are declared once, in
// `session-dimensions.ts`, and this file stores whichever one was chosen.
import type { SessionGroupingId } from '@agentistics/tui/control'
// The searchable dimensions, declared once in the TUI's `search-scope.ts` and stored here — the
// same `server -> tui` direction, and the same single-source rule as `SessionGroupingId`: a scope
// added there fails this build until it is handled, rather than being silently un-persistable.
import { SEARCH_SCOPES, type SearchScope } from '@agentistics/tui/control/search-scope'
import { durableWrite } from './durable-file'

// Preferences live in the writable ~/.agentistics dir. The legacy location under CLAUDE_DIR
// is read-only in Docker (host ~/.claude mounted :ro), which silently broke persistence and
// re-asked the consent gate every launch. We still READ the legacy file (and migrate it) so
// native installs that predate this change keep their saved choices.
export const PREFERENCES_FILE = join(AGENTISTICS_DATA_DIR, 'preferences.json')
const LEGACY_PREFERENCES_PATH = join(CLAUDE_DIR, 'agentistics-preferences.json')

/** Trailing separators are not part of a directory's identity — `AGENTISTICS_DIR=/tmp/x/` and
 *  `/tmp/x` name the same place, and a raw string compare would treat one of them as isolated
 *  and the other as the default install. Pure; no filesystem access, no cwd. */
function sameDir(a: string, b: string): boolean {
  const strip = (p: string) => p.replace(/[\\/]+$/, '')
  return strip(a) === strip(b)
}

/**
 * Which legacy file — if any — may seed `dataDir`, given the default install location.
 *
 * PURE. Returns `legacyFile` only for the DEFAULT data directory, and `null` for every other
 * one, which is what makes the answer a fact about the directory rather than about whether an
 * env var happened to be set: `AGENTISTICS_DIR` pointed AT the default still migrates.
 *
 * Why the restriction exists — a real, reproduced defect, not tidiness. `LEGACY_PREFERENCES_PATH`
 * is derived from `CLAUDE_DIR`, the one persisted path in this product that is NOT under
 * `AGENTISTICS_DATA_DIR`, so the migration read it no matter which data dir the instance was
 * given. Starting a server with a brand-new, empty `AGENTISTICS_DIR` therefore wrote a
 * `preferences.json` into it holding settings the operator never configured. A second instance on
 * one host, a container with its own volume and a test rig each silently inherited another
 * instance's choices. A path derived from `AGENTISTICS_DIR` may never be seeded from a location
 * outside it.
 *
 * The legacy import itself is still correct where it belongs — `~/.claude/agentistics-preferences.json`
 * is the predecessor of `$HOME/.agentistics/preferences.json` and of nothing else, so native
 * installs that predate the move keep their saved choices.
 */
export function legacyPreferencesSource(
  dataDir: string,
  defaultDataDir: string,
  legacyFile: string,
): string | null {
  return sameDir(dataDir, defaultDataDir) ? legacyFile : null
}

/** `null` on any instance given its own data dir — see `legacyPreferencesSource`. */
export const LEGACY_PREFERENCES_FILE = legacyPreferencesSource(
  AGENTISTICS_DATA_DIR,
  DEFAULT_AGENTISTICS_DATA_DIR,
  LEGACY_PREFERENCES_PATH,
)

export interface CustomGridItem {
  i: string
  x: number
  y: number
  w: number
  h: number
  minW?: number
  minH?: number
  componentId: string
}

export interface Preferences {
  /**
   * ENTREGA.GARANTIDA §2.3: `ownerProof` absent reads as `legacy`. Written ONLY by the owner-proof door
   * (`vault/gate.ts` `setOwnerProofMode`); the generic PUT /api/preferences strips it.
   */
  delivery?: { ownerProof?: 'legacy' | 'required' }
  /** Owner-selected leader handoff cut and visible warnings. */
  handoffConfig?: import('@agentistics/core').HandoffConfig
  /** Server-owned leadership check-in agendas, keyed by conversation id. */
  checkin?: Record<string, unknown>
  /** Live defaults for leader agendas without an individual override. */
  checkinDefaults?: import('./checkin').CheckinConfig
  /** Opt out of automatic managed briefing skill updates at server start. */
  briefingAutoInstall?: boolean
  /** Agentistics Cloud. No default URL: absent means every `agentop cloud` command says so and stops. */
  /** `remoteAccess`: the person turned the Cloud tunnel on HERE (absent = off; `agentop cloud tunnel on`). */
  cloud?: {
    url?: string
    remoteAccess?: boolean
    /** `remoteSessions` (D2): this machine accepts `session.open` from the person's own other devices. Absent = OFF; only ever set HERE, never through the tunnel. */
    remoteSessions?: boolean
    /** U8 (05-board-sync §6.2): the workspace whose board this machine adopted — its `tasks.<wsId>.json` is then the active book. Absent = the machine's own `tasks.json`. */
    boardWorkspace?: string
    /** The last point of each hosted session brought to this computer; an older one is refused. Only cloud/handoff writes it. */
    brought?: Record<string, { seq: number; handoffId: string; at: string }>
    /** The folders those sessions arrived in, by real path, with what the person must read before one is opened. Only cloud/handoff writes it. */
    broughtFolders?: Record<string, import('./cloud/handoff/rules').BroughtFolder>
    /** The sessions sent from this computer to the Cloud, by conversation. Only cloud/export writes it. */
    sent?: Record<string, import('./cloud/export/rules').SentRecord>
  }
  /** Additional filesystem roots offered by the session/project discovery wizard. */
  scanRoots?: string[]
  /** Anonymous daily usage signal. Absent means on by default. */
  telemetryEnabled?: boolean
  /** When the person said yes to the usage counts (consent modal / Preferences). Absent: they are not collected. */
  usageApprovedAt?: string
  /** When the person said "not now" to the usage counts: not asked again. Never touches the daily signal. */
  usageDeclinedAt?: string
  /** The usage question was answered in this server-owned preference store. */
  telemetryNoticeDismissed?: boolean
  /**
   * B6.2 (engine-api 1.7): the harnesses a native session's agents may start as sessions of their
   * own. Absent or empty: none — delegation to another harness is DENIED by default (superskill R2).
   */
  delegation?: { harnesses?: string[] }
  /**
   * A5.4 (engine-api 1.7): harnesses the fleet starts over ACP — driven by the engine, no terminal —
   * instead of tmux. Absent or empty: none, every session is a tmux one. A harness the engine cannot
   * drive, or an ACP start that fails, falls back to tmux.
   */
  acpHarnesses?: string[]
  customLayout?: CustomGridItem[]
  monthlyBudgetUSD?: number | null
  cardOrder?: string[]
  lang?: 'pt' | 'en'
  theme?: 'dark' | 'light'
  currency?: 'USD' | 'BRL'
  /** Personal root text scale, stored server-side so it follows the account. */
  textScale?: number
  cardPrecision?: Record<string, boolean>
  chatModel?: string
  /** The harness a new Nay conversation starts with (Settings -> Chat). Absent means Claude Code.
   *  `chatModel` and `chatEffort` belong to THIS harness — see `sessions/nay-launch.ts`. */
  chatHarness?: string
  /** The reasoning effort a new Nay conversation starts with, one the harness's CLI prints. */
  chatEffort?: string
  chatSoundEnabled?: boolean
  /** Which synthesized sound the chat plays (`web/src/lib/chatSounds.ts`). */
  chatSoundId?: string
  /** Whether the Nay panel is answered by the analytics persona or the selected harness itself. */
  chatResponder?: 'analytics' | 'own-agent'
  /** Existing absolute folder used as cwd by an own-agent Nay session. */
  chatWorkingDir?: string
  /** Label shown for an own-agent Nay session. */
  chatLabel?: string
  /** Opt in to attaching the agentistics MCP to an own-agent session. */
  chatMcpEnabled?: boolean
  /** Whether this machine serves the chat at all. ABSENT READS AS ON (owner decision, 2026-09-29);
   *  an explicit false turns it off. It can only ever narrow `CAPS.localChat`; see chat-gate.ts. */
  chatEnabled?: boolean
  /** Opt-in for the per-session utility SHELL (`/api/shell/*`). Absent reads as OFF, and it can
   *  only ever narrow `CAPS.localShell`; see sessions/shell-gate.ts. Separate from `chatEnabled`
   *  because they are different powers: the chat runs a named assistant CLI, this runs anything. */
  shellEnabled?: boolean
  /** NAVEGADOR: the person's switch for the built-in browser (`browser/browser-gate.ts`). Absent = on,
   *  subject to `CAPS.localShell`; an explicit `false` turns it off. */
  browserEnabled?: boolean
  /** NAVEGADOR: the page the person's browser opens when it has no tab (and a new tab). http(s) only; absent = https://www.google.com. */
  browserHomeUrl?: string
  /** The OpenCode subscription the person says they are on (`go` / `go-plus` / `go-teams` / `zen` / `none`) — no local file tells Go from Go Plus. Read by `opencode-usage.ts`. */
  opencodePlan?: string
  /** AUTONOMOUS MODE — the owner is out and sessions must not ask them (`server/away.ts`). Read through
   *  `parseAwayState`/`awayActive` (@agentistics/core); written only by `setAway`. */
  away?: AwayState
  /** Turns on every experimental feature (`EXPERIMENTAL_FEATURES`, @agentistics/core) at server
   *  start. Absent reads as OFF. An explicit `AGENTISTICS_*` variable still wins either way. Read
   *  by `experimental-boot.ts` BEFORE config.ts loads, so it must stay a plain boolean key. */
  experimental?: boolean
  /** DOCKER.AMBIENTES: the scoped backend choice (`EnvBackendPrefs`, @agentistics/core — session > project > all), written
   *  only by `env-web.ts`. Absent = nobody chose; the decision then suggests, never switches. */
  envBackend?: import('@agentistics/core').EnvBackendPrefs
  envBackendChosenAt?: string
  /** The Docker state a suggestion/refusal was last made against (`envOfferKey`); it holds until the state changes. */
  envBackendOfferedFor?: string
  /** Optional composer hint only. Never authorizes automatic request/card creation. */
  taskMessageSuggestions?: boolean
  /** Opt-in for the repository explorer's read+write routes (`/api/fleet/tree*`). Absent reads as
   *  OFF, and it can only ever narrow `CAPS.localShell` — the same capability the utility shell
   *  rides; see `sessions/editor-gate.ts`. Separate from `shellEnabled`: wanting a shell is not
   *  the same ask as wanting a file editor. */
  editorEnabled?: boolean
  /** CONTA.AUTO — a session that stops at its account's usage limit moves by itself to another account of the same harness
   *  that has room. Absent = ON while several accounts are on; only an explicit `false` turns it off. */
  autoSwitchAccounts?: boolean
  /** Opt-in autosave inside the repository explorer's editor. Absent reads as OFF — autosave adds
   *  no real performance cost but does raise the window in which this editor's write could race
   *  an agent's own write to the same file, so a person opts in deliberately. Meaningless while
   *  `editorEnabled` is off; not itself security-gated because it can only ever narrow what is
   *  already gated by `editorEnabled`. */
  editorAutosave?: boolean
  /** true once the user dismissed the install prompt with "don't show again".
   *  Persisted server-side (not localStorage) so it survives incognito windows. */
  installDismissed?: boolean
  /** The sessions kept in sight, in their pinned order.
   *
   *  SERVER-SIDE because a pin is a fact about the WORK, not about the screen it was made on. It
   *  lived in localStorage, so the same dashboard reached from a phone, a tablet and the desktop
   *  showed three different pinned bands — one application, three answers. The browser copy stays
   *  as the first paint (see `pinnedSessions.ts`); this is the one that is true. */
  pinnedSessions?: string[]
  /** Sessions whose notifications are muted, as `sessionIdentityKey`s (conversationId ?? id) so a
   *  mute survives a reopen. Absent reads as ON for every session. Mutes DELIVERY only — never the
   *  fleet's "waiting" state. */
  mutedSessions?: string[]
  /**
   * User-made session groups ("Saved to later", …) — see `web/src/lib/sessionUserGroups.ts` for
   * the rules (create/rename/delete, exclusive membership, survives any session state). SERVER-SIDE
   * for the same reason `pinnedSessions` is: a group is a fact about the WORK, not the screen it
   * was made on, so it must read the same on a phone and the desktop. This server never reads or
   * writes it directly — the web writes it through `/api/preferences` (a shallow merge like every
   * other key) and the MCP tools through `/api/session-groups`, which goes via `updatePreferences`.
   */
  sessionGroups?: {
    groups: { id: string; name: string; sessionKeys: string[]; parentId?: string; hidden?: boolean }[]
  }
  /** Idle-session suggestions — see `web/src/lib/idleSessionsPrefs.ts`. Written only by the web. */
  idleSessions?: { enabled?: boolean; thresholdMin?: number; pressureThresholdMin?: number; replyCostThreshold?: number; kept?: Record<string, number> }
  /** Health warnings this person waved away. Shared for the same reason: the warnings are about
   *  THIS machine, which is the same machine from every device. */
  dismissedHealth?: string[]
  /** What notifies, with which sound, at which volume. `askedPrompt` is deliberately NOT here — it
   *  records that one BROWSER was shown the permission dialog, and that permission is per device;
   *  sharing it would suppress the prompt on a device that has never been asked. */
  notificationSettings?: Record<string, unknown>
  /** The Nay button's three motion choices (button drag, dock follow, notification card) — see
   *  `web/src/lib/nayFabPrefsStore.ts`. Shared like the notification settings; the button's PLACE
   *  stays per browser. Written only by the web. */
  nayMotion?: { style?: string; dockStyle?: string; cardStyle?: string }
  /** How a person reads their own lists. About the work, not about the screen. */
  tagsLayout?: 'grid' | 'list'
  galleryView?: 'grid' | 'list'
  galleryScope?: string
  skillFormat?: 'md' | 'text'
  pricingGroupBy?: string
  /** Magnifier lenses and their settings — see a11y-prefs.ts. */
  accessibility?: AccessibilityPrefs
  /** A person's own interface choices that are NEW to the server (the task board's arrangement,
   *  the sessions aside, the panel layout…). Legacy choices that were already top-level fields
   *  (theme, lang, pins, chat defaults…) stay top-level — see user-ui-prefs.ts, which owns the
   *  closed list and each key's home, and `/api/user-prefs`. */
  ui?: Record<string, unknown>
  /** How this machine is actually billed — a timeline of periods per harness, plus the display
   *  basis. Drives the "plan" cost basis; see `billing.ts` in @agentistics/core.
   *
   *  LOCAL ONLY: it never enters an audit event — what someone pays is theirs. A plan id and a
   *  monthly amount are not credentials, and the writes go through the same shallow merge as every other field, so the settings screen
   *  must always PUT the complete object rather than a partial one. */
  billing?: BillingSettings
  /** Saved comparisons — N filter scopes the user asks about repeatedly, and which of them are
   *  pinned to the Home page. Local only, same as `billing`. */
  comparisons?: SavedComparison[]
  /**
   * Saved "quick launch" session templates — harness + first message + optional cwd/model/effort.
   * Per-machine, local only, same as `comparisons`: a preset is a fact about how one person works,
   * never board data. See `@agentistics/core`'s
   * `sessionPresets.ts` for the shape and the pure helpers (`normalizeSessionPresets` is what a
   * reader must run this array through — never trust it verbatim, a hand-edited file can hold a
   * relative `cwd` or a blank prompt).
   */
  sessionPresets?: SessionPreset[]
  /** @deprecated METRICAS.CONSOLIDAR-SEMPRE: there is ONE metrics mode, `consolidate`, for everybody.
   *  The key survives only so an older file still parses: `migrateArchiveMode()` rewrites it to
   *  `'consolidate'` once at boot and `resolveArchiveMode` ignores whatever is stored. */
  archiveMode?: 'off' | 'consolidate' | 'full'
  /** The setup wizard has been completed (or the machine was configured before this key existed). The
   *  boot always writes `archiveMode` now, so that key can no longer say "never configured". */
  setupDone?: boolean
  /** A former `full` machine's raw mirror: `pending` until ONE boot build has read it into the
   *  consolidated store, `absorbed` after. The mirror itself is never deleted. */
  archiveMirror?: 'pending' | 'absorbed'
  /**
   * How often the cockpit refreshes the fleet list and the session detail pane, in milliseconds.
   *
   * `undefined` reads as the built-in default (`SESSION_POLL_DEFAULT_MS`). Clamped to
   * `[SESSION_POLL_MIN_MS, SESSION_POLL_MAX_MS]` on write, never on read — a value saved by an
   * older binary before the floor existed still parses, and `sessionPollMsOrDefault` is where the
   * clamp actually applies. Below the floor the cost is real: each tick captures a `tmux` pane per
   * live session, and a poll faster than the terminal can usefully redraw buys no responsiveness,
   * only load.
   */
  sessionPollMs?: number
  /** How this machine backs itself up. Absent reads as `schedule: 'off'` — a machine must not
   *  start writing gigabytes because it was upgraded. See backup/schedule.ts. */
  backup?: {
    schedule?: 'off' | 'daily' | 'weekly' | 'custom'
    /** Hours between runs when `schedule` is `'custom'`. Clamped and defaulted by `intervalMs`
     *  (backup/schedule.ts), never here — a preferences file is hand-editable. */
    customHours?: number
    /** Local hour (0–23) a daily/weekly/custom run is anchored to. */
    atHour?: number
    /** Which local weekdays (0=Sunday…6=Saturday) `daily`/`custom` may run on. Absent or empty
     *  means every day — see backup/schedule.ts's `ScheduleInput.days`. `weekly` ignores this. */
    days?: number[]
    /** Layers a MANUAL run writes when no `--with-*` flag is given. An explicit flag wins. */
    layers?: ('metrics' | 'repos' | 'archive' | 'raw')[]
    /** Layers a SCHEDULED run writes. Deliberately separate: `raw` is 2.4 GB a copy, so a daily
     *  schedule that inherited a manual run's layers would fill a disk. */
    scheduleLayers?: ('metrics' | 'repos' | 'archive' | 'raw')[]
    harnesses?: string[]
    destDir?: string
    keep?: number
    /** CICLO.LIMPEZA: local archives are also pruned (oldest first, the newest always kept) past this many bytes in total.
     *  Absent = the default (3 GiB); 0 = no size cap (count only). */
    maxTotalBytes?: number
    maxBundleBytes?: number
    /** Also send every backup (manual and scheduled) to Agentistics Cloud, sealed on this machine. Absent = off.
     *  Turned on only by `agentop backup --to cloud`, after the vault's own confirmation (PV.4c). */
    toCloud?: boolean | 'auto' | 'on' | 'off'
    /** PV.9c: the one-time GitHub → Cloud migration notice was shown at this time. */
    githubMigrationNoticeAt?: string
    /** PV.9c: set when a scheduled run noticed this machine left the Cloud (the notice is raised once; cleared when it is back). */
    cloudLostNoticeAt?: string
  }
  /**
   * How the cockpit's fleet list was last arranged.
   *
   * Stored here rather than held in the TUI because the control center owns no persistence — the
   * same reason the language lives here. Without it the grouping was per-run state, so every restart
   * threw away the arrangement someone chose, which reads as the screen forgetting on its own.
   */
  sessionView?: {
    /**
     * `SessionGroupingId` and never a union spelled out here.
     *
     * This was a hand-copied list of the arrangements — the third copy of one, beside `GROUPINGS`
     * and `SessionViewPrefs` — which is the pattern CLAUDE.md forbids for harnesses and for the
     * same reason: TypeScript accepts a union with a member missing, so a new arrangement was
     * offered by the menu, accepted by the CLI, and refused only by the type of the file it is
     * saved to.
     */
    grouping: SessionGroupingId
    /**
     * What the list is narrowed to, per dimension — the ONE stored source for every filter.
     *
     * See `session-dimensions.ts`. The five fields under it are DERIVED ON WRITE and read back only
     * by that module's migration, so an older binary still comes up filtered; anything that reads
     * them as the live answer is a bug.
     */
    filters?: Record<string, string[]>
    filtersVersion?: number
    showNamed?: boolean
    showClosed: boolean
    showExited: boolean
    showUnfiled: boolean
    showDone?: boolean
    onlyActive?: boolean
    states?: string[]
    sort?: { by: string; dir: 'asc' | 'desc' }
    hideDetail?: boolean
    marked?: string[]
    /** How the fleet is arranged — a list of rows, or a grid of cards. */
    layout?: 'list' | 'cards'
    /** The session at the top of the open card page: a page number would name other sessions by
     *  the next poll, so the page is remembered by identity. */
    cardAnchor?: string
    /**
     * WHICH scopes the session search looks in — the cumulative set the user has enabled (name,
     * folder, harness, note, task, prompt, transcript). It is a SET, so the "all" control is simply
     * every scope present, and an empty array is a real choice (search nothing but what is typed
     * against no field — the caller decides what an empty set means for its filter).
     *
     * Stored inside `sessionView` because it is part of "how the fleet list was last arranged", and
     * so it rides the SAME whole-object `setSessionView` / PUT `/api/preferences` write every other
     * field here does — no new route, no new setter. Absent = never chosen; read it through
     * `resolveSessionSearchScopes`, which supplies the default and drops any value this build does
     * not know, so an older or hand-edited config degrades to a sane search rather than a crash.
     *
     * The renderer/UI is the TUI's (`j-20260826-fi`); this is only where the choice persists.
     */
    searchScopes?: SearchScope[]
  }
  /**
   * The session TASKS the user has marked finished.
   *
   * A task is a free string on a session, so "finished" cannot live on the sessions — it is a
   * statement about the work, and the work outlives any one of its sessions. Kept here beside the
   * arrangement for the same reason: the control center owns no persistence.
   */
  finishedTasks?: string[]
  /** @deprecated legacy boolean — read by resolveArchiveMode for migration only */
  archiveSessions?: boolean
  /** Whether the `agentop` control center puts the terminal into mouse-reporting mode.
   *  Absent = on, which is the default the control center assumes. Turned off with `m` in the app
   *  by anyone who would rather keep their terminal's own click-drag text selection. */
  mouse?: boolean
  /** ST-04: the control center's palette. Absent = `dark` (the web dashboard's dark mode). */
  tuiTheme?: 'dark' | 'light' | 'contrast'
  /** ST-05: the control center's rebound shell keys, action → key (`ctrl+p`, `,`…). Absent = defaults. */
  tuiKeys?: Record<string, string>
}

/** The only metrics mode there is: every session's computed metrics are always saved. */
export type ArchiveMode = 'consolidate'

/** The one mode. Whatever an older file stored (`off`, `full`, the legacy boolean, nothing) is ignored. */
export function resolveArchiveMode(_p?: Preferences): ArchiveMode {
  return 'consolidate'
}

export async function getArchiveMode(): Promise<ArchiveMode> {
  return 'consolidate'
}

/**
 * PURE: the patch that moves an older preferences file onto the single mode, or `undefined` when it
 * already is there. `off` becomes `consolidate` (consolidating starts from then on); `full` becomes
 * `consolidate` — the raw mirror it already wrote on disk is NOT touched, this only changes a value.
 * The deprecated `archiveSessions` boolean goes with it.
 */
export function archiveModeMigration(p: Preferences): Preferences | undefined {
  if (p.archiveMode === 'consolidate' && p.archiveSessions === undefined) return undefined
  const patch: Preferences = { archiveMode: 'consolidate', archiveSessions: undefined }
  // A file with NO answer is a machine nobody has set up: say so explicitly, because this very write is
  // about to make `archiveMode` look like an answer. A file that already held one stays as it is — an
  // absent `setupDone` next to a saved mode is a machine configured before this key existed.
  if (p.archiveMode === undefined && p.archiveSessions === undefined && p.setupDone === undefined) patch.setupDone = false
  // A former `full` machine owes ONE build that also reads the raw mirror (see `archiveMirror`).
  if ((p.archiveMode === 'full' || p.archiveSessions === true) && p.archiveMirror === undefined) patch.archiveMirror = 'pending'
  return patch
}

/** Has a former `full` machine still to read its raw mirror once? (`archiveMirror` marker.) */
export async function archiveMirrorPending(): Promise<boolean> {
  return (await readPreferences()).archiveMirror === 'pending'
}

/** The absorbing build finished: the marker flips, the mirror itself is left alone. */
export async function markArchiveMirrorAbsorbed(): Promise<void> {
  await updatePreferences(() => ({ archiveMirror: 'absorbed' }))
}

/** One-time migration at boot, inside the write chain (a no-op, and no write, once it has run). */
export async function migrateArchiveMode(): Promise<void> {
  await updatePreferences(archiveModeMigration)
}

/** The cockpit's built-in refresh cadence — unchanged from what the feature shipped with. */
export const SESSION_POLL_DEFAULT_MS = 5_000
/** Below this, a tick captures a `tmux` pane per live session more often than a terminal can
 *  usefully redraw — all cost, no perceptible gain. */
export const SESSION_POLL_MIN_MS = 1_000
export const SESSION_POLL_MAX_MS = 30_000
/** The presets offered in the config pane, fastest first. */
export const SESSION_POLL_PRESETS_MS = [1_000, 2_000, SESSION_POLL_DEFAULT_MS, 10_000] as const

export function clampSessionPollMs(ms: number): number {
  if (!Number.isFinite(ms)) return SESSION_POLL_DEFAULT_MS
  return Math.min(SESSION_POLL_MAX_MS, Math.max(SESSION_POLL_MIN_MS, Math.round(ms)))
}

/** The effective poll interval — `undefined` reads as the default, exactly like `archiveMode`. */
export function sessionPollMsOrDefault(p: Preferences): number {
  return p.sessionPollMs !== undefined ? clampSessionPollMs(p.sessionPollMs) : SESSION_POLL_DEFAULT_MS
}

/**
 * The scopes the session search looks in when the user has NEVER chosen — every scope a row carries
 * ON ITS OWN.
 *
 * `transcript` is deliberately OUT of the default: it is the only scope that is not a property of a
 * row but a question asked of the disk (a text scan of every conversation), so making it always-on
 * would put a file walk behind every keystroke. It stays an explicit opt-in the user enables — which
 * is exactly the cumulative control the cockpit is adding. This default reproduces the search's
 * existing reach (all own fields), so nothing narrows on upgrade.
 */
export const DEFAULT_SESSION_SEARCH_SCOPES: SearchScope[] =
  SEARCH_SCOPES.filter((s): s is SearchScope => s !== 'transcript')

/**
 * The effective session-search scopes — `undefined` reads as the default, exactly like every other
 * `sessionView` field.
 *
 * Validated on read: only scopes THIS build knows survive, returned in canonical `SEARCH_SCOPES`
 * order and deduped, so a config hand-edited or written by a newer binary degrades to a sane search
 * rather than a crash. A stored EMPTY array is honoured as a real (empty) choice — distinct from
 * "never chosen", which is the `undefined` branch above.
 */
export function resolveSessionSearchScopes(p: Preferences): SearchScope[] {
  const stored = p.sessionView?.searchScopes
  if (!Array.isArray(stored)) return [...DEFAULT_SESSION_SEARCH_SCOPES]
  const set = new Set(stored)
  return SEARCH_SCOPES.filter(s => set.has(s))
}

/** Read the on-disk JSON. Preserve corrupt bytes before defaulting.
 * Recovery takes the writer's lock and re-reads: another process may already have repaired the
 * file. Writers pass `lockHeld` to avoid re-entering their own cross-process lock. */
async function readRawPrefs(path: string, lockHeld = false): Promise<Record<string, unknown> | null> {
  let text: string
  try { text = await readFile(path, 'utf8') } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
  if (!text.trim()) return null
  try {
    const parsed: unknown = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('expected an object')
    return parsed as Record<string, unknown>
  } catch {
    if (!lockHeld) {
      const release = await acquireFileLock(path)
      try { return await readRawPrefs(path, true) } finally { await release() }
    }
    const backup = `${path}.corrupt-${Date.now()}`
    // Abort if preservation fails: a subsequent write must never erase the only copy.
    await rename(path, backup)
    rawPrefsMemo.delete(path)
    console.error('[preferences] unreadable preferences moved aside; previous contents kept at', backup)
    return null
  }
}

/** Parse a preferences file (memoized against its stat). */
async function readJsonPrefs(path: string, lockHeld = false): Promise<Preferences | null> {
  // PERF.SLOW: a server reads preferences many times a second (timers, every route, every poll) and
  // the file changes a few times a day. Re-reading and re-parsing it each time was ~15 % of an idle
  // server's CPU. The PARSED file is kept against its stat (inode + size + mtime in ns — a write is
  // an atomic rename, so it is a new inode, and another process's write moves the mtime), and every
  // caller gets the SAME deep-frozen object (no per-read clone: that was ~5 % of CPU), so a caller
  // that edits what it was handed throws instead of corrupting every later read. Writers copy first
  // (`thawPrefs`).
  const key = await prefsStatKey(path)
  let raw: Record<string, unknown> | null
  const hit = key !== null ? rawPrefsMemo.get(path) : undefined
  if (hit && hit.key === key) raw = hit.raw
  else {
    raw = await readRawPrefs(path, lockHeld)
    if (raw && key !== null) { raw = deepFreezePrefs(raw); rawPrefsMemo.set(path, { key, raw }) }
    else rawPrefsMemo.delete(path)
  }
  if (!raw) return null
  return raw as Preferences
}

function deepFreezePrefs<T>(v: T): T {
  // Test-only guard: freezing a large object slows every later read (see task-store.ts).
  if (process.env.NODE_ENV !== 'test') return v
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v)
    for (const k of Object.keys(v as object)) deepFreezePrefs((v as Record<string, unknown>)[k])
  }
  return v
}

const rawPrefsMemo = new Map<string, { key: string; raw: Record<string, unknown> }>()

/** `null` when the file cannot be stat'ed (absent): nothing is memoized for a missing file. */
async function prefsStatKey(path: string): Promise<string | null> {
  try {
    const s = await stat(path, { bigint: true })
    return `${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`
  } catch { return null }
}

/** A FRESH defaults object every call — never a shared const. */
function defaultPrefs(): Preferences {
  return { customLayout: [] }
}

/** Read the effective preferences (primary, else migrated legacy, else defaults) without a
 *  migration write (corrupt input may still be quarantined). `writePreferencesTo`'s read-merge step uses this (never the
 *  write-triggering `readPreferencesFrom`) so it can never re-enter `enqueueWrite` from inside
 *  an already-running chained callback — see the deadlock note on `enqueueWrite`. */
async function readEffective(primary: string, legacy: string | null, lockHeld = false): Promise<{ prefs: Preferences; migratedFromLegacy: boolean }> {
  const p = await readJsonPrefs(primary, lockHeld)
  if (p) return { prefs: withoutRetiredKeys(p), migratedFromLegacy: false }
  // `legacy === null` means this data dir has no legacy predecessor and MUST NOT be seeded from
  // outside itself — see `legacyPreferencesSource`. It is not "the file is missing": nothing is
  // even looked at, so an isolated instance cannot inherit a stranger's settings.
  if (legacy === null) return { prefs: defaultPrefs(), migratedFromLegacy: false }
  let l: Preferences | null = null
  try {
    l = await readJsonPrefs(legacy)
  } catch {
    // A corrupt LEGACY file is not fatal — the primary is authoritative and the legacy
    // location is read-only in Docker. Treat it as absent.
    l = null
  }
  if (l) return { prefs: withoutRetiredKeys(l), migratedFromLegacy: true }
  return { prefs: defaultPrefs(), migratedFromLegacy: false }
}

/** Read preferences from `primary`, falling back to `legacy` (and migrating it to `primary`
 *  best-effort) when the primary file is absent. Exported for tests; `readPreferences` binds
 *  the real paths. */
export async function readPreferencesFrom(primary: string, legacy: string | null): Promise<Preferences> {
  const { prefs, migratedFromLegacy } = await readEffective(primary, legacy)
  if (!migratedFromLegacy) return prefs
  // One-time migration so future reads hit the writable primary. Routed through the SAME
  // write chain as writePreferencesTo (enqueueWrite): without this, two concurrent migration
  // writes (or a migration racing an explicit writePreferencesTo) would call writeFileAtomic
  // independently and could interleave/clobber each other. Safe against reentrancy —
  // readPreferencesFrom is never called from inside an enqueueWrite callback; see there.
  return enqueueWrite(async () => {
    // This whole branch is a BEST-EFFORT opportunistic persist of the migrated shape, so the
    // NEXT read hits the writable primary directly — it is never the caller's only chance to get
    // a usable result (that's `prefs`, already computed above). Acquiring the cross-process lock
    // can fail for reasons that have nothing to do with contention (EACCES/EROFS on a read-only
    // data dir, `PreferencesLockTimeoutError` under sustained contention) and none of those may
    // turn a READ into a throw — `readPreferencesOrExit` would exit the whole CLI over what was
    // always a skippable write. See B-4.
    let release: (() => Promise<void>) | null = null
    try {
      release = await acquireFileLock(primary)
    } catch {
      return prefs
    }
    try {
      // Re-check under the chain (and now the cross-process lock): primary may have been
      // created — by our own read above racing another queued write, by that write itself, or
      // by a SEPARATE PROCESS that migrated first — since we decided to migrate.
      const p2 = await readJsonPrefs(primary, true)
      if (p2) return withoutRetiredKeys(p2)
      // The legacy dir may be read-only (Docker), so a failed migration write is expected and
      // ignored — the caller still gets the migrated-in-memory result.
      try { await writePrefsFile(primary, prefs) } catch { /* read-only legacy dir, or a vault that cannot seal yet */ }
      return prefs
    } finally {
      await release()
    }
  })
}

/** The ONE choke point every reader goes through. A file written by an older version may still
 *  carry the `team` block of a feature that no longer exists; it is dropped here, so the next
 *  write removes it from disk (a leftover bearer token included). */
function withoutRetiredKeys(p: Preferences): Preferences {
  const { team: _retired, ...rest } = p as Preferences & { team?: unknown }
  return { ...defaultPrefs(), ...rest }
}

/**
 * PERF.SLOW: a cheap "has the preferences file changed?" — one `stat`, the same key the read memo uses.
 * `null` when the file is absent (a read then falls back to the legacy file or defaults), so a caller
 * must never treat `null` as "unchanged".
 */
export function preferencesStamp(): Promise<string | null> {
  return prefsStatKey(PREFERENCES_FILE)
}

export async function readPreferences(): Promise<Preferences> {
  return readPreferencesFrom(PREFERENCES_FILE, LEGACY_PREFERENCES_FILE)
}

/**
 * CLI entry points: read the preferences or die with ONE clear line naming the file.
 *
 * Corrupt JSON is quarantined by the reader. Other IO failures still need a clear sentence
 * instead of an unhandled rejection. Never prints the file's contents.
 */
export async function readPreferencesOrExit(): Promise<Preferences> {
  try {
    return await readPreferences()
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    process.stderr.write(`agentop: cannot read ${PREFERENCES_FILE} — ${reason}\n`)
    process.stderr.write('  fix or move that file, then run the command again.\n')
    process.exit(1)
  }
}

/** Monotonic per-process counter mixed into every tmp filename so concurrent `writeFileAtomic`
 *  calls to the SAME target never pick the same tmp path — `${pid}` alone is unique per
 *  process, not per call, and two calls racing on the identical tmp name would interleave their
 *  writes before either `rename()` fires. */
let _tmpSeq = 0

/** tmp + rename. `Bun.write` truncates in place, so a concurrent reader can observe a
 *  half-written file; rename on the same filesystem is atomic. The tmp name is unique per
 *  CALL (pid + monotonic counter + random suffix), not just per process.
 *
 *  Mode 0600, set on the tmp file at creation AND re-applied after the rename: this file used to be
 *  written with no mode at all, so it took the umask's — 0664 on the reference machine, readable by
 *  every account on it. */
async function writeFileAtomic(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await durableWrite(path, text, 0o600)
  await chmod(path, 0o600).catch(() => { /* a filesystem that refuses chmod (DrvFs) keeps its own mode */ })
}

/** The ONE way the preferences file is written. */
async function writePrefsFile(primary: string, prefs: Preferences): Promise<void> {
  await writeFileAtomic(primary, JSON.stringify(prefs, null, 2))
  rawPrefsMemo.delete(primary)
}

// ---------------------------------------------------------------------------
// Cross-process lock — `enqueueWrite` only serializes writes WITHIN this process. Bun serves
// dashboard requests concurrently in the long-running server process while any CLI subcommand that
// falls back to a direct write writes the SAME preferences.json from a SEPARATE `bun` process with
// its own, independent `_writeChain`. Two processes racing a read-merge-write on the same file lose
// one side's change — an O_EXCL lock FILE closes that ACROSS processes, since the filesystem is the
// only thing both processes can see.
// ---------------------------------------------------------------------------

/**
 * A lock older than this is presumed abandoned by a crashed/killed process holding it, and is
 * reclaimed rather than blocking every future write on this machine forever.
 *
 * 60s, not a bound on the write itself: the critical section runs `await`s inside the SAME
 * single-threaded event loop as `buildApiResponse` (thousands of JSONL files, git subprocesses)
 * in the long-running server process, so the loop can stall between the lock's read and its
 * rename for a lot longer than the syscalls alone take — a big-history machine, a CPU-quota'd
 * container, or a WSL2 `/mnt` path are all within a couple times of a much smaller bound. Getting
 * this wrong is not symmetric: too short and a legitimately slow holder gets its lock stolen out
 * from under it (see B-2's owner check for why that's now merely wasteful instead of unsafe);
 * too long only delays how quickly a genuinely crashed holder's lock is reclaimed. The mtime
 * heartbeat below (`LOCK_HEARTBEAT_MS`) is the holder's own defense — it refreshes well inside
 * this window so a slow-but-alive holder is never mistaken for a dead one.
 */
// Exported so tests can plant a lock file backdated relative to the REAL threshold instead of a
// hardcoded guess that silently goes stale itself the next time this constant is tuned (see
// preferences.test.ts's stale-lock-reclaim test, which broke exactly this way when this moved
// 10s → 60s during review — a hardcoded "60s ago" test input became "not old enough" overnight).
export const LOCK_STALE_MS = 60_000
/** How often a lock HOLDER refreshes the lock file's mtime while inside the critical section, so
 *  a legitimately slow write defends itself against being judged stale by a contending process.
 *  Comfortably below `LOCK_STALE_MS` so at least a few refreshes land before staleness could ever
 *  apply, even if one tick is itself delayed by a slow event loop. */
const LOCK_HEARTBEAT_MS = 15_000
/**
 * Total time a WAITER spends trying to acquire before giving up and throwing
 * `PreferencesLockTimeoutError`. This is intentionally `LOCK_STALE_MS` PLUS a margin — waiting
 * for anything less than `LOCK_STALE_MS` would let a waiter give up before a fresh-looking lock
 * could ever be judged stale, making the reclaim path unreachable for ordinary contention (the
 * bug the code review caught: the old bound was 5s against a 10s staleness window). The margin
 * covers the reclaim-and-retry round trip itself, not a second full staleness window.
 */
export const LOCK_ACQUIRE_TIMEOUT_MS = LOCK_STALE_MS + 10_000
const LOCK_POLL_MS = 100

function lockPathFor(primary: string): string {
  return `${primary}.lock`
}

/** Thrown when `acquireFileLock` cannot get the lock within `LOCK_ACQUIRE_TIMEOUT_MS`. A caller
 *  that reaches this must NOT proceed unlocked — that was the B-1 finding: doing so silently
 *  drops whichever side loses the resulting race, including a setting that exists
 *  nowhere else. Surfacing this as a typed error lets a CLI command print an actionable message
 *  ("another agentop process is writing preferences, retry") and exit non-zero instead. */
export class PreferencesLockTimeoutError extends Error {
  constructor(lockPath: string) {
    super(`timed out waiting for the preferences write lock at ${lockPath} — another agentop process appears to be writing preferences`)
    this.name = 'PreferencesLockTimeoutError'
  }
}

/**
 * TEST-ONLY seam (R5 in the round-2 review): `preferences.test.ts` is the only file allowed to
 * call this. It exists because the alternative — proving the cross-process test actually catches
 * a missing lock — was previously done by hand-editing `acquireFileLock` to a no-op with `sed`,
 * running the suite, and reverting. That is not a repeatable regression guard, and per the
 * review, "unproven on this hardware" is exactly the state a probabilistic guard can rot in
 * silently. With this flag, `preferences.test.ts` has a committed, permanent control test that
 * disables the lock through a real code path (not a source edit) and asserts the SAME race that
 * the main guard test protects against reliably loses or corrupts data — proving the guard is not
 * vacuous, on every CI run, not just the one time a reviewer's finding forced a manual check.
 * Never read by any production code path; defaults to (and must always default to) `false`.
 */
let _testOnlyDisableLock = false
export function __setTestOnlyDisableLock(disabled: boolean): void {
  _testOnlyDisableLock = disabled
}

/**
 * TEST-ONLY seam (round-3 review, the R2-regression bound test): forces every contention
 * iteration inside `acquireFileLock` to treat the lock as "known free right now"
 * (`lockVanished = true`) WITHOUT actually checking or touching the file on disk — simulating a
 * waiter that keeps landing on that signal on every single iteration, which is exactly the
 * scenario that could spin past `LOCK_ACQUIRE_TIMEOUT_MS` before the round-3 fix bounded it to
 * one grace retry past the deadline. Combined with a REAL, permanently-held lock file (so `open`
 * genuinely keeps failing `EEXIST`) this reproduces sustained "known-free-but-still-contended"
 * pressure deterministically, instead of needing an adversarial second process racing real
 * timing. Never read by any production code path; defaults to (and must always default to)
 * `false`. */
let _testOnlyForceLockVanished = false
export function __setTestOnlyForceLockVanished(force: boolean): void {
  _testOnlyForceLockVanished = force
}

/**
 * TEST-ONLY seam (round-3 review): overrides `LOCK_ACQUIRE_TIMEOUT_MS` for a single test run, so
 * the bound test above does not have to wait out the real ~70s timeout. `null` (the default)
 * means "use the real constant" — never read by any production code path. */
let _testOnlyAcquireTimeoutMsOverride: number | null = null
export function __setTestOnlyAcquireTimeoutMs(ms: number | null): void {
  _testOnlyAcquireTimeoutMsOverride = ms
}

/**
 * Acquire an O_EXCL lock file next to `primary`. `open(path, 'wx')` fails with EEXIST if the
 * file already exists — the same primitive `mkdir -p` style tools use for a filesystem mutex,
 * portable across the platforms this ships on (no `flock` dependency).
 *
 * The lock file's CONTENT is an owner token unique to this acquisition (pid + timestamp + random
 * suffix), not empty — B-2's fix. Without an owner, a reclaim-then-steal race is possible: A
 * holds the lock legitimately but slowly, B judges it stale and unlinks it, B creates its own
 * lock, A finishes its (legitimate) critical section and unconditionally unlinks — deleting B's
 * lock, not its own — and C can then acquire while B is still inside. `release()` here only
 * unlinks when the file on disk still holds ITS OWN owner token, so a holder can only ever delete
 * a lock it still owns.
 *
 * Returns a release function; the caller MUST call it in a `finally` (see
 * `writePreferencesTo`/`updatePreferencesAt` below) or a crash mid-critical-section leaves a lock
 * for the NEXT writer to reclaim once it goes stale — never a permanent deadlock, but a real wait
 * for `LOCK_STALE_MS`.
 */
async function acquireFileLock(primary: string): Promise<() => Promise<void>> {
  if (_testOnlyDisableLock) return async () => {}
  const lockPath = lockPathFor(primary)
  await mkdir(dirname(lockPath), { recursive: true })
  const owner = `${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  const deadline = Date.now() + (_testOnlyAcquireTimeoutMsOverride ?? LOCK_ACQUIRE_TIMEOUT_MS)
  // R2-regression guard: a waiter that keeps landing on `staleReclaimed`/`lockVanished` on EVERY
  // iteration (plausible under sustained multi-process contention — repeatedly racing another
  // process's own create/release cycle) must still be bounded. This is spent EXACTLY ONCE: the
  // first time the deadline has already passed AND the lock looks free right now, this call gets
  // one final zero-delay retry instead of discarding a lock it may be entitled to (the original
  // R2 finding) — but if that retry doesn't land (still contended), every SUBSEQUENT free-looking
  // iteration past the deadline throws immediately rather than looping forever.
  let usedFinalFreeRetryPastDeadline = false
  while (true) {
    let created = false
    try {
      const handle = await open(lockPath, 'wx')
      created = true // R1: the lock file now exists — any failure from here on must unlink it,
      // or a transient ENOSPC/EIO on the write/close leaves a lock nobody holds and no writer on
      // this machine can proceed again until LOCK_STALE_MS (60s) elapses.
      try {
        await handle.writeFile(owner, 'utf-8')
        await handle.close()
      } catch (writeErr) {
        // Close the handle before unlinking: `writeFile` throwing leaves the fd OPEN, and this
        // path is retried on every contended write, so a repeating ENOSPC/EIO leaks one descriptor
        // per failure until the process hits its fd limit. `close()` on an already-closed handle
        // throws, hence the inner try — the write error is the one worth propagating.
        try { await handle.close() } catch { /* already closed, or closing failed too */ }
        try { await unlink(lockPath) } catch { /* best-effort — see the outer catch below too */ }
        throw writeErr
      }
      // Defend this lock against a contending process's staleness check while we're still
      // legitimately inside the critical section (B-2's second half) — a `setInterval` refresh
      // of the mtime, unref'd so it can never keep this process alive on its own. R3: re-reads
      // the file's OWNER before each refresh (not just its own remembered `owner` var) and stops
      // itself the moment it no longer matches — otherwise a heartbeat that fired blind would
      // keep refreshing WHOEVER'S lock now occupies this path after a stale-reclaim stole it out
      // from under this holder, making that stolen lock look perpetually fresh to everyone else.
      const heartbeat = setInterval(() => {
        void (async () => {
          try {
            const current = await readFile(lockPath, 'utf-8')
            if (current !== owner) {
              clearInterval(heartbeat)
              return
            }
            const now = new Date()
            await utimes(lockPath, now, now)
          } catch {
            // The lock is gone, unreadable, or the filesystem is misbehaving — nothing this
            // timer can fix; it will simply try again next tick (or the section will end and
            // clear it via `releaseFileLock`).
          }
        })()
      }, LOCK_HEARTBEAT_MS)
      heartbeat.unref?.()
      return () => releaseFileLock(lockPath, owner, heartbeat)
    } catch (err) {
      if (created) throw err // R1: NOT an EEXIST contention case — a real failure after we
      // already created the file, already unlinked above; propagate as-is, never re-enter the
      // contention/retry loop with a lock we just gave up on.
      if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') throw err
      // Someone else holds it (or held it and crashed) — decide whether we have POSITIVE
      // evidence the lock is free right now (staleReclaimed / lockVanished), which is the only
      // case allowed to retry `open()` without waiting. Every other path — including a failed
      // reclaim attempt (EPERM/EBUSY on Windows, EACCES/EROFS elsewhere) and a `stat` failure
      // that is NOT "the file is gone" — must fall through to the shared timeout check and poll
      // sleep below. B-3's finding: the previous version `continue`d straight from BOTH the
      // reclaim-attempt catch and the stat catch, so a lock this process can see but cannot
      // remove (or a permission error masquerading as "vanished") busy-spun at 100% CPU forever,
      // never reaching either the deadline check or the sleep.
      let staleReclaimed = false
      let lockVanished = false
      if (_testOnlyForceLockVanished) {
        // TEST-ONLY: skip the real stat/unlink dance entirely and just claim "free right now" —
        // see the seam's doc comment. The lock file on disk is untouched (still held by whatever
        // actually created it), so the next `open()` genuinely fails EEXIST again, reproducing
        // sustained known-free-but-still-contended pressure on every iteration.
        lockVanished = true
      } else {
        try {
          const st = await stat(lockPath)
          if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
            try {
              await unlink(lockPath)
              staleReclaimed = true
            } catch {
              // Could not remove it — another reclaimer may have won the race, or the filesystem
              // refused (EPERM/EBUSY/EACCES/EROFS). Either way this is NOT "known free now"; fall
              // through to the timeout+sleep tail like ordinary contention.
            }
          }
        } catch (statErr) {
          if ((statErr as NodeJS.ErrnoException)?.code === 'ENOENT') lockVanished = true
          // Any OTHER stat failure (EACCES/EIO/...) is not proof the lock vanished — treated as
          // ordinary contention below, never as a reason to retry immediately.
        }
      }
      // R2/round-3: a stale reclaim (or a lock that simply vanished) that lands AT OR AFTER the
      // deadline just freed the lock this call is entitled to take — throwing immediately would
      // discard a lock we are about to be able to acquire, for no reason but bad luck in when the
      // clock was read. But that "known-free retry bypasses the deadline" exception must itself
      // be bounded, or a waiter that keeps landing on ENOENT/a successful reclaim every single
      // iteration (repeatedly racing another process's create/release cycle) spins past
      // LOCK_ACQUIRE_TIMEOUT_MS forever — silently reintroducing the unbounded hang R4 exists to
      // prevent, and worse than the bug it replaced (that one at least threw). So: past the
      // deadline, a known-free signal is honored EXACTLY ONCE per `acquireFileLock` call (one
      // more zero-delay `open()` attempt); if the lock is still contended on the very next
      // iteration, it throws instead of granting another free pass.
      if (staleReclaimed || lockVanished) {
        if (Date.now() <= deadline) continue // still within budget — always retry, no cost to bound
        if (!usedFinalFreeRetryPastDeadline) {
          usedFinalFreeRetryPastDeadline = true
          continue // the ONE grace retry past the deadline
        }
        // Already spent the grace retry AND still seeing the lock as free-but-uncontested is a
        // contradiction in practice (the immediately-preceding `open()` should have succeeded) —
        // but if it somehow recurs, this is exactly the "keeps landing on known-free" case R2's
        // regression targets, so fall through to the throw below rather than looping again.
      }
      if (Date.now() > deadline) throw new PreferencesLockTimeoutError(lockPath)
      await new Promise(resolve => setTimeout(resolve, LOCK_POLL_MS))
    }
  }
}

/** Release a lock this process owns: only unlinks the file if its content still matches the
 *  owner token minted at acquisition (see the doc comment on `acquireFileLock`) — otherwise this
 *  is no longer OUR lock (we were reclaimed as stale while finishing up) and deleting it would
 *  steal mutual exclusion from whoever holds it now. Always clears the heartbeat first so it can
 *  never fire after release believes the section is over. */
async function releaseFileLock(lockPath: string, owner: string, heartbeat: ReturnType<typeof setInterval>): Promise<void> {
  clearInterval(heartbeat)
  try {
    const content = await readFile(lockPath, 'utf-8')
    if (content === owner) await unlink(lockPath)
  } catch {
    // Already gone, or unreadable — nothing more this process can safely do.
  }
}

/** Single write chain for the WHOLE module: every enqueued function awaits the previous one,
 *  so a read-merge-write can never interleave with another queued write and lose a change.
 *  `writePreferencesTo`, `readPreferencesFrom`'s legacy-migration branch, and `updatePreferencesAt`
 *  all enqueue onto this SAME chain, so none of them can interleave or clobber another.
 *
 *  Deadlock-freedom: `enqueueWrite` is called only from those call sites (never from inside
 *  a callback already running as part of this chain). The callbacks queued here call
 *  `readEffective` (a plain, non-enqueuing read) and `writeFileAtomic` (plain fs I/O) — neither
 *  calls back into `enqueueWrite`. `updatePreferences`'s `mutate` callback is synchronous and pure
 *  by contract (it must never itself call `readPreferences`/`writePreferences`/
 *  `updatePreferences`), so it cannot reintroduce a cycle either. No queued callback ever awaits a
 *  promise that is itself waiting on that same callback to finish; the chain is a straight FIFO
 *  with no cycle. */
let _writeChain: Promise<unknown> = Promise.resolve()

function enqueueWrite<T>(fn: () => Promise<T>): Promise<T> {
  const next = _writeChain.then(fn, fn)
  _writeChain = next.catch(() => {})
  return next
}

/**
 * Runs INSIDE the write's critical section, against the document the write is about to merge into. A non-empty
 * answer (the refused field names) writes nothing. Synchronous and pure, like a `PreferencesMutator`.
 */
export type PreferencesWriteGuard = (current: Preferences) => string[]

/** Merge `prefs` over the current preferences and persist to `primary`. Returns what `guard` refused
 *  (empty = written). Exported for tests. */
export async function writePreferencesTo(primary: string, legacy: string | null, prefs: Preferences, guard?: PreferencesWriteGuard): Promise<string[]> {
  return enqueueWrite(async () => {
    if (prefs.checkinDefaults !== undefined) {
      // Load only at the write boundary: checkin itself imports the preferences store.
      const { validateCheckinDefaults } = await import('./checkin')
      if (!validateCheckinDefaults(prefs.checkinDefaults)) throw new Error('invalid checkinDefaults')
    }
    const release = await acquireFileLock(primary)
    try {
      const { prefs: current } = await readEffective(primary, legacy, true)
      // Before the validation below: its error text says whether a directory exists.
      const refused = guard?.(current) ?? []
      if (refused.length > 0) return refused
      const { validateNayPreferencePatch } = await import('./sessions/nay-persona')
      const nayPatch = await validateNayPreferencePatch(current as Record<string, unknown>, prefs as Record<string, unknown>)
      const merged = { ...current, ...nayPatch } as Preferences
      await writePrefsFile(primary, merged)
      return []
    } finally {
      await release()
    }
  })
}

export async function writePreferences(prefs: Preferences, guard?: PreferencesWriteGuard): Promise<string[]> {
  return writePreferencesTo(PREFERENCES_FILE, LEGACY_PREFERENCES_FILE, prefs, guard)
}

/**
 * Atomically read-modify-write the preferences, running `mutate` inside the
 * single write chain — for state two writers can both change (the browser and an MCP tool filing
 * a session under a group). A plain `readPreferences()` then `writePreferences()` reads outside the
 * chain and writes a value computed from a stale read.
 *
 * `mutate` receives the current preferences and returns the keys to change (a shallow patch, like
 * `writePreferences`) or `undefined` for "nothing to do" — no write happens then.
 */
export type PreferencesMutator = (current: Preferences) => Partial<Preferences> | undefined

export async function updatePreferencesAt(primary: string, legacy: string | null, mutate: PreferencesMutator): Promise<Preferences> {
  return enqueueWrite(async () => {
    const release = await acquireFileLock(primary)
    try {
      const { prefs: current } = await readEffective(primary, legacy, true)
      const patch = mutate(current)
      if (patch === undefined) return current
      const { validateNayPreferencePatch } = await import('./sessions/nay-persona')
      const normalized = await validateNayPreferencePatch(current as Record<string, unknown>, patch as Record<string, unknown>)
      const merged = { ...current, ...normalized }
      await writePrefsFile(primary, merged)
      return merged
    } finally {
      await release()
    }
  })
}

export async function updatePreferences(mutate: PreferencesMutator): Promise<Preferences> {
  return updatePreferencesAt(PREFERENCES_FILE, LEGACY_PREFERENCES_FILE, mutate)
}
