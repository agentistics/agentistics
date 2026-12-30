# Architecture — the agentop CLI and the server core modules

> Moved verbatim from the former monolithic `CLAUDE.md` (index: `CLAUDE.md`). Read when: Touching `agentop` verbs (cli.ts dispatch), `server/index.ts`, config, data.ts/jsonl.ts/archive/consolidate or any server-core module.

## Architecture

```
packages/server/bin/cli.ts  (binary entry point — agentop)
  ├── agentop (bare) / start → server/cli-start.ts → @agentistics/tui/control (the full-screen control center: Services / Sessions / Dashboard / Logs / Cheat sheet / Help / Contribute; EN default + pt-BR toggle; an unconfigured machine opens with the SETUP WIZARD already asking — `runControlCenter({ setup: true })`, a flag rather than a tab, because setup is a question the cockpit asks). Non-TTY stdin falls through to `server`; without a terminal bare `agentop` prints the help instead
  ├── agentop setup        → server/cli-setup.ts (the setup wizard, non-interactively scriptable; its interactive twin is the cockpit's wizard, reached from the config pane's mode row)
  ├── agentop server       → server/index.ts + server/otel-watcher.ts (always together)
  ├── agentop restart …    → bounce a mode's service (`server`/`watch` → systemd; `--all` → cli-start.ts restartAllServices over every running service). `--rebuild` rebuilds before restarting instead of just bouncing (machine → `compose build --no-cache` then `compose up -d --force-recreate`; `server`/`watch` → `rebuildNativeBinary()`, i.e. `bun run bin`, which needs the repo checkout). A rebuild is a FULL rebuild; `--cache` is the escape hatch. Resolved by the pure `rebuild-flags.ts`
  ├── agentop tui          → an ALIAS for `start`, renamed in cli.ts's one-line dispatch. There is no second Ink app: the metrics ARE the control center's `dashboard` tab, and a branch of its own would be a copy that starts identical and drifts
  ├── agentop watch        → server/otel-watcher.ts (daemon only)
  ├── agentop session …    → server/sessions/cli-session.ts (start/ls/list/attach/kill/rename/note;
  │                          `--bg` detaches via tmux, attach prints the REAL detach key; `list`
  │                          reports what each session is DOING and names the harnesses whose
  │                          approval detection is unavailable). **`ls` is the COCKPIT'S TABLE
  │                          printed**: it consumes `packages/tui/src/control/sessions.ts` —
  │                          `sessionColumns` / `groupSessions` / `sessionRows` / `sessionRunning`
  │                          — through the pure `session-table.ts`, and owns only the DRAWING (ANSI,
  │                          `process.stdout.columns`, a final clip so no row can wrap). A second
  │                          implementation of the table would be a second set of rules, which is
  │                          the bug `task-reopen.ts` exists to have fixed once. It is a NEW command
  │                          rather than a flag: `list` is the tab-separated dump scripts already
  │                          read, so its output is untouched and both print the same `--json`.
  │                          Without a tty there is no colour and the width comes from `COLUMNS`
  │                          when there is one — a pager IS a reader — so `session ls | grep` works
  ├── agentop hooks …      → server/cli-hooks.ts (install/uninstall/status/context — the Claude Code
  │                          integration: a SKILL that teaches the `session batch` contract, a
  │                          SessionStart HOOK that injects the live fleet, and a Stop HOOK that
  │                          feeds the event channel. Explicit, idempotent, exactly reversible;
  │                          see docs/claude-integration.md)
  ├── agentop cloud …      → server/cli-cloud.ts (login/status/logout against Agentistics Cloud;
  │                          no default URL: `AGENTISTICS_CLOUD_URL` or `preferences.cloud.url`. The CLI
  │                          is a vault client, so pairing runs in the SERVICE: `cloud-*` ops on
  │                          vault.sock → server/cloud/ (docs/cloud-pairing.md))
  │                          PV.9b: `login` signs in through the browser (PAR + DPoP + PKCE + a one-shot 127.0.0.1
  │                          loopback listener, contract 1.5); `--device`, SSH/headless, a 404 `loopback_disabled`
  │                          or no browser fall back to the device flow (docs/cloud-pairing.md)
  │                          PV.4c: `agentop cloud keys setup|recover|status` (the person's backup key + 24
  │                          recovery words) and the `cloud` backup destination (`agentop backup --to cloud`,
  │                          `agentop restore cloud`): sealing, upload, unwrap and download all run in the
  │                          SERVICE (`cloud/backup-*.ts`, `cloud-keys-*`/`cloud-backup-*` ops); the first upload and
  │                          every change of destination need the vault's step-up `cloud-backup-confirm`
  │                          (docs/cloud-backup.md)
  ├── agentop events …     → server/cli-events.ts (watch/unwatch/status/tail/run/emit/test — the
  │                          EVENT CHANNEL: a state TRANSITION reaches a person and the assistant
  │                          orchestrating the fleet. See `events/` below and docs/session-events.md.
  │                          It is `events`, not `watch`, because `agentop watch` is already the
  │                          OTel daemon and `agentop restart watch` would become ambiguous)
  ├── agentop autostart …  → server/autostart.ts (systemd user service + linger + ~/.bashrc + ~/.zshrc update-check hook)
  ├── agentop upgrade      → server/upgrade.ts
  └── agentop check-update → server/version.ts (prints a banner only when outdated; silent otherwise)

packages/server/server/index.ts (Bun, port 47291) — thin entry point
  └── delegates to server/ modules (see below)

packages/server/server/          — server-side modules (never bundled by Vite)
  ├── config.ts            → path constants + PORT (api+mcp, 47291) + WEB_PORT (dashboard, PORT+1=47292); binary mode binds BOTH
  ├── utils.ts             → createLimiter, safeReadJson, safeReadDir, safeStat
  ├── git.ts               → decodeProjectDir, getGitFileStats, getProjectGitStats
  ├── jsonl.ts             → ClaudeParseState + emptyClaudeParse/foldClaudeParse/finishClaudeSession
  │                          (the RESUMABLE walk), parseSessionJsonl (the one-shot wrapper),
  │                          makeEmptySession, classifyAgentFile, EXT_TO_LANG
  ├── transcript-cursor.ts → **pure**: may a stored byte offset be resumed from, and what to read
  ├── transcript-state.ts  → the walk kept per live transcript; reads only what is new
  ├── health.ts            → runHealthChecks, analyzeToolHealthIssues
  ├── rates.ts             → the price snapshot (bundled + last valid official-feed snapshot) + BRL rate cache; pricing-sources/-cache/-openrouter.ts feed it
  ├── sse.ts               → SSE clients, chokidar watcher, serveStatic, maybeSpawnWatcher
  ├── (archive.ts is gone: the raw 'full' mirror was retired, consolidate is the only mode; the old mirror's files are read once by absorbArchiveMirrorOnce)
  ├── consolidate.ts       → writeConsolidated, loadConsolidated ('consolidate' mode: per-session metrics → ~/.agentistics/sessions/<harness>/<id>.json; legacy flat files load as claude)
  ├── data.ts              → loadSessionMetas, scanProjects, buildApiResponse (main orchestrator)
  ├── agent-metrics.ts     → extractAgentMetrics (every agent launch the parent records — an `Agent`
  │                          tool_use, a result that NAMES an agent whatever tool produced it, and a
  │                          launch the parent never answered)
  ├── subagent-join.ts     → **pure**: which transcript belongs to which invocation. The `subagents/`
  │                          DIRECTORY is authoritative for which agents existed; the parent only for
  │                          how each was launched — and it does not always say even that
  ├── otel-watcher.ts      → chokidar file watcher + OTLP metrics export daemon
  ├── preferences.ts       → ~/.agentistics prefs 
  ├── version.ts           → getVersionInfo (current vs latest); drives update banners/notifications
  ├── autostart.ts         → systemd user service + loginctl linger + ~/.bashrc + ~/.zshrc update-check hook
```
