#!/usr/bin/env bun
/**
 * agentop — AI agent usage dashboard
 *
 * Single entry point for the compiled binary.
 */

/**
 * `agentop tui` is an ALIAS for `agentop start`, resolved here so there is one code path.
 *
 * There used to be a second Ink application behind it — its own shell, its own keyboard, its own
 * help panel — drawing the same five screens the control center's `dashboard` tab draws. Every one
 * of those screens is shared code now (`packages/tui/src/dashboard`), so what the standalone app
 * still owned was a DUPLICATE of the chrome around them: a second set of keys for the same
 * material, and a second place for the two to disagree.
 *
 * It is renamed into `start` rather than given its own branch that opens the control center,
 * because a branch is a copy that starts identical and drifts — a flag added to `start` would have
 * to be remembered here. The dashboard is one keypress away inside the app.
 */
const command = process.argv[2] === 'tui' ? 'start' : process.argv[2]
const args = process.argv.slice(3)

if (command === '__upgrade-ui') {
  const { runUpgradeUi } = await import('../server/upgrade-web.ts')
  process.exit(await runUpgradeUi(args[0] ?? '', args[1] === 'restart', args[2] ?? 'page'))
}

// A shell started by the server can inherit this marker. Only this process's server
// dispatch below may enable it; one-shot CLI readers must never act as the server.
delete process.env.SERVE_STATIC

// `run` must be dispatched before the normal bootstrap: its child receives a fresh HOME and must
// never let this parent read or write the owner's preferences, harness configs, or proc card.
if (command === 'run') {
  const { runRun } = await import('../server/cli-run.ts')
  process.exit(await runRun(args))
}

// RUN.CLI-SERVIDOR-REAL: inside an `agentop run` no CLI verb may reach the real server (47291/47292), and a run
// without --serve has no server of its own to talk to. A no-op outside a run.
{
  const { installThrowawayFetchGuard } = await import('../server/cli-run.ts')
  installThrowawayFetchGuard()
}

// CLI.HELP-AGE: `--help`/`-h` in ANY position of an acting command prints usage and runs nothing — before
// telemetry, preferences, auth, the store or any process action. One guard here, not one per verb
// (server/cli-help-guard.ts; passthrough after `--` and free-text flag values are untouched).
{
  const { guardHelp } = await import('../server/cli-help-guard.ts')
  const usage = guardHelp(command, args)
  if (usage !== null) { console.log(usage); process.exit(0) }
}

// Only the closed-catalogue verb and TTY state; never copy arguments.
if (!command?.startsWith('__') && !['server','run'].includes(command ?? 'start')) {
  const { trackRemote, cliTelemetryEvent, isOwnInvocation } = await import('@agentistics/core')
  const own = isOwnInvocation(command, args, process.env.AGENTISTICS_UPGRADE_LOCK !== undefined)
  const event = own ? undefined : cliTelemetryEvent(command, Boolean(process.stdin.isTTY))
  if (event) void trackRemote(`http://127.0.0.1:${process.env.PORT ?? '47291'}`, event.name, event.surface)
}

// RES.1 — declare this process to the governor. Bun makes its processes non-dumpable, so the
// environment the governor would read (HOME, CLAUDE_PID) is unreadable from outside; the card is how
// it learns who owns this process. Synchronous and tiny; never throws.
{
  const { writeProcCard } = await import('../server/resources/proc-card.ts')
  writeProcCard(command ?? 'start')
}

if (command === '__relay-worker') {
  const { runRelayWorker } = await import('../server/sessions/relay-worker.ts')
  runRelayWorker()
  await new Promise<never>(() => {})
}

// F2.0b — the relay that holds a structured session's child so it outlives `agentop server`
// (`server/sessions/structured-relay.ts`). Internal: started detached by the server, never typed.
// First, before anything writes a file or prints: it is its own long-lived process.
if (command === '__structured-relay') {
  const { runRelay } = await import('../server/sessions/structured-relay.ts')
  if (!args[0]) process.exit(2)
  runRelay(args[0])
  await new Promise<never>(() => {})
}

// `preferences.experimental` → the feature variables, BEFORE any module that reads one loads
// (`JOURNAL_ENABLED` is fixed at import). EVERY subcommand needs it — `agentop provider` reads the
// same variable the server does, and answered "set AGENTISTICS_PROVIDER=1" with the preference on.
// An explicit variable keeps precedence; with the preference off or absent this touches nothing.
// See server/experimental-boot.ts.
{
  const { applyExperimentalFromDisk } = await import('../server/experimental-boot.ts')
  applyExperimentalFromDisk()
}

/**
 * `agentop cloud-runner` — the headless mode of a remote runner (server/remote-runner/main.ts). HIDDEN: it is in no `--help`, no
 * release note and no screen; it is started by a launcher that sets its environment, never typed. Dispatched before the rest so
 * nothing prints or prompts, and it never falls through to the default of an unknown command (the help).
 */
if (command === 'cloud-runner') {
  const { runCloudRunner } = await import('../server/remote-runner/main.ts')
  process.exit(await runCloudRunner(args))
}

/**
 * `agentop mcp` — the agentistics MCP server over stdio, served from inside the binary.
 *
 * Dispatched FIRST and before anything else runs, because stdout is the protocol here: one banner,
 * update notice or help line written to it is a malformed message to the assistant on the other end.
 * It exists because the assistants were registered to run `bun run <repo>/packages/mcp/…ts`, a
 * file only a clone has — so on every installed machine the MCP never started (see
 * `server/mcp-launch.ts`). The await that follows never settles: the transport keeps the process up
 * for as long as the assistant holds stdin, and this file must not fall through to the dispatch
 * below, whose default for an unknown command prints the help to stdout.
 */
if (command === 'mcp') {
  if (process.env.AGENTOP_MCP_WORKER === '1') await import('../../mcp/agentistics-mcp.ts')
  else {
    await import('../../mcp/orphan-guard-boot.ts')
    const { runMcpForwarder } = await import('../server/mcp-forwarder.ts')
    runMcpForwarder()
  }
  await new Promise<never>(() => {})
}

const HELP = `
Usage: agentop [command] [options]

Bare \`agentop\` on a terminal opens the control center (services, setup, logs, help).
Without a terminal it prints this help. \`--help\` always prints it.

Commands:
  start         Same control center as bare agentop (non-interactive: runs like 'server')
  setup         Interactive first-run wizard (history consent, start on boot)
  server        Start the web dashboard + background daemon (non-interactive)
                (--bg detaches it)
  restart       Restart a running mode's service so it picks up new code/config
  status        Show services + health
  tui           Alias for 'start' — the metrics dashboard is its 'dashboard' tab
  watch         Start the background metrics daemon only
  heavy         Run a heavy job (tsc -b, a full test suite, a build) through the machine-wide slot:
                'agentop heavy -- <cmd>' waits its turn, shows its queue position, runs, exits with
                the command's code. Slot 1 is /tmp/agentistics-heavy.lock (the manual flock);
                AGENTISTICS_HEAVY_LOCK_DIR=<existing dir> moves every slot lock there, so an
                isolated run can queue on private slots without taking the real ones
  run           Run a command or throwaway server with isolated HOME, ports and process scope
                ('run --rm'; 'run ls' and 'run stop <name>' manage active throwaways).
                TMPDIR is a short /tmp/agr-<id> (sockets stay under 108 bytes). A command run holds
                the heavy slot and sets AGENTISTICS_HEAVY_JOB=1: nested 'agentop heavy' is a no-op,
                but a raw 'flock /tmp/agentistics-heavy.lock' inside would block — skip it there
  resources     Print the agentop processes on this machine, what each costs, and the alerts
  session       Start / list / attach assistant sessions (tmux-backed; --bg detaches);
                'session ls' prints the cockpit's table of what is running
  task          the delivery board: what each piece of work cost, in how many rounds
                and across how many sessions ('task ls | show | deliver | abandon')
  tasks         review cleanup ('tasks limpar-revisao', dry-run by default)
  hooks         Teach Claude Code to run work in parallel through agentop
                (installs a skill + SessionStart/Stop hooks; explicit, reversible)
  briefing      Install or remove agentistics onboarding skills/instruction blocks
  events        Be told when a session starts waiting, blocks on a permission prompt or
                exits — in an inbox, in another Claude session, and on your desktop
                ('events watch' to subscribe, 'events status' to see who is watching)
  experimental  Turn every experimental feature on or off ('experimental enable|disable|status')
  away          Autonomous mode — sessions decide and proceed without asking permission ('away on|off|status')
  env           Where worker environments run (experimental, 'docker-env' flag): 'env status', 'env use
                docker|namespace', 'env install-hint' (how to install Docker; installs nothing)
  journal       The durable event journal: a read-only look ('journal status') and the
                historical import of this machine's history into it ('journal import')
__ENGINE_VERBS__
  mcp           Serve the agentistics MCP over stdio (what assistants launch; registered
                for you when agentop server starts)
  vault         Secrets at rest: status / init / unlock / lock / enroll / recover / rekey / add-passphrase / reset
                (every secret agentop stores is encrypted — never plain text)
  upgrade       Upgrade agentop to the latest version
  uninstall     Remove agentop (service, shell hook, binary); your data is asked separately
  autostart     Start a mode with the system (systemd user service on Linux)
  check-update  Print a notice if a newer version is available (else silent);
                a release marked [critical] says so louder (auto-install is opt-in)
  clean         List worktrees agentop's projects accumulated, with sizes: merged and clean
                ones, and node_modules untouched for 30 days, are removed on confirmation
                (--yes). Uncommitted work and branches are never touched. --json, --repo <path>.
  doctor        Run the exposure preflight; add --exposed to check against the
                strict public bar before opening a tunnel

Options:
  --help, -h       Show this help message
  --version, -v    Show current version
  --port <n>       Port for the web server (default: 47291)  [server, start]
  --bg             Start detached in the background (logs to ~/.agentistics)  [server only]

Control center:
  agentop            (on a terminal)
  agentop start
    One full-screen application, in the terminal's alternate buffer — it adds nothing to
    your scrollback. Tabs: Services (start/stop/restart this machine or the
    Docker machine; enable a boot service), Setup (the history-preservation consent), Logs, Cheat sheet, Help,
    Contribute. Picking "foreground" closes it and starts the server in this terminal.
    Non-interactive stdin runs like 'agentop server'.

Restart:
  agentop restart [server|watch|machine|--all] [--rebuild] [--cache]
    Restart a running mode so it picks up new code (after an upgrade/pull) or config.
    server/watch bounce the systemd user service; machine restarts its container.
    --all bounces every service currently up (local + machine), non-interactively.
    --rebuild recreates the Docker image/container (machine) instead of just bouncing
    it — use it to pick up new code in Docker deployments (native server: use bun bin / upgrade).
    A --rebuild builds the image from SCRATCH (no Docker cache), so it cannot hand you back the
    image it just replaced. That is slow — several minutes — so:
      --cache      reuse Docker's layer cache instead (the fast path)

Setup:
  agentop setup
    Interactive wizard: the history-preservation consent and the start-on-boot offer.
    The control center's Setup tab asks the same questions.

Claude Code integration:
  agentop hooks <install|uninstall|status> [--hook-only|--skill-only]
    Two things, both explicit and both reversible:
      skill  ~/.claude/skills/agentop-parallel-sessions/SKILL.md — WHAT Claude needs to know
             to split independent work across several assistants and start them with
             \`agentop session batch\`. Loaded by Claude only when the task matches it, so it
             costs nothing on a session that never parallelises.
      hook   a SessionStart entry in ~/.claude/settings.json — FACTS a static file cannot
             hold: which agentop sessions are running now, which one is blocked on a
             permission prompt, which task can be reopened here. Prints nothing when there
             is nothing running.
    A hook infers nothing; it is a shell command on an event. The inference is Claude's,
    reading what the skill teaches and what the hook injected. \`uninstall\` removes exactly
    what \`install\` wrote, and every other key in settings.json is left untouched.

Updates:
  agentop upgrade
    Download the latest binary and restart whatever services are running. Only installs a
    release published for this platform/arch, verifies the download (size, executable magic
    and the new binary's own --version) before swapping it in, keeps the previous binary at
    <binary>.bak and restores it if anything fails. Exits non-zero when the install was
    refused/rolled back or a service could not be restarted onto the new version.
  agentop check-update
    Silent when up to date. Answers from ~/.agentistics/version-cache.json and refreshes it
    in a detached process, so it never delays a shell prompt. An OPTIONAL update prints a
    banner; a CRITICAL update (its GitHub release notes contain a "[critical]" line outside
    code fences) prints a louder one telling you to run \`agentop upgrade\`. Unattended install
    is OPT-IN: set AGENTISTICS_AUTO_UPGRADE=1 to let a critical release install itself in a
    detached background process, logged to ~/.agentistics/auto-upgrade.log.

Autostart:
  agentop autostart <mode> <enable|disable|status>
    mode ∈ { server, watch, machine }
    enable   Register + start the service at boot (also adds a terminal
             update-check hook to ~/.bashrc)
    disable  Stop and remove the service
    status   Show enabled/active state (omit mode to list all)
    Manager: systemd user units on Linux, launchd user agents on macOS, or pm2 anywhere it is
    installed (never chosen by default — it is your process list). None of them needs root, and
    each names the one step it cannot take for you so a reboot really does bring the service
    back: linger on systemd, login-not-boot on launchd, \`pm2 save\` + \`pm2 startup\` on pm2.

Examples:
  agentop start
  agentop setup
  agentop server
  agentop server --port 4000
  agentop restart server
  agentop watch
  agentop upgrade
  agentop check-update
  agentop autostart server enable
  agentop autostart status
  agentop hooks install
  agentop hooks status
`.trim()

/**
 * The help as THIS build prints it: the engine's verbs (`code`, `provider`, `ingest`) are listed by
 * every build, with the engine's own summary where it offers one and `(official build)` where it
 * does not — hiding them would make the documentation lie to a community user.
 */
async function helpText(): Promise<string> {
  const { engineHelpSection } = await import('../server/engine/cli.ts')
  return HELP.replace('__ENGINE_VERBS__', await engineHelpSection())
}

// ---------------------------------------------------------------------------
// Version check (runs in parallel with command startup — non-blocking)
// ---------------------------------------------------------------------------

const _ESC = '\x1b'
const _R   = `${_ESC}[0m`
const _B   = `${_ESC}[1m`
const _Y   = `${_ESC}[33m`
const _AM  = `${_ESC}[38;5;208m`
const _CY  = `${_ESC}[96m`
const _GR  = `${_ESC}[92m`
const _WH  = `${_ESC}[97m`
const _D   = `${_ESC}[2m`

/** Prints the "new version available" banner for a resolved VersionInfo. */
function printUpdateBanner(info: { current: string; latest: string }): void {
  const sep = `${_D}${''.repeat(52)}${_R}`
  process.stdout.write(
    `\n${sep}\n` +
    `  ${_Y}${_B}⚡ New version available!${_R}\n` +
    `${sep}\n` +
    `  ${_D}Current:${_R} ${_WH}v${info.current}${_R}\n` +
    `  ${_D}Latest: ${_R} ${_GR}${_B}v${info.latest}${_R}\n` +
    `${sep}\n` +
    `\n` +
    `  ${_B}Run ${_AM}agentop upgrade${_R}${_B} to update automatically.${_R}\n` +
    `${sep}\n\n`,
  )
}

/**
 * Prints the "critical update is installing itself" notice. Unlike the optional banner
 * this is informational only — there is nothing for the user to run.
 */
function printCriticalUpdateBanner(
  info: { current: string; latest: string },
  s: { updateCriticalTitle: string; updateCriticalInstalling: (v: string) => string; updateCriticalLog: (p: string) => string },
  logPath: string,
): void {
  process.stdout.write(
    `\n  ${_AM}${_B}⚡ ${s.updateCriticalTitle}${_R}\n` +
    `  ${_D}v${info.current} → ${_R}${_GR}${_B}v${info.latest}${_R}\n` +
    `  ${s.updateCriticalInstalling(info.latest)}\n` +
    `  ${_D}${s.updateCriticalLog(logPath)}${_R}\n\n`,
  )
}

/** CLI language: `--lang en|pt`, else preferences.lang, else English. Never throws. */
async function resolveCliLang(): Promise<'en' | 'pt'> {
  const i = process.argv.indexOf('--lang')
  const flag = process.argv[i + 1]
  if (i >= 0 && (flag === 'pt' || flag === 'en')) return flag
  try {
    const { readPreferences } = await import('../server/preferences.ts')
    const prefs = await readPreferences()
    return prefs.lang === 'pt' ? 'pt' : 'en'
  } catch {
    // Deliberately NOT readPreferencesOrExit: this runs before every command, including the one
    // that is about to report the corrupt file. Picking a language must never be what kills the
    // process — the command's own read (readPreferencesOrExit) reports it, in English.
    return 'en'
  }
}

/**
 * Set by the upgrade's verification probe (and honoured everywhere a command would
 * otherwise reach for GitHub): `agentop --version` must answer instantly and offline when
 * the installer runs the freshly downloaded binary to make it identify itself.
 */
function updateChecksDisabled(): boolean {
  return process.env.AGENTISTICS_NO_UPDATE_CHECK === '1'
}

async function checkVersionAndWarn(): Promise<void> {
  if (updateChecksDisabled()) return
  try {
    const { getVersionInfo } = await import('../server/version.ts')
    const info = await getVersionInfo()
    if (!info.hasUpdate) return
    printUpdateBanner(info)
  } catch {
    // Network unavailable — silently skip
  }
}

/**
 * Refreshes the shared on-disk version cache in a DETACHED process and returns immediately.
 * This is what keeps the shell rc hook off the network: `agentop check-update` answers from
 * the cache file, and a slow or failing GitHub call can never delay a prompt.
 */
async function spawnVersionCacheRefresh(): Promise<void> {
  try {
    const { spawn } = await import('node:child_process')
    const script = process.argv[1]
    const fromSource = !!script && (script.endsWith('.ts') || script.endsWith('.js'))
    const argv = fromSource
      ? [script, 'check-update', '--refresh']
      : ['check-update', '--refresh']
    const child = spawn(process.execPath, argv, { detached: true, stdio: 'ignore' })
    child.unref()
  } catch {
    // Can't spawn — the next shell simply tries again.
  }
}

// ---------------------------------------------------------------------------

if (command === '--help' || command === '-h') {
  console.log(await helpText())
  process.exit(0)
}

/**
 * `--port` has to be in the environment BEFORE anything imports `server/config.ts`, which freezes
 * `PORT` at module load. `agentop start --port N` used to set it after `runStart()` had already
 * pulled `cli-start.ts` — and therefore `config.ts` — in, so the control center detected, reported
 * and started a server on 47291 while the flag it was given said otherwise, in silence.
 */
{
  const portIdx = args.indexOf('--port')
  const port = portIdx !== -1 ? args[portIdx + 1] : undefined
  if (port) process.env.PORT = port
}

// Bare `agentop` on a terminal IS the control center — the same screen `agentop start` opens,
// regardless of whether this machine is configured (setup is one of its tabs). Without a TTY it
// still prints HELP: a pipe, a CI job or `agentop | less` must keep answering in text.
if (!command) {
  if (!process.stdin.isTTY) {
    console.log(await helpText())
    process.exit(0)
  }
  // Read the preferences BEFORE the control center opens, and before the alternate screen is
  // entered — a corrupt file must not be silently treated as "nothing configured". The control
  // center would then present this machine as solo and offer to write over a file that still
  // holds its connections. readPreferencesOrExit names the file on stderr and exits non-zero,
  // which it can only do while stdout is still the real terminal.
  const { readPreferencesOrExit } = await import('../server/preferences.ts')
  await readPreferencesOrExit()

  const { runStart } = await import('../server/cli-start.ts')
  const result = await runStart()
  if (result !== 'foreground') process.exit(result)
  // else: fall through to the shared server startup below.
}

if (command === 'setup') {
  const { runSetup } = await import('../server/cli-setup.ts')
  const code = await runSetup(process.argv.slice(3))
  process.exit(code)
}

if (command === 'session') {
  const { runSession } = await import('../server/sessions/cli-session.ts')
  const { cloudCliIo } = await import('../server/vault/client.ts')
  const { readPreferences } = await import('../server/preferences.ts')
  const { resolveLang } = await import('../server/cli-lang.ts')
  const { openBrowser, readLoginEnv } = await import('../server/cloud/login-env.ts')
  const { runAsync } = await import('../server/macos-processes-io.ts')
  const loginEnv = readLoginEnv()
  const code = await runSession(args, {
    ...cloudCliIo(), enabled: async () => (await readPreferences()).cloud?.remoteSessions === true,
    lang: await resolveLang(), cwd: process.cwd(), loginEnv,
    openBrowser: url => openBrowser(url, loginEnv, runAsync), out: line => console.log(line), err: line => console.error(line),
  })
  process.exit(code)
}

// A TOP-LEVEL command, not `session task`: a task outlives every row filed under it, and
// `agentop session task <ref> "<name>"` already means something else — it files ONE row.
if (command === 'task') {
  const { runTask } = await import('../server/sessions/cli-task.ts')
  const code = await runTask(args)
  process.exit(code)
}

// ENTREGA.GARANTIDA S1c: `agentop evidence capture <url> [--out f]` — an API response in the exact shape `api-capture` accepts.
if (command === 'evidence') {
  const { runEvidenceCapture } = await import('../server/delivery/capture.ts')
  process.exit(await runEvidenceCapture(args, { out: s => console.log(s), err: s => console.error(s) }))
}

if (command === 'tasks') {
  if (args[0] !== 'limpar-revisao') { console.error('Usage: agentop tasks limpar-revisao [--json|--out <file>] [--apply <plan.json>]'); process.exit(2) }
  const { runReviewClean } = await import('../server/sessions/review-clean.ts')
  const { withHiddenNativeOutput } = await import('../server/sessions/task-web.ts')
  process.exit(await withHiddenNativeOutput(() => runReviewClean(args.slice(1))))
}

if (command === 'hooks') {
  const { runHooks } = await import('../server/cli-hooks.ts')
  const code = await runHooks(args)
  process.exit(code)
}

if (command === 'briefing') {
  const { installBriefing, uninstallBriefing } = await import('../server/briefing-installer.ts')
  const mode = args[0] === 'uninstall' ? 'uninstall' : args[0] === 'install' ? 'install' : null
  if (!mode) {
    console.error('Usage: agentop briefing <install|uninstall>')
    process.exit(1)
  }
  const home = process.env.HOME ?? process.env.USERPROFILE ?? ''
  const rows = mode === 'install' ? await installBriefing({ home }) : await uninstallBriefing({ home })
  for (const row of rows) console.log(`${row.changed ? (mode === 'install' ? 'updated' : 'removed') : 'unchanged'} ${row.path}`)
  process.exit(0)
}

if (command === 'events') {
  const { runEvents } = await import('../server/cli-events.ts')
  const { withHiddenNativeOutput } = await import('../server/sessions/task-web.ts')
  const code = await withHiddenNativeOutput(() => runEvents(args))
  process.exit(code)
}

if (command === 'away') process.exit(await (await import('../server/cli-away.ts')).runAway(args))

if (command === 'experimental') {
  const { runExperimental } = await import('../server/cli-experimental.ts')
  process.exit(await runExperimental(args))
}

// DOCKER.AMBIENTES S2: `agentop env install` — the fixed dependency verb of the Docker backend (behind `docker-env`).
if (command === 'env' && args[0] === 'install') {
  const { featureOn } = await import('@agentistics/core')
  if (!featureOn('docker-env')) { console.log('docker-env flag: off (agentop experimental enable, or AGENTISTICS_DOCKER_ENV=1)'); process.exit(0) }
  const { envInstall } = await import('../server/docker-env/env-install.ts')
  const { realDataDir } = await import('../server/cli-run.ts')
  const r = await envInstall({ cwd: process.cwd(), dataDir: realDataDir(), env: process.env })
  ;(r.code === 0 ? console.log : console.error)(`agentop env install: ${r.message}`)
  process.exit(r.code)
}
if (command === 'env') process.exit(await (await import('../server/cli-env.ts')).runEnv(args, { io: await (await import('../server/flows/host-ops.ts')).envCliIo() }))

if (command === 'cloud') {
  const { runCloud } = await import('../server/cli-cloud.ts')
  const { cloudCliIo } = await import('../server/vault/client.ts')
  const { readPreferences } = await import('../server/preferences.ts')
  // The process runner (browser sign-in, background backup) is injected here: the cloud modules spawn nothing.
  const { openBrowser, readLoginEnv } = await import('../server/cloud/login-env.ts')
  const { runAsync } = await import('../server/macos-processes-io.ts')
  const { autoBackupAfterLogin } = await import('../server/cloud/auto-backup.ts')
  const { autoBackupIo, githubRepoName } = await import('../server/cloud/auto-backup-io.ts')
  const { writePreferences } = await import('../server/preferences.ts')
  const { readGithubConfig } = await import('../server/backup/github-store.ts')
  const { confirm } = await import('../server/cli-ui.ts')
  const loginEnv = readLoginEnv()
  const io = cloudCliIo()
  const host = { readPreferences, writePreferences, readGithubConfig, run: runAsync, execPath: process.execPath, script: process.argv[1] }
  const cloudDeps: Parameters<typeof runCloud>[1] = { ...io, prefs: readPreferences, loginEnv, openBrowser: (url) => openBrowser(url, loginEnv, runAsync) }
  process.exit(await runCloud(args, {
    ...cloudDeps, githubRepo: () => githubRepoName(readGithubConfig),
    afterLogin: async () => {
      await autoBackupAfterLogin({
        ...autoBackupIo(host, io.ask), out: l => console.log(l), interactive: process.stdin.isTTY === true, yes: q => confirm(q, true),
        showWords: async () => await runCloud(['keys', 'words'], cloudDeps),
      })
    },
  }))
}

if (command === 'journal') process.exit(await (await import('../server/cli-journal.ts')).runJournal(args))

if (command === 'vault') {
  const { runVault } = await import('../server/cli-vault.ts')
  process.exit(await runVault(args))
}

if (command === 'backup') {
  const { runBackupCli } = await import('../server/cli-backup.ts')
  const code = await runBackupCli(args)
  process.exit(code)
}

if (command === 'restore') {
  const { runRestoreCli } = await import('../server/cli-backup.ts')
  const code = await runRestoreCli(args)
  process.exit(code)
}

// FLUXO.ENTREGA-DSL — the delivery verbs (`flow gate|phase|stage run|qa open|merge|…`) are the host's, not the engine's:
// they run against the delivery records in-process, with or without the experimental flows flag.
if (command === 'flow') {
  const delivery = await import('../server/delivery/cli.ts')
  if (delivery.isDeliveryFlowVerb(args)) {
    const { withHiddenNativeOutput } = await import('../server/sessions/task-web.ts')
    // BENCH.FIX C7: the board dry run writes nothing and prints ids and counts only; the scrub would load (and seed) the board.
    process.exit(delivery.isBoardDryRun(args) ? await delivery.runDeliveryCli(args) : await withHiddenNativeOutput(() => delivery.runDeliveryCli(args)))
  }
}

// The engine's verbs — recognised by every build, run by the engine when it offers them, and
// answered in a sentence (exit 2) when it does not (`engine/cli.ts`).
if (command === 'code' || command === 'provider' || command === 'ingest' || command === 'flow' || command === 'book' || command === 'pack') {
  // `agentop code` on a terminal opens the control center on its `code` tab (ES.6h) when the engine offers a typed
  // code host; everything else — a pipe, `ls`, `--help`, an engine without one — is the engine's line mode.
  if (command === 'code') {
    const { opensCockpit, parseCodeLaunch } = await import('../server/code-launch.ts')
    const { nativeExperimentalOn } = await import('../server/native-gate.ts')
    // Gate off: fall through to `runEngineVerb`, which refuses in the sentence this BUILD may say.
    if (opensCockpit(args, { stdin: Boolean(process.stdin.isTTY), stdout: Boolean(process.stdout.isTTY) }) && nativeExperimentalOn()) {
      const { engine, engineStatus, loadEngine } = await import('../server/engine/load.ts')
      await loadEngine()
      const e = engineStatus().present ? engine() : null
      if (e?.codeHost && nativeExperimentalOn()) {
        const parsed = parseCodeLaunch(args)
        if (!parsed.ok) { process.stderr.write(`${parsed.message}\n`); process.exit(2) }
        const { asCodePort } = await import('@agentistics/engine-api')
        // The host's asker is NOT used by the tab (it watches the session and answers `ask` events itself); the engine
        // ignores it in port mode, so this one refuses.
        const handle = await e.codeHost(() => ({ ask: async () => ({ answered: false as const }) }) as never)
        const code = asCodePort(handle)
        if (code) {
          const { readPreferencesOrExit } = await import('../server/preferences.ts')
          await readPreferencesOrExit()
          const { runStart } = await import('../server/cli-start.ts')
          const result = await runStart({ ...parsed.start, code, dispose: () => handle.dispose() })
          process.exit(result === 'foreground' ? 0 : result)
        }
        await handle.dispose().catch(() => {})
      }
    }
  }
  const { runEngineVerb } = await import('../server/engine/cli.ts')
  process.exit(await runEngineVerb(command, args, await resolveCliLang()))
}

if (command === 'heavy') {
  // RES.1 addendum 2 — the heavy-job slot. stderr carries the queue; stdout is the command's.
  const { runHeavy } = await import('../server/resources/heavy-io.ts')
  process.exit(await runHeavy(args, line => process.stderr.write(`${line}\n`)))
}

if (command === 'resources') {
  // RES.1 — the governor's view, read-only: what the server would show at /api/resources.
  const { printResources } = await import('../server/resources/cli-resources.ts')
  process.exit(await printResources(args))
}

if (command === '--version' || command === '-v') {
  const { CURRENT_VERSION, getVersionInfo } = await import('../server/version.ts')
  process.stdout.write(`agentop v${CURRENT_VERSION}\n`)
  // The upgrade's check (`probeBinary` in upgrade.ts, and every older updater: offline flag + a pipe) asks for
  // the version and nothing else, under a time limit. Loading the engine read the machine's whole
  // history of flow runs, and a good download was refused for answering late (2026-12-07).
  // A script that needs the engine line asks for it with `--engine` (older binaries ignore the flag and print it).
  if (updateChecksDisabled() && !process.stdout.isTTY && !args.includes('--engine')) process.exit(0)
  {
    // Which engine this binary carries — the line a release's smoke test can read.
    const { loadEngine } = await import('../server/engine/load.ts')
    const { cliStrings } = await import('../server/cli-i18n.ts')
    process.stdout.write(`${cliStrings('en').engineVersionLine(await loadEngine({ log: () => {} }))}\n`)
  }
  // Opted out of update checks: no GitHub round-trip (nor a check recursing into itself mid-install).
  if (updateChecksDisabled()) process.exit(0)
  const info = await getVersionInfo()
  if (info.hasUpdate) {
    process.stdout.write(
      `${_Y}${_B}⚡ New version available: v${info.latest}${_R}\n` +
      `  Run ${_AM}agentop upgrade${_R} to update.\n`,
    )
  }
  process.exit(0)
}

if (command === 'upgrade' || command === 'update') {
  const { parseUpgradeArgs, UPGRADE_HELP } = await import('../server/upgrade-args.ts')
  const parsed = parseUpgradeArgs(process.argv.slice(3))
  if (parsed.kind === 'help') {
    process.stdout.write(UPGRADE_HELP)
    process.exit(0)
  }
  if (parsed.kind === 'unknown') {
    process.stderr.write(`agentop upgrade: unknown argument "${parsed.arg}" — nothing was upgraded.\n\n${UPGRADE_HELP}`)
    process.exit(2)
  }
  const { runUpgrade } = await import('../server/upgrade.ts')
  // Exit code reflects reality: non-zero when the install was refused/rolled back, or when a
  // running service could not be restarted onto the new version.
  process.exit(await runUpgrade(await resolveCliLang()))
}

// Lightweight boot/terminal update check — prints the banner only when a newer version exists,
// otherwise stays completely silent. This is what the ~/.bashrc hook installed by
// `agentop autostart ... enable` runs on EVERY terminal open, so it must be instant:
//
//   • the verdict is read from the shared on-disk cache (~/.agentistics/version-cache.json),
//     never from a live GitHub call — a slow or dead network cannot delay a prompt;
//   • when that cache is due for a refresh, a DETACHED `agentop check-update --refresh`
//     updates it in the background and this process exits immediately.
//
// Optional updates inform and let the user decide. A CRITICAL release (its GitHub release body
// carries a `[critical]` line, outside code fences) does the same by default but with a louder
// banner; with AGENTISTICS_AUTO_UPGRADE=1 it instead spawns a detached `agentop upgrade` (which
// verifies, backs up, installs and restarts the running services) and returns the terminal
// immediately. Unattended install stays opt-in until the hardened path has been reviewed.
if (command === 'check-update') {
  try {
    const {
      CURRENT_VERSION, getVersionInfo, readVersionCache, cachedVersionInfo, shouldRefreshVersionCache,
    } = await import('../server/version.ts')

    // Hidden: the detached refresh. Does the blocking network call, writes the shared cache,
    // prints nothing. Never spawned recursively (this branch never spawns).
    if (args.includes('--refresh')) {
      await getVersionInfo({ force: true })
      process.exit(0)
    }

    const entry = readVersionCache()
    if (shouldRefreshVersionCache(entry, Date.now(), CURRENT_VERSION)) await spawnVersionCacheRefresh()

    const info = cachedVersionInfo(entry, CURRENT_VERSION)
    // No usable answer yet (first run, or a fresh install whose version the cache predates) →
    // stay silent; the refresh just spawned will have one for the next shell.
    if (!info || !info.hasUpdate) process.exit(0)

    // Unattended install is OPT-IN, not opt-out. The install path is now hardened (arch gate,
    // unique temp file, lock across the whole install, verified download, backup + rollback,
    // surfaced restart failures, failure backoff) but flipping the default is a separate,
    // reviewed change. Until then a critical release gets a loud banner and the user runs it.
    const { autoInstallAllowed } = await import('../server/version.ts')
    const autoAllowed = autoInstallAllowed()
    if (info.critical && autoAllowed) {
      const { startBackgroundUpgrade, AUTO_UPGRADE_LOG } = await import('../server/upgrade.ts')
      const { cliStrings } = await import('../server/cli-i18n.ts')
      const s = cliStrings(await resolveCliLang())
      const started = await startBackgroundUpgrade(info.latest)
      if (started === 'started') printCriticalUpdateBanner(info, s, AUTO_UPGRADE_LOG)
      else if (started === 'in-progress') process.stdout.write(`\n  ${_D}${s.updateCriticalRunning}${_R}\n\n`)
      // No release asset for this platform/arch — never download a binary that cannot run here.
      else if (started === 'unsupported') {
        process.stdout.write(
          `\n  ${_AM}${_B}⚡ ${s.updateCriticalManualTitle}${_R}\n` +
          `  ${_D}v${info.current} → ${_R}${_GR}${_B}v${info.latest}${_R}\n` +
          `  ${s.updateCriticalUnsupported(`${process.platform}/${process.arch}`)}\n\n`,
        )
      }
      // The same version already failed recently → say so once, quietly, instead of
      // re-downloading ~140 MB on every shell that opens.
      else if (started === 'backoff') process.stdout.write(`\n  ${_D}${s.updateCriticalRetryLater}${_R}\n\n`)
      // 'failed' (couldn't spawn) or 'not-installed' (running from a source checkout,
      // where self-replacing the binary is unsafe) → fall back to asking the user.
      else printUpdateBanner(info)
    } else if (info.critical) {
      // Critical but not auto-installing: say so plainly instead of using the ordinary banner,
      // otherwise an urgent release looks like any other optional one.
      const { cliStrings } = await import('../server/cli-i18n.ts')
      const s = cliStrings(await resolveCliLang())
      process.stdout.write(
        `\n  ${_AM}${_B}⚡ ${s.updateCriticalManualTitle}${_R}\n` +
        `  ${_D}v${info.current} → ${_R}${_GR}${_B}v${info.latest}${_R}\n` +
        `  ${s.updateCriticalManualHow('agentop upgrade')}\n\n`,
      )
    } else {
      printUpdateBanner(info)
    }
  } catch {
    // Network unavailable — stay silent
  }
  process.exit(0)
}

// Hidden: the desktop (Windows) uninstaller's goodbye. Same function and switches as `agentop uninstall`; never fails, prints nothing.
if (command === 'telemetry-bye') {
  const { sendByeTelemetry } = await import('../server/telemetry.ts')
  const { readPreferences } = await import('../server/preferences.ts')
  await sendByeTelemetry({ enabled: (await readPreferences().catch(() => ({} as { telemetryEnabled?: boolean }))).telemetryEnabled !== false })
  process.exit(0)
}

if (command === 'uninstall') {
  const { runUninstall } = await import('../server/cli-uninstall.ts')
  process.exit(await runUninstall(process.argv.slice(3)))
}

if (command === 'autostart') {
  const {
    isAutostartMode,
    enableAutostart,
    disableAutostart,
    autostartStatus,
  } = await import('../server/autostart.ts')

  const modeArg = args[0]
  const actionArg = args[1]

  // The unit's ExecCondition — see autostart-plan.ts `portHeldVerdict`.
  if (modeArg === 'guard' && actionArg === 'server') {
    const { guardServerStart } = await import('../server/autostart.ts')
    process.exit(await guardServerStart())
  }

  // `agentop autostart status` (no mode) lists every service.
  if (modeArg === 'status' && !actionArg) {
    const res = await autostartStatus()
    process.stdout.write(res.message + '\n')
    process.exit(res.ok ? 0 : 1)
  }

  if (!modeArg || !isAutostartMode(modeArg)) {
    console.error(`Invalid mode: ${modeArg ?? '(none)'}. Expected one of: server, watch, machine.\n`)
    console.log(await helpText())
    process.exit(1)
  }

  const action = actionArg ?? 'status'
  if (action !== 'enable' && action !== 'disable' && action !== 'status') {
    console.error(`Invalid action: ${action}. Expected one of: enable, disable, status.\n`)
    console.log(await helpText())
    process.exit(1)
  }

  const res =
    action === 'enable'  ? await enableAutostart(modeArg) :
    action === 'disable' ? await disableAutostart(modeArg) :
                           await autostartStatus(modeArg)

  process.stdout.write(res.message + '\n')
  process.exit(res.ok ? 0 : 1)
}

if (command === 'status') {
  const { runStatus } = await import('../server/cli-status.ts')
  process.exit(await runStatus())
}

if (command === 'restart') {
  // `--rebuild` recreates the Docker image/container (machine) instead of just bouncing,
  // from scratch unless `--cache` says otherwise.
  const rebuild = args.includes('--rebuild')
  const { parseRebuildFlags } = await import('../server/rebuild-flags.ts')
  const parsed = parseRebuildFlags(args.filter(a => a !== '--rebuild' && a !== '--all'))
  if (!parsed.ok) {
    const { cliStrings } = await import('../server/cli-i18n.ts')
    const { resolveLang } = await import('../server/cli-lang.ts')
    console.error(cliStrings(await resolveLang()).flagConflict(parsed.conflict[0], parsed.conflict[1]))
    process.exit(1)
  }
  const flags = parsed.flags
  const positional = parsed.rest.filter(a => !a.startsWith('-'))
  const modeArg = positional[0] ?? (args.includes('--all') ? 'all' : 'server')
  // `agentop restart --all [--rebuild]` — bounce (or rebuild) every service currently up.
  if (modeArg === 'all') {
    const { restartAllServices } = await import('../server/cli-start.ts')
    process.exit(await restartAllServices(rebuild, flags))
  }
  const { restartAutostart, isAutostartMode } = await import('../server/autostart.ts')
  if (!isAutostartMode(modeArg)) {
    console.error(`Invalid mode: ${modeArg}. Expected one of: server, watch, machine.\n`)
    process.exit(1)
  }
  // The server is the mode this tool actually starts for you, and it starts it DETACHED, not as a
  // systemd unit — so restarting it cannot assume systemd. `restartNativeServer` restarts whatever
  // is running (and rebuilds first when asked); `watch` has only the unit form.
  if (modeArg === 'server') {
    const { restartNativeServer } = await import('../server/cli-start.ts')
    const r = await restartNativeServer(rebuild, flags)
    process.stdout.write(r.message + '\n')
    process.exit(r.ok ? 0 : 1)
  }
  // --rebuild on a native mode rebuilds + reinstalls the binary from the repo so the restart
  // serves new frontend/code (a plain bounce would keep the old build).
  if (rebuild) {
    const { rebuildNativeBinary } = await import('../server/cli-start.ts')
    const r = await rebuildNativeBinary()
    if (r === 'not-repo') {
      console.error('--rebuild for the native server needs the repo checkout. Run it from the agentistics repo (or `agentop upgrade`).\n')
      process.exit(1)
    }
    if (r === 'failed') { console.error('native rebuild failed.\n'); process.exit(1) }
  }
  const res = await restartAutostart(modeArg)
  process.stdout.write(res.message + '\n')
  process.exit(res.ok ? 0 : 1)
}

// `agentop start` — the control center, same as bare `agentop`. When the user picks "foreground"
// (or stdin isn't a TTY) runStart returns 'foreground' and we fall through to the same in-process
// server startup as `agentop server` below (keeping the Bun.serve alive).
// A contradictory edge configuration refuses to boot, before the control center or anything that
// serves can start (runtime-profile.ts). Never resolved silently in either direction.
if (command === 'server' || command === 'start' || command === 'watch' || !command) {
  const { enforceRuntimeAtBoot } = await import('../server/runtime-boot.ts')
  enforceRuntimeAtBoot()
}

if (command === 'start') {
  const { runStart } = await import('../server/cli-start.ts')
  const result = await runStart()
  if (result !== 'foreground') process.exit(result)
  // else: fall through to the shared server startup below.
}

if (command === 'server' || command === 'start' || !command) {
  // FIRST, before anything is claimed: re-execute with two GC marker threads — see gc-markers.ts for
  // what an idle server paid without it. Same pid, same fds; returns only when it did not happen.
  // `--bg` only detaches a copy that does this itself: re-executing the parent first would be one exec wasted.
  if (command === 'server' && !args.includes('--bg') && !args.includes('--background')) {
    const { reexecWithGcMarkers } = await import('../server/gc-markers.ts')
    await reexecWithGcMarkers()
  }
  // WSL2 CAN HAVE OUR PORTS EXCLUDED BY WINDOWS BEFORE WE EVER BIND THEM. Windows' WinNAT reserves
  // a port range for itself every time the Hyper-V/WSL network stack comes up (reboot, `wsl
  // --shutdown`, Docker or a VPN reconnecting), and it is not the same range twice. When it lands
  // on 47291/47292 the server binds fine INSIDE the VM — reachable over the LAN, over Tailscale —
  // while `localhost` from Windows gets a bare connection refused, with nothing anywhere saying
  // why. This runs BEFORE anything downstream reads PORT/WEB_PORT (the banner below, the MCP
  // bridge, config.ts's own constants) so they all agree on where the server actually ends up; see
  // wsl-ports-io.ts for the read-only detection and wsl-ports.ts for why the parser trusts no
  // locale. A read-only query needs no elevation, so this runs unconditionally on every WSL2 boot
  // — the actual fix (`net stop winnat && net start winnat`) needs an elevated PowerShell and stays
  // a human's decision, never something this process does for them.
  {
    const { resolveWslPorts } = await import('../server/wsl-ports-io.ts')
    const defaultPort = parseInt(process.env.PORT ?? '47291', 10)
    const resolved = resolveWslPorts(defaultPort)
    if (resolved.status === 'resolved') {
      process.env.PORT = String(resolved.port)
      process.env.WEB_PORT = String(resolved.webPort)
      console.log(`\n  ⚠ Windows has excluded port ${defaultPort} (and ${defaultPort + 1}) from WSL2's`)
      console.log(`    localhost forwarding — using ${resolved.port}/${resolved.webPort} instead.`)
      console.log('    Fix on Windows (Admin PowerShell): net stop winnat && net start winnat\n')
    } else if (resolved.status === 'unresolved') {
      console.log(`\n  ⚠ Windows appears to exclude port ${defaultPort} from WSL2's localhost forwarding,`)
      console.log('    and no free replacement turned up nearby — localhost may not reach this server.')
      console.log('    Fix on Windows (Admin PowerShell): net stop winnat && net start winnat\n')
    }
  }

  // `--port` is already in the environment — see the note above the command dispatch. The index is
  // still needed here to forward the flag to a detached copy.
  const portIdx = args.indexOf('--port')
  // THE UNIT OWNS THIS DATA DIR'S SERVER WHEN IT IS INSTALLED (docs/incidents/2026-10-04-server-
  // outside-unit.md). A hand-run `agentop server` / `--bg` here would be a second, unsupervised copy
  // that holds the data dir and leaves the unit failed — so it starts the unit instead and returns.
  if (portIdx === -1) {
    const { serverStartRoute, startServerUnit, serverLogsHint } = await import('../server/server-ownership-io.ts')
    if ((await serverStartRoute()).kind === 'delegate') {
      const r = await startServerUnit()
      if (r.ok) {
        console.log(`\n  agentop-server is installed as a service — ${r.message} instead of a second copy here.`)
        console.log(`  web:  http://localhost:${process.env.WEB_PORT ?? '47292'}`)
        console.log(`  logs: ${(await serverLogsHint()) ?? 'journalctl --user -u agentop-server -f'}`)
        console.log('  (AGENTISTICS_SERVER_FOREGROUND=1 agentop server runs one in this terminal anyway.)\n')
        process.exit(0)
      }
      if (!r.unreachable) {
        console.error(`\n  ✗ ${r.message}\n`)
        process.exit(1)
      }
      // No user manager to ask (WSL before systemd's user instance is up): nothing else can serve
      // now, so this one runs — and the unit takes the data dir back when it starts.
      console.log(`  note: ${r.message} — running here; the agentop-server service takes over when it starts.`)
    }
  }
  // This process is the agentop SERVICE — the vault's only holder (SECRETS.4 §5.2) — and claims it
  // before anything below reads a secret.
  {
    const { becomeVaultHolder } = await import('../server/vault/service.ts')
    becomeVaultHolder()
  }
  // ONE SERVER PER DATA DIR, asked before ANYTHING loads. `index.ts` claims the lock for real, but
  // only after the vault, the watcher daemon and every import of the app have run — so a duplicate
  // start, and a service manager restarting one every five seconds, paid that each time (190 times
  // on 2026-10-03). The probe claims nothing; the claim in index.ts stays the authority.
  {
    const { probeInstanceLock, waitForInstanceFree, SERVICE_LOCK_WAIT } = await import('../server/single-instance.ts')
    const { serverLockFile, AGENTISTICS_DATA_DIR } = await import('../server/config.ts')
    const { startedByServiceManager } = await import('../server/server-ownership.ts')
    // systemd (INVOCATION_ID) OR our LaunchAgent (AGENTISTICS_LAUNCHD=1). Gating on INVOCATION_ID
    // alone made the macOS job exit 75 at once and loop under KeepAlive while a stray served the old
    // version (2026-11-30).
    const byManager = startedByServiceManager(process.env)
    // Started by the service manager while a server OUTSIDE it holds the data dir: take it back when
    // it is provably this data dir's own `agentop server` (it holds our lock, its argv says so, it is
    // in no agentop unit). Waiting it out is what left the unit failed for two hours on 2026-10-04.
    if (byManager) {
      const { reclaimStrayServer } = await import('../server/server-ownership-io.ts')
      const r = await reclaimStrayServer()
      if (r.kind === 'reclaimed') console.log(`[startup] stopped agentop server pid ${r.pid}, which ran outside the service and held ${AGENTISTICS_DATA_DIR}`)
      else if (r.kind === 'failed') console.log(`[startup] agentop server pid ${r.pid} runs outside the service and did not stop (${r.reason}) — waiting for it`)
      else if (r.kind === 'unproven') console.log(`[startup] Cannot safely identify process ${r.pid}; nothing was stopped. Close the server from the terminal that started it, then run agentop doctor --fix.`)
    }
    // Started by the service manager (systemd sets INVOCATION_ID): the SAME bounded wait as index.ts's
    // claim, or this early check would exit 75 before that wait is ever reached. By hand: at once.
    const holder = byManager
      ? await waitForInstanceFree(serverLockFile(), {
          ...SERVICE_LOCK_WAIT,
          onWait: pid => console.log(`[startup] another agentop server (pid ${pid}) holds ${AGENTISTICS_DATA_DIR} — waiting for it to stop (up to 10 min), then starting`),
        })
      : await probeInstanceLock(serverLockFile())
    if (holder !== null) {
      const { EXIT_INSTANCE_HELD } = await import('../server/service-exit.ts')
      const { describeHolder } = await import('../server/single-instance.ts')
      const what = describeHolder(holder)
      console.error(
        `[startup] another agentop server (pid ${holder}${what ? `, running: ${what}` : ''}) is already using ${AGENTISTICS_DATA_DIR} — not starting a second one.\n` +
        '          `agentop doctor` says which one it is and whether it is the service.',
      )
      process.exit(EXIT_INSTANCE_HELD)
    }
  }

  // Background: spawn a detached copy (logging to ~/.agentistics) and return the terminal.
  if (args.includes('--bg') || args.includes('--background')) {
    const { spawn } = await import('node:child_process')
    const { homedir } = await import('node:os')
    const { join } = await import('node:path')
    const log = join(homedir(), '.agentistics', 'agentop-server.log')
    const script = process.argv[1]
    const fromSource = !!script && (script.endsWith('.ts') || script.endsWith('.js'))
    const selfBase = fromSource ? `"${process.execPath}" "${script}"` : `"${process.execPath}"`
    // Re-invoke `server` in the foreground (drop --bg), forwarding --port.
    const fwd = [portIdx !== -1 && args[portIdx + 1] ? `--port ${args[portIdx + 1]}` : '']
      .filter(Boolean).join(' ')
    const cmd = `${selfBase} server ${fwd}`.trim()
    const child = spawn('sh', ['-c', `nohup ${cmd} >> "${log}" 2>&1 &`], { stdio: 'ignore', detached: true })
    child.unref()
    const webPort = parseInt(process.env.WEB_PORT ?? String((parseInt(process.env.PORT ?? '47291', 10)) + 1), 10)
    console.log('\n  started in the background.')
    console.log(`  web:  http://localhost:${webPort}`)
    console.log(`  logs: ${log}\n`)
    process.exit(0)
  }

  process.env.SERVE_STATIC = '1'
  const { bootstrapServer } = await import('../server/server-bootstrap.ts')
  await bootstrapServer()
  // The vault BEFORE the server: open it (migrating any plaintext secret an earlier version left),
  // or say in one line why it cannot be. See vault/boot.ts.
  {
    const { bootVault } = await import('../server/vault/boot.ts')
    await bootVault()
  }
  // Managed onboarding is versioned in agentop's own data directory; harness instruction files
  // receive only the agentistics-owned blocks/skills and are never used as state.
  {
    const { ensureBriefingInstalled } = await import('../server/briefing-installer.ts')
    const { CONTEXT_TOOL_NAMES } = await import('../server/sessions/agentistics-context.ts')
    await ensureBriefingInstalled({ toolNames: CONTEXT_TOOL_NAMES })
  }
  // Server, daemon and version check run in parallel — the daemon and the banner only where they
  // belong (a container is upgraded by its image): daemon-plan.ts.
  const { serverDaemonPlan } = await import('../server/daemon-plan.ts')
  const plan = serverDaemonPlan({ container: process.env.AGENTISTICS_CONTAINER === '1' })
  await Promise.all([
    import('../server/index.ts'),
    plan.watcher ? import('../server/otel-watcher.ts') : null,
    plan.updateBanner ? checkVersionAndWarn() : null,
  ])
} else if (command === 'watch') {
  checkVersionAndWarn() // fire-and-forget
  await import('../server/otel-watcher.ts')
} else if (command === 'clean') {
  const { runClean } = await import('../server/cli-clean.ts')
  await runClean(args)
  // Leave explicitly: a stdin listener or a leftover handle must not keep the command alive.
  process.exit(0)
} else if (command === 'doctor') {
  const { runDoctorCommand: runDoctor } = await import('../server/cli-doctor.ts')
  await runDoctor(args)
} else {
  console.error(`Unknown command: ${command}\n`)
  console.log(await helpText())
  process.exit(1)
}
