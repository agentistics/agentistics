import { hostWhich } from './host-which'
import { execFileSync, spawn, spawnSync, type StdioOptions } from 'node:child_process'
import { closeSync, copyFileSync, cpSync, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { freemem, homedir, hostname, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { createServer } from 'node:net'
import { gitEnv } from './backup/repo-probe'
import { CURRENT_VERSION } from './version'
import { applySeed, buildSeed, ensureNoStructured, heavyLockFds, SEED_ALLOW } from './run-seed'
import { blockedPorts, containmentRoots, createCtlDir, netnsHardening, hostAddresses, forwardPorts, netnsArgv, netnsNotice, pathId, planContainment, pollHostAddresses, probeNetns, removeCtlDir, repoCarveOuts, runtimeDirOf, startSlirp, stopSlirp, homeOf, submountsUnder, toolchainBinds, TOOLCHAIN_ROOTS, PASS_FD_MIN, PASS_FD_MAX, SETUP_STATUS_FD, type ContainBind, type HiddenRoot, type NetnsDecision, type ArtifactMounts, type RoBind } from './run-netns'
import { insideHeavyLock, runMinAvailableBytes, runWaitMaxMs, shouldAnnounceWait, shouldWaitForMemory, shouldWrapHeavy } from './resources/mem-guard'
import { scopeStatsLine, watchScope, type ScopeIo } from './run-scope-stats'
import { heavyLockDir, heavyLockDirRefusal, heavyLockPath, HEAVY_LOCK_DIR_ENV, MAX_HEAVY_SLOTS } from './resources/heavy'
import { featureOn } from '@agentistics/core'
import { CleanupLog, confined, dropConfined, markRunDir, ourPath, ownIdentity, processVerdict, readRunMarker, removeConfined, type MarkedKind, type ProcView } from './env-lifecycle/store'
import { mayUse, seenNow, type Seen } from './env-lifecycle/unread'
import { describeRecord, type CleanupRecord, type ProcIdentity, type ProcVerdict } from './env-lifecycle/record'

/** The run's DEFAULT memory cap (systemd `MemoryMax`); `--memory-max` picks another between 256M and 2G. */
export const RUN_MEMORY_MAX = '2G'
const MEMORY_MAX_FLOOR = 256 * 1024 ** 2
const MEMORY_MAX_CEIL = 2 * 1024 ** 3

/** PURE. `--memory-max` in bytes (`<n>M` or `<n>G`, 256M…2G); anything else throws (a usage error, exit 2). */
export function memoryMaxBytes(value: string): number {
  const m = /^(\d+)([MG])$/.exec(value)
  const bytes = m ? Number(m[1]) * (m[2] === 'G' ? 1024 ** 3 : 1024 ** 2) : NaN
  if (!(bytes >= MEMORY_MAX_FLOOR && bytes <= MEMORY_MAX_CEIL)) throw new Error(`invalid --memory-max ${value}; use 256M to 2G, e.g. 512M or 1G`)
  return bytes
}

/**
 * ARTEFACT MODE (maestro spec 2026-11-30-local-artifacts §3.2, slices R1 + R2).
 * R2 (owner containment, every run with namespaces: the real HOME, /tmp and the Windows profiles hidden under empty tmpfs, the
 * runtime dir private, an environment ALLOWLIST, the repo's common git dir read-only) is in this build: `containment` is 1.
 * `offline` is R3.
 */
export const RUN_CONTAINMENT: 0 | 1 = 1
export const RUN_REFUSAL_EXIT = { no_isolation: 75, offline_unsupported: 76, bad_combination: 77, bad_path: 78 } as const
export type RunRefusalCode = keyof typeof RUN_REFUSAL_EXIT
export class RunRefusal extends Error {
  constructor(readonly code: RunRefusalCode, message: string) { super(message) }
}
/** The machine-readable last stderr line of a refusal (the engine reads the code from it: a command may itself exit 75). */
export const refusalLine = (code: RunRefusalCode): string => `agentop-run: refused ${code}`
const NO_ISOLATION_SENTENCE = 'this system cannot isolate an app; static artefacts work, apps do not'

/** `--capabilities`: what this build can do. `containment` is how R2 (which has no flag) is detected. */
export function runCapabilities(containment: 0 | 1 = RUN_CONTAINMENT): Record<string, string | number> {
  return { v: 1, agentop: CURRENT_VERSION, artifact: 1, passFd: 1, roBind: 1, memoryMax: 1, containment, offline: 0 }
}

export const RO_BIND_MAX = 8
/** Under a home: where credentials, assistant data and agentistics' own store (vault included) live. */
const RO_BIND_DENIED_UNDER_HOME: readonly string[] = [
  '.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.config', '.claude', '.claude.json', '.codex', '.gemini', '.copilot',
  '.local/share/keyrings', '.password-store', '.agentistics',
  // beyond the spec's list: other assistants' credential homes, and the run registry (other runs' seeded stores)
  '.kimi-code', '.hermes', '.local/share/opencode', '.netrc', '.git-credentials', '.npmrc', '.cache/agentistics-throwaway',
  // shell / REPL histories: typed secrets end up there
  '.bash_history', '.zsh_history', '.python_history', '.node_repl_history', '.psql_history', '.mysql_history',
]
/** Variables that MOVE one of those directories (or a credential file) somewhere else: wherever they point is denied too. */
const RO_BIND_DENIED_ENV: readonly string[] = [
  'AGENTISTICS_DIR', 'AGENTISTICS_DATA_DIR', 'XDG_RUNTIME_DIR', 'CLAUDE_CONFIG_DIR', 'CLAUDE_DIR', 'CODEX_HOME', 'CODEX_DIR', 'GEMINI_CLI_HOME', 'GEMINI_DIR',
  'COPILOT_HOME', 'COPILOT_DIR', 'KIMI_DIR', 'HERMES_HOME', 'ANTIGRAVITY_DIR', 'OPENCODE_DIR', 'OPENCODE_CONFIG_DIR',
]
/**
 * D·R1.1 M3: every relocation variable the code reads is resolved AT RUN TIME (`ctx.env`): the fixed list above, every name of the run's
 * env drop list that is not a git variable (CLAUDE_CREDENTIALS_FILE, CODEX_AUTH_FILE, CLAUDE_JSON_FILE, AGENTISTICS_ARCHIVE_DIR, ...),
 * every AGENTISTICS_*_DIR/_HOME/_PATH/_FILE and every KIMI_*_HOME.
 */
export function roBindDeniedEnvNames(env: Record<string, string | undefined>): string[] {
  return [...new Set([...RO_BIND_DENIED_ENV, ...THROWAWAY_ENV_DROP.filter(n => !n.startsWith('GIT_')),
    ...Object.keys(env).filter(n => /^AGENTISTICS_.*(_DIR|_HOME|_PATH|_FILE)$/.test(n) || /^KIMI_.*HOME$/.test(n))])]
}
/** WSL: the Windows profiles (`/mnt/<drive>/Users/<name>/.ssh`, `.aws`, browser profiles) are a second home. */
const isWindowsProfile = (p: string): boolean => /^\/mnt\/[^/]+\/users(\/|$)/i.test(p)
export type RoBindContext = { homes: readonly string[]; env: Record<string, string | undefined>; uid: number; mntRoot?: string }
const roBindContext = (): RoBindContext => ({ homes: [homeOf(), process.env.HOME || homedir()], env: process.env, uid: process.getuid?.() ?? 0 })
const realOr = (p: string): string => { try { return realpathSync(p) } catch { return p } }
const isUnder = (p: string, dir: string): boolean => p === dir || p.startsWith(dir.endsWith('/') ? dir : dir + '/')

/** The real path to bind, or a `bad_path` refusal: a home, `/`, a denied path, anything inside one or above one. */
export function roBindTarget(path: string, ctx: RoBindContext = roBindContext()): string {
  const bad = (why: string): never => { throw new RunRefusal('bad_path', `--ro-bind ${path || "''"}: ${why}`) }
  if (!isAbsolute(path)) bad('needs an absolute path')
  let real: string
  try { real = realpathSync(path) } catch { return bad('does not exist') }
  const stat = statSync(real)
  if (!stat.isDirectory() && !stat.isFile()) bad('is not a file or a directory')
  if (real === '/') bad('the whole file system cannot be bound')
  const homes = [...new Set(ctx.homes.filter(Boolean).flatMap(h => [resolve(h), realOr(h)]))]
  if (homes.includes(real)) bad('the home directory cannot be bound')
  if (isWindowsProfile(real)) bad('it is inside a Windows profile (/mnt/<drive>/Users), which holds secrets')
  const mnt = ctx.mntRoot ?? '/mnt'
  let profiles: string[] = []
  try { profiles = readdirSync(mnt).map(d => join(mnt, d, 'Users')) } catch {}
  const denied = [
    ...homes.flatMap(h => RO_BIND_DENIED_UNDER_HOME.map(d => join(h, d))),
    ...roBindDeniedEnvNames(ctx.env).flatMap(n => (ctx.env[n] && isAbsolute(ctx.env[n]!) ? [resolve(ctx.env[n]!)] : [])),
    // the runtime directory by its usual place too, and all of /run (engine sockets live there)
    `/run`, `/var/run`, `/run/user/${ctx.uid}`, '/proc',
    ...profiles,
  ].flatMap(d => [d, realOr(d)])
  for (const d of denied) {
    if (isUnder(real, d)) bad(`it is inside ${d}, which holds secrets or sockets`)
    if (isUnder(d, real)) bad(`it contains ${d}, which holds secrets or sockets`)
  }
  return real
}
/** The same denylist as a predicate (used for the toolchains and the working directory the runner binds by itself). */
export const roBindAllowed = (p: string, ctx: RoBindContext = roBindContext()): boolean => { try { roBindTarget(p, ctx); return true } catch { return false } }

/**
 * `--artifact <exportDir>`: its realpath must be a DIRECT child of `$XDG_RUNTIME_DIR/agentistics/art-export/`, a directory owned by
 * this uid with mode 0700 and no `.git` entry. `--workdir`: relative, no `..`, resolving inside it. Returns the real export and the
 * workdir relative to it.
 */
export function artifactTarget(exportDir: string, workdir: string | null, env: Record<string, string | undefined> = process.env, uid: number = process.getuid?.() ?? -1): { exportDir: string; workdir: string; exportId?: string } {
  const bad = (why: string): never => { throw new RunRefusal('bad_path', why) }
  const runtime = env.XDG_RUNTIME_DIR
  if (!runtime || !isAbsolute(runtime)) return bad('--artifact needs XDG_RUNTIME_DIR: the export lives under it')
  let real: string, root: string
  try { root = realpathSync(join(runtime, 'agentistics', 'art-export')); real = realpathSync(exportDir) } catch { return bad(`--artifact ${exportDir || "''"}: no such export under $XDG_RUNTIME_DIR/agentistics/art-export/`) }
  if (!isAbsolute(exportDir)) bad('--artifact needs an absolute path')
  if (resolve(real, '..') !== root) bad(`--artifact ${exportDir}: it is not a direct child of ${root}`)
  const st = statSync(real)
  if (!st.isDirectory()) bad(`--artifact ${exportDir}: not a directory`)
  if (st.uid !== uid) bad(`--artifact ${exportDir}: not owned by this user`)
  if ((st.mode & 0o777) !== 0o700) bad(`--artifact ${exportDir}: its mode must be 0700`)
  try { lstatSync(join(real, '.git')); return bad(`--artifact ${exportDir}: it has a .git entry; an artefact run takes an export, never a checkout`) } catch (e) { if (e instanceof RunRefusal) throw e }
  const wd = workdir ?? '.'
  if (!wd || isAbsolute(wd) || wd.split('/').includes('..')) bad(`--workdir ${wd || "''"}: it must be a relative path inside the export, without ..`)
  let target: string
  try { target = realpathSync(join(real, wd)) } catch { return bad(`--workdir ${wd}: no such directory in the export`) }
  if (!isUnder(target, real) || !statSync(target).isDirectory()) bad(`--workdir ${wd}: not a directory inside the export`)
  // D·R1.1 M4: the export checked here is pinned by (st_dev, st_ino); the setup refuses to mount anything else at that path
  return { exportDir: real, workdir: relative(real, target) || '.', exportId: pathId(real) }
}

/**
 * `--pass-fd n`: the descriptor must be open AND come from the caller. Bun opens descriptors of its own in the same low numbers (event
 * loop, random source, its own executable): handing one of those to the command would be a silent wrong answer.
 */
export function assertPassableFd(fd: number): void {
  const bad = (): never => { throw new RunRefusal('bad_path', `--pass-fd ${fd}: that descriptor is not open in the runner`) }
  try { fstatSync(fd) } catch { bad() }
  if (process.platform !== 'linux') return
  let target = ''
  try { target = readlinkSync(`/proc/self/fd/${fd}`) } catch { bad() }
  if (target.startsWith('anon_inode:') || target.startsWith('/proc/') || target === '/dev/urandom' || target === '/dev/random' || target === realOr(process.execPath)) bad()
}

/** The read-only file access the closing stats line needs (see ScopeIo: run-scope-stats imports no fs itself). */
const SCOPE_IO: ScopeIo = {
  read: p => { try { return readFileSync(p, 'utf8') } catch { return undefined } },
  dirs: p => { try { return readdirSync(p, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name) } catch { return [] } },
}

export { SEED_ALLOW }
const REAL_API_PORT = 47291
const REAL_WEB_PORT = 47292
const DEFAULT_TTL = '2h'
const THROWAWAY_PORT_BASE = 48100
const STATE_ROOT_NAME = 'agentistics-throwaway'

export function isRealAgentopPort(port: number): boolean { return port === REAL_API_PORT || port === REAL_WEB_PORT }

export type ThrowawayState = {
  name: string
  home: string
  apiPort: number
  webPort: number
  reservationPaths?: string[]
  // Kept for states written by older versions.
  reservationPath?: string
  /** Short per-run TMPDIR/TMUX_TMPDIR (see `createRunTmp`); removed with the run. */
  tmp?: string
  pid?: number
  /** slirp4netns serving this run's network namespace (see run-netns.ts); signalled only while it still is a slirp4netns. */
  slirpPid?: number
  /** Directory holding the slirp API socket (N4): hidden from the run; removed with it. */
  ctl?: string
  unit?: string
  /** The `agentop run` that owns this run. Dead launcher ⇒ the run is a leftover, whatever of it still lives (`sweepRuns`). */
  launcher?: ProcIdentity
  /** The process this run started, so its group is signalled only while it still is that process. */
  child?: ProcIdentity
  /** Set from registration until the command starts: the ports and the home are not usable yet. */
  starting?: boolean
  startedAt: string
  command: string[]
}

type RunOptions = { name: string; ttl: string; portOffset: number | null; remove: boolean; command: string[]; serve: boolean; seedFrom: string | null; seedReal: boolean; cwd: string | null; keepEnv: string[]; noNetns: boolean; artifact: string | null; workdir: string | null; passFds: number[]; roBinds: string[]; memoryMax: string }
/** Seams for code (never reachable from the command line or the environment): `containment: 0` stands for a build without R2. */
export type RunDeps = {
  containment?: 0 | 1
  /** Isolate process ancestry in tests; production reads the real /proc tree. */
  ancestorCmdlines?: () => string[]
  /** What this user's processes show, asked when a run ends with `docker-env` on; tests isolate it like the above. */
  seen?: Seen
}

/** A Unix socket path (sun_path) holds 108 bytes including the NUL; Chrome/tmux sockets live under TMPDIR. */
export const SOCKET_PATH_MAX = 107

/**
 * Per-run scratch dir: `/tmp/agr-XXXXXX`. The old `<home>/tmp` sat under the throwaway home
 * (`~/.cache/agentistics-throwaway/<name>-XXXXXX/tmp`, easily 90+ chars), so a socket such as
 * Chrome's `org.chromium.Chromium.XXXXXX/SingletonSocket` passed 108 bytes and Playwright's Chrome
 * died with SIGTRAP at launch. /tmp is used on purpose (not os.tmpdir(), which may itself be long).
 * `mkdtemp` creates it atomically, mode 0700, with an unpredictable name: it fails instead of
 * reusing a directory or following a symlink another user planted at a guessable name.
 */
export const RUN_TMP_PREFIX = '/tmp/agr-'

export function createRunTmp(env: Record<string, string | undefined> = process.env): string {
  // Test seam: `AGENTISTICS_RUN_TMP_TAG=<alnum>` makes the dir `/tmp/agr-<tag>-XXXXXX`, so a test can tell ITS run's
  // dir from every other run's on a shared /tmp. The result still starts with RUN_TMP_PREFIX and sits directly under
  // /tmp, so `removeRunTmp`'s guard is untouched; anything that is not 1-12 alphanumerics is ignored.
  const tag = env.AGENTISTICS_RUN_TMP_TAG
  return mkdtempSync(tag && /^[A-Za-z0-9]{1,12}$/.test(tag) ? `${RUN_TMP_PREFIX}${tag}-` : RUN_TMP_PREFIX)
}

/** Placeholder for the pure env builder when the caller has no created dir; never created. */
const UNSET_RUN_TMP = `${RUN_TMP_PREFIX}unset`

/** Remove a dir this run created. Never follows a symlink (a link is unlinked, its target kept); refuses foreign paths. */
export function removeRunTmp(path: string | undefined): void {
  if (!path || !path.startsWith(RUN_TMP_PREFIX) || path.includes('..') || path.includes('/', RUN_TMP_PREFIX.length)) return
  try {
    if (lstatSync(path).isSymbolicLink()) unlinkSync(path)
    else rmSync(path, { recursive: true, force: true })
  } catch {}
}

/**
 * AMBIENTE C2: variables that MOVE a harness's config directory (or the agentistics store) away from the run's own HOME. A
 * throwaway that inherited one would register its MCP port in the owner's real configs. Dropped from every `run --rm` env;
 * the XDG_* dirs are re-set inside the run's HOME. `KIMI_*_HOME` is matched by `isThrowawayEnvDrop`.
 */
export const THROWAWAY_ENV_DROP: readonly string[] = [
  'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GEMINI_CLI_HOME', 'COPILOT_HOME', 'OPENCODE_CONFIG', 'OPENCODE_CONFIG_DIR',
  'OPENCODE_CONFIG_CONTENT', 'KIMI_DIR', 'AGENTISTICS_DATA_DIR',
  // The store itself: journal, archive and the git-stats cache are resolved from their own variables, not only from AGENTISTICS_DIR.
  'AGENTISTICS_JOURNAL_DIR', 'AGENTISTICS_ARCHIVE_DIR', 'AGENTISTICS_GIT_STATS_CACHE_FILE',
  // Harness homes the server reads (config.ts, account-roots.ts).
  'CLAUDE_DIR', 'CODEX_DIR', 'GEMINI_DIR', 'COPILOT_DIR', 'ANTIGRAVITY_DIR', 'HERMES_HOME',
  'GH_CONFIG_DIR', 'CLAUDE_CREDENTIALS_FILE', 'CLAUDE_JSON_FILE', 'CLAUDE_SETTINGS_FILE', 'CLAUDE_SETTINGS_LOCAL_FILE', 'CODEX_AUTH_FILE',
  // Per-file / per-directory relocations of the store's own state (events, tasks, parse cache).
  'AGENTISTICS_EVENTS_FILE', 'AGENTISTICS_EVENT_PRODUCER_FILE', 'AGENTISTICS_EVENT_SUBSCRIPTIONS_FILE', 'AGENTISTICS_MOBILE_SUBSCRIPTIONS_FILE',
  'AGENTISTICS_PARSE_CACHE_FILE', 'AGENTISTICS_DELIVERIES_FILE', 'AGENTISTICS_TASKS_FILE',
  // R1: read through an injected `env` object (opencode-paths.ts, account-login.ts), invisible to a `process.env.X` grep.
  'OPENCODE_DB', 'OPENCODE_DIR', 'CLAUDE_SECURESTORAGE_CONFIG_DIR',
  // A leaked git hook environment would point the run's git at the owner's real repository / index.
  'GIT_DIR', 'GIT_INDEX_FILE', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_CONFIG_PARAMETERS',
  'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  // Source directory of an outbound proxy that the runner's test fixture loads and executes: a run never inherits a path to code.
  'AGX_RUNNER_PROXY_DIR',
]
/** Every GIT_CONFIG_* (GLOBAL, SYSTEM, NOSYSTEM, COUNT, KEY_n, VALUE_n, ...): a hook leaks them and they redirect the run's git to the real config. */
const isGitConfigLeak = (key: string): boolean => /^GIT_CONFIG_/i.test(key)
/** The git variables dropped from a run (a hook leaks them; they point git at the real checkout). `--keep-env` may keep one explicitly. */
const isGitLeak = (key: string): boolean => THROWAWAY_ENV_DROP.some(k => k === key.toUpperCase() && k.startsWith('GIT_')) || isGitConfigLeak(key)
/** Path-moving variables the server reads that a run deliberately KEEPS, each with its reason (the lint test requires every one to be here or in the drop list). */
export const THROWAWAY_ENV_KEEP: Readonly<Record<string, string>> = {
  XDG_RUNTIME_DIR: 'systemd --user scope and the tmux socket dir live there; the run does not own it',
  TMUX_TMPDIR: 'overwritten by buildThrowawayEnv to the run tmp',
  TMPDIR: 'overwritten by buildThrowawayEnv to the run tmp',
  VOLTA_HOME: 'toolchain location, re-set explicitly from the real one so shims resolve',
  AGENTISTICS_DIR: 'overwritten by buildThrowawayEnv to <home>/.agentistics',
  FIXTURE_DIR: 'test-only fixture location, never set in a run',
  XDG_CONFIG_HOME: 'dropped and re-set inside the run HOME by buildThrowawayEnv',
  XDG_CACHE_HOME: 'dropped and re-set inside the run HOME by buildThrowawayEnv',
  XDG_DATA_HOME: 'dropped and re-set inside the run HOME by buildThrowawayEnv',
  XDG_STATE_HOME: 'dropped and re-set inside the run HOME by buildThrowawayEnv',
  PLAYWRIGHT_BROWSERS_PATH: 'read-only location of the browser executables (browser-bin.ts); holds no store, config or secret',
  AGENTISTICS_HOME: 'read only by noq-policy as a path a no-questions session may never write to; it relocates nothing',
}
/**
 * RUN.FLOWS-HERDADO: the AGENTISTICS_* names (and the session identity) a run KEEPS from its parent, each with its reason.
 * Everything else under those prefixes is a behaviour switch of the REAL app (`AGENTISTICS_FLOWS`, `_PROVIDER`, `_ADAPTER_CHAT`,
 * `_JOURNAL`, `_MULTI_ACCOUNT`, `_EXPERIMENTAL_APPLIED`, ...) and is dropped: a managed session carries them in its environment,
 * and a throwaway server that inherited them ran the real destructive flows against real paths (21/11: 15 real worktrees removed).
 * A prefix rule, not a hand list, so the next switch is dropped by having been added. `--keep-env NAME` re-allows one.
 */
export const THROWAWAY_ENV_ALLOW: Readonly<Record<string, string>> = {
  AGENTISTICS_HEAVY_JOB: 'the machine heavy-lock marker; a nested agentop heavy/run must not take the lock again',
  [HEAVY_LOCK_DIR_ENV]: 'where the heavy slot locks live; the inner `agentop heavy` must queue on the SAME directory the launcher bound (a name the run drops would silently run with no queue); a path, no behaviour switch',
  AGENTISTICS_RUN_TMP_TAG: 'test seam that names the run tmp dir; touches nothing real',
  AGENTISTICS_RUN_NO_WAIT: 'run memory-guard knob; only shortens the launcher wait',
  AGENTISTICS_RUN_MIN_AVAILABLE_MB: 'run memory-guard knob; a threshold, no behaviour switch',
  AGENTISTICS_RUN_WAIT_MAX_SEC: 'run memory-guard knob; a threshold, no behaviour switch',
  AGENTISTICS_ADMISSION_RESERVE_MB: 'memory admission threshold; a number, not a behaviour switch',
  AGENTISTICS_REAPER: 'a protective narrower (=0 switches the reaper off); dropping it would turn the reaper ON in the run',
  AGENTISTICS_GOVERNOR: 'a protective narrower (=0 switches the governor kills off); dropping it would turn them ON in the run',
  AGENTISTICS_AUTO_RECONCILE: 'a protective narrower (=0 switches auto-reconcile off); dropping it would turn it ON in the run',
  AGENTISTICS_NO_UPDATE_CHECK: 'a protective narrower; keeps the run from checking or installing updates',
  AGENTISTICS_BROWSER_BIN: 'location of the browser executable the QA drives; holds no store, config or secret',
  AGENTISTICS_BROWSER_NO_SANDBOX: 'browser launch flag for containers; no real resource',
  AGENTISTICS_LANG: 'language of the CLI output only',
}
/**
 * R2 ENVIRONMENT ALLOWLIST (spec §3.2): a run inherits ONLY these names (plus `LC_*`, the AGENTISTICS_* knobs above and `--keep-env`
 * names); the run then sets its own (HOME, TMPDIR, ports, ...). Everything else the caller carries is dropped: AWS_*, ANTHROPIC_*,
 * GH_TOKEN, SSH_AUTH_SOCK, database passwords, a session's messaging token. Each entry says why it is safe and needed.
 */
export const RUN_ENV_ALLOW: Readonly<Record<string, string>> = {
  PATH: 'where programs are found; the toolchain directories in it are bound read-only into the run',
  LANG: 'locale', LANGUAGE: 'locale', TERM: 'terminal type', TZ: 'time zone (tests run under UTC and America/Sao_Paulo)',
  USER: 'account name, already visible through id', LOGNAME: 'account name, already visible through id', SHELL: 'the login shell path',
  COLORTERM: 'colour support of the terminal', NO_COLOR: 'colour switch', FORCE_COLOR: 'colour switch', CI: 'test runners change output under CI',
  NODE_OPTIONS: 'runtime flags such as --max-old-space-size for heavy jobs; no secret',
  XDG_RUNTIME_DIR: 'systemd-run --user finds the user manager through it; inside the run it names an empty private tmpfs',
  PLAYWRIGHT_BROWSERS_PATH: 'read-only location of the browser executables; holds no store, config or secret',
  GIT_AUTHOR_NAME: 'commit identity of test repositories', GIT_AUTHOR_EMAIL: 'commit identity of test repositories', GIT_AUTHOR_DATE: 'commit date of test repositories',
  GIT_COMMITTER_NAME: 'commit identity of test repositories', GIT_COMMITTER_EMAIL: 'commit identity of test repositories', GIT_COMMITTER_DATE: 'commit date of test repositories',
}
/** Does a run inherit `key` by default (without `--keep-env`)? */
export const isRunEnvAllowed = (key: string): boolean => Object.hasOwn(RUN_ENV_ALLOW, key) || /^LC_[A-Z]+$/.test(key) || Object.hasOwn(THROWAWAY_ENV_ALLOW, key)

/** A behaviour switch of the real app (or the identity of the real session) that a run must not inherit. */
export const isThrowawaySwitch = (key: string): boolean => /^(AGENTISTICS|AGENTOP)_/i.test(key) && !Object.hasOwn(THROWAWAY_ENV_ALLOW, key)
export const isThrowawayEnvDrop = (key: string): boolean => THROWAWAY_ENV_DROP.includes(key) || /^KIMI_.*HOME$/.test(key) || isThrowawaySwitch(key) || isGitLeak(key)

/** Canonical host text: lower case, brackets kept, trailing dots removed (`LOCALHOST.` is `localhost`). */
const normaliseHost = (host: string): string => host.toLowerCase().replace(/\.+$/, '')

/**
 * Does this URL host name THIS machine (loopback in any spelling, the unspecified address, or the machine's own hostname)?
 * `new URL` already canonicalises numeric IPv4 forms (`127.1`, `2130706433`, `0x7f000001`) and IPv6 forms, so this reads the
 * canonical text: `localhost`/`*.localhost`, 127.0.0.0/8, 0.0.0.0, `[::1]`, `[::]`, `[::ffff:7f..:..]` and the own hostname.
 */
export function isOwnMachineHost(rawHost: string, ownHostname: string = hostname()): boolean {
  const host = normaliseHost(rawHost)
  if (!host) return false
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  const own = normaliseHost(ownHostname)
  if (own && host === own) return true
  if (host.startsWith('[')) {
    const inner = host.slice(1, -1)
    if (inner === '::1' || inner === '::') return true
    const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(inner)
    if (mapped) { const hi = parseInt(mapped[1]!, 16); return hi >> 8 === 127 || (hi === 0 && parseInt(mapped[2]!, 16) === 0) }
    const dotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(inner)
    return dotted ? isOwnMachineHost(dotted[1]!, '') : false
  }
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host)
  if (!v4) return false
  return Number(v4[1]) === 127 || host === '0.0.0.0'
}

/**
 * RUN.CLI-SERVIDOR-REAL: why a call the agentop CLI is about to make must NOT go out from inside a run, else null.
 * SCOPE: this guards the agentop CLI process only (its `fetch` and `WebSocket`). The REAL block for every other process is the
 * run's own network namespace (`run-netns.ts`); this guard remains as the fallback where namespaces are unavailable (`--no-netns`).
 * The real server sits on 47291/47292 and a CLI verb that fell back to it listed real sessions and could write to the real
 * store; a run with no `--serve` has no server of its own, so its own ports are refused with a sentence rather than left to fail.
 * Every loopback spelling counts (see `isOwnMachineHost`) over http, https, ws and wss.
 */
export function throwawayFetchRefusal(env: Record<string, string | undefined>, input: string, ownHostname: string = hostname()): string | null {
  if (!env.AGENTISTICS_THROWAWAY) return null
  let url: URL
  try { url = new URL(input) } catch { return null }
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)) return null
  if (!isOwnMachineHost(url.hostname, ownHostname)) return null
  const port = Number(url.port)
  if (isRealAgentopPort(port)) return `inside an agentop run: refusing to reach the real agentop server on :${port}`
  const own = [env.AGENTISTICS_THROWAWAY_API_PORT, env.AGENTISTICS_THROWAWAY_WEB_PORT].map(Number)
  if (own.includes(port) && env.AGENTISTICS_THROWAWAY_SERVE !== '1') return 'inside an agentop run without --serve: no server to talk to'
  return null
}

/** Installs the guard above in front of this process's `fetch` and `WebSocket`; a no-op outside a run. It guards the agentop CLI only. */
export function installThrowawayFetchGuard(env: Record<string, string | undefined> = process.env): void {
  if (!env.AGENTISTICS_THROWAWAY) return
  const real = globalThis.fetch
  const guarded = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const target = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url
    const refusal = throwawayFetchRefusal(env, target)
    if (refusal) { console.error(refusal); return Promise.reject(new Error(refusal)) }
    return real(input, init)
  }) as typeof fetch
  globalThis.fetch = Object.assign(guarded, real)
  const RealWebSocket = globalThis.WebSocket
  if (RealWebSocket) {
    globalThis.WebSocket = new Proxy(RealWebSocket, {
      construct(target, args, newTarget) {
        const refusal = throwawayFetchRefusal(env, String(args[0]))
        if (refusal) { console.error(refusal); throw new Error(refusal) }
        return Reflect.construct(target, args, newTarget)
      },
    })
  }
}

/** Names `buildThrowawayEnv` always sets itself: keeping one would be printed and then overwritten. */
const THROWAWAY_OVERWRITTEN = /^(HOME|USERPROFILE|PORT|WEB_PORT|SERVE_STATIC|TMPDIR|TMUX_TMPDIR|XDG_.+|AGENTISTICS_DIR|AGENTISTICS_EXPERIMENTAL|AGENTISTICS_TELEMETRY|AGENTISTICS_SERVER_FOREGROUND|AGENTISTICS_THROWAWAY(_.*)?)$/i
/** Names that move or point at the store, a config or a home (agentistics' own `*_DIR/_HOME/_PATH/_FILE`, and the drop list's harness homes). */
const THROWAWAY_MOVES_STORE = (name: string): boolean =>
  /^AGENTISTICS_(DIR|HOME)$/i.test(name) || /^AGENTISTICS_.*(_DIR|_HOME|_PATH|_FILE)$/i.test(name) || (THROWAWAY_ENV_DROP.includes(name) && !isGitLeak(name)) || /^KIMI_.*HOME$/.test(name)

/**
 * `--keep-env NAME` may re-allow a behaviour switch or a leaked git variable, never a variable that moves the run's store or
 * config, nor one the run overwrites. Returns the sentence that says why not, or null when the name may be kept.
 */
export function throwawayKeepRefusal(name: string): string | null {
  if (!/^[A-Z][A-Z0-9_]*$/.test(name)) return '--keep-env needs a variable name such as AGENTISTICS_FLOWS'
  if (THROWAWAY_OVERWRITTEN.test(name)) return `${name} cannot be kept: the run sets it itself, so keeping it would change nothing`
  if (THROWAWAY_MOVES_STORE(name)) return `${name} cannot be kept: it moves the run's store or config, and those stay isolated`
  if (isRunEnvAllowed(name)) return `${name} cannot be kept: the run already passes it, it is not a variable the run drops`
  return null
}
export const throwawayKeepable = (name: string): boolean => throwawayKeepRefusal(name) === null

/** The names of `keep` that really reach the child with the parent's own value; what `run` prints is derived from the env it built, never from the request. */
export function keptEnvOf(env: NodeJS.ProcessEnv, source: NodeJS.ProcessEnv, keep: readonly string[]): string[] {
  return keep.filter(k => throwawayKeepable(k) && source[k] !== undefined && env[k] === source[k])
}

export function buildThrowawayEnv(home: string, name: string, apiPort: number, webPort: number, source: NodeJS.ProcessEnv = process.env, opts: { tmp?: string; heavyHeld?: boolean; keep?: readonly string[]; serve?: boolean } = {}): NodeJS.ProcessEnv {
  const tmp = opts.tmp ?? UNSET_RUN_TMP
  // Volta shims locate their toolchains relative to HOME unless VOLTA_HOME is set.
  // Capture the original installation before isolating HOME, or a shim may resolve itself.
  const voltaHome = source.VOLTA_HOME || join(source.HOME || source.USERPROFILE || homedir(), '.volta')
  // R2: an ALLOWLIST; the drop rules still apply on top of it (nothing on the allowlist moves a store), and `--keep-env` re-allows one name
  const inherited = Object.fromEntries(Object.entries(source).filter(([k]) => ((isRunEnvAllowed(k) && !isThrowawayEnvDrop(k)) || (opts.keep?.includes(k) && throwawayKeepable(k)) === true) && !/^XDG_(CONFIG|DATA|STATE|CACHE)_HOME$/.test(k)))
  return {
    // QA 2.225.0 R1: an explicit 0, so a copied store whose preferences say experimental/away cannot
    // switch the destructive flows back on at boot (applyExperimentalFromDisk honours an explicit value).
    // `--keep-env AGENTISTICS_FLOWS` (in `inherited`) still wins on purpose.
    AGENTISTICS_FLOWS: '0',
    ...inherited,
    // A throwaway is a test/QA server: it never reports telemetry (they were ~96% of the ids the panel saw). After `inherited`, so nothing re-enables it.
    AGENTISTICS_TELEMETRY: '0',
    XDG_CONFIG_HOME: join(home, '.config'), XDG_DATA_HOME: join(home, '.local', 'share'),
    XDG_STATE_HOME: join(home, '.local', 'state'), XDG_CACHE_HOME: join(home, '.cache'),
    // a PRIVATE bun cache: the shared one is the source of hardlinks into every worktree's node_modules (RUN.ISOLAMENTO-PERSISTENCIA r2)
    BUN_INSTALL_CACHE_DIR: join(home, '.cache', 'bun-install'),
    ...(source.VOLTA_HOME || existsSync(voltaHome) ? { VOLTA_HOME: voltaHome } : {}),
    HOME: home, USERPROFILE: home, AGENTISTICS_DIR: join(home, '.agentistics'),
    PORT: String(apiPort), WEB_PORT: String(webPort), SERVE_STATIC: '1',
    AGENTISTICS_SERVER_FOREGROUND: '1', AGENTISTICS_EXPERIMENTAL: '0',
    TMUX_TMPDIR: tmp, TMPDIR: tmp, AGENTISTICS_THROWAWAY: name,
    // RUN.CLI-SERVIDOR-REAL: the CLI inside the run reads these (see `throwawayFetchRefusal`).
    AGENTISTICS_THROWAWAY_SERVE: opts.serve ? '1' : '0', AGENTISTICS_THROWAWAY_API_PORT: String(apiPort), AGENTISTICS_THROWAWAY_WEB_PORT: String(webPort),
    // The run already holds (or inherits) the machine heavy lock: children must not take it again
    // (`insideHeavyLock` reads this, so a nested `agentop heavy`/`agentop run` does not deadlock).
    ...(opts.heavyHeld ? { AGENTISTICS_HEAVY_JOB: '1' } : {}),
  }
}

/** A run whose command has STARTED. One still seeding or reserving ports has no address yet: null, as before it registered. */
export function readState(name: string): ThrowawayState | null {
  try { const s = JSON.parse(readFileSync(statePath(name), 'utf8')) as ThrowawayState; return s.starting ? null : s } catch { return null }
}

const TOOLCHAIN_LIST = TOOLCHAIN_ROOTS.map(t => '~/' + t).join(' ')
function usage(): string {
  return `Usage: agentop run --rm [--ttl 2h] [--port-offset N] [--name x] [--keep-env NAME]... [--no-netns] -- <command...>
       agentop run --rm [--ttl 2h] [--port-offset N] [--name x]
       agentop run --rm --serve [--seed-from <staging> | --seed-real] [--cwd <worktree>] [--ttl 2h] [--name x] [-- <server command...>]
       --serve with no command runs the installed agentop; use --cwd with an explicit checkout command to serve that checkout.
       Env (R2): an ALLOWLIST. The run inherits only PATH, LANG/LANGUAGE/LC_*, TERM, TZ, USER, LOGNAME, SHELL, colour switches, CI, NODE_OPTIONS,
       XDG_RUNTIME_DIR (private inside), PLAYWRIGHT_BROWSERS_PATH, the git author/committer identity and a few AGENTISTICS_* run knobs; it then sets
       its own (HOME, TMPDIR, ports). Everything else is dropped (AWS_*, ANTHROPIC_*, GH_TOKEN, SSH_AUTH_SOCK, database passwords, a session's
       tokens); --keep-env NAME re-allows one (never a store/config path, never one the run sets itself).
       Network: a run gets its own user/net/mount/pid namespaces (own loopback; internet via slirp4netns). New connections to every private /
       link-local / reserved range (10/8, 172.16/12, 192.168/16, 100.64/10, 169.254/16, 198.18/15, 240/4, fc00::/7, fe80::/10, ...), to every
       address of this host and to its gateways are rejected whatever the port, so the real server (:47291/:47292) is not reachable directly,
       through a local proxy, or through an address created after the run started (a public one is ruled within ~1 s by the launcher).
       Hidden inside: all of /run (the Docker/containerd/podman/system-bus sockets, the WSL interop channel, the user runtime dir with
       D-Bus / systemd --user / cc-socks / gpg: a socket recreated later cannot come back), the Windows directories of /mnt/<drive>, the
       real server's unix sockets and tmux dir; WSL .exe programs cannot be started; the real server's pid is not visible.
       Owner containment (R2): your HOME, /tmp and every Windows profile (/mnt/<drive>/Users) are replaced by EMPTY private tmpfs inside the run,
       so ~/.ssh, ~/.aws, ~/.claude, ~/.config, the agentistics store, shell histories and other runs' /tmp files are simply not there. Brought back:
       the run's own home and tmp (read-write), the git work tree you run from (or --cwd) read-write (a directory that is not a repository:
       read-write outside your home, read-only inside it), its COMMON git dir read-only (objects, refs, hooks, config, info/grafts and
       refs/replace are shared by every worktree of the repo, so a run cannot git commit, fetch or add: commit outside the run), every
       node_modules farm under the work tree read-only (bun fills them by HARDLINK from ~/.bun/install/cache, one inode shared with the cache and
       other worktrees; BUN_INSTALL_CACHE_DIR points at a private cache in the run home: to install inside, use a fresh directory with
       \`bun install --backend=copyfile\`), the toolchains read-only (${TOOLCHAIN_LIST}, every PATH directory under your home that is not a secret, the
       runner itself, the command's own program; a toolchain elsewhere under your home needs --ro-bind), the heavy lock files that exist (/tmp/agentistics-heavy*.lock)
       and the --ro-bind paths. A working directory that is your home itself, above it, or inside a secret is not brought in: the command starts
       in the run's home (said at launch). Each bind is checked to be the very object the runner checked (device + inode).
       Not covered: another machine that proxies to the real server, a root-owned process outside the run, files inside what is brought back
       (the work tree's own files, e.g. .husky/_ is WRITABLE, like the rest of the worktree, and core.hooksPath=.husky/_ makes those the hooks that
       actually run, so a hook planted there runs when the owner next commits; also package.json scripts and .claude/settings*.json hooks),
       a node_modules farm of a repo OTHER than the one you run from that is bound in by hand, files with several hard links (nlink>1) inside the
       work tree, and group-granted access that does not go through a socket (supplementary groups cannot be dropped in an unprivileged
       namespace). Without a systemd scope the 2G memory cap is off (said at launch). --serve ports are forwarded to the host's 127.0.0.1.
       Where namespaces are unavailable it falls back to the CLI-only guard and says so (the owner's files are then NOT hidden; the env
       allowlist still applies); --no-netns asks for that.
       Flags for artefacts: --ro-bind <path> (repeatable, up to ${RO_BIND_MAX}: a read-only bind; homes, secrets, assistant data, shell histories, /run,
       the Windows profiles and wherever a *_DIR/*_FILE relocation variable points are refused; needs the isolated network),
       --pass-fd <${PASS_FD_MIN}-${PASS_FD_MAX}> (repeatable: a descriptor only the command inherits), --memory-max <256M-2G> (default ${RUN_MEMORY_MAX}),
       --artifact <exportDir> [--workdir <rel>] (the export, a 0700 directory directly under $XDG_RUNTIME_DIR/agentistics/art-export/ with
       no .git, appears at /art/work; no heavy queue; the isolated network and the owner containment are required), --offline (not supported yet).
       Refusals end with the stderr line "agentop-run: refused <code>": 75 no_isolation, 76 offline_unsupported, 77 bad_combination, 78 bad_path.
       An artefact run that started ends with the stderr line "agentop-run: exit <code>" (the command's own code; a line it printed is never last).
       agentop run --capabilities   (one JSON line, starts nothing)
       agentop run ls
       agentop run stop <name>`
}

export function stateRoot(): string { return join(process.env.HOME || process.env.USERPROFILE || homedir(), '.cache', STATE_ROOT_NAME) }
export function statePath(name: string): string { return join(stateRoot(), `${name}.json`) }
/** Every shape of name `safeName` lets a run have, and nothing else. */
const RUN_NAME = /^[A-Za-z0-9._][A-Za-z0-9._-]{0,47}$/
/** Write a run's registration. Tracked (`docker-env` on): whole, beside it and renamed, and refused when a link stands in its place. */
function saveRegistration(state: ThrowawayState, tracked: boolean): void {
  const text = JSON.stringify(state, null, 2)
  if (!tracked) { writeFileSync(statePath(state.name), text, { mode: 0o600 }); return }
  const file = ourPath(stateRoot(), `${state.name}.json`), tmp = ourPath(stateRoot(), `.${state.name}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`)
  writeFileSync(tmp, text, { flag: 'wx', mode: 0o600 })
  renameSync(tmp, file)
}
function safeName(value: string): string {
  const name = value.replace(/[^a-zA-Z0-9._-]/g, '-').replace(/^-+|-+$/g, '')
  if (!name) throw new Error('run name must contain letters, numbers, dot, underscore or hyphen')
  return name.slice(0, 48)
}

function parseTtl(value: string): number {
  const m = /^(\d+)(s|m|h|d)$/.exec(value)
  if (!m) throw new Error(`invalid --ttl ${value}; use e.g. 30m, 2h or 1d`)
  const n = Number(m[1])
  return n * ({ s: 1, m: 60, h: 3600, d: 86400 } as Record<string, number>)[m[2]!]!
}

export function parseArgs(args: string[]): RunOptions | { action: 'ls' } | { action: 'help' } | { action: 'capabilities' } | { action: 'stop'; name: string } {
  if (args[0] === '--help' || args[0] === '-h') return { action: 'help' }
  if (args[0] === 'ls') return { action: 'ls' }
  if (args[0] === 'stop') {
    if (!args[1]) throw new Error('run stop needs a name')
    return { action: 'stop', name: safeName(args[1]) }
  }
  let name = `run-${Date.now().toString(36)}`
  let ttl = DEFAULT_TTL
  let portOffset: number | null = null
  let remove = false
  let serve = false
  let seedFrom: string | null = null
  let seedReal = false
  let cwd: string | null = null
  let noNetns = false
  const keepEnv: string[] = []
  let command: string[] = []
  let artifact: string | null = null
  let workdir: string | null = null
  let memoryMax = RUN_MEMORY_MAX
  let offline = false
  const passFds: number[] = []
  const roBinds: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--') { command = args.slice(i + 1); break }
    if (arg === '--capabilities') return { action: 'capabilities' }
    if (arg === '--artifact') { artifact = args[++i] ?? ''; continue }
    if (arg === '--workdir') { workdir = args[++i] ?? ''; continue }
    if (arg === '--offline') { offline = true; continue }
    if (arg === '--ro-bind') { roBinds.push(args[++i] ?? ''); continue }
    if (arg === '--memory-max') { memoryMax = args[++i] ?? ''; memoryMaxBytes(memoryMax); continue }
    if (arg === '--pass-fd') {
      const raw = args[++i] ?? ''
      const fd = Number(raw)
      if (!/^\d+$/.test(raw) || fd < PASS_FD_MIN || fd > PASS_FD_MAX) throw new Error(`--pass-fd takes a descriptor from ${PASS_FD_MIN} to ${PASS_FD_MAX}`)
      if (!passFds.includes(fd)) passFds.push(fd)
      continue
    }
    if (arg === '--rm') { remove = true; continue }
    if (arg === '--serve') { serve = true; continue }
    if (arg === '--no-netns') { noNetns = true; continue }
    if (arg === '--seed-real') { seedReal = true; continue }
    if (arg === '--seed-from') { seedFrom = args[++i] ?? ''; continue }
    if (arg === '--keep-env') {
      const name = args[++i] ?? ''
      const why = throwawayKeepRefusal(name)
      if (why) throw new Error(why)
      keepEnv.push(name)
      continue
    }
    if (arg === '--cwd') { cwd = args[++i] ?? ''; continue }
    if (arg === '--name') { name = safeName(args[++i] ?? ''); continue }
    if (arg === '--ttl') { ttl = args[++i] ?? ''; parseTtl(ttl); continue }
    if (arg === '--port-offset') {
      const raw = args[++i] ?? ''
      if (!/^\d+$/.test(raw)) throw new Error('--port-offset must be a non-negative integer')
      portOffset = Number(raw)
      continue
    }
    throw new Error(`unknown run option: ${arg}`)
  }
  if (!remove) throw new Error('agentop run requires --rm (throwaway runs are always explicit)')
  // Combinations first: `--artifact --cwd x` is a bad_combination (77), not the usage error `--cwd` alone would be.
  if (artifact !== null) {
    const clash = [serve && '--serve', cwd !== null && '--cwd', seedFrom !== null && '--seed-from', seedReal && '--seed-real', portOffset !== null && '--port-offset', noNetns && '--no-netns', !command.length && 'no command'].filter(Boolean)
    if (clash.length) throw new RunRefusal('bad_combination', `--artifact cannot be combined with ${clash.join(', ')}`)
  } else if (workdir !== null) throw new RunRefusal('bad_combination', '--workdir only applies with --artifact')
  if (offline) throw new RunRefusal('offline_unsupported', 'this build has no offline mode')
  if ((seedFrom !== null || seedReal || cwd !== null) && !serve) throw new Error('--seed-from, --seed-real and --cwd only apply with --serve')
  if (seedFrom !== null && seedReal) throw new Error('--seed-from and --seed-real are exclusive')
  return { name, ttl, portOffset, remove, command, serve, seedFrom, seedReal, cwd, keepEnv, noNetns, artifact, workdir, passFds, roBinds, memoryMax }
}

export type RunPlan = { netns: NetnsDecision; artifact: { exportDir: string; workdir: string; exportId?: string } | null; roBinds: RoBind[] }

/** Every refusal of R1, decided BEFORE anything is created or started: paths (78) first, then isolation (75). */
export function planRun(options: Pick<RunOptions, 'artifact' | 'workdir' | 'passFds' | 'roBinds' | 'noNetns'>, deps: RunDeps = {},
  probe: (noNetns: boolean) => NetnsDecision = probeNetns): RunPlan {
  for (const fd of options.passFds) assertPassableFd(fd)
  if (options.roBinds.length > RO_BIND_MAX) throw new RunRefusal('bad_path', `--ro-bind: at most ${RO_BIND_MAX} paths`)
  const roBinds = [...new Set(options.roBinds.map(p => roBindTarget(p)))].map(path => ({ path, submounts: submountsUnder(path), id: pathId(path) }))
  const artifact = options.artifact === null ? null : artifactTarget(options.artifact, options.workdir)
  const netns = probe(options.noNetns)
  if (artifact) {
    // no fallback to the CLI-only guard: without namespaces the app would bind the host loopback; without R2 it reads the real HOME
    const why = netns.mode !== 'netns' ? netns.reason
      : !(deps.containment ?? RUN_CONTAINMENT) ? 'this build has no home containment'
        : !hostWhich('pivot_root') ? 'pivot_root not found' : !process.getuid ? 'no user id' : null
    if (why) throw new RunRefusal('no_isolation', `${NO_ISOLATION_SENTENCE} (${why})`)
  } else if (roBinds.length && netns.mode !== 'netns') throw new RunRefusal('no_isolation', `--ro-bind needs the run's own mount namespace (${netns.reason})`)
  return { netns, artifact, roBinds }
}

type ThrowawayPorts = { apiPort: number; webPort: number; reservationPaths: string[] }

/** Under the registry; with the lifecycle on, a link anywhere on the way is refused before anything is made or removed there. */
const portsAt = (rel: string): string => {
  if (!lifecycleOn()) return join(stateRoot(), rel)
  mkdirSync(stateRoot(), { recursive: true, mode: 0o700 })
  return ourPath(stateRoot(), rel)
}
function portReservationRoot(): string { return portsAt('ports') }
function portReservationPath(port: number): string { return portsAt(`ports/${port}`) }
function allocationLockPath(): string { return portsAt('ports/.allocation-lock') }

function processIsAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch { return false }
}

function reclaimDeadReservation(path: string): void {
  try {
    const reservation = JSON.parse(readFileSync(join(path, 'reservation.json'), 'utf8')) as { pid?: number }
    if (typeof reservation.pid !== 'number' || !processIsAlive(reservation.pid)) rmSync(path, { recursive: true, force: true })
  } catch {
    // A reservation without its file may still be in the middle of being written.
    try { if (Date.now() - statSync(path).mtimeMs > 10_000) rmSync(path, { recursive: true, force: true }) } catch {}
  }
}

async function acquireAllocationLock(): Promise<string> {
  const path = allocationLockPath()
  for (let attempts = 0; attempts < 1000; attempts++) {
    try {
      mkdirSync(path, { mode: 0o700 })
      writeFileSync(join(path, 'reservation.json'), JSON.stringify({ pid: process.pid }), { mode: 0o600 })
      return path
    } catch {
      reclaimDeadReservation(path)
      await Bun.sleep(5)
    }
  }
  throw new Error('timed out waiting for the throwaway port allocator')
}

async function portIsFree(port: number): Promise<boolean> {
  return await new Promise(resolve => {
    const server = createServer()
    server.once('error', () => resolve(false))
    // The server binds 0.0.0.0 (index.ts), so that is the address to probe: 127.0.0.1 alone misses a
    // listener on another interface, which still makes the server's own bind fail with EADDRINUSE.
    server.listen(port, '0.0.0.0', () => server.close(() => resolve(true)))
  })
}

/**
 * DOCKER.AMBIENTES: early registration, provenance markers, cleanup records and the sweep exist only with `docker-env` on.
 * Off, a run is created, listed, pruned and ended by the code 2.270.0 had, branch by branch.
 */
const lifecycleOn = (): boolean => featureOn('docker-env')

/** A registered run is live while its pid answers or anything still carries its HOME (relays outlive the launcher). */
function runIsLive(state: ThrowawayState): boolean {
  if (typeof state.pid === 'number' && alive(state.pid)) return true
  return process.platform === 'linux' && runOwnedPids(state.home).length > 0
}

/**
 * Dead registered runs (launcher killed, state never cleaned) kept the registry — and `agentop run ls` — full of
 * entries for ports nobody holds. Prune only entries with no live pid and nothing carrying their HOME; returns the
 * ports held by LIVE registered runs so the picker can skip them.
 */
export function pruneStaleRuns(seen: Seen = seenNow): Set<number> {
  if (lifecycleOn()) return pruneProvenRuns(seen)
  const held = new Set<number>()
  for (const state of readStates()) {
    if (!state || typeof state.name !== 'string' || typeof state.home !== 'string') continue
    if (runIsLive(state)) { held.add(state.apiPort); held.add(state.webPort); continue }
    if (!state.home.startsWith(stateRoot() + sep)) continue // never delete a home outside the run registry
    stopSlirp(state.slirpPid)
    rmSync(state.home, { recursive: true, force: true })
    removeRunTmp(state.tmp)
    removeCtlDir(state.ctl)
    releaseThrowawayPorts(state.reservationPaths ?? state.reservationPath)
    rmSync(statePath(state.name), { force: true })
  }
  return held
}

/** Who still answers for this run. A state written before `launcher` existed is judged by what of it is alive. */
export function launcherVerdict(state: ThrowawayState): ProcVerdict {
  if (state.launcher) return processVerdict(state.launcher)
  return runIsLive(state) ? 'alive' : 'unknown'
}

/** Directories THIS process created, by inode: a run whose command deleted its own marker is still ours to end. */
const created = new Map<string, number>()
const inode = (path: string): number | null => { try { const st = lstatSync(path); return st.isDirectory() ? st.ino : null } catch { return null } }
function signRunDir(path: string, kind: MarkedKind, run: string): void {
  created.set(path, lstatSync(path).ino)
  markRunDir(path, kind, run)
}
/** The proof that a directory is this run's: the marker we wrote in it, or this very process having created that inode. */
const provenDir = (path: string, kind: MarkedKind, run: string): boolean => {
  if (created.get(path) === inode(path) && created.has(path)) return true
  const m = readRunMarker(path)
  return m?.run === run && m.kind === kind
}

/** Where the short per-run temp and control directories live. */
export const runTmpRoots = (uid = process.getuid?.() ?? -1): string[] => { const rt = uid >= 0 ? runtimeDirOf(uid, process.env) : null; return ['/tmp', ...(rt ? [rt] : [])] }
const TMP_NAME = /^agr-([A-Za-z0-9]{1,12}-)?[A-Za-z0-9]{6}$/
const CTL_NAME = /^agr-ctl-[A-Za-z0-9]{6}$/

export interface RunPaths {
  /** The run's id: the name of its home, `<name>-XXXXXX`. */
  id: string
  home: string
  tmp?: { root: string; name: string }
  ctl?: { root: string; name: string }
  ports: number[]
  /** The registration names a temp folder that is not at one of our places: never touched, and said. */
  foreign: boolean
}
/**
 * Every path a run may be ended at, computed from OUR roots. What the registration says is used only as a name to look up
 * (validated: one path piece, the shape we generate) and must agree with the result; a path in it is never used.
 */
export function runPaths(state: ThrowawayState, roots: string[] = runTmpRoots()): RunPaths | { refused: string } {
  if (typeof state?.name !== 'string' || typeof state.home !== 'string' || !RUN_NAME.test(state.name)) return { refused: 'the registration has no valid name' }
  const id = basename(state.home), prefix = `${safeName(state.name)}-`
  if (!id.startsWith(prefix) || !/^[A-Za-z0-9]{6}$/.test(id.slice(prefix.length))) return { refused: 'the home is not one this run could have made' }
  const home = confined(stateRoot(), id)
  if (!home || (resolve(state.home) !== resolve(join(stateRoot(), id)) && resolve(state.home) !== home)) return { refused: 'the home is not in the run registry' }
  if (state.unit !== undefined && state.unit !== `agentistics-throwaway-${state.name}.scope`) return { refused: 'the systemd unit is not this run\'s' }
  const place = (p: string | undefined, shape: RegExp) => {
    const name = p ? basename(p) : '', root = roots.find(r => p === join(r, name))
    return root && shape.test(name) ? { root, name } : undefined
  }
  const tmp = place(state.tmp, TMP_NAME), ctl = place(state.ctl, CTL_NAME)
  const ports = [state.apiPort, state.webPort].filter(p => Number.isInteger(p) && p >= 1024 && p <= 65535 && !isRealAgentopPort(p))
  return { id, home, ...(tmp ? { tmp } : {}), ...(ctl ? { ctl } : {}), ports, foreign: (!!state.tmp && !tmp) || (!!state.ctl && !ctl) }
}

/** Release the ports of ONE run: only a reservation under our own root that names this run, or whose holder is this process. */
function releaseRunPorts(p: Pick<RunPaths, 'id' | 'ports'>): void {
  for (const port of p.ports) {
    const file = confined(stateRoot(), `ports/${port}/reservation.json`)
    if (!file) continue
    try {
      const r = JSON.parse(readFileSync(file, 'utf8')) as { pid?: number; run?: string }
      if (r.run === undefined ? r.pid === process.pid : r.run === p.id) dropConfined(stateRoot(), `ports/${port}`)
    } catch { /* no reservation, or one still being written */ }
  }
}
/** Say whose reservations these are: the pid alone names a launcher, not a run. */
function nameReservations(ports: ThrowawayPorts, run: string): void {
  for (const port of [ports.apiPort, ports.webPort]) writeFileSync(ourPath(stateRoot(), `ports/${port}/reservation.json`), JSON.stringify({ pid: process.pid, run }), { mode: 0o600 })
}

/** Remove one marked directory. True when nothing is left there; a directory not proven ours stays. */
const dropRunDir = (at: { root: string; name: string } | undefined, kind: MarkedKind, run: string): boolean => {
  if (!at) return true
  const path = join(at.root, at.name)
  if (!existsSync(path)) return true
  return provenDir(path, kind, run) && dropConfined(at.root, at.name)
}

/** Forget a run, unless its name was already taken by a NEWER run (another home): that one's state is not ours to delete. */
function dropState(state: ThrowawayState): void {
  const file = confined(stateRoot(), `${state.name}.json`)
  if (!file) return
  try { if ((JSON.parse(readFileSync(file, 'utf8')) as ThrowawayState).home !== state.home) return } catch { return }
  rmSync(file, { force: true })
}

/** Is this the scope of ANOTHER run of ours whose isolation (its control directory exists only with it) hides every other run's folders? */
const isolatedRun = (self: string) => (scope: string): boolean => readStates().some(s => {
  const q = runPaths(s)
  return !('refused' in q) && q.id !== self && s.unit === scope && !!q.ctl && provenDir(q.home, 'home', q.id) && provenDir(join(q.ctl.root, q.ctl.name), 'ctl', q.id)
})

/** Why the directories of run `id` may still be in use by a process nobody could read, or null. */
export function hiddenUsers(id: string, paths: readonly string[], view: ProcView | null, units: Seen['units']): string | null {
  if (!view) return 'cannot read which processes use it'
  const n = mayUse(view, p => paths.some(d => p === d || p.startsWith(d + sep)), units, isolatedRun(id))
  return n ? `${n} process(es) could not be read and may be using it` : null
}
const dirsOf = (p: RunPaths): string[] => [p.home, ...[p.tmp, p.ctl].flatMap(d => d ? [join(d.root, d.name)] : [])]

/** Why a registered run may not be swept, or null: its launcher is proven dead, the home is proven ours, nothing hidden may use it. */
export function runKept(state: ThrowawayState, p: RunPaths, view: ProcView | null, units: Seen['units'] = seenNow.units): string | null {
  const verdict = launcherVerdict(state)
  if (verdict !== 'dead') return verdict === 'alive' ? 'the run is alive' : 'cannot tell whether its launcher is alive'
  if (inode(p.home) !== null && !provenDir(p.home, 'home', p.id)) return 'the home does not carry the mark of the run that made it'
  return hiddenUsers(p.id, dirsOf(p), view, units)
}

/** `pruneStaleRuns` with the lifecycle on: the same question, answered only with proof. Ports of every run not removed stay held. */
function pruneProvenRuns(seen: Seen): Set<number> {
  const held = new Set<number>()
  for (const state of readStates()) {
    try {
      const p = runPaths(state)
      if (!('refused' in p) && launcherVerdict(state) === 'dead' && !runOwnedPids(p.home).length && runKept(state, p, seen.processes(), seen.units) === null) {
        stopSlirp(state.slirpPid, p.ctl?.name ?? '')
        dropRunDir(p.tmp, 'tmp', p.id); dropRunDir(p.ctl, 'ctl', p.id); releaseRunPorts(p)
        if (dropConfined(stateRoot(), p.id)) { dropState(state); continue }
      }
    } catch { /* one registration that makes no sense never stops the others */ }
    if (Number.isInteger(state?.apiPort)) held.add(state.apiPort)
    if (Number.isInteger(state?.webPort)) held.add(state.webPort)
  }
  return held
}

export async function reserveThrowawayPorts(preferred: number, seen: Seen = seenNow): Promise<ThrowawayPorts> {
  mkdirSync(portReservationRoot(), { recursive: true, mode: 0o700 })
  const lockPath = await acquireAllocationLock()
  try {
    const held = pruneStaleRuns(seen)
    let apiPort = Math.max(1024, preferred)
    for (let attempts = 0; attempts < 1000 && apiPort < 65534; attempts++, apiPort++) {
      const webPort = apiPort + 1
      if (isRealAgentopPort(apiPort) || isRealAgentopPort(webPort) || held.has(apiPort) || held.has(webPort)) continue
      const apiReservationPath = portReservationPath(apiPort)
      try {
        mkdirSync(apiReservationPath, { mode: 0o700 })
      } catch {
        reclaimDeadReservation(apiReservationPath)
        try { mkdirSync(apiReservationPath, { mode: 0o700 }) } catch { continue }
      }
      writeFileSync(join(apiReservationPath, 'reservation.json'), JSON.stringify({ pid: process.pid }), { mode: 0o600 })
      const webReservationPath = portReservationPath(webPort)
      try {
        mkdirSync(webReservationPath, { mode: 0o700 })
      } catch {
        reclaimDeadReservation(webReservationPath)
        try { mkdirSync(webReservationPath, { mode: 0o700 }) } catch {
          rmSync(apiReservationPath, { recursive: true, force: true })
          continue
        }
      }
      writeFileSync(join(webReservationPath, 'reservation.json'), JSON.stringify({ pid: process.pid }), { mode: 0o600 })
      try {
        if (await portIsFree(apiPort) && await portIsFree(webPort)) {
          return { apiPort, webPort, reservationPaths: [apiReservationPath, webReservationPath] }
        }
      } catch {
        // A failed bind probe must not leave a reservation behind.
      }
      rmSync(apiReservationPath, { recursive: true, force: true })
      rmSync(webReservationPath, { recursive: true, force: true })
    }
    throw new Error('no free throwaway port is available')
  } finally {
    rmSync(lockPath, { recursive: true, force: true })
  }
}

export function releaseThrowawayPorts(reservationPaths: string[] | string | undefined): void {
  for (const reservationPath of reservationPaths ? (Array.isArray(reservationPaths) ? reservationPaths : [reservationPaths]) : []) {
    rmSync(reservationPath, { recursive: true, force: true })
  }
}

export function readStates(): ThrowawayState[] {
  try { return readdirSync(stateRoot()).flatMap(file => {
    try {
      const state = JSON.parse(readFileSync(join(stateRoot(), file), 'utf8')) as ThrowawayState
      return lifecycleOn() && file !== `${state?.name}.json` ? [] : [state]
    } catch { return [] }
  }) } catch { return [] }
}

/**
 * Pids whose environment carries this run's own HOME — the per-run `mkdtemp` directory, unique to
 * the run, which `buildThrowawayEnv` puts in every process the run starts and which children
 * inherit. That is how the run's STRUCTURED RELAYS (and a tmux server) are found: they start
 * `setsid`-detached, so neither the run's process group nor, off systemd, any tree walk reaches
 * them, and a relay outlives the server that launched it by design. An EXACT match on the
 * environment entry — never a name or an argv substring — so nothing outside the run can match.
 */
export function runOwnedPids(home: string, procRoot = '/proc', self = process.pid): number[] {
  const needle = `HOME=${home}`
  const out: number[] = []
  let entries: string[]
  try { entries = readdirSync(procRoot) } catch { return out }
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue
    const pid = Number(entry)
    if (pid === self) continue
    try {
      if (readFileSync(join(procRoot, entry, 'environ'), 'utf8').split('\0').includes(needle)) out.push(pid)
    } catch { /* gone, or not ours to read */ }
  }
  return out
}

function alive(pid: number): boolean { try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' } }

/** TERM everything the run owns, wait, then KILL what is left. Returns the pids that needed KILL. */
export async function reapRunOwned(home: string, graceMs = 3000, procRoot = '/proc'): Promise<number[]> {
  const pids = runOwnedPids(home, procRoot)
  for (const pid of pids) { try { process.kill(pid, 'SIGTERM') } catch {} }
  const deadline = Date.now() + graceMs
  while (Date.now() < deadline && pids.some(alive)) await Bun.sleep(50)
  const left = pids.filter(alive)
  for (const pid of left) { try { process.kill(pid, 'SIGKILL') } catch {} }
  return left
}

/** Resident memory of these processes, bytes; what cannot be read counts nothing. */
function residentBytes(pids: readonly number[]): number {
  let n = 0
  for (const pid of pids) { try { n += Number(readFileSync(`/proc/${pid}/statm`, 'utf8').split(' ')[1]) * 4096 } catch { /* gone */ } }
  return n
}

/** End a run. `sweep` = nobody asked and its launcher is gone. The record is null with `docker-env` off, which keeps none. */
export async function stopState(state: ThrowawayState, trigger: 'run-end' | 'sweep' = 'run-end', seen: Seen = seenNow): Promise<CleanupRecord | null> {
  if (lifecycleOn()) return endRun(state, trigger, seen)

  if (state.unit && process.platform === 'linux' && existsSync('/run/systemd/system')) {
    const result = spawn('systemctl', ['--user', 'stop', state.unit], { stdio: 'ignore' })
    await new Promise<void>(resolve => { result.once('exit', () => resolve()); result.once('error', () => resolve()) })
  } else if (state.pid) {
    try { process.kill(-state.pid, 'SIGTERM') } catch { try { process.kill(state.pid, 'SIGTERM') } catch {} }
  }
  // Backstop for the detached relays/tmux the group kill and (off systemd) the scope never reach.
  if (process.platform === 'linux') await reapRunOwned(state.home)
  rmSync(state.home, { recursive: true, force: true })
  removeRunTmp(state.tmp)
  removeCtlDir(state.ctl)
  stopSlirp(state.slirpPid)
  releaseThrowawayPorts(state.reservationPaths ?? state.reservationPath)
  rmSync(statePath(state.name), { force: true })
  console.log(`removed ${state.home}`)
  return null
}

/**
 * End a run with a record of it: its processes, then everything it had on disk, then a look that nothing is left. Nothing
 * is signalled by a bare pid (each is checked to still be the process we started) and nothing is removed at a path the
 * registration dictates (`runPaths`) or without the mark of the run that made it (`provenDir`); what stays says why.
 * On Linux the processes are read again AFTER its own were ended and right before the removal: while one that cannot be
 * read may be using its folders, all of them stay, with the registration, for the next sweep.
 */
async function endRun(state: ThrowawayState, trigger: 'run-end' | 'sweep', seen: Seen): Promise<CleanupRecord> {
  const dataDir = realDataDir()
  const p = runPaths(state)
  const log = new CleanupLog(existsSync(dataDir) ? dataDir : null, { kind: 'run', id: 'refused' in p ? String(state?.name).slice(0, 60) : p.id, label: String(state?.name) }, trigger, {
    gates: 'a throwaway keeps nothing', snapshot: 'a throwaway keeps nothing', containers: 'not a Docker environment', volumes: 'not a Docker environment', worktree: 'the run never owns one',
  })
  if ('refused' in p) { log.refuse('registro_invalido', p.refused); return log.finish() }
  const linux = process.platform === 'linux'
  log.step('processes', { state: 'running' })
  const owned = linux ? runOwnedPids(p.home) : []
  const memory = residentBytes(owned)
  if (state.unit && linux && existsSync('/run/systemd/system')) {
    const result = spawn('systemctl', ['--user', 'stop', state.unit], { stdio: 'ignore' })
    await new Promise<void>(resolve => { result.once('exit', () => resolve()); result.once('error', () => resolve()) })
  } else if (state.child && processVerdict(state.child) === 'alive') {
    try { process.kill(-state.child.pid, 'SIGTERM') } catch { try { process.kill(state.child.pid, 'SIGTERM') } catch {} }
  }
  // Backstop for the detached relays/tmux the group kill and (off systemd) the scope never reach.
  if (linux) await reapRunOwned(p.home)
  log.step('processes', { state: 'done', count: owned.length, ...(owned.length ? { detail: `${Math.round(memory / 1024 ** 2)} MB of memory` } : {}) })
  log.step('network', { state: 'running' })
  stopSlirp(state.slirpPid, p.ctl?.name ?? '')
  const hidden = linux ? hiddenUsers(p.id, dirsOf(p), seen.processes(), seen.units) : null
  if (hidden) {
    log.step('network', { state: 'skipped', detail: 'kept with the run' })
    log.step('cache', { state: 'failed', detail: hidden })
    log.step('verify', { state: 'failed', detail: `kept: ${hidden}` })
    if (trigger === 'run-end') console.log(`kept ${p.home}: ${hidden}`)
    return log.finish()
  }
  const ctlGone = dropRunDir(p.ctl, 'ctl', p.id)
  releaseRunPorts(p)
  log.step('network', { state: 'done', count: p.ports.length, detail: 'ports released' })
  log.step('cache', { state: 'running' })
  const left = linux ? runOwnedPids(p.home).length : 0
  const mine = inode(p.home) === null || provenDir(p.home, 'home', p.id)
  let why = left ? `${left} process(es) of the run would not end` : mine ? '' : 'the home does not carry the mark of the run that made it: kept'
  if (!why) await removeConfined(stateRoot(), p.id).catch(e => { why = String((e as Error).message).slice(0, 160) })
  if (p.foreign) why ||= 'a temp folder of the registration is not one a run makes: kept'
  if (!dropRunDir(p.tmp, 'tmp', p.id) || !ctlGone) why ||= 'a temp folder does not carry the mark of the run that made it: kept'
  log.step('cache', why ? { state: 'failed', detail: why } : { state: 'done', count: 1 + (p.tmp ? 1 : 0) })
  const homeLeft = existsSync(p.home)
  // The registration goes last, and only when nothing is left: a run that could not be removed is found by the next sweep.
  if (!homeLeft && !left) dropState(state)
  log.step('verify', homeLeft || left ? { state: 'failed', detail: `${left} process(es)${homeLeft ? ' and the home' : ''} left` } : { state: 'done' })
  if (trigger === 'run-end') console.log(homeLeft ? `kept ${p.home}: ${why}` : `removed ${p.home}`)
  return log.finish()
}

async function listRuns(): Promise<number> {
  for (const state of readStates()) {
    console.log(`${state.name}\tapi=${state.apiPort}\tweb=${state.webPort}\thome=${state.home}${state.unit ? `\tunit=${state.unit}` : `\tpid=${state.pid ?? '-'}`}`)
  }
  return 0
}

/** cmdlines of this process's ancestors (Linux /proc); empty where unreadable. */
export function ancestorCmdlines(): string[] {
  const out: string[] = []
  let pid = process.ppid
  for (let depth = 0; pid > 1 && depth < 32; depth++) {
    try {
      out.push(readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ').trim())
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
      pid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1])
    } catch { break }
  }
  return out
}

export function memAvailableBytes(): number | null {
  try {
    const m = /^MemAvailable:\s+(\d+) kB/m.exec(readFileSync('/proc/meminfo', 'utf8'))
    return m ? Number(m[1]) * 1024 : null
  } catch { return null }
}

/**
 * PURE. Available memory from macOS `vm_stat` output: free + inactive + speculative + purgeable pages, times the page size
 * the header states. `os.freemem()` on macOS counts only the FREE pages, so a healthy Mac routinely reports under 3 GB —
 * the inactive/cached pages are reclaimable and are what "available" means on Linux's `MemAvailable`.
 */
export function parseVmStat(text: string): number | null {
  const size = /page size of (\d+) bytes/.exec(text)
  if (!size) return null
  const pages = (label: string) => { const m = new RegExp(`^${label}:\\s+(\\d+)\\.?`, 'm').exec(text); return m ? Number(m[1]) : 0 }
  const free = pages('Pages free'), inactive = pages('Pages inactive'), speculative = pages('Pages speculative'), purgeable = pages('Pages purgeable')
  if (!free && !inactive) return null
  return (free + inactive + speculative + purgeable) * Number(size[1])
}

/**
 * The machine's AVAILABLE memory on any platform: `MemAvailable` on Linux, `vm_stat` on macOS (see `parseVmStat`),
 * `os.freemem()` elsewhere. null = unmeasured.
 */
export function memAvailableAnyBytes(): number | null {
  if (process.platform === 'linux') return memAvailableBytes()
  if (process.platform === 'darwin') {
    try {
      const out = execFileSync('vm_stat', [], { encoding: 'utf8', timeout: 3000 })
      const n = parseVmStat(out)
      if (n !== null) return n
    } catch { /* fall through to freemem */ }
  }
  try { return freemem() } catch { return null }
}

/**
 * MEM.GUARD: a heavy job does not start while the machine is short of memory. Runs BEFORE anything
 * is created on disk, so an interrupted wait leaves nothing behind. Gives up after `runWaitMaxMs`
 * (false); `AGENTISTICS_RUN_NO_WAIT=1` skips. Unmeasured (not Linux) never waits.
 */
async function waitForMemory(): Promise<boolean> {
  if (process.env.AGENTISTICS_RUN_NO_WAIT === '1') return true
  const min = runMinAvailableBytes()
  const deadline = Date.now() + runWaitMaxMs()
  let last: { gb: string; at: number } | null = null
  for (;;) {
    const avail = memAvailableBytes()
    if (!shouldWaitForMemory(avail, min)) return true
    const now = Date.now()
    if (now >= deadline) {
      console.error(`agentop run: gave up after waiting ${Math.round(runWaitMaxMs() / 60000)} min — the machine still has only ${(avail! / 1024 ** 3).toFixed(1)} GB of memory free. Close something heavy and try again.`)
      return false
    }
    if (shouldAnnounceWait(last, avail!, now)) {
      const gb = (avail! / 1024 ** 3).toFixed(1)
      console.error(`agentop run: waiting for memory — ${gb} GB available, need ${(min / 1024 ** 3).toFixed(1)} GB`)
      last = { gb, at: now }
    }
    await Bun.sleep(2000)
  }
}

/** The data dir the flows write under (`<dataDir>/flows/ambientes/<id>/semente/` is the only place a seed may come from). */
export function realDataDir(): string { return process.env.AGENTISTICS_DIR || join(homedir(), '.agentistics') }

/** `--seed-from` accepts a path only inside `<dataDir>/flows/ambientes/<id>/semente/` (realpath), never anything else. */
export function seedSourceOk(path: string, dataDir = realDataDir()): string | null {
  let real: string
  try { real = realpathSync(path) } catch { return null }
  let base: string
  try { base = realpathSync(join(dataDir, 'flows', 'ambientes')) } catch { return null }
  const rel = real.startsWith(base + sep) ? real.slice(base.length + 1).split(sep) : null
  return rel && rel.length >= 2 && rel[1] === 'semente' ? real : null
}

/**
 * Runs the (synchronous) seed with SIGTERM/SIGINT remembered rather than lost: a failure cleans up and rethrows; a signal that arrived
 * during the seed cleans up as soon as it ends and reports `interrupted`. Handlers are removed again on every path.
 */
export async function guardedSeed(seed: () => void, cleanup: () => void, signals: Pick<NodeJS.Process, 'on' | 'off'> = process): Promise<'done' | 'interrupted'> {
  let hit = false
  const mark = () => { hit = true }
  signals.on('SIGTERM', mark); signals.on('SIGINT', mark)
  try {
    try { seed() } catch (error) { cleanup(); throw error }
    await new Promise<void>(resolveTick => setTimeout(resolveTick, 0))
    if (hit) { cleanup(); return 'interrupted' }
    return 'done'
  } finally { signals.off('SIGTERM', mark); signals.off('SIGINT', mark) }
}

/** `--cwd` accepts a linked git worktree only (its git-dir differs from the common dir). */
export function serveCwdOk(dir: string): string | null {
  try {
    const real = realpathSync(dir)
    const env = gitEnv()
    const run = (a: string[]) => Bun.spawnSync(['git', '-C', real, ...a], { stdout: 'pipe', stderr: 'ignore', env }).stdout.toString().trim()
    const gd = run(['rev-parse', '--absolute-git-dir']), cd = run(['rev-parse', '--git-common-dir'])
    if (!gd || !cd) return null
    const gitDir = realpathSync(gd)
    const common = realpathSync(resolve(real, cd))
    return gitDir !== common ? real : null
  } catch { return null }
}

/** Identifies an agentistics checkout without trusting the caller's spelling or current directory. */
export function isAgentisticsCheckout(dir: string): boolean {
  try {
    const real = realpathSync(dir)
    const env = gitEnv()
    const result = Bun.spawnSync(['git', '-C', real, 'rev-parse', '--show-toplevel'], { stdout: 'pipe', stderr: 'ignore', env })
    if (result.exitCode !== 0) return false
    const root = realpathSync(result.stdout.toString().trim())
    return existsSync(join(root, 'packages/server/bin/cli.ts'))
  } catch { return false }
}

/** The explicit warning and summary line for the surprising no-command `--serve` default. */
export function serveBuildNotice(cwd: string | null, command: string[]): { warning: string; summary: string } | null {
  if (command.length || !cwd || !isAgentisticsCheckout(cwd)) return null
  return {
    warning: `agentop run --serve is serving the installed agentop v${CURRENT_VERSION}, not this checkout. To serve the checkout, pass -- bun packages/server/bin/cli.ts server (and build/serve the web with vite from the checkout).`,
    summary: `  servedBuild: installed agentop v${CURRENT_VERSION}`,
  }
}

/** `--serve` is long-lived: it must never sit under (or hold a descriptor of) the machine-wide heavy lock. */
export function serveLockRefusal(env: NodeJS.ProcessEnv, ancestors: string[], fds: number[]): string | null {
  if (insideHeavyLock(env, ancestors)) return 'agentop run --serve was started inside a heavy job; the server would stay tied to its lock. Run it from outside.'
  if (fds.length) return `agentop run --serve inherited the heavy lock (fd ${fds.join(', ')}); the server would hold it. Run it from outside.`
  return null
}

export type OwnerContainmentInput = {
  runHome: string; runTmp: string
  /** Directories the run works in (bound back); `workCwd` is the one the command starts in (null: an artefact run). */
  cwds: readonly string[]; workCwd: string | null
  roBinds: readonly RoBind[]; heavyLocks: boolean
  /** The runner and the command's program: their directories come back read-only when they live in a hidden root. */
  executables: readonly string[]; script: string | null
  roots?: readonly string[]; homes?: readonly string[]; pathVar?: string; ctx?: RoBindContext
}
export type OwnerContainment = { contain: HiddenRoot[]; readOnlyOutside: string[]; cwd?: string; cwdNote: string | null; binds: ContainBind[] }

/**
 * IO. The machine-wide heavy lock files (/tmp/agentistics-heavy*.lock) that EXIST: bound back so a run inside a run still queues on the
 * real slots. A slot file nobody has created yet is not created here (the runner adds no writer): a nested `agentop heavy` that picks such
 * a slot locks a private copy, which is stated in the help.
 */
export function heavyLockBinds(env: Record<string, string | undefined> = process.env): ContainBind[] {
  const dir = heavyLockDir(env)
  const out: ContainBind[] = []
  for (let slot = 0; slot < MAX_HEAVY_SLOTS; slot++) {
    const p = heavyLockPath(slot, dir)
    try {
      const st = lstatSync(p)
      if (st.isFile() && st.uid === process.getuid?.()) out.push({ path: p, mode: 'rw', kind: 'file', id: pathId(p) })
    } catch {}
  }
  return out
}

/**
 * IO. R2 — what comes back into the hidden roots (spec §3.2): the run's own home and tmp (read-write), the working directory's repository
 * work tree (read-write; a directory that is not a repository: read-write outside the account's home, read-only inside it, as before),
 * its COMMON git dir and node_modules farms (read-only: the common dir carries objects, refs, hooks and config every worktree of the repo
 * shares, so a run can no longer `git commit`; a throwaway clone per run would copy the whole object store, and a run tests and serves, it
 * does not commit), the `--ro-bind` paths, the toolchains the run's programs need and the heavy lock files. A working directory that is a
 * hidden root itself, above one, or inside a secret (the `--ro-bind` denylist) is NOT brought in: the command starts in the run's home.
 */
export function ownerContainment(i: OwnerContainmentInput): OwnerContainment {
  const roots = i.roots ?? containmentRoots()
  const homes = i.homes ?? [homeOf()].map(realOr)
  const ctx = i.ctx ?? roBindContext()
  const inRoot = (p: string): boolean => roots.some(r => isUnder(p, r) && p !== r)
  const inHome = (p: string): boolean => homes.some(h => isUnder(p, h))
  const dirOrFile = (p: string): 'dir' | 'file' => { try { return statSync(p).isDirectory() ? 'dir' : 'file' } catch { return 'dir' } }
  const binds: ContainBind[] = [
    { path: realOr(i.runHome), mode: 'rw', kind: 'dir' },
    { path: realOr(i.runTmp), mode: 'rw', kind: 'dir' },
    ...(i.heavyLocks ? heavyLockBinds() : []),
    ...i.roBinds.map(b => ({ path: b.path, mode: 'ro' as const, kind: dirOrFile(b.path), id: b.id, submounts: b.submounts })),
  ]
  const readOnlyOutside: string[] = []
  const ro = (p: string): void => { if (inRoot(p)) binds.push({ path: p, mode: 'ro', kind: dirOrFile(p), id: pathId(p), submounts: submountsUnder(p) }); else readOnlyOutside.push(p) }
  let cwd: string | undefined
  let cwdNote: string | null = null
  const repoTops: string[] = []
  for (const c of i.cwds) {
    const repo = repoCarveOuts(c)
    const target = repo?.top ?? realOr(c)
    const bringable = !roots.some(r => isUnder(r, target)) && roBindAllowed(target, ctx)
    if (inRoot(target) && bringable) binds.push({ path: target, mode: repo || !inHome(target) ? 'rw' : 'ro', kind: 'dir', id: pathId(target) })
    else if (inRoot(target) || roots.some(r => isUnder(r, target))) {
      if (i.workCwd !== null && realOr(c) === realOr(i.workCwd)) {
        cwd = i.runHome
        cwdNote = `agentop run: the working directory ${target} is not brought into the run (it is a hidden home, contains one, or holds secrets); the command starts in the run's own home`
      }
      continue
    }
    if (!repo) continue
    repoTops.push(repo.top)
    if (repo.common) ro(repo.common)
    for (const f of repo.farms) ro(f)
  }
  // a runner started from a checkout (bun packages/server/bin/cli.ts) needs that checkout to start `agentop heavy` / `server` inside
  if (i.script) {
    const r = repoCarveOuts(dirname(realOr(i.script)))
    if (r && !repoTops.includes(r.top) && inRoot(r.top) && roBindAllowed(r.top, ctx)) binds.push({ path: r.top, mode: 'ro', kind: 'dir', id: pathId(r.top), submounts: submountsUnder(r.top) })
  }
  for (const p of toolchainBinds(roots, homes, i.pathVar ?? process.env.PATH ?? '', i.executables, q => roBindAllowed(q, ctx))) {
    binds.push({ path: p, mode: 'ro', kind: 'dir', id: pathId(p), submounts: submountsUnder(p) })
  }
  return { contain: planContainment(roots, binds), readOnlyOutside: [...new Set(readOnlyOutside)], cwd, cwdNote, binds }
}

async function startRun(options: RunOptions, deps: RunDeps = {}): Promise<number> {
  const lockRefusal = heavyLockDirRefusal(process.env)
  if (lockRefusal) { console.error(`agentop run: ${lockRefusal}`); return 2 }
  const plan = planRun(options, deps)
  const serveBuildNoticeResult = options.serve ? serveBuildNotice(options.cwd, options.command) : null
  if (options.serve) {
    const refusal = serveLockRefusal(process.env, ancestorCmdlines(), heavyLockFds('self'))
    if (refusal) { console.error(refusal); return 4 }
    if (options.seedFrom !== null && !seedSourceOk(options.seedFrom)) { console.error('--seed-from must be a staged seed under <dataDir>/flows/ambientes/<id>/semente/'); return 2 }
    if (options.cwd !== null && !serveCwdOk(options.cwd)) { console.error('--cwd must be a linked git worktree'); return 2 }
    if (serveBuildNoticeResult) console.error(serveBuildNoticeResult.warning)
  }
  if (!await waitForMemory()) return 3
  mkdirSync(stateRoot(), { recursive: true, mode: 0o700 })
  if (existsSync(statePath(options.name))) throw new Error(`a throwaway run named ${options.name} already exists`)
  const home = mkdtempSync(join(stateRoot(), `${safeName(options.name)}-`))
  // With the lifecycle on, registered and signed BEFORE anything else exists: a launcher killed while it seeds or reserves
  // ports used to leave a home nobody knew about. `pid` is this launcher until the command starts, so an older agentop's
  // prune also reads the run as alive. Off, the registration is written when the command starts, as in 2.270.0.
  const runId = basename(home), tracked = lifecycleOn()
  const early: ThrowawayState = { name: options.name, home, apiPort: 0, webPort: 0, pid: process.pid, launcher: ownIdentity(), starting: true, startedAt: new Date().toISOString(), command: options.command }
  let ports: ThrowawayPorts | undefined
  // Before the command starts, so nothing can be using any of it. On, each target is one this start made and is proven still
  // that very one (`dropRunDir`, a reservation that names this run), links refused; off, what 2.270.0 removed.
  const undo = () => {
    if (!tracked) { releaseThrowawayPorts(ports?.reservationPaths); rmSync(home, { recursive: true, force: true }); return }
    const at = (p: string | undefined) => p ? { root: dirname(p), name: basename(p) } : undefined
    if (ports) releaseRunPorts({ id: runId, ports: [ports.apiPort, ports.webPort] })
    dropRunDir(at(early.tmp), 'tmp', runId); dropRunDir(at(early.ctl), 'ctl', runId)
    if (dropRunDir({ root: stateRoot(), name: runId }, 'home', runId)) dropState(early)
  }
  /** A step only the lifecycle has: when it fails, nothing of the run is left behind. */
  const track = (step: () => void) => { if (tracked) try { step() } catch (error) { undo(); throw error } }
  track(() => { signRunDir(home, 'home', runId); saveRegistration(early, true) })
  const agentistics = join(home, '.agentistics')
  mkdirSync(agentistics, { recursive: true, mode: 0o700 })
  for (const dir of ['.claude', '.codex', '.gemini', '.copilot']) mkdirSync(join(home, dir), { recursive: true, mode: 0o700 })
  try {
    const preferred = options.portOffset === null ? THROWAWAY_PORT_BASE : REAL_API_PORT + options.portOffset
    if (isRealAgentopPort(preferred) || isRealAgentopPort(preferred + 1)) {
      throw new Error(`--port-offset ${options.portOffset} would land on the real agentop ports ${REAL_API_PORT}/${REAL_WEB_PORT}; refused`)
    }
    ports = await reserveThrowawayPorts(preferred, deps.seen)
    Object.assign(early, ports)
    if (tracked) nameReservations(ports, runId)
  } catch (error) {
    undo()
    throw error
  }
  const { apiPort, webPort, reservationPaths } = ports
  track(() => saveRegistration(early, true))
  // R3: a SIGTERM/SIGINT that lands while the (synchronous) seed copy runs is honoured the moment it ends: the half-built home and the port reservations go.
  const seeded = await guardedSeed(() => {
    if (options.seedFrom !== null) applySeed(join(seedSourceOk(options.seedFrom)!, '.agentistics'), agentistics)
    // B4: the allow-list copy of the REAL store runs HERE, in the run's own launcher process, never inside the real server's event loop.
    if (options.seedReal) buildSeed(realDataDir(), agentistics)
    ensureNoStructured(agentistics)
  }, undo)
  if (seeded === 'interrupted') return 143
  const state: ThrowawayState = tracked ? early : { name: options.name, home, apiPort, webPort, reservationPaths, startedAt: new Date().toISOString(), command: options.command }
  const script = process.argv[1]
  const inside = insideHeavyLock(process.env, (deps.ancestorCmdlines ?? ancestorCmdlines)())
  // An artefact run never queues behind the heavy lock: the engine's ceiling bounds how many run at once.
  const heavyPrefix = options.serve || plan.artifact ? [] : shouldWrapHeavy({
    hasCommand: options.command.length > 0, linux: process.platform === 'linux', hasFlock: !!hostWhich('flock'),
    inside,
  }) ? [process.execPath, ...(script?.endsWith('.ts') || script?.endsWith('.js') ? [script] : []), 'heavy', ...options.passFds.flatMap(fd => ['--pass-fd', String(fd)]), '--'] : []
  const argv = options.command.length ? [...heavyPrefix, ...options.command] : (script?.endsWith('.ts') || script?.endsWith('.js') ? [process.execPath, script, 'server'] : [process.execPath, 'server'])
  const netns = plan.netns
  const notice = netnsNotice(netns)
  if (notice) console.error(notice)
  const tmp = createRunTmp()
  state.tmp = tmp
  track(() => signRunDir(tmp, 'tmp', runId))
  // N4: the slirp API socket (add_hostfwd on 0.0.0.0, ...) lives where the run cannot see it: inside the runtime dir the run replaces with an empty tmpfs.
  const ctl = netns.mode === 'netns' ? createCtlDir(process.getuid!()) : null
  if (ctl) state.ctl = ctl.dir
  if (ctl) track(() => signRunDir(ctl.dir, 'ctl', runId))
  track(() => saveRegistration(state, true))
  let child: ReturnType<typeof spawn>
  let systemd = false
  let memoryCapOff: string | null = null
  let keptEnv: string[] = []
// Mount points of the artefact root, in the run's own home (removed with it).
  const artifact: ArtifactMounts | null = plan.artifact ? { ...plan.artifact, stage: join(home, '.agr-art'), root: join(home, '.agr-root') } : null
  const unit =`agentistics-throwaway-${options.name}.scope`
  // D·R1.1 M1: the setup's own report (SETUP_STATUS_FD), read here; the command never holds it.
  let setupStatus: Promise<string> = Promise.resolve('')
  try {
    const env = buildThrowawayEnv(home, options.name, apiPort, webPort, process.env, { tmp, heavyHeld: inside || heavyPrefix.length > 0, keep: options.keepEnv, serve: options.serve })
    keptEnv = keptEnvOf(env, process.env, options.keepEnv)
    const scope = process.platform === 'linux' && !!process.env.XDG_RUNTIME_DIR ? await systemdScopeWorks() : 'absent'
    systemd = scope === 'ok'
    const scopeLine = scopeNotice(scope, options.memoryMax)
    if (scopeLine) { console.error(scopeLine); memoryCapOff = scopeLine }
    // An artefact run has no repository: nothing of the caller's directory is brought in.
    const workCwd = options.cwd ? serveCwdOk(options.cwd) ?? options.cwd : process.cwd()
    const runCwds = artifact ? [] : [...new Set([workCwd, process.cwd()])]
    if (artifact) { mkdirSync(artifact.stage, { mode: 0o700 }); mkdirSync(artifact.root, { mode: 0o700 }) }
    const owner = netns.mode === 'netns'
      ? ownerContainment({ runHome: home, runTmp: tmp, cwds: runCwds, workCwd: artifact ? null : workCwd, roBinds: plan.roBinds, heavyLocks: !artifact,
        executables: [process.execPath, ...(options.command[0] ? [options.command[0].includes('/') ? resolve(options.command[0]) : hostWhich(options.command[0]) ?? ''] : [])],
        script: script?.endsWith('.ts') || script?.endsWith('.js') ? script : null })
      : null
    if (owner?.cwdNote) console.error(owner.cwdNote)
    const hard = netns.mode === 'netns' ? netnsHardening(realDataDir(), process.getuid!(), undefined, undefined, ctl && !ctl.covered ? [ctl.dir] : [], undefined, owner!.contain) : null
    if (hard) hard.hardening.readOnly = [...new Set([...(hard.hardening.readOnly ?? []), ...owner!.readOnlyOutside])]
    if (hard) Object.assign(hard.hardening, { roBinds: plan.roBinds, passFds: options.passFds, ...(artifact ? { artifact } : {}) })
    // Bun keeps inherited descriptors out of every other child (slirp4netns, git, ip, ...): only this spawn names them.
    // With namespaces, SETUP_STATUS_FD is a pipe back to this launcher (the setup's report); the passed descriptors follow it.
    const top = Math.max(hard ? SETUP_STATUS_FD : 0, ...options.passFds)
    const stdio: StdioOptions = top >= 3
      ? ['inherit', 'inherit', 'inherit', ...Array.from({ length: top - 2 }, (_, i) => hard && i + 3 === SETUP_STATUS_FD ? 'pipe' as const : options.passFds.includes(i + 3) ? i + 3 : 'ignore' as const)]
      : 'inherit'
    const childCwd = artifact ? home : owner?.cwd ?? (options.cwd ? serveCwdOk(options.cwd)! : undefined)
    const runArgv = hard ? netnsArgv(argv, process.getuid!(), process.getgid!(), blockedPorts(), hostAddresses(), hard.hide, hard.hardening) : argv
    const childArgs = systemd ? ['--user', '--scope', '--unit', unit.replace(/\.scope$/, ''), '-p', `MemoryMax=${options.memoryMax}`, '-p', `RuntimeMaxSec=${parseTtl(options.ttl)}`, '--', ...runArgv] : runArgv
    child = spawn(systemd ? 'systemd-run' : runArgv[0]!, systemd ? childArgs : runArgv.slice(1), { env, stdio, detached: !systemd, ...(childCwd ? { cwd: childCwd } : {}) })
    const statusPipe = hard ? child.stdio[SETUP_STATUS_FD] : null
    if (statusPipe) setupStatus = new Promise(resolveStatus => {
      let text = ''
      statusPipe.on('data', (d: Buffer) => { text += d.toString() })
      statusPipe.once('end', () => resolveStatus(text)); statusPipe.once('close', () => resolveStatus(text)); statusPipe.once('error', () => resolveStatus(text))
    })
    // D·R1.1 M2: the child holds its own copies now; this launcher keeps none of the passed descriptors for the rest of the run.
    for (const fd of options.passFds) { try { closeSync(fd) } catch {} }
    state.pid = child.pid
    if (systemd) state.unit = unit
    if (tracked && child.pid) state.child = ownIdentity(child.pid)
    delete state.starting
    saveRegistration(state, tracked)
  } catch (error) {
    if (!tracked) { removeRunTmp(tmp); removeCtlDir(ctl?.dir) }
    // The command may already be running: it is ended like any run, and what it may still use stays.
    else if (state.child) await stopState(state, 'run-end', deps.seen)
    else undo()
    throw error
  }
  console.log(`throwaway ${options.name}`)
  console.log(`  api:  http://localhost:${apiPort}`)
  console.log(`  web:  http://localhost:${webPort}`)
  console.log(`  home: ${home}`)
  console.log(`  stop: agentop run stop ${options.name}`)
  if (memoryCapOff) console.log(`  memory cap: OFF (no systemd scope; the ${options.ttl} TTL timer still applies)`)
  if (serveBuildNoticeResult) console.log(serveBuildNoticeResult.summary)
  if (keptEnv.length) console.log(`  kept env: ${keptEnv.join(', ')}`)

  // Started WITHOUT awaiting: a command that dies at once must still reach `childExit` below; cleanup waits for this task so no slirp is orphaned.
  const slirpTask: Promise<void> = netns.mode !== 'netns' ? Promise.resolve() : (async () => {
    const slirp = await startSlirp(child.pid!, join(ctl!.dir, 'slirp.sock'), () => child.exitCode === null && child.signalCode === null)
    if ('error' in slirp) { if (child.exitCode === null && child.signalCode === null) console.error(`agentop run: the run has its own loopback but no outside network (${slirp.error})`) }
    else {
      state.slirpPid = slirp.pid
      // N3: a host address created after launch (outside every blocked range) gets its reject rules within one poll.
      const known = new Set(hostAddresses())
      const watch = setInterval(() => { if (child.exitCode !== null || child.signalCode !== null) return clearInterval(watch); pollHostAddresses(child.pid!, known) }, 1000)
      watch.unref?.()
      child.once('exit', () => clearInterval(watch))
      saveRegistration(state, tracked)
      if (options.serve) {
        const failed = await forwardPorts(slirp.socket, [apiPort, webPort])
        if (failed.length) console.error(`agentop run: could not forward port(s) ${failed.join(', ')} to the host; the served URL is reachable only from inside the run`)
      }
    }
  })().catch(error => { console.error(`agentop run: network setup failed (${error instanceof Error ? error.message : String(error)})`) })
  // One shared promise: a signal handler and the normal exit path both call this, and the second
  // caller must wait for the first one's removal instead of exiting the process under it.
  // The command sits behind `unshare --fork` (it ignores SIGTERM), so a signal goes to EVERYTHING in the run: the whole scope (systemd) or the whole process group.
  const signalRun = (sig: NodeJS.Signals) => {
    if (systemd) spawnSync('systemctl', ['--user', 'kill', '--signal', sig, unit], { stdio: 'ignore', timeout: 5000 })
    try { process.kill(systemd ? child.pid! : -child.pid!, sig) } catch { try { process.kill(child.pid!, sig) } catch {} }
  }
  let cleaning: Promise<void> | undefined
  const cleanup = () => (cleaning ??= slirpTask.then(() => stopState(state, 'run-end', deps.seen)).then(() => {}))
  // The command's end is recorded in the log BEFORE any cleanup line, so whoever reads run.log (the ambiente flow) can name the exit code.
  // RUN.LENTIDAO-SUITE: what the run cost (cpu over wall, memory peak vs the cap, cap hits, swap), said when it ends.
  const startedMs = Date.now()
  const scopeWatch = systemd && child.pid ? watchScope(unit, SCOPE_IO, 500) : null
  const childExit = new Promise<number>(resolve => {
    child.once('exit', (status, sig) => {
      const stats = scopeStatsLine(scopeWatch?.stop() ?? null, Date.now() - startedMs, memoryMaxBytes(options.memoryMax))
      if (stats) console.error(stats)
      console.log(status !== null ? `exit ${status}` : `exit signal ${sig}`); resolve(status ?? (sig ? 1 : 0))
    })
    child.once('error', () => { console.log('exit 1'); resolve(1) })
  })
  const signal = async (sig: NodeJS.Signals) => { signalRun(sig); await childExit; await cleanup(); process.exit(128 + (sig === 'SIGINT' ? 2 : 15)) }
  process.once('SIGINT', () => void signal('SIGINT'))
  process.once('SIGTERM', () => void signal('SIGTERM'))
  // The run is tied to whoever started it. A session's pane hangs up its process group when the
  // session is killed — the default SIGHUP action ended this launcher WITHOUT its cleanup, and the
  // run's systemd scope (a cgroup of its own) kept the command alive until its TTL (03/11: run-r*
  // scopes still active after their session ended). A parent that died outright reparents us: same.
  process.once('SIGHUP', () => void signal('SIGTERM'))
  const parentWatch = watchParent(process.ppid, () => process.ppid, () => void signal('SIGTERM'))
  const ttlTimer = setTimeout(() => signalRun('SIGTERM'), parseTtl(options.ttl) * 1000)
  const code = await childExit
  clearTimeout(ttlTimer)
  clearInterval(parentWatch)
  // Only the setup's own channel can say "refused": a command that exits 75 (or prints the refusal line) is the command's exit.
  const status = await Promise.race([setupStatus, Bun.sleep(2000).then(() => '')])
  const setupRefused = artifact !== null && /^refused$/m.test(status)
  await cleanup()
  // The LAST stderr line of an artefact run is always the runner's: the refusal, or the command's exit. A line the command printed is never last.
  if (setupRefused) console.error(refusalLine('no_isolation'))
  else if (artifact) console.error(`agentop-run: exit ${code}`)
  return setupRefused ? RUN_REFUSAL_EXIT.no_isolation : code
}

/** Calls `onGone` once when the launcher's parent changes (it died and we were reparented). */
export function watchParent(initial: number, current: () => number, onGone: () => void, everyMs = 1000): ReturnType<typeof setInterval> {
  let fired = false
  const t = setInterval(() => {
    if (fired || current() === initial) return
    fired = true
    clearInterval(t)
    onGone()
  }, everyMs)
  t.unref?.()
  return t
}

/** N5: the one line said when the memory cap could not be applied; null when there is nothing to say (scope ok, or no systemd at all). */
export function scopeNotice(scope: 'ok' | 'absent' | 'failed', memoryMax: string = RUN_MEMORY_MAX): string | null {
  return scope === 'failed' ? `agentop run: the systemd scope could not be created (probe failed or timed out): the ${memoryMax} memory cap is OFF for this run; only the TTL timer bounds it.` : null
}

/** A scope can only be created when the user bus answers: inside a pid namespace (a nested run) systemd-run is installed but the bus refuses the peer. */
async function systemdScopeWorks(): Promise<'ok' | 'absent' | 'failed'> {
  if (!await commandExists('systemd-run')) return 'absent'
  const probe = spawn('systemd-run', ['--user', '--scope', '--quiet', '--', 'true'], { stdio: 'ignore' })
  // Bounded: with no reachable user manager (a run inside a run, whose runtime dir is an empty tmpfs) systemd-run can sit waiting for a bus.
  const timer = setTimeout(() => { try { probe.kill('SIGKILL') } catch {} }, 4000)
  return await new Promise(resolve => { probe.once('exit', code => { clearTimeout(timer); resolve(code === 0 ? 'ok' : 'failed') }); probe.once('error', () => { clearTimeout(timer); resolve('failed') }) })
}

async function commandExists(command: string): Promise<boolean> {
  const check = spawn('sh', ['-c', `command -v ${command}`], { stdio: 'ignore' })
  return await new Promise(resolve => { check.once('exit', code => resolve(code === 0)); check.once('error', () => resolve(false)) })
}

export async function runRun(args: string[], deps: RunDeps = {}): Promise<number> {
  try {
    const parsed = parseArgs(args)
    if ('action' in parsed) {
      if (parsed.action === 'help') { console.log(usage()); return 0 }
      if (parsed.action === 'capabilities') { console.log(JSON.stringify(runCapabilities())); return 0 }
      if (parsed.action === 'ls') return listRuns()
      const stateFile = statePath(parsed.name)
      if (!existsSync(stateFile)) throw new Error(`no throwaway run named ${parsed.name}`)
      const state = JSON.parse(readFileSync(stateFile, 'utf8')) as ThrowawayState
      const ended = await stopState(state)
      if (ended && ended.state !== 'done') { console.error(`agentop run: ${describeRecord(ended)}`); return 1 }
      return 0
    }
    const docker = await maybeDockerRun(parsed, args, deps)
    if (docker !== null) return docker
    return await startRun(parsed, deps)
  } catch (error) {
    if (error instanceof RunRefusal) {
      console.error(`agentop run: ${error.message}\n${refusalLine(error.code)}`)
      return RUN_REFUSAL_EXIT[error.code]
    }
    console.error(`${error instanceof Error ? error.message : String(error)}\n\n${usage()}`)
    return 2
  }
}

/**
 * PURE. The first option of this run the container backend does not honour, or null. Dropping one in silence would
 * run something other than what was asked (a host path not bound, a descriptor not passed, a variable missing).
 */
export function dockerUnsupportedOption(options: Pick<RunOptions, 'passFds' | 'roBinds' | 'memoryMax' | 'keepEnv' | 'noNetns' | 'portOffset'>): string | null {
  if (options.roBinds.length) return '--ro-bind'
  if (options.passFds.length) return '--pass-fd'
  if (options.memoryMax !== RUN_MEMORY_MAX) return '--memory-max'
  if (options.keepEnv.length) return '--keep-env'
  if (options.noNetns) return '--no-netns'
  if (options.portOffset !== null) return '--port-offset'
  return null
}

/**
 * DOCKER.AMBIENTES S2: `agentop run --rm -- <cmd>` runs the command in a disposable container when — and only
 * when — the `docker-env` flag is on AND `decideEnvBackend` answers `docker` for this session/project (a person or
 * leader chose it with `agentop env use docker`). Anything else returns `null` and today's namespace run proceeds.
 * The launcher holds the heavy lock (re-entered through `agentop heavy`), never the container: dockerd starts it,
 * so no container process inherits the lock's fd. `--serve` and artefact runs stay on the namespace backend, and so
 * does any run asking for an option the container does not honour (`dockerUnsupportedOption`).
 */
async function maybeDockerRun(options: RunOptions, args: string[], deps: RunDeps): Promise<number | null> {
  if (options.serve || options.artifact !== null || !options.command.length || !featureOn('docker-env')) return null
  const ops = await import('./flows/host-ops')
  const io = await ops.envCliIo()
  const status = await (await import('./env-web')).envStatus({ session: process.env.AGENTOP_MANAGED_ID, project: await io.cwdProject() }, await ops.defaultEnvDeps())
  if (!status.decision.docker) {
    if (status.choice.backend === 'docker' && status.decision.line) console.error(`agentop run: ${status.decision.line}`)
    return null
  }
  const unsupported = dockerUnsupportedOption(options)
  if (unsupported) {
    console.error(`agentop run: ${unsupported} is not available in the Docker container; running in the namespace`)
    return null
  }
  const script = process.argv[1]
  const launcher = script?.endsWith('.ts') || script?.endsWith('.js') ? [process.execPath, script] : [process.execPath]
  if (shouldWrapHeavy({ hasCommand: true, linux: process.platform === 'linux', hasFlock: !!hostWhich('flock'), inside: insideHeavyLock(process.env, (deps.ancestorCmdlines ?? ancestorCmdlines)()) })) {
    const child = spawn(process.execPath, [...launcher.slice(1), 'heavy', '--term-grace', '--', ...launcher, 'run', ...args], { stdio: 'inherit' })
    const forward = (sig: NodeJS.Signals) => { try { child.kill(sig) } catch {} }
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, forward)
    return await new Promise<number>(resolve => { child.once('exit', (code, sig) => resolve(code ?? (sig ? 128 + 15 : 1))); child.once('error', () => resolve(1)) })
  }
  const { runInDocker } = await import('./docker-env/docker-run')
  const out = await runInDocker({ command: options.command, cwd: process.cwd(), ttlSec: parseTtl(options.ttl), dataDir: realDataDir(), env: process.env })
  if (out.ran) { console.log(`exit ${out.code}`); return out.code }
  console.error(`agentop run: ${out.reason}`)
  return out.fallback ? null : out.code
}
