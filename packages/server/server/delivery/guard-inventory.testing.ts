/** A migration ceiling pinned independently from the live inventory. Entries may disappear, never be replaced or added. */
import { readFileSync } from 'node:fs'
import { join, dirname, normalize, isAbsolute, relative } from 'node:path'
import { digest, localImports, moduleCapabilities, rawWriters, storeReach } from './guard-ast.testing'
import { isBuildOutput, productionSources, read } from './lint-scan.testing'

export interface Inventory { base: string; contexts: Record<string, string[]>; writers: Record<string, string[]> }
export function inventoryGrowth(actual: Readonly<Record<string, readonly string[]>>, baseline: Readonly<Record<string, readonly string[]>>): string[] {
  const out: string[] = []
  for (const [file, sites] of Object.entries(actual)) {
    const remaining = [...(baseline[file] ?? [])]
    for (const site of sites) {
      const i = remaining.indexOf(site)
      if (i < 0) out.push(`${file}:${site}`)
      else remaining.splice(i, 1)
    }
  }
  return out
}

export function historicInventory(): Inventory {
  const text = readFileSync(join(import.meta.dir, 'guard-inventory.fixture.json'), 'utf8')
  if (digest(text) !== '8d58c6147796fbb3521679a602f26e97e1a0a8a3655107b29d8563ac88c64bc4') throw new Error('Historical guard inventory changed: the S2a ceiling is pinned to 1b1c8a941 and S2c emptied its context allowlist; supply contexts, never refill the fixture')
  return JSON.parse(text)
}

/**
 * S2a r3 (QA r2 N3). The r2 detector missed whole FORMS of writer (destructuring renames, `Bun.file().write`, the Bun global
 * reached another way, element access, child processes, links), and identified a site by its call text, so retargeting an
 * inherited call at a book kept its identity. The r3 ceiling, pinned at the r3 base with its own digest, adds:
 *   - `writers`: the sites of the NEW forms that already existed (the r2 fixture keeps the old ones), may only shrink;
 *   - `reach`: per module, every reference that can reach the books (file names, data dir, env overrides, path helpers),
 *     may only shrink — deny by default: a retargeted call, or a new module handed a book path, grows it and fails.
 */
export interface ReachInventory { base: string; writers: Record<string, string[]>; reach: Record<string, string[]> }
/**
 * DURABILITY admission (2026-11-22, #1495, leader decision recorded on t-79061d4f20): after the disk crash of 2026-11-21
 * zero-filled the board and the session registry, `server/durable-file.ts` (`durableWrite`: fsync file -> rename ->
 * fsync dir) became the ONE primitive for non-regenerable state; 13 modules dropped their own writeFile+rename for it,
 * so the repo-wide raw-writer count shrinks. Its own sites (and `sessions/native-notes.ts` as a new importer) are the
 * only entries added; the ceiling stays shrink-only from here.
 *
 * VOICE TRANSCRIPTION admission (2026-11-29, CHAT.AUDIO-R2 r2b, QA r2 blocker 4, recorded on s-e783e1d509):
 * `server/sessions/voice-transcribe-web.ts` runs a local speech model over a chat attachment. Its four sites are
 * exactly mkdtemp + copyFile + rm of its OWN private temp dir and the one argv-only `spawn` of ffprobe/whisper;
 * it reaches no book (reach growth: none). The same single module is the one helper and module entry added.
 *
 * D·R1 admission (2026-11-30, `agentop run` artefact mode, leader decision, recorded on s-04c3070218): D·R1: --pass-fd
 * needs the descriptor in the spawn; the --ro-bind denylist names the store only to DENY access to it. Four entries:
 * the two spawn sites that now carry the passed descriptors (`cli-run.ts`, `resources/heavy-io.ts`, each REPLACING the
 * digest of the call it was) and `cli-run.ts`'s two denylist names (`.agentistics`, `AGENTISTICS_DIR`). No book is reached.
 *
 * VOICE DRAFTS admission (2026-12-01, CHAT.AUDIO-GRAVACAO-PERSISTE, leader decision recorded on s-ffe20cef24): the browser
 * keeps a voice recording in IndexedDB until a confirmed send or an explicit discard, so it survives navigation, reload and
 * the session ending. `web/src/lib/voiceStore.ts` adds two sites, both `IDBFactory.open` (the browser database, never a
 * file: the detector reads `.open(` as fs). It reaches no book (reach growth: none). Its importers (the recorder, the
 * composer and the recovery host) are the helper entries added.
 *
 * MAC KEYCHAIN LOGIN admission (2026-12-03, CONTAS.LOGIN-MAC-KEYCHAIN, leader decision recorded on s-2806b7ad1d):
 * `server/account-login.ts` probes `claude` after a login to read the account the macOS Keychain holds. Four entries:
 * the argv-only `execFile` of the probe now carries a hard SIGKILL timeout (REPLACING the digest of the call it was),
 * and the re-probe's mkdtemp + two rm of its OWN private temp dir. It reaches no book (reach growth: none).
 * `web/src/lib/packPill.ts` (PACOTE.ATIVO-VIA-MCP, s-4833835c49) is one helper entry: it imports the pure
 * `anchorItemPosition` from `browserCard`, a module that already holds browser writes; it writes nothing itself.
 *
 * RELEASE 2.251.0 admission (2026-12-04, junction, leader decision, recorded on s-ac07e01bbb). Three helper entries, none
 * of which calls a task or delivery store (`tasks.json` / `deliveries.json` are untouched and not on their call path):
 * `server/sessions/model-record.ts` writes only the `model` of a managed row (`managed-sessions.json`) through
 * `registry.patchSession`, and reads it through `readRegistry`; the module graph of `registry` reaches the book stores,
 * but `patch` calls neither of them. `web/src/lib/voiceSounds.ts` writes nothing: it imports `getAudioContext` and the
 * sound settings reader from `sessionNotifications` (browser storage module). `web/src/pages/settings/AccountsHarnesses.tsx`
 * writes nothing itself: it draws `HarnessPicker` and the install/uninstall dialogs, which ask the server over HTTP and
 * reach only the browser's event stream.
 *
 * CLAUDE MODEL LIST admission (2026-12-04, SESSAO.MODELOS-LISTA-COMPLETA, leader decision, recorded on s-0a40a823d2): one
 * site, the argv-only `Bun.spawn` of `claude` in `server/model-catalog.ts` that asks the `initialize` control request (no
 * user turn). It writes no task, delivery or book: its only input is that fixed request on the child's stdin, and the
 * answer is held in memory. Reach growth: none.
 *
 * ACCOUNT ROOT AUTH admission (2026-12-04, CONTAS.LOGIN-MAC, s-f90332d541): `server/claude-auth-override.ts` removes
 * what beats an account's own login from the settings INSIDE one account root. Four writers: the `.bak` of the previous
 * content, a temp file in the root, the rename that swaps it in (replacing a shared link, never writing through it) and
 * the rm of a leftover temp (module capabilities: fs, fs/promises). It reaches no book (reach growth: none).
 * The macOS relogin witness adds one argv-only `security find-generic-password` process in
 * `account-credentials.ts`, reading only metadata; it does not request a password or reach a book.
 *
 * UPDATE CHECK admission (2026-12-07, UPDATE.VERIFICACAO-FALHA, s-9bcd41d475): one REPLACED digest, no new site — the
 * argv-only `Bun.spawn` of the downloaded binary's `--version` in `server/upgrade.ts` now also pipes stderr, so the
 * reason of a failed check is kept. It reaches no book (reach growth: none).
 *
 * DOCKER.AMBIENTES S2 admission (2026-11-27, re-landed 2026-12-07, t-e1dea7cd6f / s-072b26eace, leader decision
 * recorded on the subtask): the per-command Docker backend needs IO the shrink-only ceiling did not have. ONLY sites of
 * `server/server/docker-env/` plus ONE site of `cli-run.ts` are added; no existing site changes class. Each, and why:
 *   cli-run.ts             spawn: re-enter `agentop heavy -- agentop run …` so the LAUNCHER holds the heavy lock
 *   docker-env/docker-cli  spawnSync / spawn of the `docker` client — the ONE door, every argv through argvRefusal
 *   docker-env/docker-run  spawnSync git (worktree root and the listing the credential masks depend on), tmux
 *     (list-panes: the session's root pid, identity by ancestry), du / df (the disk watchdog); writes agentop's own
 *     exec-wrap / fwd.mjs under <dataDir>/docker/opt; writes and removes the containers' env-files (0600) and removes
 *     the exec's run dir
 *   docker-env/egress-proxy  the egress journal (host/port/decision only) and the removal of the old unix socket
 *   docker-env/env-install   removes the per-install staging dir, the helper env-file and the egress socket dir
 *   docker-env/ledger        the ledger's atomic write (0600 + fsync + rename) and its lock, published with link(2) from
 *     a private pid file (synchronous on purpose: decided inside the cross-process lock; `durableWrite` is async)
 *   docker-env/staging       the host-generated staging the download container mounts INSTEAD of the worktree (copies
 *     of package.json / lockfile / workspace file + one generated .npmrc, under <dataDir>/docker/run)
 * No task, delivery or other book is written. Book-reach texts added (neither is agentop's data dir):
 * docker-env/env-profile.ts = the REPO's `.agentistics/env.yml` (worktree-relative), docker-env/plans.ts =
 * `/v/.agentistics-volume`, a path INSIDE a container's view of a volume root.
 * Capability-bearing modules added (fs / child_process): docker-cli, docker-run, egress-proxy, env-install, ledger,
 * session-proof (reads /proc only), staging; helper importers: docker-run, env-install. Fixtures, fakes and live proofs
 * are `*.testing.ts` and stay outside the inventory. The ceiling stays shrink-only from here.
 *
 * DOCKER S2 signal-cleanup (2026-12-08, same task): REPLACED digests, no new site (one fewer). `cli-run.ts` — the
 * `agentop heavy` re-entry spawn now passes `--term-grace`. `docker-env/docker-run.ts` — the env-file, exec-dir and
 * run calls moved inside the functions that remove the container on every exit path. Reach growth: none.
 *
 * QUEDA.1412 admission (2026-12-14, Motor approval of A–E, s-dcf76d90cb / #1702): the composer needs durable
 * acceptance before a pane write. `sessions/prompt-outbox.ts` uses the existing durableWrite primitive, reaches no
 * task/delivery book, and adds one fs module/helper entry. `sessions/fleet-web.ts` adds two data-dir references for
 * that outbox. `resources/rebuild-pressure.ts` adds exactly two raw sites: rename of the previous diagnostic log and
 * append of a numeric, payload-free sample; three data-dir references, one fs module and one helper entry. Its logs
 * are confined to diagnostics/resources.jsonl{,.1} and bounded. `web/src/hooks/useComposerDelivery.ts` is a helper
 * importer of the existing chat control seam, not a server/book writer. No existing writer digest changes.
 * r4 (2026-12-15): `sessions/prompt-outbox.ts` pruning adds exactly ONE raw site, the `discard` helper (one `rmSync` of a single
 * receipt file; both the replace and the prune path go through it). It removes pruned outbox receipts only, confined to
 * the outbox directory, never a task/delivery book. Reach growth: none.
 * r5 (2026-12-15, leader decision on s-1677bd1950): `backup/backup-plan.ts` gains two TEXT references only,
 * `.agentistics/prompt-outbox` and `.agentistics/diagnostics`, as backup EXCLUSION rules (reason runtime) so the
 * backup-coverage lint has a decision for both directories. No writer, no book: names in a static list.
 *
 * MCP MANAGEMENT admission (2026-12-10, COMPAT F5 MCP.GERIR, leader decision, recorded on s-816cdf3c5e). No book is
 * reached (reach growth: none). One line per module:
 *   - `server/cli-vault.ts`: the `Bun.spawn` of `vault exec`, which starts the command after `--` with granted `vault://`
 *     values in its environment only (same gate as `vault ref`; never argv, log or file);
 *   - `server/mcp-harness.ts`: runs `opencode`/`hermes mcp` and rewrites ONLY those assistants' MCP config files
 *     (temp file + chmod + rename; the restore of a failed replace may unlink a file it created);
 *   - `server/mcp-harness-web.ts`: helper entry only; it routes the `/api/mcp/*` bodies to the module above.
 *
 * MACHINE KEYRING admission (2026-12-16, CV.6-b S1, leader decision, recorded on s-dda3fd23fd): the `.lost-<t>` rename in
 * `server/vault/machine-secrets.ts` is the SAME writer as before, only moved from `createNew` to the keyring's `setAside`
 * port, so its id changes (28d27ca4 -> be1ec025) in the historical inventory. No book is reached; no site is added.
 *
 * BACKUP COVERAGE admission (2026-12-17, 2.266.0, leader-approved piece on t-e1dea7cd6f): the backup plan names the machine-key
 * directory (`text:.agentistics/vault/cloud-machine/`, excluded as a secret) and `cli-backup.ts` reads the data dir once more to
 * tell whether a connection exists for the restore hint. Two references are added, no writer, no book written.
 *
 * VOICE DRAFT admission (2026-12-18, 2.266.1, leader-approved piece on t-e1dea7cd6f): three writer sites, no book reached.
 * `web/src/lib/voiceStore.ts` `remove()` is now ONE IndexedDB transaction over both stores (two `delete` calls on the BROWSER's
 * own database, where it used to be two separate transactions; the file already carried the same kind of sites below);
 * `web/qa/voice-draft-missing.ts` is a developer QA script that writes screenshots, the same kind as
 * `web/qa/terminal-provisioning.ts` above, and is never imported by production; `web/preview/voice-draft/main.tsx` (helpers
 * ceiling) is the preview page of that script and imports `voiceStore`, like the other `web/preview/*` pages.
 *
 * HEAVY MARKER admission (2026-12-21, HEAVY.MARCADOR-POR-TENTATIVA, s-54dc4ab6cd, QA r2 caveat 1): `server/resources/heavy-io.ts` proves
 * "this attempt held the slot" with a per-attempt marker file in the heavy state directory instead of a token in the shared lock
 * file (the next holder truncates that one). The shell creates the marker inside the lock; the two sites added are the caller's
 * `unlink` of that marker (after the attempt, and in the cancel cleanup). Its own private state directory only; no book reached. The same piece documents `AGENTISTICS_HEAVY_LOCK_DIR` in the `agentop heavy` help, so the pinned help text in `server/bin/cli.ts` (reach) is REPLACED by its new wording, not added to.
 *
 * LEGADO L11 admission (2026-12-23, s-203853be0f, leader decision): the old Nay chat route and its streaming code were deleted
 * and `server/chat-tty.ts` was split. The sites that stay are the SAME code under a new name: `nay-chat.ts` (the Nay workspace
 * files, the MCP registration; the `streamViaClaude` site is gone, one fewer), `exec-command.ts` (the `/api/exec` spawn, the
 * `execCommand` that used to share the file) and `chat-harnesses.ts` (the install catalog, which imports the driver helpers
 * and is a helper importer exactly as it was inside `chat-drivers/index.ts`). Only key renames, one site fewer, and these two
 * new module names; no site is added and no book is reached (reach growth: none).
 *
 * CHECKPOINT LIBRARY admission (2026-12-29, 2.271.0 junction, RN1, leader decision, t-e1dea7cd6f / s-12dfe2197a). No book is
 * reached (reach growth: none). One line per pin:
 *   - writer `vault/src/checkpoint/envelope.ts`: `hpke.open` = HPKE decryption, writes no file (false positive: the
 *     detector reads `.open(` as fs);
 *   - writer and module `vault/src/checkpoint/vectors.ts`: the test-vector generator, writes only when run by hand
 *     (`--write`), and only its own `checkpoint-v1-vectors.json`;
 *   - helpers `checkpoint.ts`, `index.ts`, `vectors.ts`: importers of the two modules above, nothing written by them.
 *
 * PREÇOS S2 admission (2026-12-30, 2.272.0 junction, leader decision a195fd9b52, t-e1dea7cd6f). No book is reached:
 * nothing here reaches tasks.json or deliveries.json. Exactly 13 items:
 *   - 5 writers + 1 module (fs) `server/pricing-cache.ts`: the price snapshot cache, only under <data>/pricing/{cache,pinned},
 *     temp file + rename, every id checked by `idOk` before it becomes a path;
 *   - 2 helpers `server/pricing-sources.ts`, `server/rates.ts`: importers of that cache;
 *   - reach `server/rates.ts` (2x AGENTISTICS_DATA_DIR, to locate the pricing dir) and `backup/backup-plan.ts`
 *     (3 texts `.agentistics/pricing/{adjustments.v1.json,cache,pinned}`, names of backup rules only).
 *
 * ENVIRONMENT CLEANUP admission (2026-12-29, DOCKER.AMBIENTES slice 0, s-072b26eace, approved by leader 8cfe3f002d with conditions
 * recorded on the subtask): what agentop creates to run work in is removed by agentop. No book reached. Every path goes through
 * `confined()` (base resolved, any symlink on the way refused; `env-lifecycle/store.test.ts`, `docker-env/session-clean.test.ts`).
 * `env-lifecycle/store.ts` writes and prunes `<dataDir>/cleanups/*.json` and holds the one removal helper; `env-lifecycle/runs.ts`
 * (importer) removes homes and temp dirs of runs proven dead; `docker-env/session-clean.ts` spawns docker behind `argvRefusal`,
 * writes the verified copy under `docker/snapshots/<sid>`, and removes only containers and volumes whose labels AND ledger record
 * are this session's; `cli-run.ts` removes a run's own registration, home and temp dirs. `env-lifecycle/session.ts` (importer, reads
 * `existsSync`) decides when a session's environment may end; its worktree goes only through `applyClean`, never with --force.
 * QA r1 fixes (2026-12-29, same subtask): sites of the same files REPLACED, nine fewer in total. Every write is now exclusive (`wx`)
 * and every path is rebuilt under our own root (`ourPath`), so `docker-env/ledger.ts` imports `env-lifecycle/store.ts` (the one
 * helper entry added); removals in `docker-run.ts` and all of `env-install.ts` moved into that module's `dropConfined`.
 * `env-lifecycle/store.ts` gains two sites: the marker file that proves a run's home is ours, and the pruning of old records.
 * QA r2 fixes (2026-12-29, same subtask; the two new modules follow from leader de3cee1a8e's decisions on F7 and F8): in `cli-run.ts`
 * a run's registration has ONE writer (`saveRegistration`: a private temp file renamed over a path `ourPath` accepted) and ONE undo.
 * `env-lifecycle/worktree-mark.ts` writes one file, `wx` and confined, in the private git folder of a worktree agentistics has just
 * made; `env-lifecycle/unread.ts` runs `systemctl --user show` (reads only) to learn a service's main pid. No removal is added.
 *
 * RN.4a r11 remote-runner — admissão decidida pelo líder 760838d5a3 em 30/12: escritas do runner headless (checkpoint, lease,
 * arquivos de harness) e helpers de rede por CONNECT; sem alcance a tasks.json/deliveries.json.
 * (2.274.0 junction, t-e1dea7cd6f / s-1ee7fe27f4.) Exactly 25 items, all under `server/remote-runner/`: 6 writers
 * (`checkpoint-io` x2, `exec`, `harness-files`, `lease`, `main`), 9 module capabilities, 10 helpers, no book reach.
 *
 * RN.12 telas — admissão decidida pelo líder 760838d5a3 em 30/12: `cloud.open(...)` em RunOnCloud.tsx é estado de diálogo
 * da UI (falso positivo do detector de `.open(`); helpers só importam esse módulo; sem fs, sem alcance a
 * tasks.json/deliveries.json. Exactly 11 items: 6 writers in `RunOnCloud.tsx` and 5 helpers, no module, no reach.
 *
 * RN9-P2 handoff (t-e1dea7cd6f / s-5bcebeab75) — admitido pelo líder 918482ca37 em 31/12: the safe extractor of a session
 * brought to this computer. Exactly 7 items, all under `server/cloud/handoff/`: 3 writers in `extract.ts` (`openSync` with
 * O_CREAT|O_EXCL|O_NOFOLLOW inside a folder it made, `writeSync` on that descriptor, `rmSync` of only the folder it made, after
 * its device and inode are checked), the capability `extract.ts` → fs, and 3 helpers (`service.ts`, `op.ts`, `repo.ts`).
 * No reach to tasks.json/deliveries.json.
 *
 * RN9-P2 r2 (t-e1dea7cd6f / s-5bcebeab75) — admitido pelo líder 918482ca37 em 01/01: the corrections of the security review.
 * Exactly 2 items: the digest of `openSync` in `cloud/handoff/extract.ts` REPLACED (the mode became a parameter, and its callers
 * pass only the literals 0o600 and 0o644; the flags are the same), and the helper `sessions/claude-trust.ts`, which READS the
 * preferences to refuse a brought folder nobody confirmed. No new writer, no module.
 *
 * RN9-P3 export (t-e1dea7cd6f / s-39bda9607c) — admissão do líder 88e9c0a632, 01/01: a session of this computer read to be sent.
 * Exactly 4 items, all under `server/cloud/export/`: the capability `gather.ts` → fs, read only (`lstatSync`, `statSync`,
 * `readdirSync`, `readFileSync` with O_NOFOLLOW), and 3 helpers (`gather.ts`, `service.ts`, `op.ts`). On the conditions that no
 * fs write is called there, that `op.ts` writes only `cloud.sent` through `updatePreferences`, and that nothing reaches
 * tasks.json/deliveries.json (held by `cloud/export/export.test.ts`).
 */
export const R3_INVENTORY_DIGEST = '20ae60ffc0055be7d52201bf429a9c82c5d027938284c02f9cfa5849b3de4c28'
export function r3Inventory(): ReachInventory {
  const text = readFileSync(join(import.meta.dir, 'guard-inventory-r3.fixture.json'), 'utf8')
  if (digest(text) !== R3_INVENTORY_DIGEST) throw new Error('Historical guard inventory changed: the S2a r3 ceiling is pinned; a writer or a book reference may disappear, never be added')
  return JSON.parse(text)
}

/** Every production module of the repo (packages + scripts), as `doors.lint.test.ts` scans them. */
export function scannedSources(pkgs: string): string[] {
  return [...productionSources(pkgs, pkgs), ...productionSources(join(pkgs, '..', 'scripts'), pkgs)].filter(rel => !isBuildOutput(rel))
}
export const GUARDED_STORES = new Set(['server/server/sessions/task-store.ts', 'server/server/delivery/store.ts'])

/** The live inventory: raw writers outside the two stores, and book references everywhere. */
export function liveInventory(pkgs: string): { writers: Record<string, string[]>; reach: Record<string, string[]>; modules: Record<string, string[]> } {
  const writers: Record<string, string[]> = {}
  const reach: Record<string, string[]> = {}
  const modules: Record<string, string[]> = {}
  for (const rel of scannedSources(pkgs)) {
    const src = read(pkgs, rel)
    const caps = moduleCapabilities(src); if (caps.length) modules[rel] = caps
    if (!GUARDED_STORES.has(rel)) { const w = rawWriters(src).map(c => c.id); if (w.length) writers[rel] = w }
    const r = storeReach(src); if (r.length) reach[rel] = r
  }
  return { writers, reach, modules }
}

/** Independently pinned r3 source ceiling. Capability-bearing modules may disappear, never grow (one admission: VOICE TRANSCRIPTION, above). */
export function moduleCeiling(): Record<string, string[]> {
  const text = readFileSync(join(import.meta.dir, 'guard-modules.fixture.json'), 'utf8')
  if (digest(text) !== '8793afebc5da67275327ced22cb80a46e6a36bfe85ec6ab1ba912eea2e83add0') throw new Error('Historical module capability inventory changed: shrink only')
  return JSON.parse(text).modules
}

/** Old (r2) ∪ r3 writer ceilings, as one multiset per file. */
export function writerCeiling(): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const src of [historicInventory().writers, r3Inventory().writers]) for (const [f, ids] of Object.entries(src)) out[f] = [...(out[f] ?? []), ...ids]
  return out
}

/** Every importer inherits a raw writer's capability, including generic helpers and re-export chains. */
export function helperInventory(sources: Readonly<Record<string, string>>, base = join(process.cwd(), 'packages')): Record<string, string[]> {
  const capable = new Set(Object.entries(sources).filter(([, src]) => rawWriters(src).length > 0 || moduleCapabilities(src).length > 0).map(([rel]) => rel))
  const edges = new Map(Object.entries(sources).map(([rel, src]) => [rel, localImports(src).flatMap(spec => {
    const workspace = /^@agentistics\/([^/]+)(?:\/(.*))?$/.exec(spec)
    const p = spec.startsWith('.') ? normalize(join(dirname(rel), spec)) : isAbsolute(spec) ? relative(base, spec) : workspace ? `${workspace[1]}/${workspace[2] ?? 'src/index'}` : spec
    const resolved = [p, ...['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs'].map(ext => p + ext), p + '/index.ts', p + '/index.js', p.replace(/\.js$/, '.ts')].find(p => sources[p] !== undefined)
    return resolved ? [resolved] : []
  })]))
  let changed = true
  while (changed) {
    changed = false
    for (const [rel, imports] of edges) if (!capable.has(rel) && imports.some(p => capable.has(p))) { capable.add(rel); changed = true }
  }
  return Object.fromEntries([...edges].filter(([, imports]) => imports.some(p => capable.has(p))).map(([rel]) => [rel, ['raw-writer-helper']]))
}

/** r5 pins existing helper reuse independently; new importers must never be added to this ceiling (one admission: VOICE TRANSCRIPTION, above). */
export function helperCeiling(): Record<string, string[]> {
  const text = readFileSync(join(import.meta.dir, 'guard-helpers.fixture.json'), 'utf8')
  if (digest(text) !== '2706d9b5478b1486c5fe7f95fdc34a4a5b11be08622d9ea97ae9f41b01d035c4') throw new Error('Historical raw-writer helper inventory changed: shrink only')
  return JSON.parse(text)
}
