# Architecture — `server/sessions/` (the session manager and fleet monitor)

> Moved verbatim from the former monolithic `CLAUDE.md` (index: `CLAUDE.md`). Read when: ANY change under `server/sessions/`, the cockpit sessions tab, session attention/approval/mode/rename/reopen/chat readers or the utility shell.

```
  ├── sessions/            → the session manager and the fleet monitor behind the cockpit's
  │                          `sessions` tab. `SessionBackend` is the platform boundary (tmux;
  │                          **there is no Windows backend and `index.ts` records why** — Bun
  │                          exposes no PTY primitive and a native module cannot live in the
  │                          single compiled binary, so Windows is told to use WSL rather than
  │                          handed a verb that cannot work). The PURE `spawn-spec.ts`
  │                          (`Record<HarnessId, SpawnSpec|null>` — a harness with no spec is
  │                          ABSENT from the wizard, never offered and failing), the PURE
  │                          `tmux-cli.ts` (every tmux argv and parse), `session-ref.ts` and the
  │                          `managed-sessions.json` registry. **Every flag is read from the
  │                          tool's own `--help`, never guessed** — codex's reasoning effort is
  │                          deliberately absent for that reason, while agy's IS wired up because
  │                          its `--help` prints the closed set. `kimi` and `copilot` get their
  │                          first prompt TYPED IN, because their `-p` exits after answering.
  │                          **What a session is DOING** is the pure `attention.ts` over two
  │                          signals — a probed screen marker and whether the frame moved — with
  │                          `attention-rules.ts` holding the per-harness patterns **captured
  │                          from live dialogs**, each with its CLI version and date. There
  │                          is deliberately no `idle` state: an interactive assistant that is
  │                          alive and still is waiting for you, and the uncertainty that really
  │                          exists is about the REASON, which lives in an absent approval rule
  │                          the UI states in words. **One harness can have SEVERAL dialog
  │                          components with different footers**: claude's startup select says
  │                          `Enter to confirm · Esc to cancel` and its PERMISSION prompt says
  │                          `Esc to cancel · Tab to amend`, and for one release only the first was
  │                          probed — so a session sitting on "may I run this command" read as
  │                          `waiting`, and a prompt sent to it went into the dialog's own filter
  │                          where the submit took the highlighted option. Probe every dialog a
  │                          harness draws, not the first one it shows you. It has since been THREE
  │                          for claude — startup select, permission prompt, `AskUserQuestion` —
  │                          each with its own footer, so assume there is another until somebody has
  │                          looked. Two harnesses MAY share a footer (claude and gemini measurably
  │                          do); that is a fact about the CLIs, not a loose pattern, and costs
  │                          nothing because `rulesFor` only ever tests a harness against itself.
  │                          **A footer is matched in the LAST FEW LINES ONLY** (`FOOTER_LINES`), and
  │                          a frame whose FOOTER carries the WORKING marker is never `waiting-
  │                          approval`. Matching anywhere in a 60-line capture meant any session that
  │                          QUOTED a footer read as sitting in that dialog — guaranteed here rather
  │                          than unlikely, since agentop is developed with agentop: a session
  │                          editing `attention-rules.ts` has those exact strings on screen all day,
  │                          and one was offered a destructive key over a question it never asked.
  │                          The working-marker veto is deliberately checked in the FOOTER and not
  │                          over the whole frame — claude prints `esc to interrupt` whenever
  │                          anything is interruptible, background subagents included, so a
  │                          whole-frame veto would suppress a REAL permission prompt on a busy
  │                          session. Suppressing a real block is the one error worse than the one
  │                          being fixed.
  │                          **ACTING on a session without entering it** is `SessionBackend.sendText`
  │                          / `sendKey` (they were already implemented, buried inside `spawn`) plus
  │                          the pure `approval-spec.ts` + `dialog-choice.ts`. **Most dialogs are not
  │                          yes/no**: claude's permission prompt is itself `1. Yes / 2. Yes, always
  │                          / 3. No`, and an `AskUserQuestion` can offer five answers that do
  │                          different work. A key that "approves" takes whichever row is
  │                          HIGHLIGHTED, which on such a dialog is choosing for the user — reported
  │                          by one, looking at "how do I promote to prod?" with four answers. So
  │                          `parseDialogOptions` reads the options OFF THE SCREEN (bottom-up,
  │                          stopping at `1.`, and refusing unless they come out exactly `1..n` —
  │                          half-read options are worse than none because they get OFFERED), the UI
  │                          lists them, and the PICKED one is sent. `ApprovalSpec.choice` says how
  │                          to select by number and exists ONLY for claude, verified by driving a
  │                          live session; everywhere else a numbered dialog is REFUSED in words
  │                          naming what does work (attach), because falling back to the confirm key
  │                          is the defect. The bare confirm survives only where there is genuinely
  │                          nothing to choose between (codex's `Press enter to continue`). The host
  │                          RE-READS the screen immediately before sending (a poll is 5s old) and
  │                          refuses when the options CHANGED, and the question SHOWS the dialog
  │                          (`approvalTail`, deliberately not `frameTail`: that one cuts at the last
  │                          rule and so cuts the dialog away). A prompt is refused on a session with
  │                          a dialog OPEN, in words, for the same reason.
  │                          **WHICH MODE a session is in** is the pure `mode-spec.ts`, read from the
  │                          FOOTER only (`MODE_FOOTER_LINES`) for the same reason the attention
  │                          markers are — this product is developed with this product, so a
  │                          transcript quoting `plan mode on` is a certainty. MEASURED by driving a
  │                          live claude 2.1.263: `BTab` cycles `manual -> accept edits -> plan ->
  │                          auto`, and each mode is matched on its OWN NAME because `manual`'s
  │                          footer is the one that does NOT advertise the cycle key — matching the
  │                          hint would find three of four. **It CYCLES, it does not PICK**: no
  │                          keystroke jumps to a named mode, so a menu of four would reach three by
  │                          luck; the verb is "next mode" and the row says which one it is now.
  │                          Every other harness is `null` — a FINDING, not a gap: nobody has driven
  │                          one, and a guessed key is a keystroke nobody asked for. The web chip
  │                          colours it through `web/src/lib/modeStyle.ts` on an AUTONOMY gradient,
  │                          and never with the fault colour.
  │                          **MODE.EVERYWHERE (2026-10-10): a STRUCTURED row states its mode itself**
  │                          (`SessionBackend.modeOf/modesOf/setMode`, from engine-api 1.10's optional
  │                          `StructuredSession.modes/mode/setMode`) and the chip SETS one directly
  │                          (`setMode` verb) — the protocol-stated mode outranks any footer read. Every
  │                          mode carries the CANONICAL one it means (`@agentistics/core` `sessionMode.ts`:
  │                          default / accept-edits / plan / no-questions), which drives the colour and the
  │                          New session "Mode" field. A spawn's mode goes to the TUI through its CLI's own
  │                          flag (`SpawnSpec.modeArgs`, from each `--help`), runs structured only when the
  │                          driver lists it in `declares(h).startModes` (agy: `no-questions` only), and a
  │                          mode neither can carry is REFUSED (`modeNeedsProtocol`), never started in
  │                          another. The F2.0b relay wrapper (`recordingSession`) must forward every
  │                          optional member and record `setMode` (replay op), or rows lose their chip.
  │                          **AN OPTION CAN BE FREE TEXT.** `isFreeTextOption` names claude's "Type
  │                          something", and answering it is the digit, then a WAIT FOR THE PANE TO
  │                          MOVE, then the literal text (`sendChoiceText`). Sent as one burst the
  │                          answer landed as `3jabuticaba` — and the API said `ok`, because a
  │                          keystroke that lands is not a keystroke that was understood.
  │                          **WHICH SESSIONS FELL TOGETHER** is the pure `crash-group.ts`. The hard
  │                          part is not grouping, it is not admitting garbage: a `lost` row from
  │                          three days ago never fell, and a group holding everything that ever ran
  │                          cannot be reopened without reading it first. Membership needs evidence a
  │                          session was ALIVE, which did not exist — so the registry carries
  │                          `lastSeenMs`, stamped at birth and refreshed by a 60s HEARTBEAT that
  │                          writes ONE timestamp for EVERY live session in one write. That is what
  │                          makes the clustering exact rather than fuzzy. Every rule errs toward
  │                          EXCLUDING (no `lastSeenMs` = not in the group, ever): a session wrongly
  │                          left out costs one keypress on its own Reopen verb, one wrongly let in
  │                          is invisible and makes the whole group untrustworthy.
  │                          **USER SESSION GROUPS are organised by assistants too**, through
  │                          `session-groups-web.ts` (`/api/session-groups`, the door behind the MCP tools
  │                          `agentistics_session_groups` / `_group_create` / `_group_edit`). It holds NO rule:
  │                          `planGroupOp` (`@agentistics/core`, `sessionGroups.ts`) is the one place they combine
  │                          — exclusive membership, unpin on file — and the web's `sessionUserGroups.ts`
  │                          re-exports the same planners. The route only resolves text (a title, an id prefix,
  │                          a group NAME) to an identity key against the SAME fleet rows the aside draws, and
  │                          REFUSES a reference that matches nothing or two things — a member no row can ever
  │                          resolve would be a group nobody can empty. Writes go through `updatePreferences`
  │                          (inside the write chain), never read-then-write: the browser writes the same key.
  │                          **What a session CALLS ITSELF** is `harness-session-file.ts` (pure) +
  │                          `harness-sessions.ts`: Claude Code writes `~/.claude/sessions/<pid>.json`
  │                          holding the name `/rename` set, the conversation id, the pid, and — for
  │                          a session we started — the TMUX SESSION NAME, which is an EXACT link to
  │                          one of our rows where everything else here has had to guess by
  │                          harness-and-directory. `Record<HarnessId, source | null>`, claude only.
  │                          `nameSource: 'derived'` marks a name the HARNESS invented (24 of 40 on
  │                          a real machine) and it never competes; `pickTitle` settles the rest by
  │                          recency where both sides say when, and otherwise gives it to the
  │                          harness — `nameSince` exists only from claude 2.1.232, and the
  │                          complaint this answers is a rename made inside the session that agentop
  │                          went on ignoring. NEITHER name is discarded when they differ: the row
  │                          says which place the one it is showing came from. **A `/rename` name
  │                          OUTLIVES the process**: the harness deletes its `<pid>.json` on exit, so a
  │                          finished session lost that name and its title FLIPPED to another source,
  │                          breaking search — the poller now PERSISTS the live non-derived name into
  │                          `ManagedSession.harnessName`/`harnessNameSince` (mirror of
  │                          `recordConversation`, one write per rename, `chosenName` only), and
  │                          `buildSessionViews` reads it as the fallback when the live file is gone, so
  │                          `pickTitle` returns the same title alive or finished. `session-view.ts` merges the managed fleet
  │                          with the EXTERNAL assistants `/proc` reports (listed, marked, and
  │                          carrying no activity — nothing about them is capturable), and
  │                          `sessions-host.ts` is the 5s poller, whose failed poll keeps the
  │                          previous list plus a reason rather than reporting an empty one.
                          `project-search.ts` / `project-source.ts` feed the wizard's search
  │                          field from the LOCAL store, so it works with the server stopped.
  │                          `project-source.ts` also (a) re-reads the scan roots SHALLOWLY (depth 2, 300 ms, never a disk root) on EVERY non-empty query (at most every 1.5 s; a re-read already running is waited for, up to 300 ms), folding what is new into the index and keeping it across disk-index ticks (a deeper folder, depth 3+, is only found by the 60 s full scan or a typed path); the disk-index tick no longer renews the full-scan clock, so the 60 s revalidation really runs; and (b) proposes the New-project parent from REPOSITORY checkouts only (`isHabitCandidate`) — never from history cwds, where a harness's dated scratch folder (Codex `.../Codex/2026-10-29`) used to win the count; no repos → `<home>/projetos` (pt) or `<home>/projects` (en).
  │                          **A reboot takes tmux and leaves the registry**, so every managed
  │                          session reconciles to `lost` while keeping its name, note and task —
  │                          `session-view.ts` therefore offers REOPEN for any managed row that is
  │                          not running, not only for one the user finished. **But a RETIRED
  │                          predecessor is not a second session**: every attach/reopen/restart mints a
  │                          new managedId for the SAME conversation and retires the old record without
  │                          removing it, so a conversation reopened N times drew N `exited` rows beside
  │                          its live continuation — the row key was the per-spawn id, not the identity.
  │                          The pure `collapseSupersededSessions` (session-view.ts, applied at the
  │                          return) drops a predecessor ONLY when it is provably dead (`endedMs` set)
  │                          AND superseded by a same-`conversationId` sibling (a live row, or a newer
  │                          ended one). It NEVER hides a live row, a `lost` row with no recorded end,
  │                          or the newest ended row (the reopenable one); rows with NO conversationId
  │                          are never grouped, because a shared directory or label is not an identity —
  │                          the coordinator reads this list to decide whether to re-dispatch over work
  │                          in flight, so a row it cannot prove dead is never removed. The
  │                          pure `task-reopen.ts` holds what "open the whole task" means (a running row
  │                          is left alone and reported as `already`, never as a skip; a FINISHED
  │                          row is not resurrected; an unresolvable one is skipped AND counted;
  │                          everything reopened RETIRES the row it replaced, or a laptop closed
  │                          twice leaves the task holding dead twins under one name). It is shared
  │                          by `agentop session open`, the cockpit's verb and "reopen what fell",
  │                          which were separate implementations of one gesture and had drifted.
  │                          **Every poller must be given the same SOURCES** — `session ls` builds its
  │                          own and went one commit missing `loadHarnessSessions`, so a row renamed
  │                          inside its session read correctly in the cockpit and stale on the command
  │                          line. It gets no heartbeat, though: a one-shot command must not stamp
  │                          `lastSeenMs`.
  │                          `repo-facts.ts` answers which REPOSITORY a directory belongs to,
  │                          keyed on the git REMOTE — the only key a worktree provably shares with
  │                          its main checkout, since their directory names deliberately differ —
  │                          falling back to the COMMON git dir's parent (`--show-toplevel` would
  │                          answer with the worktree, which is the one name that must not become
  │                          the key). Memoized by directory: the poll runs every five seconds.
  │                          **A directory that is GONE is not a directory outside a repository**,
  │                          and the discriminator is whether it EXISTS, never whether git answered.
  │                          `ExitWorktree --remove` leaves the session registered at a path that
  │                          names nothing, every `git -C` fails, and the grouping fell through to the
  │                          last path segment — so the removed worktree `member-connect-rotate`
  │                          appeared as a PROJECT standing beside `Agentistics`, the project it was
  │                          a worktree of. A folder name is a guess there, and inventing one from a
  │                          path that resolves to nothing is the same error as a confident `0` for a
  │                          metric nobody can produce. So `ManagedSession.repo` records the facts AT
  │                          SPAWN — the one moment the directory is provably there — the pure
  │                          `resolveRepoFacts` prefers live git, then the record, then says
  │                          `missing`, and `groupSessions` files a row with nothing left to name it
  │                          under ONE bucket said in words (`GONE_PROJECT_KEY`, unreachable as a real
  │                          key because every project key is a single path SEGMENT). The MEMO also
  │                          caches POSITIVE answers only: a negative one is a fact about the moment,
  │                          not about the directory, and caching it for the life of the process left
  │                          a cwd first probed while its worktree was deleted repo-less forever, even
  │                          after `agentop session open` put it back. Negatives expire
  │                          (`NEGATIVE_TTL_MS`); a MISSING directory never spawns git at all.
  │                          **The conversation link is recorded at SPAWN wherever the CLI accepts an
  │                          id** — `SpawnSpec.assignId`, `claude --session-id <uuid>`,
  │                          `copilot --session-id <uuid>` and `gemini --session-id <uuid>`, each
  │                          verified by running it and checking that the file the adapter reads back
  │                          carries that very id.
  │                          Before this it existed only for a REOPENED row plus, for claude alone,
  │                          whatever `harness-sessions.ts` could read out of `~/.claude/sessions/
  │                          <pid>.json` while the process lived — so a session started with the
  │                          cockpit closed had nothing but the harness-and-directory guess, which
  │                          gives every session of one repository the same conversation.
  │                          **GEMINI HAS TWO IDS and the bridge is explicit (F0.2, measured on
  │                          0.63.0, 2026-10-09).** The store keys a chat by the synthetic
  │                          `${project}/${file}` (the files had no id of their own when the adapter
  │                          was written, and re-keying would duplicate every stored session), but
  │                          `--session-id <uuid>` makes the chat's HEADER `sessionId` that uuid and
  │                          `--resume <uuid>` reopens it (the CLI documents "latest | index"; its own
  │                          refusal text lists `{uuid}` and a live reopen recalled the earlier turn —
  │                          the index is not used because it shifts when another session is born).
  │                          So `SessionMeta.native_session_id` (the header's id) is a LOOKUP ALIAS,
  │                          never a second key: `findConversation`/`resumeIdOf` (conversations.ts)
  │                          answer to either id and offer the one the CLI takes,
  │                          `withNativeAliases` (native-id-alias.ts) does the same for the task
  │                          board's metas map without making the map iterate a session twice, and
  │                          `SpawnSpec.resumeIdOk` makes `planSpawn` REFUSE (`resume-id-unusable`) an
  │                          old synthetic id instead of launching a CLI that fails unseen.
  │                          **A REOPEN IS NOT AN APPEND**: interactive `--resume` writes the new
  │                          turns to a NEW headerless file (`session-<minute>-[N-]<uuid8>.jsonl`) and
  │                          leaves the original with a `$set.sessionId` patch and a snapshot of its
  │                          own turns (a headless `-p --resume` was seen appending in place). A
  │                          conversation is therefore a FAMILY of files, grouped by the pure
  │                          `gemini-family.ts` (suffix = hint, header = proof; a headerless file
  │                          joins a family only when exactly ONE headed conversation in the
  │                          directory carries its suffix) and read by `gemini-family-io.ts`; the
  │                          adapter folds a family into ONE session keyed by its FIRST file (a
  │                          never-reopened chat keeps the exact id it always had — identical on
  │                          this machine's 24 real chats), the transcript resolver returns the
  │                          NEWEST member and the reader concatenates the family, deduplicating the
  │                          repeated snapshot by message id. Where no link can ever exist
  │                          (opencode, which has no spawn spec) `conversationLinkable` is false and
  │                          the row SAYS so. **AGY IS NO LONGER ONE OF THEM.** It has no assign flag —
  │                          measured against agy 1.1.27 on 2026-09-08, `agy --conversation
  │                          <fresh-uuid>` answers `warning: conversation "…" not found` and creates
  │                          one under an id of its OWN — and no session record; and the
  │                          harness-and-directory fallback is closed for it IN PARTICULAR, because
  │                          the adapter takes `project_path` from the GLOBAL `history.jsonl` and agy
  │                          writes that file only for a prompt TYPED IN ITS UI. A session agentop
  │                          starts is handed its first prompt as `--prompt-interactive`, so its store
  │                          record carries `project_path: ""`, `loadConversations` drops it, and even
  │                          `planFirstSightingClaims` never sees it as a candidate. Measured the same
  │                          day: 15 of 38 agy conversations had a cwd, and the 23 without were
  │                          exactly the ones agentop had opened — so EVERY agy session agentop
  │                          started was unlinkable BY CONSTRUCTION, and its chat view was
  │                          permanently empty while its terminal worked perfectly. The THIRD route
  │                          is `HARNESS_PROCESS_TRANSCRIPTS` (pure `agy-conversation.ts` /
  │                          `process-transcript.ts` + IO `process-conversation.ts`): agy opens
  │                          `~/.gemini/antigravity-cli/log/cli-<YYYYMMDD_HHMMSS>.log` per process and
  │                          HOLDS IT OPEN (verified in `/proc/<pid>/fd` of a live agy under tmux),
  │                          writing `Created conversation <uuid>` into it — so the chain `managed row
  │                          -> tmux pane pid -> open fd -> log -> conversation` is exact at every
  │                          step. It is its OWN table beside `HARNESS_SESSION_SOURCES` rather than a
  │                          widening of it: "a JSON file per session keyed by pid" and "the process's
  │                          own open log, read by regex" share no rule but the question they answer.
  │                          LAST wins on several `Created` lines (one process can open a second
  │                          conversation, and the one it is writing is the newest); a
  │                          `getConversationDetail: found conversation` line is a LOOKUP and never a
  │                          creation; two DISTINCT logs on one process REFUSE. Recorded as
  │                          `assigned`, not `observed` — it is the harness's own statement, not the
  │                          time-and-directory claim. STATED LIMIT: it is a `/proc` read, so off
  │                          Linux there is no link and `chat-web.ts` says "this session has no linked
  │                          conversation yet", which is true.
  │                          **THE LINK NOW CARRIES THE REOPEN AND THE PROJECT PATH TOO** (AGY.REOPEN,
  │                          2026-10-09). An exact link was not enough to REOPEN: `claimResume` required
  │                          the conversation in the store pool, and `loadConversations` drops a record
  │                          with no `cwd`. Measured: 32 of 75 agy records in the real store had
  │                          `project_path: ""`. Two fixes. (1) `reopen-target.ts` (pure) is the ONE
  │                          reopen resolver — it replaced FOUR copies (`claimResume`, the task reopen
  │                          and the fell offer in cli-start, `agentop session open`), three of which
  │                          still fell back to the directory guess for a row that KNEW its id. A row
  │                          with an exact id the store lacks reopens from the link itself when its
  │                          harness resumes by id, the row has a `cwd`, and the harness's OWN transcript
  │                          reader finds that id on disk (`reopen-link.ts`, IO, found remembered / miss
  │                          expires) — so `claude --session-id` that died before writing anything is
  │                          not offered a reopen that can only fail. Every harness, not agy only.
  │                          (2) the agy adapter reads `project_path` from history, then agentop's own
  │                          registry (`managedAntigravityCwds`, conversationId -> cwd of the newest
  │                          row; the MAP, not the file mtime, joins the cache fingerprint because the
  │                          heartbeat moves the mtime every minute), then the `Project folder:` agentop
  │                          wrote into the context block — and that block is never the `first_prompt`.
  │                          The frozen replay (`integrations/antigravity`) still reads history only.
  │                          **CODEX AND KIMI RIDE THE SAME ROUTE, read by NAME** (P-17, measured
  │                          2026-10-08 against codex 0.161.0 / kimi 0.41.0, `process-transcript.ts`).
  │                          codex's NATIVE binary — two levels under the node shim tmux reports as
  │                          the pane pid — holds `thread-writer-locks/<id>.lock` from spawn and
  │                          `rollout-…-<id>.jsonl` from ~0.9 s after the first message; kimi opens
  │                          `sessions/<ws>/session_<id>/…` ONLY WHILE WRITING (10–300 ms per write,
  │                          sampled at 5 ms). So each entry says WHO holds (`holders`: executable
  │                          basenames, walked down from the pane pid and NEVER below a holder — its
  │                          children are the commands it runs, and a `cat` of another session's
  │                          rollout must not link this row), HOW LONG (`holds: always |
  │                          while-writing`; the second is sampled densely by `sampleProcessLinks`,
  │                          on spawn and on every watcher event under kimi's tree via
  │                          `transcript-activity.ts`), and whether it is the ONLY route (agy yes;
  │                          codex/kimi keep first sighting, so off Linux they are slower, not blind,
  │                          and `ChatPayload.linkNote` says so). The collision guard keys on the
  │                          HOLDER pid, never the asked pid — `scanProcesses` reports a codex's shim
  │                          AND its binary, and keyed by asked pid every codex collided with itself —
  │                          and compares the CONVERSATION for a path-named harness, the file for agy.
  │                          gemini (synchronous appends, never seen open) and opencode (one SQLite
  │                          for every session) were probed and have no such route.
  │                          guess even when the store has not caught up: "not yet" and "some other
  │                          conversation in this directory" are different answers.
  │                          **A MANAGED row now carries the conversation's metrics too** — tokens,
  │                          cost and the CONTEXT GAUGE. Only `external` and `closed` rows read them
  │                          from the store before, so on a machine whose whole fleet is
  │                          agentop-started (the normal case once the session manager is in use) the
  │                          usage column was empty on every live row. `metricsOf` is a READ, never a
  │                          claim: it is deliberately separate from `claimResume`, which hands out a
  │                          reopen target and must give each conversation to at most one row, and it
  │                          accepts only the EXACT links (the harness's own `~/.claude/sessions/<pid>.json`
  │                          matched by tmux session, or the id the registry stored while the session
  │                          was up). The harness-and-directory INFERENCE that `claimResume` falls back
  │                          to is refused here: a reopen is offered to a person who can recognise the
  │                          title and decline, while a gauge is read at a glance and believed, so two
  │                          sessions in one worktree would both wear the older one's fill level with
  │                          nothing on screen saying so.
  │                          The pure `control-session.ts` is the ONE `SessionView` -> `ControlSession`
  │                          mapping (it lived inside `cli-start.ts` while the cockpit was the only
  │                          thing drawing a row) and `session-table.ts` is the pure renderer behind
  │                          `agentop session ls` — including `emptyReason`, which keeps "the poll
  │                          failed", "there is nothing" and "the filter withheld it" three different
  │                          sentences.
  │                          **A RENAME lands in BOTH places a session can be named.** The reverse
  │                          direction always worked (`pickTitle` reads the harness's own record);
  │                          only agentop→harness was missing, so a row renamed here kept whatever
  │                          the harness went on calling itself and lost to it on recency. The pure
  │                          `rename-spec.ts` is `Record<HarnessId, RenameSpec|null>` and holds ONE
  │                          entry — claude's `/rename`, read from its own command table
  │                          (`immediate: true`, so it costs the session no turn). The other five
  │                          nulls are FINDINGS, each with its sentence: copilot and kimi HAVE a
  │                          rename and expose it only in-process (an SDK method, a UI call over
  │                          `state.json`); codex, gemini and agy have none at all. Two routes were
  │                          tried against claude 2.1.233 and REJECTED BY MEASUREMENT, not by taste:
  │                          the messaging socket carries a `{subtype:'rename_session'}` control
  │                          request that belongs to the SDK's stdio transport and is IGNORED there
  │                          (sent with a valid token and a distinct title, the record did not
  │                          change), and there is no CLI subcommand. Writing the harness's own file
  │                          is refused on principle: a live process rewrites it on every status
  │                          change, so our bytes would vanish while the session showed the old name
  │                          — a rename reporting success and doing nothing. So it is a TYPED LINE,
  │                          which means it needs a pane: an `external` or non-running row keeps its
  │                          agentop label alone. **The label is written on every path** — refusing
  │                          outright would make a `lost` row unnameable, which is most of what the
  │                          verb is for — and what became of the harness half is SAID in words
  │                          (`renameMessage`, one sentence per reason). It REFUSES on an open
  │                          dialog, like `promptSession`: a `/rename` typed into a permission
  │                          prompt goes into the dialog's filter and the submit takes the
  │                          highlighted option. `rename.ts` is the one implementation both
  │                          `agentop session rename` and the cockpit's verb call — one gesture
  │                          implemented twice is the bug `task-reopen.ts` exists to have fixed once.
  │                          **A RUNNING session whose registry record is GONE is taken back**
  │                          (`session-adopt.ts`, pure). `registry.ts` serialises writes within ONE
  │                          process and says so; agentop runs as several (cockpit, daemon, every
  │                          one-shot command) all read-modify-writing one file, and a record added
  │                          by a short-lived one has been observed ERASED by a longer-lived one.
  │                          Measured 2026-08-15: `agentop session attach <conversation-id>` took
  │                          over a conversation, spawned `agentop-a2b569c123`, and the file that
  │                          survived did not hold it while nine sibling rows were intact — leaving
  │                          the user sitting in a session that was `unregistered`, filed under
  │                          `GONE_PROJECT_KEY`, and beyond every verb (they all resolve against the
  │                          registry). Adoption never INVENTS: the link is the harness's own record
  │                          naming our tmux session (`byManagedId`), a row with no such record or no
  │                          `cwd` stays visible and unregistered rather than being filed under a
  │                          guessed directory, and a `derived` name is never adopted as a label. The
  │                          takeover additionally READS ITS WRITE BACK and retries once, saying so
  │                          when the record still cannot be kept — the loss is otherwise invisible
  │                          at the moment it happens.
  │                          **WHOSE CONVERSATION CAN BE READ** is `harness-transcript.ts`, a
  │                          `Record<HarnessId, HarnessTranscript | null>` behind the workspace's
  │                          chat view and the fleet poll's six-row tail. There are TWO limits and
  │                          they were one thing for as long as Claude was the only readable
  │                          harness: the LINK (is this row's `conversationId` exact?) and the
  │                          FORMAT (has anybody written a reader?). Collapsing them cost the
  │                          feature its honesty — measured 2026-09-05 on a live antigravity session
  │                          whose `/proc/<pid>/cmdline` was `agy --conversation 01d0814f-…` for the
  │                          very id the registry held, `GET /api/fleet/chat` ran into the
  │                          CLAUDE-only path resolver, found nothing, took the live branch and
  │                          answered `{turns: [], live: true}`: a blank pane with no sentence on
  │                          it, because `SessionChat.tsx` draws "no messages yet" only when
  │                          `live === null`. A `null` reader is now REFUSED IN WORDS and NAMES the
  │                          harness. The link rule is untouched: only `ManagedSession.conversationId`
  │                          reaches a reader, never the harness-and-directory guess, or some other
  │                          conversation from the same folder appears under this session's name.
  │                          `antigravity-chat.ts` is the first non-Claude reader and is PURE. agy
  │                          writes the REQUEST and the EXECUTION as two steps — a `PLANNER_RESPONSE`
  │                          carrying prose, `thinking` and `tool_calls`, then a `RUN_COMMAND` /
  │                          `VIEW_FILE` / … step whose `content` is the result (1094 against 909 on
  │                          the measured file; the executions carry no `tool_calls` at all). The
  │                          chat keeps the REQUESTS and drops the executions, which is the INVERSE
  │                          of `harness-activity.ts`'s choice for the same transcript and for the
  │                          same reason — counting both is counting twice; a count wants the thing
  │                          that happened, a bubble wants the one with the command in it. Tool names
  │                          go through `canonicalTool`, so `sessionArtifacts.ts` — which selects by
  │                          Claude's names — works on an agy session without knowing agy exists.
  │                          `CONVERSATION_HISTORY` is a replay and is skipped; `SYSTEM_MESSAGE`,
  │                          `CHECKPOINT` and `ERROR_MESSAGE` become unattributed notes that NAME the
  │                          kind and never carry the body (agy's checkpoint is the whole truncated
  │                          conversation, and its error paragraph runs 206–633 characters across all
  │                          77 measured) — the same rule `chat-envelope.ts` applies to Claude's
  │                          injected entries. `transcript-window.ts` is the shared byte-tail reader
  │                          every harness polls through: a poll that reads whole transcripts is what
  │                          made `/api/fleet` answer in 36 s cold.
  │                          **FIVE READERS, and the sixth null is a FINDING.** `codex-chat.ts`,
  │                          `copilot-chat.ts` and `kimi-chat.ts` joined `antigravity-chat.ts`, all
  │                          pure, each written against a fresh measurement of that harness's own
  │                          files. Three rules recur and every one of them was a real defect first:
  │                          **(1) THE SAME TURN IS WRITTEN TWICE**, in a different pair of places
  │                          each time — codex writes `event_msg/{user,agent}_message` beside
  │                          `response_item/message`, kimi writes `turn.prompt` beside
  │                          `context.append_message`, agy writes the tool REQUEST beside its
  │                          EXECUTION, and kimi's metrics parser records the same trap for its usage
  │                          records. In each case ONE family is chosen and the other is ignored
  │                          outright, and the chosen one is the SUPERSET, measured: codex's
  │                          `event_msg` covers 21 of 42 user messages, kimi's `turn.prompt` 15 of 22.
  │                          **(2) WHAT NOBODY SAID IS NEVER DRAWN AS A MESSAGE**, and each harness
  │                          declares it differently — kimi stamps `message.origin.kind`
  │                          (`user` against `injection`, its own `isMeta`), copilot separates
  │                          `data.content` from `data.transformedContent` (the second is the same
  │                          text wrapped in `<current_datetime>`/`<system_reminder>` and is NEVER
  │                          read), codex has a `developer` ROLE plus `<…>` envelopes, and codex ALSO
  │                          has entries with no marker at all: measured over its 40 largest
  │                          rollouts, 11 of 32 untagged user messages were the harness loading a
  │                          file (`# AGENTS.md instructions for …`), so `INJECTED` is
  │                          `chat-envelope.ts`'s `META_KINDS` applied there. Everywhere, an
  │                          unrecognised entry stays the PERSON's — hiding a real message is the
  │                          expensive direction. **(3) A SHELL DETAIL GOES THROUGH
  │                          `commandSummary`**, never a first-line truncation: on a real codex
  │                          rollout five consecutive chips read `cd /home/…/embark`, saying where
  │                          the work happened and never what it was.
  │                          **GEMINI HAS A READER SINCE F0.2** — it was withheld for a LINK fact
  │                          (a reader is only ever offered a `conversationId`, and gemini could
  │                          neither be handed one nor report one), which `assignId` + `resume` by
  │                          uuid removed; see the two-ids paragraph above. See docs/session-manager.md
  │                          **THE PER-SESSION UTILITY SHELL is not a session, and the separation
  │                          is structural** (`shell-spec.ts` / `shell-gate.ts` / `shell-store.ts` /
  │                          `shell-backend.ts` / `shell-web.ts` / `shell-terminal.ts` /
  │                          `shell-stream-web.ts` / `shell-input-web.ts`). It is a PTY in a
  │                          session's own directory, opened for the PERSON — `$SHELL` bare, no
  │                          `-l`, because tmux already gives the pane a tty and a login flag would
  │                          read a different set of rc files from the panes `agentop session`
  │                          opens. It runs on its OWN tmux socket (`SHELL_SOCKET`,
  │                          `agentop-shell`) and records itself in `~/.agentistics/shells.json`,
  │                          never in the registry, and BOTH halves of that are load-bearing: on the
  │                          fleet socket `idFromTmuxName` strips the `agentop-` prefix, so
  │                          `parseTmuxList` KEEPS the session and `reconcileSessions` reports it as
  │                          an `unregistered` row — "visible and inert", filed under
  │                          `GONE_PROJECT_KEY`, beyond every verb — while in the registry each
  │                          shell would join the ~200 ms pane walk `host.sessions()` runs every 5 s
  │                          in four processes, be probed by `attention.ts` for dialog markers, take
  │                          a `lastSeenMs` heartbeat, and count toward "N sessions waiting on you",
  │                          so an `htop` would read as a session needing a person. A naming
  │                          convention would have worked and been one refactor from breaking; a
  │                          socket cannot break, and `shell-isolation.test.ts` asserts all of it
  │                          over the module SOURCE (comments stripped first — these modules are
  │                          REQUIRED to explain themselves in terms of the registry). **Two gates**:
  │                          `CAPS.localShell` decides the security answer and
  │                          `preferences.shellEnabled` may only ever NARROW it — a raw shell is
  │                          strictly more powerful than the chat `chat-gate.ts` already calls the
  │                          most powerful thing this server does, because the chat at least runs a
  │                          NAMED assistant CLI. **OWNER DECISION, 2026-09-14: an ABSENT preference
  │                          now reads as ON** (subject to `capable`), not off — Shell moved into the
  │                          bottom bar as one of three standing entries (`panelBar.ts`, alongside
  │                          Claude Code and Studio) and the call is that it belongs there from the
  │                          first run, the same way the session's own Claude Code pane always has.
  │                          `editor-gate.ts` (the Studio) carries the identical reversal for the
  │                          identical reason, and since 2026-09-29 so does `chat-gate.ts`; the
  │                          `shareMode` migration keeps its OWN reading, unchanged and un-argued-with
  │                          — this is a decision about these switches, not a new house rule. An
  │                          explicit `false` is still respected exactly as before, and the SECURITY
  │                          gate (`capable`) is exactly as strict as it always was. Enforced in
  │                          `index.ts` before the routes, not only in the UI, and the capability guard
  │                          refuses it. **Lifetime is a CEILING
  │                          (`SHELL_CAP` = 8) and never a timer**: a TTL kills the `bun test` that
  │                          finished at minute 61 at an hour nobody was watching and needs a timer
  │                          running forever, while a ceiling is one check on open and only ever
  │                          closes something at the instant somebody asks for a new one. Records go
  │                          ONE WAY (`reconcileShells`): a pane that is gone is dropped — `exit` is
  │                          the ordinary death — and a pane with no record is NOT adopted, the
  │                          exact opposite of `session-adopt.ts`, because a shell carries no name,
  │                          task or conversation worth recovering. The four refusals are CODES
  │                          rendered by the route (`no-tmux` / `no-cwd` / `cwd-missing` /
  │                          `at-cap`), ordered so the IMPOSSIBLE ones come before the merely FULL
  │                          one: asking somebody to destroy work to make room for an open that
  │                          could never have succeeded is worse than saying no. Verified end to
  │                          end on 2026-09-09 — the switch refused before it was flipped, the
  │                          shell opened in the row's own cwd, it appeared under `-L agentop-shell`
  │                          and NOT under `-L agentop` nor anywhere in `/api/fleet`, the ninth open
  │                          was refused in words, a pane killed outside agentop left no ghost, and
  │                          `close` named an unknown id instead of counting it closed.
  │                          **SEEING IT AND DRIVING IT is the fleet's own two channels, pointed at
  │                          the other store** — `GET /api/shell/stream` sends the very frames
  │                          `/api/fleet/stream` sends and `WS /api/shell/input` speaks the very
  │                          protocol `/api/fleet/input` speaks, so the browser has ONE reader and
  │                          ONE writer. The frame shape, the one-loop-per-watched-pane hub and the
  │                          serial ack queue are all shared; what is NOT shared is the one rule
  │                          each channel keeps, the SCOPE. `terminal-web.ts` / `input-web.ts`
  │                          resolve an id against `managed-sessions.json` and the shell pair
  │                          resolves it against `shells.json` — reusing the fleet's modules would
  │                          have given a shell id the fleet's answer AND STILL WORKED, so
  │                          `shell-isolation.test.ts` asserts those imports are absent over the
  │                          source. `Escape` joined `KEY_ALLOWLIST` for the mobile key strip, on
  │                          both sides: it CANCELS and controls no process, which is the line that
  │                          set draws, and without it there is no leaving `vim` from a phone and a
  │                          permission dialog's own `Esc to cancel` was unreachable. **The CAPTURE
  │                          RUNS ONLY while the band is open, the session selected and the tab
  │                          visible** (`shellWatching`, pure) — the only per-second cost the
  │                          feature has, and the rule `terminal-web.ts` already states for the
  │                          fleet. There is no arm/disarm: OPENING the shell is the consent.
  │                          The honesty line takes a SUBJECT (`terminalStatus(state, lang,
  │                          'shell')`), because "the agent's current screen" over a shell the
  │                          person opened themselves is simply false — it was on a 390px screen
  │                          before the parameter existed, beside a path whose leading `~` had been
  │                          moved to the END by `direction: rtl` (`eu/freelas/Proj/~`, which reads
  │                          as a folder called `~`; the trim is computed now, `shellWhere`).
```
