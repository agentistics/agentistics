# Terminal UI (`packages/tui`) and the control center

> Moved verbatim from the former monolithic `CLAUDE.md` (index: `CLAUDE.md`). Read when: ANY change under `packages/tui`, the cockpit, `agentop` screens or the Ink app.

## Terminal UI (`packages/tui`)

**There is ONE Ink application in this package**, the control center, and `agentop` / `agentop start`
/ `agentop tui` all open it. `tui` used to be a second one — its own shell, its own keyboard, its own
help panel — drawing the very screens the `dashboard` tab draws; once those screens became shared
code (`src/dashboard/`), what the standalone app still owned was a DUPLICATE of the chrome around
them, which is a second set of keys for the same material and a second place for the two to
disagree. It is now renamed into `start` in `cli.ts`'s dispatch — a BRANCH of its own would be a copy
that starts identical and drifts.

```
packages/tui/src/
  selectors.ts       PURE AppData -> view model (the tested core)
  i18n.ts            EN/PT strings for the dashboard's own words (columns, screen names, the pager)
  theme.ts           palette mirroring the web dark mode + HARNESS_COLOR
  useTerminalSize.ts columns/rows that follow SIGWINCH
  data/              useAppData (fetch + SSE)
  components/        Primitives (Kpi/Bar/DataTable/fitColumns/Pager), Sparkline
  screens/           Overview, Projects, History, Costs, Harnesses, Hardware
  dashboard/         view.ts (PURE: screens, row budgets, PAGING, applyHarnessFilter),
                     useDashboardNav (its keyboard), DashboardView (the one mounted dashboard)
  overlays/          the harness filter
  control/           the control center — the `agentop` front door
    index.ts         runControlCenter({ lang, host, tab }) → ControlExit; the ONLY server import
    types.ts         ControlHost / ControlStatus / TabId — the presentation ↔ logic contract
    altScreen.ts     the alternate buffer + `suspend` + `writeFrame` (the gate Ink draws through)
                     + the signal guard
    stream.ts        PURE: a command's raw bytes → pane-safe lines (\r progress collapsed, ANSI
                     stripped, chunk/escape boundaries buffered, ring-bounded); tested
    ControlCenter.tsx  the one mounted component: screen router, global keys, shared chrome state
    nav.ts chrome.ts  PURE key/focus/scroll reducers and PURE layout arithmetic — `headerLayout`
                     (block art vs the compact mark), the tab bar and its underline, the header tag,
                     `cockpitLayout`'s band/detail geometry, `detailContent` + `fitDetailLines`, the
                     services and action row fits (both tested)
    surface.ts       PURE arithmetic for the LINEAR screens and the questions: section rules, menu
                     and prompt cells, word wrap, `logSources` (the Logs screen's source list,
                     DERIVED from ControlStatus.services), the selector's fit, and the `staticRows`
                     / `setupRows` row budgets (tested in surface.test.ts)
    i18n.ts lang.ts content.ts  EN/PT chrome strings; the CliLang type; the Help / Cheat sheet / Contribute copy
    Pane.tsx         the ONE containment style: rounded frame, title in the border, accent when focused
    Chrome.tsx Surface.tsx Menu.tsx Prompt.tsx ArchiveChoice.tsx   shared primitives (cockpit / linear / questions)
    Output.tsx       the pane a streaming task owns — the detail region, auto-following its tail
    sessions.ts      PURE arithmetic for the sessions tab: its row budget, the cell fit, the
                     grouping and the ordering (tested in sessions.test.ts)
    session-order.ts PURE: what a fleet is ordered BY, and the ranking every surface breaks ties
                     on. Below `sessions.ts` so `session-tree.ts` can read it without the two
                     importing each other — `sessions.ts` re-exports every name
    session-tree.ts  PURE: the CASCADE — the project as the root and the segments of each session's
                     `cwd` below it as branches, single-child chains compressed. It returns the SAME
                     `SessionGroup[]` the flat arrangements return, already in reading order, with
                     `depth` and `path` on top — which is what lets `sessionRows`, `cardPages`,
                     `selectableIndexes`, the cursor, the row budget, the marked band and the search
                     keep working without knowing a tree exists. **The cascade is a VIEW, not a
                     grouping**: it was one of the groupings, so choosing "show me the directories"
                     cost every band on the screen. `groupSessions` takes a `cascade` flag and draws
                     the tree INSIDE each band (`cascadeInside`), which composes with every
                     dimension — the band says what the rows have in common, the cascade says where
                     each one is. Grouped BY project the cascade's root would repeat the band's own
                     name, so that one level is dropped; everywhere else the project IS new
                     information and stays. `tree` survives as a `SessionGroupingId` ONLY so a
                     stored preference still parses (migrated on read to `none` + cascade) and is
                     absent from `ARRANGEMENTS`; it may never become a DIMENSION, because a session
                     belongs to EVERY node on its path, so "filter to `packages`" and "the band
                     `packages`" could never agree, and `session-dimensions.test.ts` cross-checks
                     exactly that agreement for every id in there. **`treeGuides` is what makes it
                     read as a cascade**: `├─`/`└─` per branch and a `│` running down through every
                     row under a node that still has siblings — indentation alone leaves "which node
                     does this hang off" and "where does this branch end" to be inferred from a
                     column position. Only the SESSION guides are padded to one width (the rows are
                     a table); a heading steps right by its own depth, and padding it too started it
                     to the RIGHT of the branch hanging off it. Branches are measured against
                     `ControlSession.projectRoot` — the main checkout's PATH, from
                     `decideRepoFacts`, recorded at spawn — because deriving them by
                     string-matching the project's NAME against the cwd goes wrong wherever a
                     segment repeats along the path. **No `projectRoot` = no branch** (outside a
                     repository, or gone with nothing recorded; `GONE_PROJECT_KEY` is left intact)
                     and **a worktree outside the main checkout gets ONE branch named after its own
                     folder** — a relative path that cannot be established is never synthesised
    tabs/            Services (the cockpit — and the SETUP wizard, as a question in its detail
                     region), Sessions (+ SessionWizard), Dashboard, Logs,
                     Static (Help / Cheat sheet / Contribute)
  stubs/react-devtools-core/   REQUIRED for the binary build — see below
packages/tui/scripts/preview.tsx   dev tool: render ONE control-center frame to stdout at a chosen
                                   size/lang/mode, with `--keys` to drive it into a question first
                                   and `--task running|done` to stream a fake build into the pane
```
(`stubs/` sits at the package root, `packages/tui/stubs/`, not under `src/`.)

### Rules

- **`stubs/react-devtools-core` is load-bearing — never delete it.** Ink guards its devtools
  bridge behind `DEV=true` but reaches it through `await import('./devtools.js')`, whose
  top-level `import ... from 'react-devtools-core'` Bun's bundler resolves **statically**. Without
  the stub `bun run build:binary` fails outright. `--external` compiles and then dies at binary
  startup; `--define process.env.DEV='"false"'` does nothing, because resolution precedes
  dead-code elimination.
- **Verify TUI work against the COMPILED BINARY**, not just `bun run`. The devtools problem above
  is invisible under `bun run` and only appears at compile time.
- **Screens receive a `width` and must fit it.** `DataTable` drops columns from the right via
  `fitColumns` and `Overview` drops KPIs via `fitKpis`; declare columns most-important-first. A
  row wider than the terminal wraps and misaligns everything below it — the shell passes
  `columns - 2` because its Box has `paddingX={1}`.
- **The control center owns no logic.** `cli-start.ts` decides what the state is and performs
  every action behind the `ControlHost` interface; `packages/tui/src/control` renders and reports
  intents. `cli-ui.ts` stays as the non-TTY fallback — do not delete it.
- **Nothing may print while the alternate buffer is live.** An Ink frame erases the lines above
  itself, so a stray `process.stdout.write` lands in a buffer Ink is repainting. Host actions run
  under one of three wrappers, chosen by what the action SAYS: `captureOutput` (it prints a
  sentence — the last line becomes the status-line message), `streamOutput` (its output is the
  point — the child is spawned with BOTH pipes captured and every line is published on
  `ControlHost.onOutput`, which the cockpit draws into the detail region), or `suspend` (it asks a
  QUESTION, so it needs the real tty; none is left on that list today). A child on a
  streamed path also gets NO stdin — Ink owns the keyboard — and the streamed paths carry no
  `tty()` / `pauseForEnter` call. Ink itself draws through `altScreen.writeFrame`, NOT
  `process.stdout.write`: a frame written through a capture vanishes (the screen freezes for the
  length of the action) and a frame written through the streaming diversion is fed into the pane
  that is drawing it — a pane full of its own borders. `writeFrame` is also what drops frames while
  a command is suspended, and it must stay a faithful `write`: Ink's teardown passes a callback and
  waits for it, so a gate that swallowed the callback turned `q` into a hang. The same ordering rule applies
  to teardown: **unmount Ink BEFORE leaving the buffer**. Restore first and Ink's own exit handler
  repaints the whole frame onto the primary screen, prefixed with a clear-scrollback — which is
  why signals route through `onAltScreenSignal` instead of `process.exit`.
- **A screen that overflows its `height` is composited, not clipped.** Ink draws the extra rows on
  top of the ones below, so a miscount reads as a corrupted frame. Budget against the `height`
  prop (`cockpitLayout`, `staticRows` and `setupRows` are the worked examples), keep
  `flexShrink={0}` on every screen's root Box — a Box that shrinks blends its rows instead of
  letting the parent cut them — and keep `overflowY="hidden"` on the body as the backstop.
  `Math.max(1, height - chrome)` is the shape of the bug, not the fix: it hands out a row that does
  not exist. Give up a PIECE the screen can afford to lose (the intro, a section header) instead.
- **A list that can outgrow its pane must scroll with `windowOffset`.** Slicing from zero leaves the
  cursor below the fold — invisible, and still the thing `enter` acts on. The config pane once ran
  the language toggle from a row nobody could see.
- **The services list is one row per LOGICAL service, and a runtime is not a service.**
  `agentistics` run natively and the same program in a container are `RuntimeId`s of ONE
  `ServiceId`, never two rows — listing them separately is what made the screen offer to start a
  Docker copy of a server that was already running. A running service therefore offers NO start at
  all (the host hands over an empty `startOptions`; the offer is unreachable rather than refused)
  and offers instead the `restartOptions` it composed — the plain bounce, plus a `Rebuild & restart`
  for each running runtime whose rebuild could actually work here (a repo checkout for `bun run
  bin`, a compose file for the machine image); a rebuild that cannot work is ABSENT, never present
  and failing. A stopped one keeps its row DIMMED, has no restart at all, and its action row becomes
  exactly the starts this box can perform. A service running under BOTH runtimes says so — `ControlService.conflict`, named on
  the row in `COLORS.danger` with a glyph and a word, spelled out in the detail pane, with
  per-runtime `Stop (native)` / `Stop (docker)` and `Rebuild & restart (native|docker)` verbs —
  "rebuild it" has no single meaning while the same program is running twice. Never normalise a conflict away by showing
  one of the two: they read the same files and fight over the same port. Under width pressure
  `serviceCells` gives up the NAME first, then the runtime cell, and the state WORD last — the word
  is the cell nothing else repeats, while the runtimes are said again by the detail pane's badge and
  by the conflict sentence that leads its facts. A row reduced to a coloured glyph is a conflict
  announced in colour alone, which is the one thing this model exists to prevent.
- **The Services screen is a cockpit, and its panes relate.** The services list is the selection;
  the detail pane is a view OF it, so moving the cursor repaints it. Actions are focus-scoped —
  with a service focused they act on THAT service (which is why there is no "stop which?" submenu),
  with the config pane focused they are the config ones. There are three focusable panes
  (`PANE_ORDER`: services → config → actions) and **no log pane**: logs belong to the Logs screen,
  and a tailing viewer squeezed into six rows was a worse copy of a full screen one keypress away.
- **A long action's output goes into the DETAIL region, and nothing else moves.** `docker compose up
  --build` and `bun run bin` stream into a pane titled with the VERB the user
  pressed, while the services list and the config pane stay standing beside it — the output is a view
  of what you acted on, so it has to be readable next to WHAT you acted on. It opens on the first
  line (a stop says one sentence and never takes the region), auto-follows the tail through
  `windowOffset` — slicing from zero would leave a build's live edge below the fold — keeps the
  output with its outcome when it finishes, and `esc` puts the facts back. While it is up it reports
  `capture`, exactly as a question does: the global keys stand down (a keypress must not act on a
  service the user cannot see), and `cockpitHints` names the only three keys that work.
- **The detail pane earns the height it has.** It states every RUNTIME the service could run under
  and the state of each — with the localized reason when one cannot be run here at all, which is
  the answer to "why does this offer me nothing" — the pid and uptime of the one that is serving,
  the web and api addresses, and, under a `MACHINE` rule, whether it starts at boot plus the archive
  mode and the endpoint when one is set. **Boot is `ControlService.boot?: 'on' | 'off'` and is
  ABSENT when the host cannot tell** (`parseBootState` maps only the words systemd actually prints;
  macOS/Windows are never asked), and an absent boot draws no row — the same N/A-versus-real-0 rule
  the dashboard applies to harness capabilities. `fitDetailLines` cuts from the bottom and then
  drops a trailing rule or blank, so a short pane never spends a row heading nothing.
- **The boot switch has TWO positions, and the row NAMES the unit.** `enableBoot` used to be the
  whole of it: the systemd user unit it wrote could be removed by nothing in the product, so a user
  who stopped the server because they were finished with it got it back on the next boot — and on
  the next login that reaches `default.target` — with nothing on screen naming what had brought it
  back. `ControlHost.disableBoot` is the other half, and it **never stops what is running**
  (`disableAutostart(mode, { stop: false })`; the older `agentop autostart <mode> disable` keeps its
  meaning and does both) — turning off "come back after a reboot" is a statement about the future,
  and the row already carries `Stop` two cells away. The verbs are `ControlService.bootOptions`,
  composed by the HOST because `agentistics` has TWO mechanisms (`agentop-server` runs the binary,
  `agentop-machine` runs `docker compose … up -d`) and a single flag could only ever act on one of
  them; `bootModeFor` is the one mapping both halves resolve through, so the switch can never turn
  one mechanism on and a different one off. **Exactly one option per mechanism** — a row offering
  both directions of one switch asks which of two facts about the same unit is true — and a
  mechanism whose unit could not be WRITTEN here (`serviceCommandFor` returns null: no compose file) is ABSENT, because a unit whose `ExecStart` cannot resolve is a service systemd
  restarts every five seconds forever. Off Linux the list is EMPTY. `ControlService.bootUnit` is the
  honest trail: "starts at boot" alone tells someone that SOMETHING will bring the server back
  and gives them nowhere to look, so the pane prints `starts at boot · agentop-machine.service` and
  `agentop autostart status` prints the unit's `ExecStart` and the command that removes it. **A stop
  that worked ASKS about the boot registration** (`BootOption.confirmAfterStop`, a different
  sentence because the user did not press a boot verb to get there) — the moment of the stop is the
  only moment the person knows whether they are done with the service or bouncing it.
- **Setup is a QUESTION the cockpit asks, not a screen.** It was a tab; choosing how this box runs
  is a question ABOUT these services, so it is drawn in the detail region like every other question, reached from the config
  pane's mode row, and the whole flow it already owned (the archive consent, the boot offer) is the flow it routes into. **A mode that would reconfigure a RUNNING
  service is withheld with a SENTENCE**, never merely greyed: `ControlStatus.setupBlocked` is
  decided by the host, because only it knows what is running, and a disabled row that explains
  nothing is indistinguishable from a broken one. It is the same rule as the empty `startOptions` of
  a running service — the offer is unreachable rather than refused after the fact. `agentop setup`
  is untouched and stays the non-interactive twin; `initial.setup` (a flag, not a `TabId`) is what
  opens an unconfigured machine on the wizard. The row budget went with the screen: `setupRows` /
  `setupBodyTop` are deleted, and the question is budgeted by `cockpitLayout`'s `QUESTION_ROWS`.
- **Screens change with `←`/`→` and nothing else.** The tab bar is at the TOP, under the title, with
  an accent rule under the active cell (`tabUnderline`), so the reading order is title, where-am-I,
  content, keys. There are no digit shortcuts for screens: the numbered bottom strip is gone, and
  with it the double-booking that made `2` on the log viewer switch the source AND leave the screen.
  The digits belong to whatever list draws them (the log sources, a numbered `Menu`). `tab` /
  `shift+tab` cycle the cockpit's PANES, and the one claim left is `ScreenChrome.claimArrows`, taken
  by the action row because it is a horizontal list — the footer stops saying `←→ screens` for
  exactly as long as that is true, and `esc` is the way back out. A key answered by the screen AND by
  the shell does two things at once, which is the same class of bug as a footer hint for a key that
  does nothing.
- **The cockpit is a BAND over a full-width DETAIL pane, and no region may be dead.**
  `cockpitLayout` puts the services list beside the config pane in a band as tall as the taller of
  the two and no taller, and gives everything below it to the detail pane at the full terminal
  width — which is what stops its URLs and its reasons being truncated by a column that was never
  wide enough for them. The detail region is reserved BEFORE the band on a short terminal (it holds
  the verbs, and a question needs `QUESTION_ROWS`), so the config pane scrolls rather than the
  actions disappearing. Surplus width goes to the CONFIG pane, which can spend it: `fitValue` shows
  the mode sentence and the whole endpoint URL as soon as the column holds them whole. Air under a
  pane is a fault; air inside one is a pane.
- **The header is the block wordmark when the row can carry it, the compact mark when it cannot.**
  `headerLayout` derives the threshold from the MEASURED art (`WORDMARK_ART`) plus the MEASURED tag
  (`headerMetaWidth`), never a column count — the tag grows with the mode word, the version and the
  update dot. It is all-or-nothing: taking the art must not cost the version. The tag is
  right-aligned on the art's LAST line so the two share a baseline. The header's height is therefore
  NOT a constant, and `bodyHeight(rows, headerRows)` is what every screen's budget goes through.
- **The Logs screen's sources are DERIVED from `ControlStatus.services`, never a constant.**
  `logSources` returns one entry per LOGICAL service under the service's own already-localized
  label (`1 agentistics   2 agentistics docker`), and expands a service into its running runtimes
  ONLY in the conflict case, where they genuinely are two different logs. The screen used to hold
  a constant list of ids and print those internal ids, so it offered the native
  process and the container of the same service as two things long after the model had merged them
  — the same class of bug CLAUDE.md forbids for a hardcoded harness list, failing the same way.
- **Every scrolling surface answers the same keys, through the same pure reducer.**
  `resolveScrollKey` (↑↓ / j k, page up/down, home/end and g/G) CLAMPS at the ends — a document is
  not a ring, unlike `resolveListKey`'s menus — and `resolveTailKey` layers the Logs screen's
  follow state on it, unpinning the tail on any movement. The static screens' positions live in the
  shell's `scroll` record and the Logs viewport in one `TailState`, so a driver that is not the
  keyboard has one setter per surface to call.
- **Every framed region goes through `Pane`.** One containment style is what makes six screens read
  as one application; the shell frames the non-cockpit screens itself so they cannot disagree about
  it. Pane titles are the SHORT lowercase names, the same words the tab bar prints.
- **The footer must describe the keys that work in the CURRENT focus.** `cockpitHints` is the only
  place that decides this, and a hint for a key that does nothing here is a bug, not a cosmetic
  issue — the footer is the only documentation this screen has.
- **Order footer hints most-important-first** — `footerHints` drops from the RIGHT, so `q quit`
  and the tab keys lead. A narrow terminal that hides how to leave strands the user in a buffer
  that hides their shell.
- **The sessions tab shows the WHOLE fleet, and says what it cannot know.** Sessions agentop
  started are attachable, killable and nameable; assistants running beside it (from `/proc`) are
  listed as `external` and carry NO state — nothing about them is capturable, so claiming one would
  be inventing it. A verb pressed on such a row refuses in a SENTENCE rather than doing nothing: a
  control that is silently inert is indistinguishable from a broken one. The waiting counter lives
  in the HEADER because it must be readable from every tab, and it outranks the version under width
  pressure — a version is one `agentop --version` away, a session waiting on you is why the app is
  open. The bell rings on the TRANSITION into waiting, never on the level.
- **`o` attaches, and attaching is a `ControlExit`, not an exec.** The Ink app unmounts,
  `cli-start.ts` gives the session the real tty, and `runStart` LOOPS — so detaching comes back to
  the sessions tab. `enter` opens the MENU instead, which is what made every other verb reachable.
  The detach key is read from the backend, carried on the fleet SNAPSHOT and stated on the row —
  printed once before the handover, it scrolled away under whatever the session drew next, and a
  user who cannot get out is stranded in a buffer that hides their shell. **The kill key is `x`,
  never `k`** — `k` is `up` in this list, and a key that navigates on one screen and destroys work
  on another is a real accident waiting to happen. **Pressing `o` on a row with nothing RUNNING
  asks whether to reopen that conversation** rather than refusing (external rows included): the
  row-specific verb is decided by what is running, not by whether agentop hosts the row, or a
  session whose backend died offers a button whose only outcome is an error.
- **A row that wants a person says so THREE ways, and the keys are named after what they do.**
  `waiting` is called **needs you** (`precisa de você`) — it and `working` differ by two letters in
  the middle of a narrow column, so the state that needs somebody was read as the one that does not
  — and every waiting row carries a coloured `●` in its own leading cell (`NOTIFY_CELL`,
  `sessionNotify`), which costs ZERO columns on a fleet where nothing is waiting and is drawn by
  BOTH renderers (the cockpit and `session ls`) out of the same measure. The dot never carries the
  message alone: the word is beside it. `COLORS.running` (#22c55e) is its own token rather than
  `success` (#10b981), which reads as teal on a terminal and sits within a hair of
  `HARNESS_COLOR.codex`. The verbs are **`n`** new, **`r`** rename, **`m`** note (memo — `t` belongs
  to the TASK), **`t`** task, **`a`** approve (`y`
  kept as the alias every yes/no prompt taught), **`c`** show what is not running (`l`/`e` aliases),
  **`C`** the last conversations flat and by recency, **`h`** the key reference. They were handed
  out in the order they were written — `a` started a session, `n` renamed one, `t` wrote a note — so
  the only way to learn one was to read the list.
- **`T` and `F` are GONE, and so are the verbs they ran.** "Open the whole task" and "finish task"
  were standing verbs about a DELIVERY on a row about a SESSION, offered on every filed row — so
  they were pressed by accident, and the one that mattered was a switch somebody had to remember to
  flip, which left deliveries open long after their last session ended. **Finishing is now asked
  when a session is STOPPED**, which is the one moment the answer is in the reader's head: the kill
  runs first and the delivery is asked about after, so an answer nobody gives leaves the session
  stopped rather than running. `host.finishTask` writes BOTH places a delivery can be finished —
  `preferences.finishedTasks` (the cockpit's own hide switch) and the BOARD, through `markTask` —
  because writing only the first is how the cockpit came to call work finished that the board still
  drew in `To do`. Reopening a whole task survives as `agentop session open`, where it is a
  deliberate act rather than a menu row two keys from `kill`.
- **PINNING a row and PICKING one to kill are two gestures, and they share no state.** `space` in
  normal mode PINS — the word on screen is `pinned` / `fixada` everywhere a person reads it (the
  band, its "not" side, the grouping, the key reference), while the stored field keeps its
  `marked` name so no pin already on disk is dropped. Pinning persists, lifts the row into its own
  band, and is a KEEPING gesture. `x` therefore acts on the ROW UNDER THE CURSOR and nothing else:
  it used to offer to stop "the N marked sessions", so the gesture for keeping four rows armed a
  mass deletion and the confirmation used the harmless word for it. Killing several is its own
  mode — `ctrl+x` in and out, `space` selects inside it, `x` stops the selected ones and LEAVES the
  mode by itself, so nobody is left armed without knowing. Rules that must hold:
  `stopTargets` (`sessions.ts`, pure) is not given the pinned set at all, so the normal-mode answer
  cannot become a plural however the caller is wired; the selection is EPHEMERAL and
  `storedFilters` has no field for it, because a set of sessions armed for killing must not be
  findable still armed tomorrow morning; a selected row is `COLORS.danger` with a `✕`, and on a row
  that is BOTH pinned and selected the destructive state wins — the harmless one may never hide it;
  and the mode is announced in the pane TITLE as well as the banner, because the banner is dropped
  with the summary row on a short terminal and a mode you can be in without the screen saying so is
  the defect this replaces. `ctrl+x` is answered BEFORE the menu gets the keyboard: the menu's own
  `x` deletes a task. Leaving is `ctrl+x` and deliberately NOT `esc` — `esc` here already drops the
  search, then the project, then the task, so one key would have to pick between un-narrowing the
  list and disarming a selection at the exact moment that choice matters.
- **The sessions cockpit is three framed panes and claims the ARROWS.** Menu, fleet, detail; the one
  holding the keyboard wears the accent border, and clicking the list focuses it too — a pointer
  that moves the selection without moving the focus leaves the frame saying one thing while the keys
  do another. `←`/`→` had no meaning inside the screen and every meaning outside it, so overshooting
  a list by one row left the screen entirely; `[` and `]` change tab ALWAYS, claim or no claim, and
  the active tab wears those brackets. Inside the menu the arrows step between SECTIONS, and `1`-`9`
  jump to one from either pane — a soft keyboard has no arrow keys at all, so the digits are the way
  in that always exists.
- **The menu FOLDS, and every section keeps its name.** `asideFold` is the one answer for every
  height: the section holding the cursor is a framed pane with all of its rows, the others open in
  reading order while they fit WHOLE, and what does not fit keeps its NAME on one row. Opening a
  section part-way was the middle ground and the worst of the three — a block cut to two rows says
  no more than its heading did. The leftover goes to the open section so the column ends flush with
  the list: air under a pane is a fault, air inside one is a pane.
- **`onlyActive` is the one switch that OVERRIDES the named-row rule**, and the only one on that
  block that narrows rather than widens — which is why it is listed first: a switch that appears to
  do nothing is one people conclude is broken. The named rule is right by default (it is what stops
  a reboot emptying the list), but on a machine with months of named work it shows all of it.
- **A row the user NAMED is never withheld by the history switches** (`sessionNamed`). A machine
  restart makes every managed session `lost`, and with those switches off — which is how they ship —
  the list came back EMPTY, taking the session you had renamed and filed under a task with it.
  `named` is its own flag rather than inferred from `title`, because `title` always has a value: the
  host derives one whenever there is no label.
- **The default arrangement is stated ONCE** (`DEFAULT_SESSION_VIEW`): ONLY ACTIVE conversations,
  grouped by project. It is strict, so when nothing is running it shows an empty list — and the
  screen must therefore say WHY and name the key that lifts it, since the `lost` rows behind it are
  still there and still reopenable. The reason is chosen by what actually emptied the list: blaming
  the filter while a search removed the rows sends someone to the wrong switch, and blaming a search
  while nothing is running at all would hide that the filter is on. The host's fallback, the screen's initial state and the `ctrl+r` reset all read it —
  three copies of a default is three chances for the app to open on one arrangement and reset to
  another. It is persisted by the HOST (`setSessionView`), and **nothing is written before the
  restore has happened**: `sessionViewPref` always answers, so an absent `view` means "not loaded
  yet" and nothing else. It used to mean both that and "never chosen", so every remount — which is
  what detaching is — wrote the defaults a moment before the stored arrangement arrived.
- **Every column is measured against the CONTENT width, headings included.** `sessionColumns` and
  `projectColumns` size each column to the widest row ON SCREEN and to its own heading — a heading
  wider than its column is truncated, and a truncated heading sits over a cell it no longer names.
  A cell nothing on screen carries is ZERO and costs no gap. Measuring against the pane rather than
  its body made every column four characters too wide, and the table survived only because Ink
  truncated it.
- **The CARD layout is the same rows in another shape, and a card names every fact it carries.**
  `cardPages` walks the very `SessionRow[]` the list draws, so what a group is called, which ones
  are muted and where the history section begins are decided ONCE, in `sessionRows`. A band belongs
  to one GROUP — the air to the right of a one-card group is what separates it from the next, not
  waste, and filling it with the following group's cards is how the grid used to ignore the
  grouping it was drawn under. A heading is never placed without a row of cards under it, and a
  group crossing a page break REPEATS its name (within a page it is said once — it is a band or two
  above and plainly governs what follows). Each group is named exactly ONCE per card: by the band's
  heading when there is one, and otherwise by the card's own frame title, with the session HANDLE
  moving to the badge — cut to `paneTitleRoom`, because `paneTop` drops a badge whole rather than
  truncate a title and the handle is the prefix `agentop session attach 3f5f` resolves. A fact whose
  value IS that name is dropped from the card, the same rule `sessionColumns` applies to its `task`
  cell while grouping by task. The facts a reader cannot name from the value alone — the folder, the
  model, the task, the note — carry a LABEL, in the words `sessionsCols` already prints over the
  list's columns; the labels are aligned in one column and given up ALL AT ONCE
  (`cardLabelWidth`), because labels that come and go leave the values starting at different
  columns. And a card is never taller than it has content for: `cardGrid` takes the line count the
  screen measured and each BAND is then sized to its own tallest card, because one height for the
  whole grid is the height of the richest card in the fleet — one session carrying a model, a task
  and a note made every other card two rows taller than it had anything to put in them, and rows of
  blank inside a frame are a box with a name in it. The band and not the card: cards of one band
  stand side by side, and giving each its own height leaves the row's bottom edge ragged, which is
  worse to look at than the one blank line a short card beside a rich one still keeps. The rows a
  short band gives back become another band on the page, not air under the pager. And a band's cost
  is its cards PLUS the name over them, so `cardGrid` is told whether headings will be drawn and
  charges that row to EVERY band — sizing as though a band were only its cards measured the ceiling
  for a region that then had to pay a row per band out of the very same rows, and the grouped grid
  paged four times over. The trade it makes is one line of card for another group on the page.
- **`stats-cache.json` stays Claude-only here too.** `selectors.ts` reads Claude totals from the
  cache and every other harness from per-session sums; `applyHarnessFilter` blanks the cache when
  a non-Claude harness is selected, or Claude's numbers would survive the filter.
- **Capability-gated metrics render `N/A`** (`HARNESS_CAPABILITIES`), never a confident `0`.
- **The TUI does not read preferences.** The dependency direction is `server -> tui`: `cli.ts`
  resolves the language via `server/cli-lang.ts` and passes it in. **`runStart`'s loop must pass
  `host.lang`, never the value it resolved at boot** — the language is a closure variable the in-app
  toggle reassigns, so attaching to a session and detaching remounted the whole cockpit in the
  previous language, with nothing on screen to explain it and nothing to do but restart.
