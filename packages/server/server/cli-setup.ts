/** The local first-run wizard: the optional server boot offer and the Claude Code hooks hint. */
import { readPreferencesOrExit, writePreferences, archiveModeMigration, type Preferences } from './preferences'
import { enableAutostart } from './autostart'
import { confirm } from './cli-ui'
import { suggestHooksLine } from './cli-hooks'

const ESC = '\x1b'
const D = `${ESC}[2m`
const R = `${ESC}[0m`

/**
 * The recommended first-run choices, applied without asking (the installer's path). There is one
 * metrics mode — `consolidate`, for everybody, so no question is asked — and this only makes the
 * stored value say so: an older `off`/`full` (or the legacy boolean) is moved onto it, and nothing
 * on disk is deleted by that. A backup schedule is deliberately NOT part of it: an absent schedule
 * reads as OFF (backup/schedule.ts).
 */
export async function applyRecommendedDefaults(): Promise<string> {
  const prefs = await readPreferencesOrExit()
  // The installer's path is a completed setup: the first-run wizard must not greet the machine after it.
  const patch: Preferences = { ...archiveModeMigration(prefs) }
  if (prefs.setupDone !== true) patch.setupDone = true
  if (Object.keys(patch).length === 0) return 'metrics are always saved (consolidated) — nothing to change.'
  await writePreferences(patch)
  return 'metrics are always saved (consolidated).'
}

export const SETUP_USAGE = `Usage: agentop setup [--defaults]

Interactive first-run wizard: start on boot, Claude Code hooks hint.
Needs an interactive terminal. Your usage metrics are always saved (consolidated): there is nothing to choose.

Options:
  --defaults   Non-interactive: apply the recommended first-run choices, then exit. Used by install.sh.
  -h, --help   Show this help
`

export async function runSetup(args: string[] = []): Promise<number> {
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write(SETUP_USAGE)
    return 0
  }
  if (args.includes('--defaults')) {
    process.stdout.write(`${await applyRecommendedDefaults()}\n`)
    return 0
  }
  if (!process.stdin.isTTY) {
    process.stderr.write('setup needs an interactive terminal.\n')
    return 1
  }
  if (await confirm('Start the server on boot?', false)) {
    const res = await enableAutostart('server')
    process.stdout.write(`\n  ${res.message.replace(/\n/g, '\n  ')}\n`)
  }
  const line = await suggestHooksLine()
  if (line) process.stdout.write(`\n  ${D}${line}${R}\n`)
  await writePreferences({ setupDone: true })
  return 0
}
