/**
 * PURE. ONE guard for `--help` / `-h` in ANY position of an `agentop` command (CLI.HELP-AGE).
 *
 * The delivery verbs (`flow`, `task evidence|stage`) already answered a help token wherever it sat.
 * Every other acting command read it only as the FIRST argument, so `task criteria T met --help`
 * recorded a criterion, `task subtask dismiss T S --help` dismissed a placeholder, `briefing install
 * --help` rewrote harness files and `hooks install --help` edited settings — a person asking "what does
 * this do" got the thing done. A guard per verb would be a copy per verb that drifts; this one runs
 * at the dispatcher (`bin/cli.ts`), BEFORE telemetry, preferences, auth, the store, any file, network
 * or process action — and it prints the usage ITSELF, because importing a verb's module is already an
 * action (the task module consolidates the store as it loads).
 *
 * What it must NOT swallow — help meant for somebody else:
 *   - anything after a bare `--` (a child program's own arguments);
 *   - a token that is the VALUE of a free-text flag (`session claude -p -h`, `--note --help`);
 *   - commands that hand their arguments to another program (`run`, `heavy`, `mcp`, `__*`) and the
 *     ones that already answer a help token anywhere (`flow`, `task evidence|stage`, `doctor`, `cloud`…).
 * `--key --help` / `--subtask -h` are different: an id is never `--help`, so the help wins.
 */

/** Flags whose next token is free text or a mode word the person typed: an exact `-h` there is a VALUE, not a request. */
export const TEXT_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '-p', '--prompt', '--text', '--reason', '--note', '--name', '--label', '--message', '-m', '--detail', '--findings',
  '--comment', '--description', '--title', '--mode', '--model', '--effort', '--cwd', '--task', '--folder',
  '--handoff-file', '--pedido', '--account', '--role', '--notify', '--session', '--attempt',
])

const MORE = '\nRun `agentop --help` for every command.'

/** What each acting command prints for a help request. Absent = not guarded here (it answers help itself or hands it on). */
export const COMMAND_USAGE: Readonly<Record<string, string>> = {
  task: `Usage:
  agentop task [ls] [--json]                          list every task with its rollup
  agentop task show <ref> [--json]                    one task, its attempts side by side
  agentop task deliver <ref> [--json]                 mark it done, and attach the git evidence
  agentop task abandon <ref> [--json]                 mark it given up on
  agentop task criteria <ref> [list|add|edit|met|fail|waive|reopen] [--subtask S] [--key K] [--text T] [--reason R] [--json]
  agentop task subtask dismiss <task> <subtask> [--owner]   dismiss a placeholder the guard sweep restored
  agentop task refile [--apply] [--json]              file workers on the piece they reported on (dry run without --apply)
  agentop task evidence …  |  agentop task stage …    the delivery verbs (their own --help lists them)${MORE}`,
  session: `Usage:
  agentop session <harness> [-p "<prompt>"] [--bg] [--model M] [--effort E] [--cwd D] [--name N] [--task T]
  agentop session <harness> --on <machine> [--cwd D] [--mode plan|ask|accept-edits|bypass]
  agentop session ls | list | attach <id> | kill <id> | rename <id> "label" | note <id> "text" | open | batch | retire | folders | leads | switch-account
  Everything after a bare \`--\` is handed to the harness untouched.${MORE}`,
  hooks: `Usage:
  agentop hooks install    [--hook-only | --skill-only]
  agentop hooks uninstall  [--hook-only | --skill-only]
  agentop hooks status
Teach Claude Code to run work in parallel through agentop; explicit, idempotent, exactly reversible.${MORE}`,
  briefing: `Usage: agentop briefing <install|uninstall>
  install    write the agentistics briefing blocks into every installed harness
  uninstall  remove exactly what install wrote${MORE}`,
  events: `Usage:
  agentop events watch [--task <name>] [--session <id|label>] [--on <states>] [--notify <claude-session>] [--desktop] [--json]
  agentop events unwatch <id> | --all
  agentop events status [--json]
  agentop events tail [-n <count>] [--follow] [--json]
  agentop events run [--once]
  agentop events test [--notify <claude-session>] [--desktop]${MORE}`,
  vault: `Usage: agentop vault <status|init|unlock|lock|enroll|recover|rekey|add-passphrase|reset|…>
  Secrets at rest. Nothing is read or changed by asking for help.${MORE}`,
  journal: `Usage:
  agentop journal status [--json]
  agentop journal import [--harness <id>…] [--from <yyyy-MM-dd>] [--dry-run] [--background] [--json]${MORE}`,
  backup: `Usage:
  agentop backup [--with-archive] [--with-raw] [--harness a,b] [--dest DIR] [--max-bundle MB] [--plan] [--to cloud|disk] [--confirm]
  agentop backup schedule <off|daily|weekly|custom [hours]> | config | status | github <setup|status|install-workflow>
  agentop restore <archive|repository-url> [--repos] [--only <repo>] [--release <tag>] [--from <machine>]${MORE}`,
  restore: `Usage:
  agentop restore <archive|repository-url> [--repos] [--only <repo>] [--release <tag>] [--from <machine>]
  agentop restore github --list <repository-url>
  agentop restore cloud [--list] [--snapshot <id>] [--from <machine id>] [--repos] [--only <repo>]${MORE}`,
  env: `Usage:
  agentop env status [--json] [--session [id]] [--project [key]] [--needs git,…] [--image key]
  agentop env use docker|namespace [--session [id] | --project [key] | --all]
  agentop env install-hint [--os linux|wsl2|macos|windows] [--json]
  agentop env install   (Docker backend: install the dependencies into this session's node_modules volume)${MORE}`,
  experimental: `Usage: agentop experimental <enable|disable|status>
  Turn every experimental feature on or off.${MORE}`,
  away: `Usage: agentop away [status|on|off] [--until …]
  Autonomous mode — sessions decide and proceed without asking permission.${MORE}`,
  tasks: `Usage: agentop tasks limpar-revisao [--json|--out <file>] [--apply <plan.json>]
  Review cleanup; a dry run unless --apply is given.${MORE}`,
  evidence: `Usage: agentop evidence capture <url> [--out <file>]
  Capture an API response in the shape \`api-capture\` evidence accepts.${MORE}`,
  restart: `Usage: agentop restart [server|watch|machine|--all] [--rebuild] [--cache]
  Bounce a service so it picks up new code/config; --rebuild rebuilds first.${MORE}`,
  autostart: `Usage: agentop autostart <server|watch|machine> [enable|disable|status]
       agentop autostart status${MORE}`,
  clean: `Usage: agentop clean [options]
  List the worktrees agentop's projects accumulated, with sizes.${MORE}`,
  status: `Usage: agentop status
  Show services + health.${MORE}`,
  resources: `Usage: agentop resources [--json]
  Print the agentop processes on this machine, what each costs, and the alerts.${MORE}`,
  server: `Usage: agentop server [--bg] [--port N]
  Start the web dashboard + background daemon.${MORE}`,
  start: `Usage: agentop start [--port N]
  Open the control center (non-interactive: runs like 'server').${MORE}`,
  watch: `Usage: agentop watch
  Start the background metrics daemon only.${MORE}`,
  'check-update': `Usage: agentop check-update
  Print a notice if a newer version is available (else silent). Reads a local cache; a refresh runs detached.${MORE}`,
  'telemetry-bye': `Usage: agentop telemetry-bye
  Hidden: the desktop uninstaller's goodbye ping (honours the telemetry switch). Nothing is sent by asking for help.${MORE}`,
}

/** Index of the first help token that is a REQUEST (before `--`, not the value of a free-text flag), or -1. */
export function helpTokenIndex(args: readonly string[]): number {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    if (a === '--') return -1
    if (a === '--help' || a === '-h') {
      if (i > 0 && TEXT_VALUE_FLAGS.has(args[i - 1]!)) continue
      return i
    }
  }
  return -1
}

/** The usage to print for `agentop <command> <args…>` when a help token is somewhere in it, or `null` to run normally. */
export function guardHelp(command: string | undefined, args: readonly string[]): string | null {
  if (!command || !(command in COMMAND_USAGE)) return null
  if (helpTokenIndex(args) === -1) return null
  if (command === 'task' && (args[0] === 'evidence' || args[0] === 'stage')) return null // the delivery CLI answers a help token anywhere
  return COMMAND_USAGE[command]!
}
