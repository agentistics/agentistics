# The task board (ALM / Agentask)

> Moved verbatim from the former monolithic `CLAUDE.md` (index: `CLAUDE.md`). Read when: Touching `/tasks`, `task-*.ts`, statuses, threads, claims, rollups or the MCP `agentistics_task_*` tools.

## The task board (ALM) — `/tasks`, and the orchestration surface on top of it

**The product name is Agentask** (owner decision 2026-10-02) — in both languages, in the nav, page titles,
notification categories and MCP descriptions. It replaces "Entregas"/"Deliveries". Internal identifiers,
the `/tasks` route, `/api/tasks`, the `agentistics_task_*` MCP tool names, types and stored keys keep their
names (renaming them would break clients and stored data), and one item inside Agentask is a **task**
("tarefa"). Many comments below still say "delivery": read it as "task". `packages/web/src/lib/agentask-name.lint.test.ts`
keeps the old label out of user-visible strings.

What each piece of work COST, in how many rounds and across how many sessions — and, once several
agents are driving it, which of them may pick up what. Full write-up in
`docs/superpowers/specs/2026-09-05-task-measurement-design.md`; these are the invariants.

```
packages/server/server/sessions/
  task-model.ts     Task / Attempt / Subtask / TaskFile / TaskClaim / TaskEvent + the legacy migration
  task-store.ts     the JSON book, one writer per process + the cross-process file lock
  task-attribution.ts  first-sighting claim (refuses on ambiguity)
  task-rollup.ts    cost / rounds / tokens with PROVENANCE — never a confident 0
  task-historical.ts PURE: a conversation filed on the BOARD with no registry row -> a read-only row
  task-next.ts      PURE: readiness, the lease, convergence
  task-rank.ts      PURE: hand order as a fractional-index string
  task-report.ts / task-overview.ts / task-stats.ts / task-evidence.ts / task-filter.ts
  task-web.ts       the ONE door /api/tasks, the CLI and the MCP all come through
packages/core/src/taskSort.ts     PURE: the ordering BOTH the table and the kanban use
packages/core/src/taskStatus.ts   PURE: the status VOCABULARY — see its own section below
packages/web/src/components/tasks/   board.ts (vocabulary) · TaskTable · TaskBoard ·
                                     BoardArrange · SubtaskTable · TaskFiles · SessionPicker ·
                                     TaskPicker · NewTaskWizard · boardPrefs (localStorage) ·
                                     ManageStatusesModal (the status editor, see below)
```

### The status vocabulary — `Task.status`/`Subtask.status` are a plain string, not a closed enum

A product owner asked for the status LIST itself to be editable: new statuses, renamed labels,
chosen colours, deletion of the ones nobody uses. `TaskStatus` (`task-model.ts`) is therefore a
plain `string` now, not the old seven-value union — validated at WRITE time (`markTask`/
`patchSubtask`, `task-web.ts`) against the board's own `TaskBook.statuses: TaskStatusDef[]`, never
by the compiler.

- **Four ids are PROTECTED, forever**: `PROTECTED_STATUS_IDS = ['todo', 'in_progress', 'blocked',
  'done']` (`@agentistics/core`'s `taskStatus.ts`) — the exact strings `done_needs_session` /
  `blocked_needs_reason` (`markTask`/`patchSubtask`) and `statusAfterAttach` /
  `statusAfterSubtaskProgress` (`task-model.ts`) still compare against. A protected status's LABEL
  and COLOUR can be edited like any other's; its `id` never changes and it can never be deleted,
  regardless of usage (`canDeleteStatus`).
- **A fresh board seeds EXACTLY these four** (`DEFAULT_TASK_STATUSES`) — never the historical seven.
  `backlog` / `in_review` / `abandoned` are a MIGRATION SOURCE (`LEGACY_STATUS_HINTS`): a machine
  already using one of them keeps it, seeded as an ordinary NON-protected entry, the first time its
  book is opened (`task-source.ts`'s `ensureStatusesSeeded`, calling the pure `planStatusMigration`)
  — fires once, is a no-op forever after because it refuses to touch a list that already exists.
  **Known consequence**: `agentop task abandon` / marking anything `abandoned` fails with
  `unknown_status` on a board that never had an `abandoned` task before this migration — that status
  is no longer created by default and has to be added back through the editor (or the API) first.
- **A non-protected status is deletable the moment nothing references it** — checked against BOTH
  tasks and subtasks, board-wide, never the current filter's scope. `TaskStatusRow.usageCount`
  (`listStatuses`) travels with the list precisely so the UI can grey out a delete control and say
  "in use by N" before a click, not after a refused one.
- **`ManageStatusesModal.tsx`** (`packages/web/src/components/tasks/`) is a NEW, self-contained
  screen, reached from a small gear button beside "New task" on `/tasks` — it talks to
  `/api/tasks/statuses` only and never touches a task, a subtask, or the row/kanban rendering.
  **`board.ts`'s `STATUS`/`COLUMN_ORDER` map, `StatusChip`, `SubtaskTable.tsx` and `TaskTable.tsx`
  still draw the board through the OLD fixed seven-status map** — wiring the dynamic list into that
  rendering is a deliberately separate follow-up piece of work, not done here, to avoid a two-way
  merge conflict with the same surfaces' in-flight visual redesign.
- **`/api/tasks/statuses`** — `GET` lists (ordered, with `usageCount`); `POST` creates (`{label,
  color}`, id derived server-side via `nextStatusId`, never chosen by the caller); `POST
  /api/tasks/statuses/:id` edits `label`/`color` (works on a protected one too); `DELETE
  /api/tasks/statuses/:id` refuses 422 `protected` or 422 `in_use` (`usageCount` included), 404
  `no_such_status` otherwise. Matched BEFORE the generic `/api/tasks/<ref>` routes, same reason
  `next`/`activity` are. The MCP mirrors this as `agentistics_task_statuses` (list) and
  `agentistics_task_status_edit` (create/edit/delete); `agentistics_task_status`'s `status` field is
  now a free string, not a closed enum, since the vocabulary it names is no longer fixed.

- **A TASK is measured through its SESSIONS, never on its own.** Cost, rounds, tokens and harness
  all come from the sessions filed under it. **A session files one of three ways — DIRECTLY on the
  task, under a SUBTASK, or a mix of both ("hybrid")** — `task-attach.ts`'s `planAttach` allows
  either or both on the same task, and there is NO stored "mode" field: the shape is entirely
  emergent from where sessions happen to land (see docs/superpowers/specs/
  2026-09-10-task-session-hierarchy-design.md). `rowsOfTask` sums every row by `taskId` regardless
  of `subtaskId`, so the task-wide total is never ambiguous; `task-report.ts`'s `subtaskViews()` is
  the BREAKDOWN on top of it — one rollup per subtask, plus an `id: null` bucket for the sessions
  filed directly (omitted when there are none) — a READ over the same rows, never a second source
  of truth, so nothing is ever double-counted or dropped between the total and its breakdown.
- **A subtask can itself be a GROUP, or a MEMBER of one** (`Subtask.isGroup`/`parentGroupId`, §F —
  docs/superpowers/specs/2026-09-11-alm-session-linking-ux.md §F — superseding an earlier
  `groupId` shared-bucket idea that never shipped past a handful of comments). Only a GROUP or an
  ordinary loose subtask may hold a session; a MEMBER never can — `planAttach` refuses it outright
  (`subtask_in_group`) — so a member gets NO `subtaskViews` bucket of its own, never an
  always-empty one. `done_needs_session` (below) is therefore SKIPPED for a member, since it could
  never satisfy "a session filed under this specific subtask" to begin with; a group and a loose
  subtask still need one. A group's own progress (`groupProgress`, `@agentistics/core`) is computed
  from its members' `status`, the same rounding-down rule `taskProgress` applies one level up.
- **`null` is not zero, anywhere.** A task nobody could price sorts LAST in both directions — an
  ascending "cost" sort that puts unpriced work at the top is the confident zero this repo refuses
  for harness capabilities, applied to a board.
- **ONE ordering** (`@agentistics/core/taskSort.ts`), read by the table's headers and the kanban's
  picker. Every sort is TOTAL (rank → creation → id) so nothing reshuffles on a re-render. Manual
  order is a STRING (`task-rank.ts`): a drop is one write, not a renumbering of the column, which on
  a JSON book several processes read-modify-write is also the difference between a race and none.
- **A drop between columns is a STATUS change; inside one it is a reorder.** One gesture, one write
  — the other order leaves a card in a column its status does not name when the second write fails.
- **A CLAIM is a LEASE, not a lock**, and it is decided inside the store's lock so two agents asking
  in the same millisecond cannot both be told yes. It EXPIRES (30 min, refreshed by re-claiming), an
  unparseable expiry reads as EXPIRED rather than as forever, and a refusal NAMES the holder and the
  moment their lease ends. `takeover`/`force` are for a PERSON overriding on purpose. An expired
  lease is said in words — the task is available again, and a card that merely stopped naming a
  holder reads as one nobody ever took.
- **`task_next` answers with the WITHHELD tasks too, and why.** An agent told "nothing" cannot tell
  "it is all done" from "it is all blocked", and re-dispatches forever. `boardProgress.settled` is
  deliberately two facts: nothing to hand out AND nothing in flight.
- **A CONVERSATION BELONGS TO EXACTLY ONE TASK, decided once by `conversationOwners`
  (`task-conversations.ts`) and inherited by every surface through `rowsOfTask`.** Filing is a MOVE
  written on ONE row, and every attach/reopen/restart mints a new managed id for the same
  conversation, so a conversation moved from A to B keeps an older row still saying A. Walking each
  task's own rows found it in both and `buildBoardOverview` summed the two — the headline priced one
  conversation twice. The rule: **the newest FILING STATEMENT wins**, where a row states something
  only if it says something about the id — `taskId` non-empty files it, `taskId === ''` is an
  explicit UNFILE (`detachSession` is the only writer of an empty string, so a detach un-owns the
  conversation instead of falling back to an older row), and `taskId` ABSENT says nothing and never
  decides (a reopen does not inherit the filing; the Pelvie coordinator conversation has 13 rows and
  3 carry the task). The free-text NAME is a weaker tier used only when NO row says anything about
  the id: it survives a rename and is copied into reopens, so a newer name-only row must not outrank
  an id filing (it would hand the conversation to the phantom task minted from the old title —
  measured: that phantom double-counted $383 and 616M tokens). **`rowsOfTask` needs the WHOLE
  registry**; a caller asking about many tasks passes `conversationOwners(rows)` once. Rows with no
  `conversationId` are never grouped. Known limit: the owner key is not checked against the book, so
  a conversation last filed on a since-DELETED task belongs to that ghost and is counted by nobody.
- **A claim and a live session are different things and are drawn apart.** A claim is a statement
  somebody made; a session is something `/proc` and tmux observed this second. Conflating them lets
  "an agent said it would" read as "an agent is".
- **Absent priority is `none`** — "nobody has said" — never `medium`. A board full of a default
  nobody chose is a board where priority means nothing. An overdue date is red and NEVER on a closed
  task: finished work cannot be late.
- **`blocked` is REFUSED without a reason or a blocking task** (422, `blocked_needs_reason`),
  checked in `markTask` so it binds the browser, the CLI and the MCP alike. It is the one status
  that names a problem somebody has to go and solve, and the queue reports it as withheld — without
  a why that report is "you cannot have this" with no way forward. The reason is CLEARED when the
  task leaves `blocked` and kept in the activity log.
- **`done` is REFUSED without a session filed under it** (422, `done_needs_session` — same shape as
  `blocked_needs_reason`, checked in `markTask`/`patchSubtask`/`setSubtaskDone` so it binds every
  surface). For a TASK, `rowsOfTask` counts a session anywhere under it — direct or under any
  subtask — so a task whose sessions all live under subtasks still closes correctly. For a SUBTASK,
  the check is narrower: a session filed on THAT specific subtask's own id, judged on the
  post-patch state so a single request cannot leave a group in one call and reach `done` on the old
  membership. A group MEMBER is exempt (see above); a group and a loose subtask are not.
- **`taskProgress` (core) is the only place a percentage is computed**, and it rounds DOWN: a bar
  that reads 100% while a subtask is open is the one error this figure cannot afford. A task with no
  subtasks draws NO bar rather than an empty one — "nobody broke this up" is not "nothing is done".
- **A WIP limit WARNS, it never blocks.** A board that refuses a drop teaches people to route around
  it instead of looking at it.
- **The board's arrangement is PER PERSON on the server — `/api/user-prefs`, never
  `/api/preferences`** (`boardPrefs.ts` over `sharedPref.ts`'s `PERSONAL_PREFS`).
  `user-ui-prefs-routes.ts` writes the machine's own preferences file (`ui.<key>`). The keys are a CLOSED list
  (`USER_UI_PREF_KEYS`; an unknown key is refused, not dropped) and the values are opaque to the
  server — the web store's own `parse` sanitises them. The old `localStorage` key is kept as the
  first paint and written up ONCE when the server has nothing yet (`adoptLocalWhenAbsent`).
  Components read it LIVE (`useBoardPref`), never seeded once, or a value the server answers after
  mount waits for a remount.
- **A comment's pasted image becomes a real task FILE plus a REFERENCE** (`commentBody.ts`,
  `![name](file:<id>)`, by id — two screenshots pasted in the same second share a minted name). A
  reference whose file was deleted renders as its NAME in plain text: never a broken image, never
  silence.
- **The activity log is board-wide and capped** (2000, oldest dropped). Per-task arrays would put
  the cap per task in a file read on every poll.
- **A task belongs to a REPOSITORY through its sessions, and the list row says which** — `repos` on
  `TaskListRow` (`reposOfRows`, pure) is the distinct `git_remote` of the task's sessions, read off
  the metas the caller passed, which are the SCOPED ones on every surface that filters. Never
  `Task.repo`: that is inherited once at creation, and a second source for the same question is a
  second answer. `''` is the "no linked repository" bucket, a real value here as in
  `sessionInScope`. It is what the Repositories page's **Tasks** tab selects on (`tasksOfRepo` /
  `repoTaskTotals`, `web/src/lib/repoTasks.ts`), so a delivery spanning two repositories appears
  under both and counts on each side only what it spent there. That tab is a READ view — every verb
  goes to `/tasks/:id`, because a second controller for one gesture is the bug `task-reopen.ts`
  exists to have fixed once — and it counts `sessionsLinked`, never `sessionsUsed`: a row with no
  conversation link named no repository and contributed no numbers, so counting it would place a
  session in a repository nothing observed it in.
- **A conversation whose registry row is GONE can still be filed on a task or subtask, and the link
  lives on the BOARD, never in the fleet registry.** A coordinator kills its subtask sessions before
  closing the subtasks and agentop purges the rows; the filing died with the row, so `done` subtasks read
  as sessionless and their cost was missing from every rollup, while the metas (tokens, cost, first
  prompt) were still in the consolidate store keyed by `conversationId`. `TaskBook.historicalSessions`
  (`HistoricalSession`, one link per conversation, id `hist:<conversationId>`, so filing is a MOVE)
  holds them, and `attachConversation` (the ONE door — REST `POST /api/tasks/<ref>/sessions
  {conversationId}`, the MCP `agentistics_task_session`) writes them. **A stub registry row would be a
  session the fleet believes in** — finished, reopenable, no cwd, probed and heartbeated, listed by
  `agentop session ls` — so `loadTaskWorld` builds the synthetic `historical: true` row IN MEMORY per
  read (`historicalRows`) and there are two row sets with names that make the wrong choice hard:
  `registryRows` (exactly `readRegistry()` — anything that resolves, patches or decides about a
  session) and `rollupRows` (registry + synthetic — anything that answers what a delivery holds and
  cost). There is deliberately no bare `rows`. The row's `createdAt` is `linkedAt`: a link is a filing
  STATEMENT, so `conversationOwners` (newest statement wins) lets it override an older registry filing
  and be overridden by a later one with no special case. Refusals are their own codes:
  `no_such_conversation` (nothing in the store to price — never a link that reads as a delivery that
  cost nothing) and `conversation_in_fleet` (a row exists; the answer carries its id, file THAT);
  the target rules are `planAttach`'s, unchanged. The done gate, `subtask_has_sessions` and the sharing
  path read `rollupRows`, so a recovered subtask can close; a shared delivery ships the conversation's
  OWN id, behind the same `sessionShared` gate on the meta. `TaskSessionRow.historical` tells a surface
  there is no session to open — never a link to `/sessions/hist:…`. Removing the task drops its links;
  removing a subtask sends its links back to the delivery. Both `attachSession` and `attachConversation`
  answer `movedFrom` when they displaced a filing.
- **A THREAD is a RECORD of one subject of a task, never a chat (owner, 2026-10-04: "I don't want 2
  chat sources confusing where the information is").** `TaskThread` + `TaskComment.threadId` (absent =
  a LOOSE comment — every pre-thread one, additive like `subtaskId`) + `TaskComment.kind`
  (`handback | block | decision`, absent = a note); rules in `@agentistics/core`'s `taskThreads.ts`
  (pure), IO in `sessions/task-threads.ts`, route `POST /api/tasks/<ref>/threads` (`action: open |
  send | resolve | reopen | mute | unmute | rename`). (1) Comments render as NOTES (author, time, kind
  tag, text) — no bubbles, no chat composer, and no "waiting on you" state anywhere, the board card
  included (it shows a neutral thread COUNT). (2) **Posting is HISTORY**: an ordinary comment
  (`/comments` with `threadId`) reaches no session. **Delivering is a separate, visible act** —
  `action: send`, the secondary "Send to the N sessions" button with its recipients listed — and the
  text lands INTO each session's OWN chat through the same fleet `prompt` path its composer uses; the
  thread records only that it was sent and to whom (`deliveries`, each linking to that session's
  chat). (3) A session's answer STAYS in its chat: nothing reads a chat back into a thread (an earlier
  cut mirrored it; removed). A session's own comment is a record with a link to its chat. (4) The
  machinery sits behind the send: deliveries are `delivered` / `queued` / `undeliverable` / `muted` /
  `failed` (no "read" receipt — nothing can observe one); `queued` (not running, or on a dialog) is
  typed in by the server's 30 s flush once the conversation can take a prompt — matched by
  CONVERSATION, so a reopen finds it — and nothing is ever reopened for it. **Recipients are only
  VERIFIED sessions**: the agentistics MCP proves which pane it runs in with `HMAC(key,
  AGENTOP_MANAGED_ID)` (`packages/mcp/session-proof.ts`), the key being `session-identity.key` (0600,
  data dir, created by the tmux backend before a spawn), and the server recomputes it
  (`session-identity.ts`; both tests pin one vector). No token is ever put on a command line — tmux
  `-e` is visible in `ps`. It stops MIS-ATTRIBUTION, not a same-user process that reads the key; an
  unverified poster keeps its free-text `author` and never becomes a recipient. A request carrying a
  session identity can never send (`session_fanout`, 403) — only the person delivers to N. Sessions
  may OPEN a thread only for a `handback` or a `block`.
  **The proof must survive a harness that FILTERS its MCP's environment**: codex hands an MCP only
  `HOME LANG LC_ALL LOGNAME PATH SHELL TERM USER` (measured, 0.161.0), so `AGENTOP_MANAGED_ID` never
  arrived and every `agentistics_session_message` from a Codex session was `unverified_sender`.
  `session-proof.ts` reads the id (and a relocated `AGENTISTICS_DIR`) from the nearest ANCESTOR's
  `/proc/<pid>/environ` when its own environment lacks it — no registration change, no weaker proof.
  **Delivery tells three failures apart** (`prompt-guard.ts`, per harness): `prompt` (a dialog is open,
  `target_blocked` 409), `ended` (the pane is gone), `unconfirmed` (alive, the submit could not be
  shown — `not_confirmed`); `ended` is never said of a live pane. Codex's composer is the LAST `›` on
  the screen (a delivered message is echoed in the history with the same marker) and the screen's
  bottom — never a `NN% left` line, which codex 0.161 dropped — is the anchor for dialogs.
- **New `/api/tasks` sub-routes ride the existing `capability-guard.ts` entries** (`/api/tasks`,
  `/api/task-files` → `localShell`). `GET /api/tasks/next` and `/api/tasks/activity` are matched
  BEFORE the generic `<ref>` GET, or they resolve as task references and 404.
