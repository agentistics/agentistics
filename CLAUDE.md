# agentistics — CLAUDE.md

Local analytics dashboard for AI coding assistants. Visualizes tokens, costs, activity, projects, and agent metrics based on data from `~/.claude/`.

## Process rules live in AGENTS.md, not here

Issue/PR/Project-board/Discussion workflow rules are harness-agnostic and live in `AGENTS.md` at
the repo root — read it before opening an Issue, starting implementation work, or submitting a PR.
This file stays Claude-Code-specific implementation memory and does not duplicate those rules.

## Frozen engine paths — fix them in agentistics/agentistics-engine

Since 2026-10-01 the ENGINE repo is the source of truth for the runtime, the integrations, the
provider clients, the differentials and the parity matrix; the public copies are frozen until ES.4
deletes them. The exact list is `.github/frozen-engine-paths.txt` (the ONE place it lives), and the
`frozen-paths` job in `ci.yml` (`packages/server/scripts/frozen-paths-check.ts`) fails any PR that
touches one. The only exception is the ES.4 deletion PR: title tagged `[ES.4]` and ONLY deletions
under those paths. `packages/engine-api` and the engine slot/host (`server/engine/**`) are not frozen.

## Language convention

**Everything in this project is in English**: code, comments, commit messages, PR titles and descriptions, documentation, and this file.

## Monorepo structure

```
packages/
  core/     (@agentistics/core)   — shared types, pricing, formatters, i18n, otel helpers
  runtime/  (@agentistics/runtime) — the native harness (provider layer, loop); publishable; NEVER imports server/web (runtime-boundary.lint.test.ts)
  server/   (@agentistics/server) — Bun HTTP server, CLI (agentop), otel-watcher, scripts
  web/      (@agentistics/web)    — React + Vite frontend
  mcp/      (@agentistics/mcp)    — MCP server, publishable to npm standalone
  tui/      (@agentistics/tui)    — Ink (React) terminal dashboard + the `agentop` control center
  vscode/   (agentistics-vscode)  — the VS Code extension: a CLIENT of the local server, no more
  vault/    (@agentistics/vault)  — secrets at rest: sealed format, AEAD, HKDF, protector adapters, migration (pure; NOT in core, the web bundle imports core)
  contract/ (@agentistics/contract) — the public ↔ Agentistics Cloud machine contract (OpenAPI + fixtures, locked bytes: changed only by a patch from the Cloud side)
  desktop/                        — Tauri v2 Windows installer (spawns agentop as sidecar)
```

## Where the detail lives — read the doc for the area you touch

This file is a short index on purpose: it is loaded into every session, and the former 320 KB version cost ~90k tokens before any work started. The full rules were MOVED, verbatim, to `docs/claude/`. **Before changing an area, read its doc** — the rules there are load-bearing, each one was a real defect.

| Area | Doc | Read it when |
|---|---|---|
| Architecture | [docs/claude/architecture-cli-server.md](docs/claude/architecture-cli-server.md) | Touching `agentop` verbs (cli.ts dispatch), `server/index.ts`, config, data.ts/jsonl.ts/archive/consolidate or any server-core module |
| Architecture | [docs/claude/sessions.md](docs/claude/sessions.md) | ANY change under `server/sessions/`, the cockpit sessions tab, session attention/approval/mode/rename/reopen/chat readers or the utility shell |
| Architecture | [docs/claude/server-modules.md](docs/claude/server-modules.md) | Touching cli-start.ts, service-manager, hooks integration, `backup/`, `events/`, session-hub, tags-*, or any `adapters/*` module |
| Architecture | [docs/claude/web-core-layout.md](docs/claude/web-core-layout.md) | Looking for where something lives under `packages/web/src`, `packages/core/src` or embed-dist |
| Multi-harness tracking, the harness contract and the add-a-harness checklists | [docs/claude/harness-checklist.md](docs/claude/harness-checklist.md) | Adding or changing a harness, `HarnessId`, `HARNESS_*` tables, replay integrations, differentials |
| Pricing, cost basis | [docs/claude/pricing-and-cost.md](docs/claude/pricing-and-cost.md) | Touching `MODEL_PRICING`, `calcCost`, `billing.ts`, plan/API basis, cost surfaces, `rates.ts` |
| Metric correctness | [docs/claude/metrics-correctness.md](docs/claude/metrics-correctness.md) | Touching usage counting, `usage-dedupe`, rounds, `HARNESS_CAPABILITIES`, the context gauge or stats-cache aggregation |
| Per-harness specifics | [docs/claude/harness-specifics.md](docs/claude/harness-specifics.md) | Working on a specific adapter (agy, kimi, gemini, codex) or the consolidate store / Compare page |
| Repository dimension | [docs/claude/repository-dimension.md](docs/claude/repository-dimension.md) | Touching `normalizeGitRemote`, `git_remote`, repo grouping or the Repositories page |
| Agent metrics and the data flow | [docs/claude/agent-metrics-and-data.md](docs/claude/agent-metrics-and-data.md) | Touching `agent-metrics.ts`, subagent transcripts/join, skills/tasks metrics or `/api/data` flow |
| Live transcript reads, fast startup and the archive mirror | [docs/claude/transcripts-startup-archive.md](docs/claude/transcripts-startup-archive.md) | Touching transcript-cursor/state, `/api/data?partial=1`, startup, snapshots, archive/consolidate modes |
| The engine slot and security rules | [docs/claude/engine-and-security.md](docs/claude/engine-and-security.md) | Touching `engine/`, engine-api, `capability-guard.ts`, auth, vault, exposure or adding any `/api` route |
| Terminal UI | [docs/claude/tui.md](docs/claude/tui.md) | ANY change under `packages/tui`, the cockpit, `agentop` screens or the Ink app |
| VS Code extension | [docs/claude/vscode.md](docs/claude/vscode.md) | ANY change under `packages/vscode` |
| The task board | [docs/claude/task-board.md](docs/claude/task-board.md) | Touching `/tasks`, `task-*.ts`, statuses, threads, claims, rollups or the MCP `agentistics_task_*` tools |
| What each surface is called, idle sessions, accessibility magnifiers | [docs/claude/web-surfaces.md](docs/claude/web-surfaces.md) | Touching the Sessions workspace, split view, `#` mentions, idle-session card, or `components/a11y/` |
| Important rules | [docs/claude/important-rules.md](docs/claude/important-rules.md) | Any web/UI change (mobile rules are mandatory), preferences, date filters, streams, MCP launch, static caching |
| Release version bump, What's new checklist, built-in browser, adapter-seam clients, remote initiation | [docs/claude/release-and-misc.md](docs/claude/release-and-misc.md) | Releasing, editing `releases.ts`, workflows, the built-in browser, fleet clients or `--on` sessions |

`packages/server/server/delivery/` etc. have their own docs under `docs/`; `docs/harness-contract.md`, `docs/security.md`, `docs/metrics.md` stay authoritative for their topics.

## Concurrent work — one worktree per session, never the shared checkout

Several agents/sessions routinely run against this repo at the same time. A checkout can only be
on ONE branch and every session sees the same files, so sharing the main checkout is not "slightly
risky", it silently corrupts work. All four of these happened in a single afternoon:

- **A commit landed on the wrong branch.** Another session ran `git checkout` mid-session; the next
  commit went onto ITS branch, on top of an unrelated stack.
- **`git add -A` swept another session's in-progress files** into an unrelated commit. Always stage
  explicit paths, and read `git status` before every commit — the diff is not only yours.
- **`bun test` measured a tree someone else was mutating.** The count moved 656 → 842 mid-run: a red
  test may not be yours, and a green one may prove nothing about your change.
- **Two agents edited the same file minutes apart.** A "the tree is clean, nobody is working" check
  is a snapshot, not a lock — it was clean because the other agent was between reads and writes.

So: **work in `.claude/worktrees/<name>/` on your own branch** (the `EnterWorktree` tool, or
`git worktree add`). A fresh worktree needs `bun install` plus
`bun run packages/server/scripts/ensure-type-stub.ts` — without the stub `tsc` fails on the
gitignored `embedded-dist.generated.ts`. Base it on `origin/dev`, not `origin/main`.

**Never rebase or reset a branch another session is committing to** — leave a stray commit where it
is and land your own copy on the target branch. A cherry-picked duplicate resolves itself on merge
(same patch, no conflict); a rebase under a live session destroys work.

## Development

```bash
bun run dev            # API (47291) + UI (47292) in parallel
bun run watch          # OpenTelemetry daemon (optional)
bun run cli            # agentop from source (bare = the control center)
bun test               # Unit tests for pure functions

# Build the binary
bun run build          # Generates packages/web/dist/ (Vite)
bun run build:assets   # Generates packages/server/server/embedded-dist.generated.ts
bun run build:binary   # Full pipeline → release/agentop
```

## Tests

Unit tests cover the critical pure functions:

- `packages/core/src/types.test.ts` → `calcCost()`, `getModelPrice()`
- `packages/core/src/chatUtils.test.ts` → tool label helpers
- `packages/web/src/hooks/useData.test.ts` → `calcStreak()`, `getDateRangeFilter()`
- `packages/server/server/nay-chat.test.ts` → the Nay workspace files and settings

Do not mock the filesystem — the tested functions are pure and have no side effects.

## Git hooks (husky)

- **pre-commit** (`scripts/precommit.ts`): an incremental `tsc` plus only the tests the staged change
  touches — `scripts/affected-tests.ts` (pure, tested) picks the changed tests and the tests beside each
  changed source file, and falls back to the whole suite when shared code/config changes
  (`packages/core`, `engine-api`, `vault`, root configs, `bun.lock`, `scripts/`, `.husky/`).
- The hook is **fast and partial**: the slow set in `scripts/slow-tests.txt` (server-spawning/perf files)
  is skipped by the hook only. The FULL suite + `tsc` run in CI and at the leader's integration before
  every release. WIP commits may use `--no-verify`; the final commit must not.
- **commit-msg**: commitlint enforces Conventional Commits (`feat:`, `fix:`, `chore:`, etc.)
