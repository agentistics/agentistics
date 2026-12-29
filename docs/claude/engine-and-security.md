# The engine slot and security rules

> Moved verbatim from the former monolithic `CLAUDE.md` (index: `CLAUDE.md`). Read when: Touching `engine/`, engine-api, `capability-guard.ts`, auth, vault, exposure or adding any `/api` route.

## The engine slot — the host reaches the engine through ONE door

`@agentistics/engine-api` is the contract; `packages/server/server/engine-slot.generated.ts`
(gitignored, written by `scripts/engine-slot.ts`) says which engine this build carries, and
`engine/load.ts` is the only module that reads it (`engine()` / `engineIntegrations()` /
`engineStatus()`). `bun run stub` writes the slot when it is missing and `build:assets` rewrites it;
`bun run engine:slot:null` writes the NULL slot, which is the community build. Rules:

- **The journal imports no integration.** `shadowIngest`, `runImport` and `agentop journal import`
  are HANDED the engine's registry (`HarnessIntegration.entityIds` feeds the store half). An empty
  registry is `off` / `no-integrations`: the journal is on and empty, health says so as INFO
  (`journal-no-integrations`), and `agentop journal status` prints the same sentence. It must never
  read as a fault — it is the normal state of a community build.
- **`code` / `provider` / `ingest` are recognised by every build** (`engine/cli.ts`). An engine that
  offers the verb runs it; otherwise the verb answers in a sentence and exits 2 — a verb this build
  lacks is not an unknown command. `--help` lists all three, marking the absent ones
  `(official build)`, and `--version` prints an `engine …` line.
- **Engine routes live only under `RESERVED_PREFIXES`**, which stay in the PUBLIC
  `capability-guard.ts` table whether or not an engine is loaded; `loadEngine` refuses a route whose
  capability differs from that table's. They run after the guard, the auth gate and the Host
  allowlist; with no engine a reserved prefix answers 404 `engine-absent`. `GET /api/engine`
  (authenticated) returns `EngineStatus`.
- **A failed or mismatched engine never takes the product down** — it is logged and the host runs as
  a community build. `AGENTISTICS_ENGINE=0` switches a present engine off.
- **The chat channel (engine-api 1.9, ENGINE.MAP F1.1)** — `HarnessIntegration.chat` (or
  `chatAbsent`, the one sentence why not) serves a conversation's turns, state and in-flight text
  from ONE incremental cursor per source, NEVER journaled: `resolve(ref)` → `ChatSourceRef | null`,
  `follow(src, max, on)` → unsubscribe, deltas `window | append | grow | live | state | fork`
  (`HarnessChatDelta` — core already has an unrelated `ChatDelta`). Each harness DECLARES which of
  state / attention / live / fork it can say (`ChatDeclaration`); the host never assumes.
  `applyHarnessChatDeltas` is the one receiver rule. The turn is core's `ChatTurn`
  (`packages/core/src/chatTurn.ts`, moved from `server/sessions/chat-turn.ts`), mirrored as
  `EngineChatTurn` and kept EQUAL by `engine-api-mirrors.test.ts`. The engine's copies of the
  `sessions/*-chat.ts` / `chat-tail.ts` readers are held byte-equal to these by the engine's chat
  differential, so a fix to a reader here must land in the engine too (its differential fails until it
  does). The host switch (`adapter-chat` flag) is F1.2.
- **Engine-owned surfaces (engine-api 1.15, `docs/engine-surfaces.md`)** — `/api/engine/x` is a reserved
  prefix (`localShell`) where an engine route may serve assets (`engine/engine-assets.ts` stamps the
  type, refuses `.wasm`: the CSP is unchanged), accept a WebSocket (`EngineRoute.upgrade`, only after the
  guard, auth, Host and `wsInputOriginOk`; `engine/engine-sockets.ts` owns frame cap, connection limits
  and closing on session end / engine dispose) and announce `manifest.surfaces` (validated by
  `surfaceRefusals` at load; `GET /api/engine` lists them, `engine-surfaces.ts` drops an `experimental`
  one whose flag is off). The web draws one generic button per surface and mounts its module into the
  app-root `EngineSurfaceHost` (`full`/`side`, kept mounted across navigation). No engine: no button.
- `engine/in-tree.ts` is TRANSITIONAL: the integrations and the provider verb still live in this tree
  and are packaged behind the contract there, so nothing else in the host imports them. When that
  code moves out, the file goes and the generator falls back to the null slot on its own.

## Security rules

An instance can be exposed beyond this machine. The model is documented in **`docs/security.md`**
(threat model, trust boundaries, request pipeline, limits of each control) and the exposure
runbook in `docs/exposure.md`. These rules are what keep it safe; each exists because its
absence was a real finding.

- **`exposure.ts` is the only place that decides what a profile may do.** `PROFILE` is
  `local` | `lan` | `public`, and `CAPS` derives from it. Never re-derive a capability from env
  vars at a call site, and never add an opt-in that re-enables host power on `public`.
- **Any new route that touches the host** — spawns a process, reads `~/.claude`, writes a
  dotfile — must be registered in `capability-guard.ts`. A route that is not registered is
  assumed harmless, so a missed registration is a vulnerability, not an oversight. The guard
  runs *before* the auth gate on purpose.
- **Any new `/api` route is authenticated by default.** Adding one to `AUTH_PUBLIC`
  (`index-routes.ts`) requires updating `authz-gate.test.ts`, which asserts the exact contents
  of that Set — that test IS the review gate.
- **Never return internal error text to a client** — use `safeError` (`errors.ts`). The client
  gets a code plus a correlation ref; the message goes to the log.
- **Never `await req.json()` on an unauthenticated route** — use `readJsonLimited` (`limits.ts`),
  which abandons an oversized body mid-stream instead of buffering it first.
- **Every authentication and admin action writes an audit event** (`audit.ts`). The pure builder
  redacts secret-shaped fields; never add a field that carries a credential.
- **Every secret agentop writes is SEALED by the vault — never plain text, `0600` is only a second
  layer** (`packages/vault` + `packages/server/server/vault/`, docs/security.md §7a). A new secret
  goes through `sealToFile`/`openFromFile` (`vault/service.ts`) with a purpose from the closed
  `HostPurpose` set, gets a `secret` row in `backup-plan.ts` whose prefix covers its `.sealed` name,
  and registers a migrator (`registerVaultMigrator`) if an older version wrote it in plain text. A
  write that cannot seal THROWS the vault's sentence (`VaultRefusalError`); there is no fallback.
  `ensureVaultOpen` SCHEDULES the migration pass
  and never awaits it — a caller inside the preferences write chain would deadlock. Under `bun test`
  the only protector is the in-memory one; never probe a real keychain from a test.
- **`agentop doctor --exposed` must pass before exposing anything.** A check that could not be
  verified reports `fail`, never a reassuring `pass`.
