# Architecture — web, core and tui source layout

> Moved verbatim from the former monolithic `CLAUDE.md` (index: `CLAUDE.md`). Read when: Looking for where something lives under `packages/web/src`, `packages/core/src` or embed-dist.

```
packages/web/src/ (React + Vite, port 47292 in dev)
  ├── lib/
  │   ├── app-context.ts        → AppContext interface (React context type shared by all pages)
  │   ├── componentCatalog.tsx  → catalog of all components available in the custom layout builder
  │   ├── chatModel.ts          → PURE: which model the Nay chat runs + its label, read off `/api/chat-harnesses` (the server's ONE model catalog, `server/model-catalog.ts` — each CLI's own list where it publishes one, the verified `HARNESS_MODELS` table + a typed id where it does not). The old hardcoded `chatModels.ts` is gone
  │   ├── chatSounds.ts         → 5 synthesized notification sounds via Web Audio API (Ping, Chime, Soft, Bell, Pop)
  │   ├── nayDock.ts            → PURE: the Nay chat's geometry (resizable docked panel) and WHERE a session opens — a detached window holding it is raised/restored, otherwise it opens in the panel; one session is never on screen twice
  │   ├── notifications.ts      → notification store (useSyncExternalStore) + render-time pt/en i18n (NOTIFICATION_TEXT keyed by code, interpolates meta)
  │   ├── nayNotify.ts / nayNotifyStore.ts / nayNotifyAnim.ts / notificationSounds.ts → the session notifications the floating Nay button SPEAKS (`components/nay/NayNotifyCard.tsx`): a card out of the button with reply / go / approve (options read off the screen, never blind) / snooze (15 min, 1 h, typed) / end (stale only, via `NayEndSession`), 4 entrances (`launch` default), 13 synthesized sounds. Every event also lands in the bell; the card replaces the OS notification only while the tab is visible; do-not-disturb silences all but the bell. See docs/nay-notifications.md
  │   └── harness.ts            → HARNESS_LABELS, HARNESS_COLORS, capable(harness, metric), HARNESS_INFO (data-source/contains/missing/note metadata for HarnessInfoPanel)
  ├── hooks/
  │   ├── useData.ts            → fetches /api/data + SSE subscription + useDerivedStats() + computeHarnessSummaries()
  │   └── useCustomLayout.ts    → custom layout state: named layouts, pinned projects, persistence
  ├── pages/
  │   ├── HomePage.tsx          → main dashboard (KPIs, charts, sessions)
  │   ├── CustomPage.tsx        → custom layout builder (/custom route)
  │   ├── CostsPage.tsx         → cost deep-dive page
  │   ├── RepositoriesPage.tsx  → repositories overview (/repositories): cards grouped by normalized git remote (RepositoriesList) so the same repo unifies across paths. **Only repos WITH a remote are shown by default** — remote-less sessions can't be attributed to a repo, so they're hidden behind an "Unlinked · N" toggle. Links to /repo/:id
  │   ├── RepoDetailPage.tsx    → per-repo detail (/repo/:id): scopes a repo via an overridden `repos` filter (no global filter mutation) + tabs Overview/Sessions/Dynamic Workflows. The "Dynamic Workflows" tab shows only when the repo has workflow runs from a `dynamicWorkflows`-capable harness, and renders each run as a step-by-step timeline (phases → agents) with a harness badge, and offers an "All / By session" view toggle that groups runs per session (see `lib/workflowSteps.ts` `buildWorkflowSteps` + `groupRunsBySession`)
  │   ├── TagsPage.tsx        → tags overview (/tags): a card per visible tag (GET /api/tags, aggregate-only) in a **grid or list** layout (persisted; grid ~6 metrics, list ~10), plus a create/edit drawer (source picker adds on pick, with a bulk checkbox mode beside it). Clicking a tag navigates to /tags/:id
  │   ├── TagDetailPage.tsx   → per-tag detail (/tags/:id) fed by GET /api/tags/:id: KPI row (cost, sessions, tokens), activity chart, ranked distributions (projects/repos/models/harnesses), per-source breakdown. Pencil + trash (ConfirmModal)
  │   ├── ToolsPage.tsx         → tools breakdown page
  │   └── ComparePage.tsx       → unified side-by-side comparison at /compare (per-harness colors; N/A for incapable metrics; sessions/messages/tokens/cost + comparatives: usage-by-hour with peak hour, busiest day-of-week, activity-over-time sparkline, peak token day / peak session cost)
  └── components/               → UI (charts, cards, heatmap, modals, PDF export)
      ├── SessionDrilldown.tsx  → **everything the store knows about ONE conversation**, as a HEAD
      │                          (what the session is) and a BODY (what it spent). Two surfaces draw
      │                          it: `SessionDrilldownModal` (a centred dialog, for the dashboard's
      │                          session lists — Home's "who leads" board, a repo's Actions tab, a
      │                          custom layout: pages with no aside to open into) and the sessions
      │                          workspace's **Metrics** tab in the right aside, reached from the
      │                          metrics card's own "see everything in the panel" link, where the
      │                          figures sit beside the conversation they are about. **The layout
      │                          follows the COLUMN, not the viewport**: the dense grids were
      │                          switched on `useIsMobile()`, which is right for a dialog that is
      │                          either 980px or the whole phone and wrong for a panel the reader
      │                          drags between 280 and 900px, so the body MEASURES ITSELF
      │                          (`NARROW_AT`) and `isMobile` answers only for the frame before the
      │                          measurement lands. The tab is ABSENT when the store has no record
      │                          of the conversation, and the LINK is withheld on the same fact —
      │                          a link into a tab that does not exist is the dead control this
      │                          product refuses everywhere. There is no `/projects` page: its two
      │                          panels (top projects, languages) are on Home, sessions are the
      │                          sessions workspace's, and the dimension the page was really asked
      │                          for is the REPOSITORY — `/projects` redirects to `/repositories`
      ├── nay/NayDock.tsx       → **the Nay chat is REAL SESSIONS** (docs/superpowers/specs/2026-09-29-nay-as-sessions-design.md). A Nay conversation is an ordinary managed `claude` session whose cwd is `~/.agentistics/nay-chat` (`isNayCwd`, core `nay.ts` — the cwd IS the marker, no new field), started by `POST /api/fleet/nay` (`sessions/nay-web.ts` = `runFleetSpawn` with the directory fixed, gated by the fleet's `localChat` AND the chat switch) and filed under the user group "Nay" (`planNayFiling`). The panel draws the workspace's own `SessionChat`, so the composer (attachments, metrics chip, mic, auto mode) is that one, never a copy; its tabs are **Nay** (running Nay sessions + new conversation) and **Sessões** (the same `SessionsAside`, whose new `onCreated`/`selectedId` props keep it in the panel instead of navigating). The fixed button is ALWAYS the chat button; detached windows minimize to orange pills. The old `TtyChat` (`claude --print` per message) is gone; the old `claude --print` route and its streaming drivers are deleted (the drivers that remain only say what is installed and register the MCP)
      ├── HarnessInfoPanel.tsx  → inline panel explaining each harness's data sources / what's captured / what's missing (and why) / caveats; driven by HARNESS_INFO in lib/harness.ts
      ├── PreferencesModal.tsx  → unified Settings modal with tabs: Preferences / Live / Install (Environment tab removed)
  ├── types.ts              → all shared types + pricing functions (single source of truth)
  ├── session-profile.ts    → **pure**: `profileOf(sessions, now)` — what THIS machine's sessions
  │                          usually look like over 30 days, so a suggestion is read against a
  │                          measurement instead of an invented threshold. Median beside mean
  │                          (measured over 692 sessions: median 30, mean 92 — the mean describes
  │                          no session anybody has). **`n` IS PER METRIC and it is the whole
  │                          feature**: a reader returns `undefined` when the session COULD NOT
  │                          answer — its harness cannot produce the metric (`HARNESS_CAPABILITIES`,
  │                          read here rather than inferred from a field being absent) or no
  │                          transcript was read for it — and a real number, **`0` included**, when
  │                          it was read and the answer is none. Both halves have to hold: while
  │                          `jsonl.ts` wrote `compact_count` only above zero, every `n` equalled
  │                          its `nonZero` and the panel printed `compacts: 2 (n=23)` beside
  │                          `messages: 2 (n=479)` — a rare event reported as typical, when 23 of
  │                          479 sessions compacted at all. `subagents` keys off `_source ===
  │                          'jsonl'` because `agentMetrics` is absent both when nothing ran and
  │                          when nothing was measured. Receives `now`; the day rule is UTC
  │                          (`start_time.slice(0,10)`), the one `tagSessionDay` uses (the billing
  │                          basis reads the LOCAL day since `localDayFromMs`)
  ├── format.ts             → shared display helpers: fmt(), fmtCost(), fmtDuration()
  ├── i18n.ts               → PT/EN translations
  ├── otel.ts               → OpenTelemetry helpers
  ├── chatUtils.ts          → TOOL_LABELS, formatToolName, etc.
  └── index.ts              → barrel re-export of everything above

packages/server/scripts/embed-dist.ts
  └── Reads packages/web/dist/ after vite build and generates
      packages/server/server/embedded-dist.generated.ts
      (assets embedded as strings/base64 for the compiled binary)
```
