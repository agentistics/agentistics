/**
 * preferences-scope.ts — which `Preferences` fields are a person's INTERFACE choices and which are
 * the HOST's own configuration. PURE.
 *
 * `PUT /api/preferences` is a whole-document write that every profile reached with no capability,
 * so a visitor of a `public` server could rewrite `scanRoots`, `archiveMode`, `chatEnabled`, the
 * backup destination… Now a PUT that CHANGES a `host` field needs `localShell` (403 before any
 * write); a `ui` field stays writable everywhere.
 *
 * THE CLASSIFICATION IS TOTAL, AND THE TYPECHECK SAYS SO: `preferences-scope.test.ts` assigns `PREFERENCE_SCOPE`
 * to a `Record<keyof Preferences, …>`, so a field added to `Preferences` fails `tsc` until somebody decides which
 * side it is on. (The module itself does not import `preferences.ts`: that module writes files, and importing it —
 * even for a type — would make this pure module a raw-writer helper in `delivery/doors.lint.test.ts`.)
 * A key the interface does not know (a hand-edited or newer file) is `host`: fail closed.
 *
 * "CHANGES" IS A COMPARISON, NOT PRESENCE. The Settings page re-sends the whole document it read,
 * so a host field that is merely PRESENT and equal to what is stored changes nothing and must not
 * be refused — otherwise a `public` visitor could not save a theme. `changedHostKeys` compares each
 * host field with the stored value (key order ignored).
 */
export type PreferenceScope = 'ui' | 'host'

export const PREFERENCE_SCOPE = {
  // ---- host: paths, commands, accounts, switches that gate host power, vault/cloud/backup ----
  delivery: 'host', // owner-proof mode; the route strips it anyway
  handoffConfig: 'host',
  checkin: 'host', // leadership agendas: they message sessions
  checkinDefaults: 'host',
  briefingAutoInstall: 'host', // writes managed skills into the assistants' own directories
  cloud: 'host', // the Cloud URL the CLI talks to
  scanRoots: 'host', // filesystem roots the wizard walks
  telemetryEnabled: 'host',
  telemetryNoticeDismissed: 'host',
  usageApprovedAt: 'host', // set only by the approve route; it switches usage telemetry on
  usageDeclinedAt: 'host',
  delegation: 'host', // which harnesses a native session may start
  acpHarnesses: 'host', // how the fleet starts sessions
  chatWorkingDir: 'host', // a directory a session runs in
  chatMcpEnabled: 'host', // attaches the agentistics MCP to a session
  chatEnabled: 'host', // the owner's switch for the chat
  shellEnabled: 'host',
  browserEnabled: 'host',
  browserHomeUrl: 'host',
  away: 'host', // autonomous mode
  experimental: 'host',
  envBackend: 'host', // Docker backend choice
  envBackendChosenAt: 'host',
  envBackendOfferedFor: 'host',
  editorEnabled: 'host',
  autoSwitchAccounts: 'host', // moves sessions between accounts
  archiveMode: 'host',
  archiveSessions: 'host',
  sessionPollMs: 'host', // capture cost of the host's poller
  backup: 'host', // destination directory, schedule, cloud upload
  diskCeiling: 'host', // disk floor that gates the host's worktrees
  sessionPresets: 'host', // a cwd + prompt that starts a session
  // ---- ui: how a person reads the product ----
  customLayout: 'ui',
  cursors: 'ui', // how a person's pointer looks in the dashboard
  monthlyBudgetUSD: 'ui',
  cardOrder: 'ui',
  lang: 'ui',
  theme: 'ui',
  currency: 'ui',
  textScale: 'ui',
  cardPrecision: 'ui',
  chatModel: 'host',
  chatHarness: 'host',
  chatEffort: 'host',
  chatSoundEnabled: 'ui',
  chatSoundId: 'ui',
  chatResponder: 'host',
  chatLabel: 'ui',
  opencodePlan: 'host',
  taskMessageSuggestions: 'ui',
  editorAutosave: 'ui',
  installDismissed: 'ui',
  pinnedSessions: 'ui',
  mutedSessions: 'host', // events/notifier.ts drops the message to the leader for a muted session
  sessionGroups: 'host', // custody of a delivery piece falls back to the folders (delivery/host.ts)
  idleSessions: 'ui',
  dismissedHealth: 'ui',
  notificationSettings: 'ui',
  nayMotion: 'ui',
  tagsLayout: 'ui',
  galleryView: 'ui',
  galleryScope: 'ui',
  skillFormat: 'ui',
  pricingGroupBy: 'ui',
  accessibility: 'ui',
  ui: 'ui',
  billing: 'host',
  comparisons: 'ui',
  sessionView: 'ui',
  finishedTasks: 'host', // seeds legacy tasks on a new board (sessions/task-source.ts)
  mouse: 'ui',
  tuiTheme: 'ui',
  tuiKeys: 'ui',
} as const satisfies Record<string, PreferenceScope>

/** An unknown key is `host`: a field nobody classified must not be writable by a visitor. */
export function scopeOf(key: string): PreferenceScope {
  return Object.prototype.hasOwnProperty.call(PREFERENCE_SCOPE, key)
    ? PREFERENCE_SCOPE[key as keyof typeof PREFERENCE_SCOPE]
    : 'host'
}

/** JSON with object keys sorted, so two equal documents compare equal whatever order they came in. */
function canonical(v: unknown): string {
  if (v === undefined) return 'undefined'
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    return `{${Object.keys(o).sort().filter(k => o[k] !== undefined).map(k => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`
  }
  return JSON.stringify(v)
}

/**
 * The `host` keys of `body` whose value differs from `current`. A `host` key ABSENT from the body is
 * untouched (the write is a shallow merge), and one that is present and equal is a re-sent echo.
 */
export function changedHostKeys(current: Record<string, unknown>, body: Record<string, unknown>): string[] {
  const out: string[] = []
  for (const key of Object.keys(body)) {
    if (key === 'ui') {
      // A whole-document PUT replaces ui; omitting a protected subkey therefore removes it.
      const nested = (v: unknown): Record<string, unknown> =>
        v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}
      // `floatingPanels` is NOT here: its only host consumer (identity migration) just renames keys.
      for (const subkey of ['muteWorkers', 'sessionRoles', 'forgottenSessionRows']) {
        if (canonical(nested(body.ui)[subkey]) !== canonical(nested(current.ui)[subkey])) out.push(`ui.${subkey}`)
      }
      continue
    }
    if (scopeOf(key) !== 'host') continue
    if (canonical(body[key]) !== canonical(current[key])) out.push(key)
  }
  return out
}
