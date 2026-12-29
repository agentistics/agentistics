# Important rules (web, server, mobile, preferences, misc)

> Moved verbatim from the former monolithic `CLAUDE.md` (index: `CLAUDE.md`). Read when: Any web/UI change (mobile rules are mandatory), preferences, date filters, streams, MCP launch, static caching.

## Important rules

- **A browser push stream is `openEventStream(url)` (`web/src/lib/streamMux.ts`), never `new
  EventSource(url)`.** A browser allows ~6 HTTP/1.1 connections per ORIGIN, shared by EVERY tab; each
  EventSource held one for as long as it was open, so two tabs (events + data + a chat stream per
  watched session + terminals) filled the pool, `/api/health` and every fetch queued, the second tab
  never booted and the Calls page said "the server is not answering" over a healthy server. The
  streams now ride ONE WebSocket per tab (`/api/stream-mux`, `server/stream-mux.ts`), which is outside
  that pool. Each subscription is replayed as a plain GET through `handleRequest` with the upgrade's
  own headers and IP, so every gate (rate limit, capability, host, auth) runs exactly as for the SSE
  route; only the push paths in `MUX_EXACT`/`MUX_NATIVE` are reachable, and the upgrade checks Origin (CSWSH).
  When the socket cannot be opened at all a stream falls back to a real EventSource. A new push route
  must be added to the server's allowlist; `streamMux.test.ts` fails on any raw `new EventSource(`.
- **A person's CHOICES live in `/api/user-prefs`, never `/api/preferences`, and the SCREEN stays in
  the browser.** `/api/preferences` is the MACHINE's file, and a choice does not belong there. Every `sharedPref.ts` store now defaults to
  `PERSONAL_PREFS`, App's choices (theme, lang, currency, card order/precision, budget, chat
  defaults) go through `putPersonal`, and App reads them ONLY from `/api/user-prefs` (the copies in
  the machine file are stripped from what it applies). Rules:
  - **`USER_UI_PREF_REGISTRY` (`user-ui-prefs.ts`) is the one closed list, and it says per key
    where the value lives ON A MACHINE.** A key that was already a top-level field of
    `preferences.json` (theme, lang, `chatHarness`/`chatModel`/`chatEffort` — read by the Nay
    launcher — `pinnedSessions`, `sessionGroups` — written by the MCP — …) stays `top`, so no data
    moves and no server reader breaks; a new key goes under `ui.<key>`. `user-ui-prefs.test.ts` holds the mapping to the
    `Preferences` interface's own fields: a key is `top` exactly when that interface declares it.
  - **Values are any JSON value with a byte cap per key**; an unknown key or an oversized value is
    REFUSED (400), never dropped. Machine gates (`chatEnabled`, `shellEnabled`, `archiveMode`,
    `team`, …) are not personal and can never ride this door.
  - **A store moved off `localStorage` keeps its old key AND its old format** (`encode`/`decode` for a
    `'1'`/`'0'` flag or a bare string, `seed` for a copy that lived under other keys) as the first
    paint, and is written up ONCE PER KEY PER BROWSER (`adoptLocalWhenAbsent`, `migrateLocalOnce`,
    `MIGRATED_PREFIX`) — without that bound a shared browser copies one arrangement into another's. Components FOLLOW the store (`subscribe`), never seed once.
  - **The line**: a CHOICE moves (pins, groupings, which panel is docked where, which tab, which
    terminal the band shows, a dismissal); what depends on the SCREEN stays per device — pane widths
    and sizes, the rail width (split out of `panelSlots` on purpose), the shell band's height/open
    state/geometry, split ratios, terminal zoom, a collapsed sidebar, the Nay button's position —
    because a phone and a desktop must not fight over one value. Caches and first-paint mirrors stay
    local. `web/src/lib/userPrefs.registry.test.ts` fails when a store names a key the registry does
    not list, or when web code PUTs a choice to `/api/preferences`.
- **Anything agentop writes OUTSIDE its own directories is an explicit act of the user, and is
  exactly reversible.** `~/.bashrc` and `~/.zshrc` (`autostart.ts`), `~/.claude/settings.json` and
  `~/.claude/skills/` (`cli-hooks.ts`): each is written only behind a command the user typed, never
  as a side effect of installing or configuring agentop, which may only ever SUGGEST it. Those files
  hold other people's configuration, so the write is a MERGE that preserves every key it did not
  author, a document it cannot merge into is REFUSED rather than repaired, running it twice changes
  nothing, and the uninstall removes exactly what the install wrote — including the containers that
  existed only to hold it. If the target tool is not installed at all, the command says so and
  creates neither directory nor file.
- **EVERY new screen and EVERY layout fix MUST also deliver its mobile version — no exceptions.**
  A change is not done when it looks right at 1440px. Before calling any UI work complete:
  - Build the mobile branch *in the same change*, not as a follow-up. A "we'll do mobile later" pass
    is how the whole governance area shipped desktop-only and needed the C4 rescue.
  - Follow the existing conventions rather than inventing new ones — `useIsMobile()` (768px),
    `MobileAreaBar` (the place pill + its areas sheet), full-screen drawers/modals, the `.ag-grid cols-N` utility,
    tables collapsing into `RecordCard` lists, `MultiPicker`/`Select` popovers that flip up.
  - **Touch targets ≥ 44px on mobile** — and 44px is the *mobile* number: applying it on desktop
    too turns a segmented control into a row of buttons.
  - **Any `<input>` visible on mobile computes to ≥ 16px** or iOS Safari zooms the viewport and
    breaks the sticky header. `index.css` has a global guard; do not override it with an inline
    `font-size` on the field.
  - **Verify at 390px, do not assume**: `document.documentElement.scrollWidth <= window.innerWidth`
    must hold on every page. Wide tables and code blocks scroll inside their own container, never
    the page body.
  - New pages need ONE entry: their area page in `lib/appAreas.ts` (`APP_AREAS`). The desktop tree,
    the Sessões rail, the phone's place pill and its sheet all read that registry, so a page added
    there is reachable everywhere; a route left out of it must be listed in `UNLISTED_ROUTES`.
- **A REOPEN LANDS SOMEWHERE, and the wait belongs to the ID.** Reopening retires the row it was
  asked about and mints a new one, so the id in the URL stops naming anything the instant it
  succeeds. `lib/sessionRoute.ts` is the ONE place both halves live — `reopenedSessionRoute` (the
  path plus the state that says the row is coming) and `arrivalFor` / `stillArriving` (the budget),
  all pure and tested. Two rules, each of which was a real defect:
  **(a) EVERY surface that can reopen must follow the new id.** Four can: the row menu
  (`SessionActions.onOpened`), the composer's own Reopen button (`SessionChat.onReopened`), the
  aside's row handler, and the header's menu. Two of them kept only the message, on the written
  belief that "the page follows it there" — nothing followed it, `collapseSupersededSessions`
  dropped the retired row on the next poll, and the page fell through to the fleet OVERVIEW
  permanently. Reported as "reabro uma sessão e ele me joga pra tela de sessions". `SessionChat`
  still does not navigate — it reports the id and the PAGE decides, which is why the callback is
  the same one the row menu already gets: two Reopen buttons on one screen must land in one place.
  **(b) THE "IT IS ON ITS WAY" BUDGET MUST BE KEYED ON THE ID, NEVER ON THE MOUNT.** It was a
  `useState(() => Date.now())` taken once, so it measured from when the PAGE was opened. Creating
  from the overview remounts the page (`sessions` and `sessions/:sessionId` are different
  `<Route>`s), which is why it always looked right; a reopen is `/sessions/A` -> `/sessions/B`, the
  same route, no remount, the stamp long spent — so even a correctly-navigating reopen showed the
  overview for the whole poll interval. `handedOver` had the same shape and the same bug: flipped
  once per mount, only the FIRST arrival ever got its finish frame.
- **A DATE FILTER IS ANSWERED BY `SessionMeta.daily`, AND AN UNBOUNDED RANGE IS ANSWERED FROM THE
  OTHER SIDE.** A session is a SPAN whose four counters are LIFETIME totals, so filing it on the day
  it STARTED empties "today" for anyone whose session has been open since Tuesday, and filing it on
  every day it TOUCHES measured **86x** too high on a real machine (4.446.955.424 tokens against a
  true 51.465.608) — that version shipped and was reverted. `daily` is the third answer and it is a
  MEASUREMENT: the parser already walks every turn and every turn carries a timestamp.
  `web/src/lib/sessionDaySlice.ts` spends it — `sliceSession` cuts the session once and every total
  downstream inherits the cut. **A session with no `daily` keeps the start-day rule** (`null`, never
  a zero: one that cannot be split is not one that did nothing), **an unbounded range slices
  nothing**, and **a range too long to enumerate must not be expressed as a day set at all**:
  `daysBetween` STOPS at `MAX_RANGE_DAYS` (400) and `all` starts at the EPOCH, so its set was
  `1970-01-01 … 1971-02-04` and every session carrying `daily` was tested for membership in a window
  it could not fall in — **397 of 662 sessions dropped out of the default view**, silently, because
  the survivors were exactly the older records with no `daily`. Past the cap use `activeInWindow`
  (the SESSION's own days), and treat a set sitting exactly AT the cap as unusable rather than
  complete. `Today` is its own preset ("only today, in progress") and is not the calendar's "today"
  ("up to today"); both end at the END of the day, so a session a few seconds ahead of the browser's
  clock is not excluded.
  **THE HOUR CHART IS CUT THE SAME WAY, and it needed its own field to be cuttable at all.**
  `message_hours` is a LIFETIME array of hour-of-day values carrying no day, so it survived every
  cut `sliceSession` made around it: with `Today` selected on a real machine the "Usage by hour"
  chart drew bars in ALL 24 HOURS for someone who had started at 8am, totalling 33.427 against the
  4.905 messages the card above it reported under the same filter. `SessionDayUsage.hours` is the
  measurement (hour of the LOCAL clock -> count, written in `jsonl.ts` at the same line that pushes
  to `message_hours`, so the two can never disagree), `sliceSession` sums it and `expandHours`
  rebuilds the array — which is what lets the chart, the PDF export and the drilldown read the
  range's hours without any of them knowing a range exists. `user_message_timestamps` is FILTERED
  rather than rebuilt: those are instants and carry their own day. A session whose days carry no
  `hours` (a record written before the field existed) KEEPS its lifetime array, the same rule a
  session with no `daily` already had — a record that cannot be split is not one that did nothing.
  **PER-DAY SERIES USE THE SAME SPLIT** (`dayParts` in `useData.ts`): the calendar, the per-harness
  trend, `apiCostByDay` (so the plan basis), the Claude cache's gap days and the repo sparkline file
  each session on the days it WORKED inside the window, never on `start_time`; a session with no
  `daily` keeps its start day, and `sessions` in the cost series counts it once. Under a date filter
  the Claude day series is the headline's own composition (cached days apportioned + covered days
  exact). `daily` records no tool calls, so `tool_counts` / `tool_output_tokens` are APPORTIONED by
  each day's share of messages (`countsByDay`, cumulative rounding: the days add up exactly). Git
  commits, lines and files are still lifetime on a cut session, and so is the Compare page's
  activity-over-time (`computeHarnessSummaries`).
  **The CARDS are not the sum of the calendar.** "Sessions" counts a session ONCE, on its start day
  (the cache's own count plus the sessions started on a day it does not hold), never once per worked
  day; and with no date cut, messages and tool calls are the lifetime counters, because the parser's
  `daily.messages` over-counts them (measured ~+45 % on "all time"). Only a bounded range reads the days.
  **The remaining artefact is the UTC day itself, and it is deliberate**: a `daily` key is a UTC day
  while an hour bucket is local, so at UTC-3 `Today` legitimately includes the previous evening's
  21:00-23:59. Every other figure under that filter has the same boundary; giving the chart alone a
  local day would make it disagree with the cost and the messages beside it, and no day-granular
  split can express a local day for a non-UTC zone.
- **A SYSTEM NOTE SAYS WHAT IT MEANS, AND GOES WHERE ITS ACTION IS — OR SAYS SO.** A note is the
  harness acting under the user's role: `chat-envelope.ts` names the KIND in one phrase and drops
  the BODY, which is right (a `system-reminder` is a page of text nobody wants in a chat) and
  leaves a chip whose whole content is a label about something the reader can neither see nor
  reach — reported as "nunca sei o que eles significam". `web/src/lib/chatNote.ts` (pure) is ONE
  ROW PER NOTE carrying all three answers together — the Portuguese, the one-sentence explanation,
  and the aside `tab` where its action is. One table and not three, because a note that gained a
  translation without anyone deciding whether it leads anywhere is the silent half-answer this
  replaces; `chatNote.test.ts` greps the server's own sources and fails the build when a note can
  be emitted that this table does not carry — the gap the old `SYSTEM_NOTE_PT` fell into when five
  readers arrived with notes of their own. **TWO SHAPES, deliberately different**: a note with a
  destination is a button wearing an arrow that calls `openArtifacts(tab, ref)` — the same call the
  edge strip makes, so it opens the ASIDE and never a full screen — and a note with nowhere to go
  tells you instead, on tap as well as hover, because a phone has no hover. One appearance for both
  would make half the chips silently inert. **`tab` is NOT filled in wherever it would fit**:
  `command output` would point at the `live` feed, hundreds of rows deep, with no step id on the
  turn to land on, and the click would arrive at the top of a list to be searched — which the edge
  strip's own comment already calls a navigation control rather than an answer. Those explain and do
  not navigate.
  **A NOTE THAT CAN NAME THE THING CARRIES IT** (`ChatTurn.systemRef`), and until it did, a chip
  that navigated still landed on a list to be hunted. The body knew: measured on real transcripts, a
  skill load carries `Base directory for this skill: <dir>` and a re-invocation carries
  `(Re-invocation of /<invocation-name> — …`. The BODY stays dropped; only the identity is kept, and
  it is kept in the form the panel LISTS — `HarnessSkill.name`, prefix and all — through the pure
  `skillNameFromDir`, which reads the layout off the `SkillSource` the harness already declares
  rather than re-deriving it. `skill-source.ts` exists for exactly that: `chat-envelope.ts` is a
  zero-import pure parser and importing the skills READER would have dragged `HOME_DIR` and the
  whole of `config.ts` into it. A directory matching no declared source yields NO reference rather
  than its basename — a basename looks like an answer and matches no row. **The aside's focus
  machinery was already complete and disconnected**: `openArtifacts` has always taken a `ref`,
  `EventRow` has always answered `focused` by opening itself, scrolling into view and flashing, and
  the state was computed and faded on a timer — nothing ever passed the prop, so the live feed's own
  `openArtifacts('live', hint.ref)` landed at the top of the feed too. Both lists are wired now,
  through the pure `noteFocus.ts`: `ROW_FLASH` is one constant so two tabs cannot disagree about
  what "the one you asked for" looks like, an ABSENT reference focuses nothing, and a reference NO
  row carries is SAID in words — a tab that opens and highlights nothing is indistinguishable from a
  button that did not work. The highlight FADES (4 s), because it answers "which one" and a marker
  that stays becomes part of the row; re-pressing the same chip re-arms it, since the request is
  keyed on its own `at`.
- **A TRANSCRIPT THAT IS NOT THERE YET IS NOT A TRANSCRIPT THAT IS NOWHERE.** Three resolvers
  memoized their answer by conversation id — the found path AND the `null` — so an unresolvable id
  cost one scan instead of one per poll. The intent is right; caching the `null` was not. **A
  harness writes a conversation's transcript when the conversation first says something**, so a
  session agentop has just started has no file for its first seconds, the chat view's very first
  poll lands inside that window, and the miss was then handed to every later poll FOR THE LIFE OF
  THE SERVER PROCESS. Reported on a session created from the wizard: the step-3 prompt never
  appeared, the next message sat at `delivered to the session — not read yet` for eight minutes,
  and no reply ever arrived — while the terminal tab, which reads the pane and not the transcript,
  showed the whole conversation. Confirmed by the clock: the chat came back only because the server
  was restarted 13 minutes later, which is the only thing that clears a per-process memo.
  `transcript-path-memo.ts` (pure) is the one rule now — **a miss expires**
  (`TRANSCRIPT_MISS_TTL_MS`), the same shape and the same reason as `repo-facts.ts`'s negative TTL,
  and **a found path is remembered until it stops being there**. That second half used to read "a
  found path is remembered forever (a transcript does not move)", and **a transcript moves**: Claude
  Code files it under the project directory derived from the session's CURRENT cwd, so a session
  whose cwd changes has its `<id>.jsonl` re-filed elsewhere — measured 2026-09-08 on a live 2.4 MB
  conversation that left `-home-mithrandir-agentistics/` for `…--claude-worktrees-session-shell/`.
  The remembered path then failed every read, `chat-web.ts` turned that into `turns: []`, and on a
  LIVE session that carries no `unavailable` — so the panel drew **"This conversation has no
  messages yet" over a full transcript** and the user stopped receiving replies entirely, with the
  terminal tab the only way to read anything. **A cwd change is not the only route and not the
  common one**: Claude Code deletes transcripts older than `cleanupPeriodDays` (30 by default) on
  every startup, which fails identically. The scan that finds the file in its new home was already
  written and already correct; it was never reached, because the memo answered first. So
  `resolveMemoizedPath` VERIFIES before answering, forgets a path that is gone, and — because
  `remember` clears any miss — scans on that same call. It is also the ONE place the
  remembered → direct → scanned shape lives; it was written by hand in all three resolvers, so this
  was the same bug three times. Beside it, `chat-web.ts` now REFUSES IN WORDS when a transcript
  resolves and the READ fails, which was the last step at which a blank pane was still possible.
  And the two costs are separated: Claude's DIRECT
  path is one `stat` and is checked on EVERY call, so a new session is readable the moment its file
  appears, while only the SCAN (a `readdir` plus a `stat` per project — 281 of them on a real
  machine) is paced by the TTL. **claude, codex and kimi** memoized and are fixed; **antigravity,
  copilot and gemini** need no memo — each computes or checks its two candidate paths on every call
  — and are immune by construction. A new reader that needs a DIRECTORY LISTING to find its file
  needs this memo, and needs it this way round.
- **A CHECK THAT CANNOT ANSWER MUST SAY SO, NOT RETURN THE CONVENIENT ANSWER.** `sendTextTo` types a
  prompt and sends `Enter`, and `submit-check.ts` exists because tmux's exit code says the keys were
  WRITTEN and nothing about the harness having acted on them. Its test was `frameChanged` over the
  whole pane — "what a submit reliably does is change the frame: the input empties" — which is true
  of a STILL pane and meaningless on a BUSY one: a session mid-turn advances its spinner glyph, its
  elapsed timers and its token counter on its own. Measured 2026-09-08 on a live pane, two captures
  200 ms apart with NOTHING sent between them, three lines differed. So the check returned `true` on
  the first 60 ms poll of every send to a working session, the bounded retry NEVER fired, and a
  swallowed return was reported as delivered — the composer cleared and the row said "delivered · it
  reads this when its turn ends" over a prompt still in the harness's input box, found there with 36
  minutes on the clock. **That is the worst place to lose the retry**: a busy session is exactly
  where the return is at risk (the input arrives as one burst, the harness reads it as a paste, and
  a return landing inside that burst is a newline) and also the only place a successful submit shows
  nothing, because the message goes to a queue rather than starting a turn. So the pane is ASKED
  whether it animates — two captures before the return, nothing sent between — and `needsSecondReturn`
  resolves every case it cannot settle TOWARD the keystroke: a redundant return on an emptied input
  does nothing, a missing one strands a message until somebody opens the terminal. A still pane keeps
  the old behaviour exactly.
- **A SESSION'S GIT STATS ARE READ WHERE IT WORKED, NOT WHERE IT IS FILED.** `project_path` is the
  transcript's FIRST cwd — the project the session belongs to — and `current_cwd` is where it ended
  up. They differ exactly in the git-WORKTREE case this file mandates for concurrent work, and a
  worktree sits on a branch the main checkout's HEAD has never seen: `git log` in the project
  answers with nothing, so the session card read `Commits 2 · Lines +0 / −0 · Files 0` — a count of
  commits beside a confident zero of what they changed. Measured on the reporting machine: nothing
  in the checkout, **+688 / −66 over 25 files** in the worktree, for the very window that produced
  those commits. `sessionGitPaths` (pure) asks where the session ENDED first and keeps the project
  as the FALLBACK (a session whose last directory is not a repository at all), and holds ONE entry
  whenever the session never moved — asking twice for the ordinary case is the git work
  `git-stats.test.ts` exists to bound. `getSessionFileStats` takes the first directory that has
  anything to say and never a per-field max across two, which could report lines from the worktree
  beside a file count from the checkout: a pair that never co-existed. Same distinction
  `sessionAtCwd` already makes for live-session detection.
- **THE SESSION CARD'S BASIS TOGGLE IS LOCAL, AND IT IS ABSENT WHEN NO PLAN COVERS THE HARNESS.**
  `SessionStatsMenu` opens on the DASHBOARD's `costBasis` and can be switched to the other basis to
  read one session — re-seeded from the global on every open, changing nothing global, so closing
  the card is what puts it back because nothing was ever moved. The factor is
  `sessionPlanFactor(planBasis.basis, harness)` — **per harness, never the aggregate**: a session is
  one harness's spend, and rescaling it by a factor that also covers a subscription paying for
  something else allocates it against a plan it has nothing to do with (same rule
  `AgentMetricsPanel` follows). A `null` factor removes the TOGGLE rather than leaving a Plan button
  whose one outcome is "no registered plan". The row's key is `costBasisLabel`, which follows the
  basis ACTUALLY applied — `viewCost` hands back the API figure flagged when it cannot produce a
  plan one, and labelling that "plan" would put a real API cost under the user's subscription. Both
  money figures in the card (the session's and its subagents') move together: two bases in one card
  is a card that cannot be added up.
- **`fleetIndex` IS A LOOKUP, AND ITS `values()` ARE NOT THE FLEET.** It keys every row TWICE on
  purpose — by its own id and by its conversation id, so one map answers a link carrying either —
  so a session that knows its conversation is in it twice. The broadcast picker was built by
  iterating that map and offered `Active 22` on a machine running 11 (8 `waiting` + 3 `working`),
  over an `All` of 357 against a fleet of 329: every session with a conversation link was listed
  twice and counted twice, on a button that writes into live assistants. `buildPickRows`
  (`web/src/lib/sessionPick.ts`, pure) now owns both picker lists and DEDUPES BY ID — deliberately
  there rather than at the one caller, because the map is correct as a lookup and the next caller to
  iterate it would hit the same thing.
- **A COUNT IS WHAT MATCHED, NEVER WHAT A CAP RETURNED.** The new-session wizard's tabs read
  `Repositories 12 · Projects 12 · Folders 12` on a machine holding 237 / 211 / 5.284 — they were
  counting the rows they had been handed, and `PROJECTS_PER_KIND` is 12, so every tab showed the cap
  whatever the machine held and whatever was typed. `findProjects` returns `{rows, totals}` (the
  totals from the pure `countPerKind`, over the SAME `kindOf` the cap is applied with, so a row can
  never be counted under one kind and budgeted under another), `/api/fleet/new` carries
  `projectTotals`, and `kindCount` / `kindMore` (`web/src/lib/projectTabs.ts`) put the true total on
  the tab plus "Showing 12 of 237" under the list. `projectTotals` is OPTIONAL on the wire: absent
  means an older server did not say, and the tabs then count their rows and claim nothing more.
- **A tag may be pinned to a PERIOD** (`TagDoc.window`, inclusive `yyyy-MM-dd`, each end independently
  optional) — that is what makes a tag answer "I ran harness X on this project from the 4th to the
  18th; what did it cost?" instead of only "these sources, all time". It is an AND on top of the
  source union, so like `filters` it can only ever narrow. Two rules:
  **(a) the day rule is `tagSessionDay` (`start_time.slice(0,10)`)**, the same one `tags-detail.ts`
  uses for the daily series — a local-clock day would be more correct in isolation and wrong here,
  since at UTC-3 a 23:00 session would sit inside the window while being plotted on the next day's
  bar of the tag's own chart; **(b) `packages/web/src/lib/tagMatch.ts` mirrors the rule by hand**
  (the web bundle cannot import `packages/server/*`), so the window must land in BOTH or the tag's
  card and the tag FILTER disagree — `tagMatch.test.ts` has a cross-check that fails when only one
  side is updated. Because the period is per tag, `makeTagFilter` evaluates tag by tag; the old
  flattened source union cannot express it.
- **Tags are aggregate-only** — tag responses return **only counts and sums**, never session rows, transcripts or agent metrics. Tag math runs against the machine's own session set, per-session (never from `stats-cache.json`).
- **`stats-cache.json` is Claude-only** — never aggregate non-Claude harness metrics from it; use per-session sums for all other harnesses (see "Multi-harness tracking" above)
- **Harness adapters are modules, not packages** — all adapters live under `packages/server/server/adapters/`; never create a separate package per harness
- **`stats-cache.json`** has no project-level granularity — project filters are computed by summing individual sessions
- **Tokens per model/day**: `dailyModelTokens` only stores totals; input/output split uses global statsCache proportions as an approximation when filtering by date
- **Sessions have an optional `model` field** — extracted from the JSONL file by `server/data.ts` when not already present in session-meta. Use `blendedCostPerToken` as fallback when `model` is unknown (e.g. per-session cost column in PDF export)
- **Sessions have an optional `title` field** — the Claude-generated session title, parsed from the transcript's `ai-title` line (or legacy `summary`) by `server/jsonl.ts`. The UI displays it via the shared `sessionLabel()` helper (`@agentistics/core`), which falls back to `first_prompt` with `<local-command-caveat>`/`<command-name>` wrappers stripped — never render `first_prompt` raw as a title
- **Agent metrics** are only available for sessions whose JSONL files are accessible; `_source: 'meta'`-only sessions won't have them
- **Streak**: counts backwards from today; if today has no activity, starts from yesterday — intentional behavior so users are not penalized for not having worked yet today
- **BRL costs**: conversion via `/api/rates` (fetches live exchange rate); falls back to a fixed rate if the API fails
- **Session sources**: `_source: 'meta'` sessions are the most complete; `'jsonl'` and `'subdir'` are fallbacks with partial data (no git line counts, no cache tokens)
- **Binary mode**: `agentop server` sets `SERVE_STATIC=1`; `index.ts` then binds **two ports with one shared request handler** — `PORT` (47291) is the api + mcp endpoint, `WEB_PORT` (47292) serves the web dashboard (the URL you open). Same handler → the SPA on 47292 makes same-origin `/api/*` calls that resolve locally, so 91 stays api+mcp and 92 is the dashboard. The startup log lists `web` (92) above `api` (91)
- **Machine in Docker**: `docker/machine.yml` runs a machine in a container — mounts the host harness dirs read-only + `~/.agentistics` read-write, host networking. Offered as the `docker` option in the control center's Services tab. Run the machine in Docker **or** natively, never both
- **Live sessions are host-process detection, and every layer must stay honest about it.**
  `live-sessions.ts` reads the machine's own process list on Linux (`/proc`) and macOS (`ps` +
  `lsof`, via `macos-processes.ts` pure parsers + `macos-processes-io.ts` IO — no `/proc`
  equivalent exists there). Rules:
  - **The macOS reader has a STATED LIMIT this repo's other readers don't carry: it was written
    against `ps`/`lsof`'s documented output shapes, never measured against a live Mac** (no macOS
    machine was available when it was built). Its own header names the two consequences —
    `command=`'s space-joined argv cannot distinguish an argument containing a space from two
    arguments, and `comm=` is assumed to print the full executable path the way it does for an
    ordinary (non-app) process there, unlike Linux's kernel-truncated 15-character `comm`. Verify
    against a real Mac before trusting it the way the Linux path is trusted.
  - **A process cwd is matched against `sessionAtCwd`, which accepts EITHER `current_cwd` or
    `project_path` — never `sessionCwd()`.** The two disagree precisely in the worktree case this
    repo mandates: `claude` is launched at the repo root and its kernel cwd stays there, while the
    session records the worktree as `current_cwd`. Matching the more specific one alone matched
    NEITHER end and reported every session closed. It stays EXACT on both paths — a prefix test
    would let a process in `$HOME` claim every session on the machine.
  - **An empty list is never rendered as a zero when detection is impossible.** `scanProcesses`
    returns a `LiveUnavailableReason` (an unsupported platform — neither Linux nor macOS, so
    Windows — an unreadable `/proc` or a failed `ps`/`lsof`, a container that cannot see the host,
    one whose uid cannot read a host cwd, or the capability being off) and `liveEmptyNotice`
    (`web/src/lib/sessionLive.ts`, pure, EN+PT) is the ONE place that turns it into a sentence —
    the same N/A-versus-a-confident-0 rule `HARNESS_CAPABILITIES` applies to metrics.
  - **A container needs `pid: host` AND the host user's uid.** `pid: host` alone yields the process
    list but `/proc/<pid>/cwd` is ptrace-gated, and the image runs as uid 10001 while the
    assistants run as the host user. `docker/machine.yml` sets `pid: host` and documents
    the `user:` line as a deliberate opt-in that trades the hardening for the feature.
    (Docker on macOS runs a Linux VM, so this container path is
    Linux-only regardless of the host OS — it is not how the native macOS reader is exercised.)
  - **The process read is gated by `CAPS.localProcesses` inside the handler**
    (`readLocalLiveSnapshot` in `index.ts`), NOT by registering the path in `capability-guard.ts`:
    `/api/live-sessions` is gated this way so the route itself stays registered.
    `capability-guard.test.ts` pins that exemption and asserts the module has exactly one import
    site.
  - **`mcp-admin.ts`'s separate `/proc` reader (for MCP server processes, matched on argv rather
    than being a harness) stays Linux-only on purpose** — it answers `'unsupported-platform'`
    directly on macOS rather than through `detectionUnavailable`'s darwin branch, which now
    describes `live-sessions.ts`'s own `ps`/`lsof` reader and would otherwise claim a tool this
    reader never runs failed.
- **An MCP registration launches `agentop mcp` unless a checkout is present** (`server/mcp-launch.ts`).
  Every assistant used to be registered with `bun run <repo>/packages/mcp/agentistics-mcp.ts`, a file
  only a clone has — on an installed binary the path resolved inside `/$bunfs/root` and the MCP never
  started on anyone else's machine while the banner printed `mcp ●`. Never write a registration that
  names a repository path directly; go through `agentisticsMcpLaunch()`. `agentop mcp` is dispatched
  FIRST in `cli.ts` because stdout is the protocol there. Every `agentop server` boot re-registers it
  for every installed assistant, and removes any OTHER copy of the agentistics MCP in `~/.claude.json`
  (another name, or a project's local scope, which outranks user scope) — `staleAgentisticsMcps`
  lists only entries it can prove are ours, so a hand-installed older npm copy cannot keep serving
  stale tools across restarts.
- **A spawn from the browser/cockpit/VS Code is checked like one from the CLI.** `spawnManaged` refuses
  a harness whose binary is not on the server's PATH and kills a pane that died at launch
  (`sessions/spawn-check.ts`, `LAUNCH_SETTLE_MS`) BEFORE any registry row is written; a unit that
  predates `Environment=PATH` is repaired on `agentop restart`/`upgrade` by `migrateUnitPath`, and the
  line is written QUOTED (`systemdPathLine`) because systemd splits a bare value at the first space.
- **`packages/server/server/embedded-dist.generated.ts`** is in `.gitignore` — auto-generated, never commit it
- **`packages/server/` modules** are server-only — never import them from `packages/web/src/` (Vite would try to bundle them and fail on Node/Bun APIs)
- **`@agentistics/core`** is the shared package — import types, pricing, and formatters from there; never duplicate them inline
- **Custom layout persistence**: `useCustomLayout` saves `{ layouts, activeLayout, pinnedProjects }` to `/api/preferences`. Layouts open **locked** by default; edit mode requires clicking "Edit". When all layouts are deleted, `active` is `''` (empty string) — CustomPage shows an empty state in this case
- **`componentCatalog.tsx`** is the single source of truth for what can be placed on the custom page — every component has a `render(ctx: AppContext)` function; to add a new component, add it there
- **`app-context.ts`** defines `AppContext` — the shape of the outlet context passed from `App.tsx` to all pages via `useOutletContext<AppContext>()`. Add new global state here when it must be accessible from any page or from custom layout components
- **`format.ts`** contains shared display helpers (`fmt`, `fmtCost`, `fmtDuration`, `fmtFull`) — never duplicate these inline
- **`chatSounds.ts`** (`packages/web/src/lib/chatSounds.ts`) defines `CHAT_SOUNDS` (5 sounds: ping, chime, soft, bell, pop), all synthesized via Web Audio API — no audio files needed. `chatSoundId` preference is wired through App.tsx → TtyChat.tsx
- **`PreferencesModal.tsx`** is the single Settings modal — it replaced 3 separate modals with one tabbed interface (Preferences / Live / Install / Environment tabs). Do not add separate settings modals.
- **There is no per-harness page** (the old `/h/:harness` + `HarnessPage` are gone) — never create one page per harness. A per-harness VIEW is the harness FILTER, which every dashboard page honours, and harness data-source info is **Settings → Data sources** (`DataSourcesSettings.tsx`: one tab per harness in `SURFACE_HARNESS_ORDER`, rendering `HarnessInfoPanel` from `HARNESS_INFO` in `lib/harness.ts`); do not add per-harness info icons or modals elsewhere.
- **A harness appears in the selector and Compare page** only when `AppData.harnesses` includes it (i.e., it contributes at least one real session). Gemini bootstrap-only stub files do not count.
- **PWA**: `vite-plugin-pwa` is configured in `packages/web/vite.config.ts` with `devOptions: { enabled: true }`. Icons are in `packages/web/public/icons/`. The Install tab in PreferencesModal handles both web PWA install and desktop app download.
- **An image whose URL stays put must be REVALIDATED, and REFERENCED BY ITS CONTENT HASH.** The server
  kept every embedded file that was not the shell for a YEAR (`max-age=31536000`), including the icons,
  favicons and logos — files under stable, unhashed URLs. A browser (and an installed PWA, which reads its
  manifest icons once and keeps them) holds whichever version it fetched first, so a rebranded logo went
  on showing the old one, and an icon that had already been corrected went on showing the thick version
  it had cached: reported as "nothing changed, even with ctrl+shift+r", then "still thick when I install
  the PWA". `static-cache.ts` (pure) is the policy: the shell never, `/assets/*` and `/fonts/*` for a year
  (their URL changes with their content), everything else `no-cache` with an ETag (a 304, not a
  download). Changing the header alone does NOT help a browser that already stored the file as fresh for a
  year, so the reference itself changes too: `vite.config.ts` hashes every image in `public/` (and
  `public/icons/`), tags the manifest icons and the two `index.html` icon links `?v=<hash>`, and injects the
  map as `__BRAND_TAGS__` for `versionedAsset()` / `brandAsset()` (`src/lib/brand.ts`). **Any new reference
  to a brand image goes through one of those**, never a bare `/logo.png`. The server matches on the PATH,
  so the query is invisible to it.
- **Mobile / responsive UI** — the whole dashboard is responsive; gate mobile-only branches on the `useIsMobile()` hook (`packages/web/src/hooks/useIsMobile.ts`, `MOBILE_BREAKPOINT = 768`). Conventions:
  - **Sticky header** holds everything needed for interaction. On mobile the header shows only the logo; the lang/theme/export/settings/health/live/refresh controls are **not** in the top row — they live in the bottom-nav "More" sheet (see below). Desktop keeps the full action row.
  - **`MobileAreaBar`** (`components/nav/MobileAreaBar.tsx`) is the phone's navigation: a floating place pill ("Uso › Agora", area quiet, page bold) beside a round Sessions shortcut (not drawn on Sessions itself), and the pill opens a `BottomSheet` holding the same `AreaTree` the desktop uses, the moved global action tiles and the account actions. See `docs/mobile-area-navigation.md`. Do not move those actions back into the top header on mobile.
  - **Collapsible filter bar**: on mobile the full `FiltersBar` (harness chips + date/projects/models) sits in the sticky header and can be minimized to a slim "Filters" row (with an active-filter count badge) via `filtersCollapsed`. The open/close is animated with a `grid-template-rows: 0fr↔1fr` transition. The animation wrapper needs `overflow: hidden`, which would clip the Models popover — so it's only clipped while animating/collapsed (`filtersClip` + `onTransitionEnd`), then switches to `visible`.
  - **`FiltersBar` `compact` prop** (used on mobile): hides the vestigial vertical dividers and tightens padding. On mobile the controls also stretch to fill each row (date presets `flex:1`, custom range full-width, the ＋ Filtro button full-width).
  - **`FiltersBar` "＋ Filtro" model**: the top bar shows only the date presets + custom range + a single dashed **＋ Filtro** button (with an active-dimension count badge). It opens a menu of the *available* dimensions (Harnesses; Repos only when a repo dimension exists; Projects/Models when present); picking one opens that dimension's inline value picker (Projects opens the full `ProjectsModal`). The selected values are NOT shown in the top bar — they render in the animated per-category chip rows below (`AnimatedRow`/`ChipRow`/`FilterChip`, one row per dimension incl. Presence). Do not re-add always-visible dimension dropdowns to the top bar.
  - **Full-screen modals on mobile**: ProjectsModal, SessionDrilldownModal, PreferencesModal, the transcript viewer, etc. render full-screen (overlay padding 0, width/height 100%, `borderRadius: 0`) — iOS Safari pushes centered fixed-width modals off-screen when the page overflows horizontally.
  - **THE SESSIONS WORKSPACE STOPS THE DOCUMENT BOUNCING, AND NEVER BY RE-ANCHORING IT.** It is a
    fixed-height column whose conversation, list and aside each scroll inside themselves, so a flick
    off the end of one chains to the document and rubber-bands the page; and iOS scrolls the page
    for the caret and does not always undo it (which is why the composer and the nav came back
    higher than they went). The fixes are `overscroll-behavior: none` on the document there plus
    `contain` on every inner scroller — PAINT-ONLY — and putting the scroll back when the keyboard
    closes. **`position: fixed` on the body was tried TWICE and reverted both times**: it moves the
    initial containing block onto the SMALL viewport, so `100dvh` overflows the locked box and
    `#root`'s clip takes the foot of the column off screen, while sizing the shell to
    `visualViewport.height` instead ends it above the floor with the fixed nav anchored to that
    edge. Three position reports in an hour. `lib/mobileViewport.ts` measures ONE thing (is the
    keyboard up) and sizes NOTHING: a measurement may inform a decision, it may not become a box.
  - **`Enter` breaks the line on a phone and sends on a hardware keyboard.** `shift+enter` needs a
    shift key a software keyboard does not have. `TtyChat` already split this way; gate on
    `isMobile`, never on the harness or the field.
  - **The magnifier's floating fallback appears only where no chrome hosts its button.**
    `headerHostsMagnifier` names the slots that exist (the phone's header, the desktop strip's
    trailing region, the Sessions workspace's own bar); a new screen with its own chrome must be
    added there or the button lands on top of its content.
  - **iOS sticky fix**: mobile `html, body, #root` use `overflow-x: clip` (NOT `hidden`) in `index.css` — `hidden` forces `overflow-y` to compute to `auto`, creating a scroll container that breaks `position: sticky`. `clip` clips without that side effect.
  - **iOS install/PWA**: iOS has no `beforeinstallprompt`; InstallModal/Install tab detect iOS and show Add-to-Home-Screen steps instead of an install button. The data cache in `useData.ts` (`agentistics-data-cache-v1` in localStorage) gives instant reopen over plain HTTP (service worker needs HTTPS/localhost).
- **`files_modified` counting** (`packages/server/server/jsonl.ts`): tracks unique file paths from Edit/Write/MultiEdit tool calls (`claudeFilesModified` Set), then takes `Math.max(gitFileStats.filesModified, claudeFilesModified.size)` — whichever is higher. This captures files Claude edited in non-git directories.
- **`getProjectGitStats`** (`packages/server/server/git.ts`): first tries the project path as a single git repo; if that fails (not a git repo), falls back to scanning one level of subdirectories and aggregating stats across all git repos found there (handles workspace folders like `~/zuke`).
- **FILES KPI** (`packages/web/src/hooks/useData.ts`): always uses session-level `files_modified` count first (Edit/Write/MultiEdit calls); falls back to project-level `git_stats.files_modified` only if sessions show 0. This is different from commits/lines which prefer project-level git stats when a project filter is active.
