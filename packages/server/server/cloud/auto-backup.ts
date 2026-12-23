/**
 * cloud/auto-backup.ts — what a successful `agentop cloud login` does for the person's backups (PV.9c, spec §4/§5).
 *
 *   first computer   the service makes the backup key HERE (24 words, recovery wrap uploaded, words sealed until the
 *                    person confirms three), the sign-in is the consent for that first destination, the schedule is
 *                    switched to daily 10:00 when it was off, and one backup starts in the background.
 *   second computer  the account already has a key this machine lacks: "waiting for your key" — backups stay on the
 *                    disk, and the words/passkey path is offered.
 *
 * Every side effect is a dependency, so the whole rule is a test and this module reaches no socket or file itself.
 */
import { CLOUD_CAPABILITY, cloudOffers, readCloudCapabilities } from '@agentistics/core'
import type { CloudReply } from './ops'

export interface AutoBackupDeps {
  ask: (req: { op: string } & Record<string, unknown>) => Promise<CloudReply | null>
  out: (line: string) => void
  /** The terminal can be asked something (a TTY). */
  interactive: boolean
  yes?: (question: string) => Promise<boolean>
  /** Reads/writes the person's backup preferences; `write` merges into `backup`. */
  readBackup: () => Promise<{ schedule?: string; toCloud?: unknown; githubMigrationNoticeAt?: string }>
  writeBackup: (patch: Record<string, unknown>) => Promise<void>
  /** Starts ONE backup in the background (never awaited). */
  startBackup: () => void
  /** `owner/repo` of the configured GitHub backup, or null. */
  githubRepo: () => Promise<string | null>
  /** Raises a web notification (best effort). */
  notify?: (code: string, meta: Record<string, unknown>) => void
  /** Shows the words and asks three of them back (the vault gesture is asked by the service). */
  showWords?: () => Promise<number>
}

export type AutoBackupResult = 'created' | 'existing' | 'waiting-for-key' | 'skipped'

const PLAN_LINE: Record<string, string> = { free: 'up to 15 days or 2 GB, whichever comes first', pro: '30 daily + 12 monthly backups, up to 20 GB' }

/**
 * Does the account server offer backups? Absent capabilities (an older server) or an account it did not answer: yes, as
 * before. A list without `backup` (the account page) means no backup and no history: nothing here may be set up or claimed.
 */
export async function accountOffersBackup(ask: AutoBackupDeps['ask']): Promise<boolean> {
  const r = await ask({ op: 'cloud-account' }).catch(() => null)
  const account = r && r.ok ? (r.account as { capabilities?: unknown } | null | undefined) : null
  return !account || cloudOffers(readCloudCapabilities(account.capabilities), CLOUD_CAPABILITY.backup)
}

export async function autoBackupAfterLogin(d: AutoBackupDeps): Promise<AutoBackupResult> {
  // No backup capability: nothing is created, scheduled or said (no "backups to Cloud" line, no consent assumed).
  if (!(await accountOffersBackup(d.ask))) return 'skipped'
  const auto = await d.ask({ op: 'cloud-keys-auto' })
  if (!auto || !auto.ok) {
    d.out(`Backups to Cloud were not set up: ${auto ? String(auto.sentence) : 'the agentop service did not answer'}. Run \`agentop cloud keys status\` to see what is missing.`)
    return 'skipped'
  }
  const outcome = String(auto.outcome)
  const prefs = await d.readBackup()

  // Agenda: only when the person had none. A schedule they chose before is kept (L8).
  const patch: Record<string, unknown> = {}
  if (prefs.schedule === undefined || prefs.schedule === 'off') { patch.schedule = 'daily'; patch.atHour = 10 }
  // A person who turned the Cloud copy off before signing in keeps their choice.
  const off = prefs.toCloud === false || prefs.toCloud === 'off'
  if (!off) patch.toCloud = 'auto'
  if (Object.keys(patch).length) await d.writeBackup(patch)

  if (outcome === 'waiting_for_key') {
    d.out('Unlock your backup key on this computer. Your backups are encrypted with a key only you have.')
    const ways = Number(auto.passkeys ?? 0) > 0 ? 'your recovery passkey (or your 24 words)' : 'your 24 words or a recovery passkey'
    d.out(`Until you unlock it, backups from here stay on this disk only. Run \`agentop cloud keys recover\` and use ${ways}.`)
    d.notify?.('backup.cloud_waiting_for_key', {})
    return 'waiting-for-key'
  }

  if (off) {
    d.out('Backups to Cloud are switched off on this machine (`agentop backup --to auto` turns them on).')
    return outcome === 'created' ? 'created' : 'existing'
  }

  const repo = await d.githubRepo()
  if (repo && !prefs.githubMigrationNoticeAt) {
    const st = await d.ask({ op: 'cloud-keys-status' })
    const plan = String(((st && st.ok ? (st.plan as { id?: unknown } | null) : null)?.id) ?? '')
    d.out(`Your backups now go to Agentistics Cloud${PLAN_LINE[plan] ? ` (${plan} plan: ${PLAN_LINE[plan]})` : ''}. GitHub no longer receives new backups;`)
    d.out(`the ones already in ${repo} stay there and you can restore them anytime. If you sign out of Cloud, GitHub is used again.`)
    d.notify?.('backup.github_migration', { repo })
    await d.writeBackup({ githubMigrationNoticeAt: new Date().toISOString() })
  }

  if (outcome === 'created') {
    d.out('Your backups are already going to Cloud. One thing left: write down your 24 recovery words.')
    d.out('Without them, if you lose this computer, nobody can open these backups — not even us.')
    d.notify?.('backup.cloud_words_unsaved', {})
    if (d.interactive && d.showWords && (await (d.yes ?? (async () => false))('Show your 24 words now?'))) await d.showWords()
    else d.out('Run `agentop cloud keys words` whenever you are ready (it asks for your confirmation first).')
  } else {
    d.out('Backups from this machine go to Cloud.')
  }
  d.startBackup()
  return outcome === 'created' ? 'created' : 'existing'
}
