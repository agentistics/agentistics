/**
 * cloud/backup-mode.ts — PURE: where a backup goes once the person is signed in (PV.9c).
 *
 * The rules live here, once, and are tested by the table in the spec (§5): the CLI, the daemon and the
 * service all ask these functions and never re-derive them.
 *
 *   toCloud        'auto' | 'on' | 'off'. `auto` (also an ABSENT value) is Cloud when there is a live credential,
 *                  the `backup` flow is on and this machine holds the backup key; the person turns it off with
 *                  `--to disk`. A legacy boolean (PV.4c) is read as `on` / `off`.
 *   GitHub         a destination only when the Cloud is not the active one, and never switched on silently
 *                  while the key is merely missing ("waiting for your key": disk only, so the destination
 *                  does not alternate by itself).
 *   consent        a BK born here at sign-in needs no vault gesture; a changed destination or an external BK does.
 *   413            the oldest snapshot of THIS machine goes, never below three of its own.
 */

export type ToCloud = 'auto' | 'on' | 'off'

export function readToCloud(v: unknown): ToCloud {
  if (v === true || v === 'on') return 'on'
  if (v === false || v === 'off') return 'off'
  return 'auto'
}

/** What the service says about this machine and the Cloud (never a secret). */
export interface CloudFacts {
  /** A live credential (the Cloud still accepts this machine). */
  connected: boolean
  /** The `backup` flow is on for this machine (`GET /v1/machine` flows.backup). */
  flowBackup: boolean
  /** This machine holds the backup key. */
  localKey: boolean
  /** The account has a backup key in the Cloud. */
  cloudKey: boolean
}

export type DiskReason = 'off' | 'logged-out' | 'flow-off' | 'waiting-for-key' | 'no-key'

export type Destination = { cloud: true } | { cloud: false; reason: DiskReason }

/** Where the Cloud copy goes. `connected: false` covers logout, a removed machine and an `invalid_grant`. */
export function cloudDestination(toCloud: ToCloud, f: CloudFacts): Destination {
  if (toCloud === 'off') return { cloud: false, reason: 'off' }
  if (!f.connected) return { cloud: false, reason: 'logged-out' }
  if (!f.flowBackup) return { cloud: false, reason: 'flow-off' }
  if (!f.localKey) return { cloud: false, reason: f.cloudKey ? 'waiting-for-key' : 'no-key' }
  return { cloud: true }
}

export interface Destinations {
  disk: true
  cloud: boolean
  /** Whether a SCHEDULED run also sends to GitHub (when it is configured). */
  github: boolean
  reason?: DiskReason
}

/** `backupDestinations(prefs, cloudState, githubConfigured)` of the spec's §5, as a function of its table. */
export function backupDestinations(toCloud: ToCloud, f: CloudFacts, githubConfigured: boolean): Destinations {
  const d = cloudDestination(toCloud, f)
  if (d.cloud) return { disk: true, cloud: true, github: false }
  // Waiting for the key: the GitHub does NOT come back, so the destination never alternates on its own.
  const holdsGithub = d.reason === 'waiting-for-key'
  return { disk: true, cloud: false, github: githubConfigured && !holdsGithub, reason: d.reason }
}

export type Consent = 'none' | 'gesture'

/**
 * Does sending to `dest` need the vault's gesture (`cloud-backup-confirm`)?
 * `origin` says where the BK came from: born on this machine at sign-in, or opened from outside (words, passkey,
 * transfer). `confirmed` is the destination the person already confirmed, or null.
 */
export function consentNeeded(o: { origin: 'born-here' | 'external' | undefined; confirmed: string | null; dest: string }): Consent {
  if (o.confirmed === o.dest) return 'none'
  // The sign-in itself is the consent for the FIRST destination of a key born here.
  if (o.origin === 'born-here' && o.confirmed === null) return 'none'
  return 'gesture'
}

export const SNAPSHOT_FLOOR = 3

export interface OwnSnapshot { id: string; committedAt: string }

/**
 * On a 413 `quota_exceeded`: which of THIS machine's snapshots goes. The oldest, never leaving fewer than
 * `SNAPSHOT_FLOOR` of its own. null = nothing may be removed, so the backup stays on the disk only.
 */
export function oldestToRemove(own: readonly OwnSnapshot[], floor = SNAPSHOT_FLOOR): OwnSnapshot | null {
  if (own.length <= floor) return null
  return [...own].sort((a, b) => a.committedAt.localeCompare(b.committedAt) || a.id.localeCompare(b.id))[0] ?? null
}

export const WORDS_REMINDER_EVERY_MS = 7 * 86_400_000
export const WORDS_MONTHLY_MS = 30 * 86_400_000

export type WordsNotice = 'none' | 'persistent' | 'monthly'

/**
 * The "write down your 24 words" notice. It stays on while the words were not confirmed. The leader's relaxation
 * of R7: with an ACTIVE recovery passkey whose test unlock passed the notice is only a monthly reminder; without
 * it, or when the state is unknown (`undefined`), it stays on.
 */
export function wordsNotice(o: { pending: boolean; passkey?: { active: boolean; tested: boolean } | undefined }): WordsNotice {
  if (!o.pending) return 'none'
  return o.passkey?.active === true && o.passkey.tested === true ? 'monthly' : 'persistent'
}

/**
 * Whether the notification should be raised now. The first one is at once (it is the persistent entry in the web
 * app's bell and the person has just signed in); then every week while the notice is on, every month when a tested
 * recovery passkey backs the words up. The CLI status line is always on, whatever this says.
 */
export function wordsToastDue(o: { notice: WordsNotice; lastToastMs: number | null; nowMs: number }): boolean {
  if (o.notice === 'none') return false
  if (o.lastToastMs === null) return true
  return o.nowMs - o.lastToastMs >= (o.notice === 'monthly' ? WORDS_MONTHLY_MS : WORDS_REMINDER_EVERY_MS)
}
