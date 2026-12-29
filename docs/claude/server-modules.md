# Architecture — host, backup, events, hub, adapters list

> Moved verbatim from the former monolithic `CLAUDE.md` (index: `CLAUDE.md`). Read when: Touching cli-start.ts, service-manager, hooks integration, `backup/`, `events/`, session-hub, tags-*, or any `adapters/*` module.

```
  ├── cli-start.ts         → the control center's HOST (`ControlHost`): service detection, start/stop/restart, connect/disconnect, boot service, archive consent, language — every action returns an already-localized `ActionResult` instead of printing
  ├── cli-stream.ts        → the control center's OUTPUT CHANNEL: subscribers + `streamCommand` (both pipes captured, never `inherit`) → lines via the pure `@agentistics/tui/control/stream`
  ├── cli-ui.ts            → dependency-free arrow-key select/confirm/input/pause + clearScreen (bundles clean into the binary; no node_modules to resolve)
  ├── service-manager.ts   → **pure**: which init system can keep a mode running here (systemd user units on Linux, launchd
  │                          user agents on macOS, pm2 anywhere it is installed) and the exact file/argv each needs. **pm2
  │                          never wins by default** even when installed — it is a list the user curates, and agentop filing
  │                          itself into it is their decision. The field the module exists for is `keepsRunning`: `agentop
  │                          server` holds the foreground (`Type=simple`), while `docker compose up -d`
  │                          RETURNS once the container is up — registered as long-running, systemd marks the unit
  │                          inactive(dead) a second after a perfectly successful start and every `is-active` then lies, so
  │                          those become `Type=oneshot` + `RemainAfterExit=yes`. Same distinction drives launchd's
  │                          `KeepAlive` and pm2's `--no-autorestart`. It is a property of the COMMAND.
  │                          Each manager NAMES the one step it cannot take for the user (`bootCaveat`): linger on systemd,
  │                          login-not-boot on launchd, `pm2 save` + `pm2 startup` on pm2 — a service that will not survive
  │                          a reboot while the user believes it will is worse than none
  ├── cli-i18n.ts          → EN/PT strings the HOST produces (CLI is English by default; language follows --lang / preferences.lang / the in-app toggle). The control center's own chrome strings live in tui/src/control/i18n.ts
  ├── cli-hooks.ts + claude-hooks.ts / claude-skill.ts / session-context.ts → **the Claude Code
  │                          integration** (`agentop hooks install|uninstall|status|context`). Two
  │                          pieces because they answer two different questions, and a **HOOK INFERS
  │                          NOTHING** — it is a deterministic shell callback on an event; the
  │                          inference is the MODEL's, reading what was injected. So the KNOWLEDGE
  │                          half (when to fan work out, how to write each session's prompt, the
  │                          `session batch` contract) is a **SKILL** — loaded by description when
  │                          the task matches, free otherwise — and never a SessionStart injection,
  │                          which would tax every session for the few that parallelise. The FACTS
  │                          half (which sessions run NOW, which is blocked on approval, which task
  │                          reopens HERE) cannot live in a static file and IS the hook — which
  │                          prints NOTHING when the fleet is empty, so a quiet machine pays no
  │                          tokens either. `claude-hooks.ts` is **pure**: the settings merge that
  │                          preserves every key it did not write, REFUSES a document it cannot
  │                          merge into rather than fixing it, is idempotent, and whose removal is
  │                          the exact inverse (containers that existed only to hold our entry are
  │                          pruned; a group carrying someone else's hook is kept). Our entry is
  │                          identified by the COMMAND it runs — a hook entry has no field for
  │                          provenance and inventing an unknown key in someone else's schema is how
  │                          a settings file stops validating — with the version carried in that same
  │                          command, so `status` can read a file it never wrote. `claude-skill.ts`
  │                          is **pure**: the document plus an ownership MARKER (delete the line and
  │                          the file is the user's, permanently). `session-context.ts` is **pure**:
  │                          what the hook prints, including when it prints nothing. **Installing is
  │                          an explicit act** — `agentop setup` only SUGGESTS the command, exactly
  │                          as `autostart.ts` does for `~/.bashrc` — and paths come from HOME_DIR,
  │                          never CLAUDE_DIR (which can be a container's read-only mount of someone
  │                          else's `~/.claude`; same distinction `mcp-list.ts` makes). The session
  │                          verbs are deliberately NOT MCP tools: `agentop session batch` already
  │                          exists as a CLI and Bash's permission prompt is the consent gate for
  │                          starting N billable assistants. There are TWO hook events, held in one
  │                          `HOOK_SPECS` table so there is exactly ONE settings merge: `SessionStart
  │                          → hooks context` (the facts, 10s) and `Stop → events emit` (the exact
  │                          end-of-turn signal for the event channel, 5s — it runs on EVERY turn, so
  │                          a budget that is felt is a budget that is wrong). The command matcher is
  │                          NARROWED by event, or removing one hook would delete a `Stop` entry
  │                          somebody had moved under `SessionStart`. See docs/claude-integration.md
  ├── backup/              → **`agentop backup` / `agentop restore`** — carrying a machine's whole
  │                          history to another one. Four LAYERS (`metrics` always, `repos`,
  │                          `archive`, `raw`), each recorded in the manifest so a restore knows what
  │                          it holds instead of inferring it. `backup-plan.ts` is **pure** and holds
  │                          the exclusion table with a REASON per row — `secret` (a live credential,
  │                          excluded by DECISION and NAMED on restore with the command that
  │                          re-establishes it), `regenerable`, `runtime` (`managed-sessions.json`
  │                          names tmux sessions that will not exist there). `backup-plan.test.ts`
  │                          greps this module's own source and re-probes every credential path, so a
  │                          rule deleted in a refactor fails the build rather than shipping a leak,
  │                          and `backup-coverage.lint.test.ts` makes an UNDECIDED path impossible.
  │                          Sizes are MEASURED per layer and per harness; `repos` reports `null`
  │                          ("known after a backup runs") because its content does not exist until
  │                          `buildRepoManifest` shells out to git — a surface renders that as a
  │                          sentence, never as `0`. A SCHEDULE never carries `repos` (that is a thing
  │                          a person asks for, not something a timer does behind them), rides the
  │                          daemon `agentop server` already runs (`backup/daemon.ts`), and **absent
  │                          reads as OFF** — a machine must not start writing gigabytes because it
  │                          was upgraded. The restore is TWO-PHASE and RESUMABLE, and runs
  │                          **structured argv, never a joined string** (a path with a space cannot be
  │                          recovered from a joined line, and joining to re-split is how a wrong argv
  │                          gets built); `restoreCommands` is the same plan for a person to read.
  │                          `github-*.ts` versions backups as releases on a PRIVATE repository the
  │                          user owns — private-ness and push access are verified BEFORE anything is
  │                          written, the sha256 is checked against the release body before a download
  │                          is touched, and `--from <machine>` exists because "the newest" is
  │                          meaningless once several machines version into one repository. Three
  │                          doors (CLI, cockpit tab, Settings → Backup) over one engine. See
  │                          docs/backup.md
  ├── events/              → **the EVENT CHANNEL** behind `agentop events`: a state TRANSITION
  │                          reaching a person and the assistant orchestrating the fleet.
  │                          **The producer MUST be long-lived, and that decides its home.**
  │                          `createSessionsPoller` holds each session's last frame digest in
  │                          memory, and MOVEMENT is the only universal `working` signal there is
  │                          (codex draws an identical screen streaming and idle); tmux's own
  │                          `session_activity` is no substitute — measured: a session working for
  │                          53 minutes reported its last activity 3185s earlier, because nothing
  │                          was attached. So a single-invocation poll reports WORKING sessions as
  │                          FINISHED, and a cron-shaped design would announce five sessions
  │                          finishing at the moment they all started. The producer therefore rides
  │                          along with the daemon `agentop server` already runs (`daemon.ts` inside
  │                          otel-watcher), never as a service the user must remember to start;
  │                          `events run` is the foreground fallback and `events status` reports the
  │                          producer as running / stale / ABSENT, because "nothing arrived" must be
  │                          distinguishable from "nothing was watching". `event-plan.ts` is
  │                          **pure** and holds the rule the whole feature is judged on: **a state
  │                          counts only once it has been observed on TWO CONSECUTIVE POLLS.** A
  │                          repaint (a tmux advisory line, a plugin notice) moves the frame for one
  │                          poll, is correctly read as `working`, and reported the same session as
  │                          `waiting` twice ten seconds apart. A TIME WINDOW does not fix it — that
  │                          was the first attempt, the next flicker landed outside it, and any
  │                          window wide enough also swallows a genuine follow-up turn. The cost is
  │                          stated: a turn inside one poll interval is invisible to this source,
  │                          which is exactly what the `Stop` hook covers. TWO SOURCES, not
  │                          equivalent: the poll is the FLOOR (all six harnesses, reads the screen,
  │                          the only thing that can see a permission prompt at all — Claude Code
  │                          fires no `Stop` for one) and the hook is EXACT (Claude only).
  │                          `event-dedupe.ts` drops the poll's copy of a turn a hook already
  │                          reported, one-directionally, and NEVER dedupes `waiting-approval`.
  │                          **The INBOX (`~/.agentistics/events.jsonl`, 0600) is the heart, not a
  │                          cache**: a Claude session only exists while invoked, so an event
  │                          delivered to a parked one happened to nobody — the socket and the toast
  │                          make the read happen SOONER, never instead. A cursor is `offset:seq`
  │                          because a byte offset is exactly what rotation invalidates, and a
  │                          pre-rotation cursor reads from the start and SAYS `rotated` rather than
  │                          returning nothing. `peer-target.ts` is **pure**: the registry says who
  │                          EXISTS, the SOCKET says who is UP (measured: 79 records, 5 live
  │                          sockets), a name matches WHOLE never by prefix, and the message carries
  │                          the target's own `session_id` so a recycled pid cannot misdeliver a
  │                          fleet event into an unrelated conversation. `notify-plan.ts` is
  │                          **pure**: the desktop cascade ccn → notify-send → powershell → bell →
  │                          none, each step named in a SENTENCE by `status`, because a notification
  │                          that fails silently is worse than none. **ccn
  │                          (`claude-code-notifications`) is DETECTED, never embedded** — it ships
  │                          through the Claude Code plugin system with its own release cycle while
  │                          agentop is one binary, so a copy would be a second version to drift;
  │                          agentop shapes its event into the `Notification` hook envelope ccn
  │                          already accepts and contributes the five harnesses ccn cannot see plus
  │                          the task grouping neither has alone. Subscriptions are a FILE
  │                          (`event-subscriptions.json`), not a process: a foreground watcher is
  │                          one the user forgets to start and is dead when it matters.
  │                          **THE FRONTIER**: an event carries facts and no instruction, a
  │                          subscription can ask for DELIVERY and never for an ACTION, and
  │                          `waiting-approval` is reported as waiting on A PERSON — nothing here
  │                          may approve anything for anyone. `events-frontier.test.ts` asserts it
  │                          over the module SOURCE, so a field named `action` or an imperative
  │                          sentence fails the build. See docs/session-events.md
  ├── sessions/session-hub.ts → **ONE fleet poller per process** (ENGINE.MAP F1.2, P-01/P-02/P-03/
  │                          P-08). `ensureSessionHub()` (cli-start.ts) wraps the poller: SINGLE FLIGHT
  │                          (a poll never runs twice at once — its frame-digest memory must move one
  │                          poll at a time), TIMER-DRIVEN ON DEMAND (ticks every `SESSION_POLL_MS`
  │                          while something subscribes — the in-server event producer, an
  │                          `/api/fleet/events` stream, a chat waiting for its link — or a reader asked
  │                          within the 15 s lease; with no demand it polls NOTHING), and `refresh()`
  │                          after an act (`kickFleet`, a poll that STARTS after the act). `/api/fleet`,
  │                          `/api/fleet/snapshot`, the chat streams, a send's `record()` and the event
  │                          producer all READ it — the producer no longer runs a poller of its own in
  │                          the server (`events/daemon.ts` `startHubProducer`; `agentop watch` /
  │                          `events run` keep theirs). Never add a second `createSessionsPoller` in the
  │                          server process: two pollers disagree about working/waiting by construction.
  │                          `fleet-events.ts` is the PUSH (`GET /api/fleet/events`: a `snapshot` of the
  │                          requested view, then `delta` row upserts/removes; closed rows windowed by
  │                          `closed=`, older ones paged by `GET /api/fleet/closed`); its planner is
  │                          pure. A delta carries only rows whose content changed — `cpuPercent`/
  │                          `rssBytes` are compared with HYSTERESIS against what that stream last sent
  │                          (≥ 5 points / ≥ 64 MiB), or a real fleet re-sends every live row every tick —
  │                          and `meta.closedVersion` (a hash of the PAGED closed rows) tells a client to
  │                          re-ask for its open pages. A kill is an `exited` UPSERT (the row stays,
  │                          reopenable); `remove` is for a row that left the fleet. The poller measures
  │                          hardware ONLY for a row with a living command (an exited row used to borrow
  │                          a neighbour's pid by directory). A fresh `read()` never waits for a poll in
  │                          flight. `/api/hardware-resources` PEEKS the hub's last snapshot
  │                          (`processSessionHub()`, never `read()` — that would buy a full poll per
  │                          GET) and falls back to its own two tmux calls only when none is fresh. The
  │                          adapter chat stream reads its ONE row off the snapshot
  │                          (`adapterRowOf`), never `host.sessions()` (a whole-fleet build per tick per
  │                          stream). `adapter-chat.ts` serves the chat from engine-api 1.9 `HarnessChat`
  │                          behind the experimental `adapter-chat` row (`AGENTISTICS_ADAPTER_CHAT=1`) —
  │                          same `chat`/`chat-delta` events + `live`/`state`, `source: 'adapter'`, and
  │                          the SAME post-processing (`finishChatRead`); an error closes the stream and
  │                          refuses that conversation for 5 min so the client lands on the legacy one.
  │                          Flag off, the chat routes are the legacy readers byte for byte.
  │                          **With the flag on, the HARNESS states its own turns** (`adapter-state.ts`
  │                          + `adapter-state-host.ts`, the poller's `adapterState` option): every live,
  │                          linked row whose harness declares `state` in its file (claude, codex,
  │                          copilot, kimi, antigravity) is followed through the engine's channel, its
  │                          `state` deltas ARE the row's activity — believed at once (`exact` in
  │                          `confirmActivities`), and a change makes the hub poll NOW — and its screen
  │                          is read only where it still says something (`planScreen`): never while
  │                          idle (a dialog lives inside a turn), while working only if the file
  │                          cannot state a pending dialog (claude, codex, agy), always when the file
  │                          says a person is waited on (the options are read off the screen), every
  │                          `SCREEN_REFRESH_MS` (2 min) for the mode chip/limit banner/tail, and on
  │                          the poll after an act (`kickFleet(id)`). Gemini (no state declared),
  │                          opencode (no chat), unlinked rows and the flag off: the screen, unchanged.
  ├── sessions/fleet-baseline.ts → the IO boundary in front of the pure `session-profile.ts`: read
  │                          the consolidate store, compute the baseline, hold it for 5 minutes and
  │                          share the SCAN IN FLIGHT. `/api/fleet` is polled every five seconds by
  │                          the dashboard, the cockpit and the VS Code extension, so a TTL alone
  │                          bounds how OFTEN the directory scan runs and nothing bounded how many
  │                          ran at once. A store that cannot be read costs freshness, never the
  │                          profile on screen — the previous answer is kept, the same rule the
  │                          sessions poller applies to a failed poll
  ├── workflow-metrics.ts / workflow-script.ts / workflow-agent.ts / workflow-match.ts → Dynamic Workflow runs. **A run's transcripts are `agent-<hash>.jsonl` and the hash carries NO order** — pairing them with the script's `agent()` calls by POSITION (after an alphabetical file sort) gave every agent a label belonging to some other agent, and the run still rendered as if it matched: the CLI said `recon:services · 71.2k` while the dashboard put that agent's numbers under `fix:backends`. The only thing a transcript and its call provably share is the PROMPT, so `parseWorkflowScript` extracts each call's literal (non-`${…}`) prompt segments as FINGERPRINTS and the pure `workflow-match.ts` pairs them by longest verbatim match. It is deliberately conservative — **no match, or a tie, yields the file name and no phase**, because a wrong label is worse than a missing one — and it is per transcript, never a bijection (a `pipeline()`/loop re-runs one call site many times, and all those transcripts legitimately carry that one label). **Tokens include cache**: `WorkflowRun.totals` carries `cacheRead`/`cacheWrite` (optional, so an older record still reads) and every surface sums them through `workflowTokens()` in `@agentistics/core` — a subagent's cache read dwarfs its input, so an in+out headline understated a real run by ~250x while the cost beside it (which always priced the cache) disagreed
  ├── project-facts.ts / data.ts `resolveProjectFacts` → **a repository is a property of a DIRECTORY, not of whichever assistant visited it.** `getGitRemote` / `getProjectGitStats` used to be called only from inside the `~/.claude/projects` walk, so a repo used exclusively through Codex/Gemini/Copilot stayed invisible until a Claude session appeared in it (measured: claude 163 sessions / 95 with a remote, **codex 10 / 0**, copilot 8 / 1, gemini 15 / 1). The pure `planProjectFacts` keys on `project_path` from ANY harness and skips paths the Claude walk already read (a resolved path with no remote is not a repo — asking git again every build spends a process to learn the same nothing), and `applyProjectFacts` stamps the result. **It never overwrites a `git_remote` that is already set** — CI ingest stamps it authoritatively from a repo-bound token — and **an empty result clears nothing**: "not a repo here" is not evidence that a remote recorded elsewhere is wrong. It runs BEFORE `writeConsolidated`, so the remote reaches the store
  ├── harness-activity.ts  → **pure, and the reason no adapter could count anything**: `countGitCommands` (a command line is a CHAIN — split it, judge each segment; `(?![\w-])` rather than `\b`, or `git commit-tree` counts as a commit) and `canonicalTool` (each harness's own name → the shared vocabulary, which is Claude's, because that is what every chart and filter is written against). Both lived INSIDE `jsonl.ts`, the Claude parser, which is exactly why every other adapter hardcoded `git_commits: 0` — the rule was not reachable, not the data missing. **`canonicalTool` is a MAPPING, never a filter**: an unmapped name passes through unchanged so a new tool shows up as itself. **Agy counts the EXECUTION, never the request** — a shell command appears twice there (a `run_command` tool_call asking, then a `RUN_COMMAND` step running, which is the one carrying the command text), and counting both doubled every shell call: same trap as Kimi's duplicated usage records, same answer
  ├── chat-gate.ts         → **pure**: `chatAllowed(capable, preference)`. Chat spawns an assistant CLI on the host — the most powerful thing this server does. For a while an absent preference read as OFF, so a machine installed for its metrics would not also ship a shell nobody chose. **OWNER DECISION, 2026-09-29: an ABSENT preference now reads as ON** (subject to `capable`) — Nay became real sessions and its button is on every screen, and the owner's call is that it works from the first run, the same reversal `shell-gate.ts`/`editor-gate.ts` carry since 2026-09-14. An explicit `false` is respected exactly as before, and the preference may only ever NARROW `CAPS.localChat` — a switch that could re-enable what the profile denied is the opt-in `exposure.ts` exists to make impossible. **Enforced in `index.ts` before the chat routes, not only in the UI** — a hidden button is not a closed door. `/api/team/session` carries `chatEnabled` (capability AND switch) separately from `capabilities.localChat` (the profile alone), so Settings → Chat can say "your profile allows this, you have it off"
  ├── tags-resolve.ts      → **pure**: sessionMatchesTag / resolveTagSessions / sessionInWindow — a tag's sources (`repo` | `project` | `machine` | `harness` | `model`) resolve to a deduped session SET (union/OR, counted once)
  ├── tags-aggregate.ts    → **pure**: aggregateSessions() → headline numbers (costUSD via calcCost, sessions, tokens, top project/model/harness)
  ├── tags-detail.ts       → **pure**: aggregateTagDetail() → distributions (projects/models/harnesses/repos), daily series, activity window — counts and sums only
  ├── tags-handlers.ts     → GET/POST/PATCH/DELETE /api/tags and GET /api/tags/:id; unknown tag → 404
  ├── adapters/types.ts    → HarnessAdapter contract + getEnabledAdapters() (async, memoized) registry + harnessEnabled(id)
  ├── adapters/claude.ts   → wraps the existing Claude pipeline behind the HarnessAdapter contract (zero behavior change)
  ├── adapters/codex.ts    → Codex CLI reader (~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl)
  ├── adapters/codex-parse.ts → pure parser for the Codex envelope format → SessionMeta (harness: 'codex')
  ├── adapters/gemini.ts   → Gemini CLI reader (~/.gemini/tmp/<project>/chats/*.jsonl + projects.json)
  ├── adapters/gemini-parse.ts → pure parser; only counts chats with genuine content (a real user message or model response), dropping bootstrap-only stub files; session_id is unique per chat file
  ├── adapters/copilot.ts  → Copilot CLI reader (~/.copilot/session-state/<id>/events.jsonl + workspace.yaml)
  ├── adapters/copilot-parse.ts → pure parser (session.start context, user.message, assistant turns, MCP, activity hours)
  ├── adapters/kimi.ts     → Kimi Code CLI reader (~/.kimi-code/sessions/<ws>/session_<id>/ + session_index.jsonl)
  ├── adapters/kimi-parse.ts → pure parser; counts tokens from `usage.record` ONLY (the nested `step.end` events repeat the same usage byte-for-byte), strips the provider prefix from the model alias, folds every agent of a session into it
  ├── adapters/antigravity.ts → Antigravity CLI (agy) reader (brain/<conv>/.system_generated/logs/transcript_full.jsonl + the global history.jsonl + READ-ONLY bun:sqlite reads of conversations/<conv>.db `gen_metadata` and the optional conversation_summaries.db)
  ├── adapters/antigravity-parse.ts → pure parser; skips replayed CONVERSATION_HISTORY steps and dedupes by step_index (no double counting), never treats a slash command as the first prompt, counts ERROR_MESSAGE steps, derives files/lines from the edit payloads, and drops a conversation only when it is a proven invoke_subagent child
  ├── adapters/opencode.ts / opencode-parse.ts → read-only WAL SQLite session/message metrics; count message usage once, additive reasoning, per-model prices, last-input context, optional model catalog window
  ├── adapters/hermes.ts / hermes-parse.ts → read-only `$HERMES_HOME/state.db` (schema 22–31 AND every column
  │                          read, else refused in words; derived from source, never checked on a real install).
  │                          Tokens = the session row's counters (never `session_model_usage`); a stated cost
  │                          (`actual ?? estimated`, status not `unknown`) wins as `costSource: 'harness'`, else the
  │                          table through core's `hermesModelId` (`provider:model`); copied branch/compression
  │                          history is skipped; tool calls once per id, turns by `activeMinutesOf`, no tool errors.
  │                          Only user/assistant/tool rows count. A model is LOCAL (cost 0) only by `billing_provider` — never by its `name:tag`, which paid Ollama
  │                          Cloud shares; any other local-looking one is unpriced (`ollama-cloud/`, `unpriced/`), and `custom` ALWAYS is, localhost included.
  │                          With no `-wal` the file is opened `immutable=1`, so no sidecar is written beside it
  └── adapters/antigravity-protobuf.ts → **pure**, dependency-free protobuf wire reader for the gen_metadata blobs (tokens + model id); never throws — malformed input yields null

```
