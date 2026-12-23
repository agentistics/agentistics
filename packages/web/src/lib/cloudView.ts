/**
 * cloudView.ts — PURE: what the Cloud surfaces (aside footer, top-bar chip, Settings → Cloud, Backup
 * destination, banners) say about `GET /api/cloud/status` (PV.9d). One mapping, so two surfaces can never
 * disagree about whether this machine is signed in, waiting for its key or full.
 *
 * The wire shapes mirror `server/cloud-routes.ts` / `server/cloud/web-login.ts`; the web bundle cannot import them.
 */

import { CLOUD_CAPABILITY, cloudOffers, pendingRecoveryUntil } from '@agentistics/core'

export type ToCloud = 'auto' | 'on' | 'off'
export type LoginPhase = 'browser' | 'code' | 'connected' | 'denied' | 'expired' | 'failed'

export interface CloudLogin {
  id: string
  phase: LoginPhase
  startedAt: number
  expiresAt: number
  hintAt?: number
  authorizationUrl?: string
  userCode?: string
  verificationUri?: string
  verificationUriComplete?: string
  reason?: 'remote' | 'ssh' | 'headless' | 'unavailable' | 'asked'
  sentence?: string
}

export interface CloudStatus {
  configured: boolean
  configError?: string
  connected: boolean
  cloudUrl?: string
  pairAgain?: string
  problem?: string
  machine?: { id: string; name: string; os: string | null; pairedAt: string; flows: Record<string, boolean> }
  plan?: { id: string; usedBytes: number | null; quotaBytes: number | null }
  key?: { local: boolean; cloud: boolean; waitingForKey: boolean; wordsPending: boolean; wordsToastAt: string | null; unconfirmed: boolean }
  backup: { toCloud: ToCloud; schedule: string; atHour: number | null; lastAt: string | null; cloudActive: boolean; reason: string | null; githubRepo: string | null }
  account?: { email: string | null; signInMethods: string[]; capabilities?: string[]; recoveryPendingUntil?: string | null }
  computers: { id: string; name: string; os: string | null; lastBackupAt: string | null; thisMachine: boolean }[]
  manageUrl?: string
  paired: { id: string; name: string; os: string | null; at: string }[]
  login: CloudLogin | null
  remote: boolean
}

type L = 'pt' | 'en'
const t = (l: L, pt: string, en: string) => (l === 'pt' ? pt : en)

// ── single source: the switch and the destination are one value ────────────────────────────

/** Settings → Cloud's "Cloud backup" switch is a view of `backup.toCloud`. */
export const switchOn = (toCloud: ToCloud): boolean => toCloud !== 'off'
/** What turning that switch writes: on = automatic, off = disk only. */
export const switchValue = (on: boolean): ToCloud => (on ? 'auto' : 'off')

export const DESTINATIONS: ToCloud[] = ['auto', 'on', 'off']

/**
 * Does the account server offer Cloud backup (and the history that rides on it)? Absent capabilities = an older server =
 * yes, as before; a list without `backup` = the account page alone: no backup, no history, no words about either.
 * Before sign-in nothing is known, so nothing is withdrawn.
 */
export const backupOffered = (s: Pick<CloudStatus, 'connected' | 'account'> | null): boolean =>
  !s || !s.connected || !s.account || cloudOffers(s.account.capabilities, CLOUD_CAPABILITY.backup)

/**
 * The sign-in dialog's title for a step. A signed-in account server without backups is "your account", not
 * "Cloud": the product name is only used where the backup service is on offer.
 */
export function signInDialogTitle(step: string, s: Pick<CloudStatus, 'connected' | 'account'> | null, pt: boolean): string {
  if (step === 'code') return pt ? 'Entrar com um código' : 'Sign in with a code'
  if (step === 'connected') {
    return backupOffered(s) ? (pt ? 'Conectado à Cloud' : 'Signed in to Cloud') : (pt ? 'Conectado à sua conta' : 'Signed in to your account')
  }
  if (step === 'denied' || step === 'expired' || step === 'failed') return pt ? 'Não foi possível entrar' : 'Sign-in did not finish'
  return pt ? 'Entrar na Cloud' : 'Sign in to Cloud'
}

/** ISO time a pending account-recovery wait ends, only while still ahead of now. */
export const recoveryUntil = (s: Pick<CloudStatus, 'connected' | 'account'> | null, nowMs: number): string | null =>
  s?.connected ? pendingRecoveryUntil(s.account?.recoveryPendingUntil, nowMs) : null

/**
 * The account page's waitlist question (`<account origin>/lista`). Only an account server has that page, and only it
 * states `capabilities`: an older Cloud (no list) is never sent to a `/lista` it does not serve.
 */
export function waitlistUrl(s: Pick<CloudStatus, 'cloudUrl' | 'account'> | null): string | null {
  return s?.cloudUrl && Array.isArray(s.account?.capabilities) ? `${s.cloudUrl.replace(/\/+$/, '')}/lista` : null
}

/** "Cloud" (explicit) needs a signed-in machine; the others are always choosable. */
export const destinationDisabled = (v: ToCloud, s: Pick<CloudStatus, 'connected' | 'account'>): boolean => v === 'on' && (!s.connected || !backupOffered(s))

export function destinationLabel(v: ToCloud, l: L): string {
  return v === 'auto' ? t(l, 'Automático', 'Automatic') : v === 'on' ? 'Cloud' : t(l, 'Só no disco', 'This disk only')
}

/** The line under the radios: where backups go right now. */
export function currentDestination(s: CloudStatus, l: L): string {
  const disk = t(l, 'disco', 'disk')
  if (!backupOffered(s)) return s.backup.githubRepo ? `GitHub + ${disk}` : t(l, 'Só no disco', 'This disk only')
  if (s.backup.cloudActive) return `Cloud + ${disk}`
  if (s.backup.reason === 'waiting-for-key') return t(l, 'Só no disco (a Cloud espera a sua chave)', 'This disk only (Cloud is waiting for your key)')
  if (s.backup.githubRepo && s.backup.reason !== 'off') return `GitHub + ${disk}`
  if (s.backup.githubRepo) return `GitHub + ${disk}`
  return t(l, 'Só no disco', 'This disk only')
}

/** GitHub is what runs only when Cloud is not the active destination. */
export const githubIdle = (s: CloudStatus): boolean => s.backup.githubRepo !== null && (s.backup.cloudActive || s.backup.reason === 'waiting-for-key')

// ── plan and storage ───────────────────────────────────────────────────────────────────────

export const planName = (id: string): string => (id === 'pro' ? 'Pro' : id === 'free' ? 'Free' : id)

export function retentionText(id: string, l: L): string {
  if (id === 'pro') return t(l, '30 diários + 12 mensais, até 20 GB', '30 daily + 12 monthly, up to 20 GB')
  if (id === 'free') return t(l, 'até 15 dias ou 2 GB, o que vier primeiro', 'up to 15 days or 2 GB, whichever comes first')
  return ''
}

export function bytesText(n: number | null | undefined, l: L): string {
  if (n === null || n === undefined || !Number.isFinite(n) || n < 0) return '—'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let v = n
  let i = 0
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++ }
  const s = v >= 10 || i === 0 ? String(Math.round(v)) : v.toFixed(1)
  return `${l === 'pt' ? s.replace('.', ',') : s} ${units[i]}`
}

/** 0..1, or null when the Cloud did not say (never a confident 0). */
export function usageFraction(plan: CloudStatus['plan']): number | null {
  if (!plan || plan.usedBytes === null || plan.quotaBytes === null || !(plan.quotaBytes > 0)) return null
  return Math.min(1, Math.max(0, plan.usedBytes / plan.quotaBytes))
}

export const isFull = (s: CloudStatus): boolean => s.connected && (usageFraction(s.plan) ?? 0) >= 0.99

// ── the one state every surface reads ──────────────────────────────────────────────────────

export type CloudState = 'hidden' | 'signing-in' | 'signed-out' | 'connected' | 'waiting-for-key' | 'full' | 'unknown'

export function cloudState(s: CloudStatus | null): CloudState {
  if (!s) return 'hidden'
  if (!s.configured) return 'hidden'
  if (s.login && (s.login.phase === 'browser' || s.login.phase === 'code')) return 'signing-in'
  if (!s.connected) return s.problem ? 'unknown' : 'signed-out'
  if (!backupOffered(s)) return 'connected'
  if (s.key?.waitingForKey) return 'waiting-for-key'
  if (isFull(s)) return 'full'
  return 'connected'
}

export type ChipTone = 'accent' | 'ok' | 'warn' | 'danger' | 'muted'

export function chipFor(s: CloudStatus | null, l: L): { label: string; tone: ChipTone } | null {
  switch (cloudState(s)) {
    case 'hidden': return null
    case 'signing-in': return { label: t(l, 'Entrando…', 'Signing in…'), tone: 'accent' }
    case 'signed-out': return { label: t(l, 'Entrar na Cloud', 'Sign in to Cloud'), tone: 'accent' }
    case 'waiting-for-key': return { label: t(l, 'Cloud · falta a chave', 'Cloud · key needed'), tone: 'warn' }
    case 'full': return { label: t(l, 'Cloud cheia', 'Cloud full'), tone: 'danger' }
    case 'unknown': return { label: 'Cloud', tone: 'muted' }
    case 'connected': return { label: 'Cloud', tone: 'ok' }
  }
}

export function backupStateWord(s: CloudStatus, l: L): { text: string; tone: ChipTone } {
  if (!backupOffered(s)) return { text: t(l, 'conta conectada', 'account connected'), tone: 'ok' }
  if (s.key?.waitingForKey) return { text: t(l, 'esperando chave', 'waiting for key'), tone: 'warn' }
  if (isFull(s)) return { text: t(l, 'cheia', 'full'), tone: 'danger' }
  if (s.backup.cloudActive) return { text: t(l, 'backup ativo', 'backup on'), tone: 'ok' }
  return { text: t(l, 'backup no disco', 'backup on disk'), tone: 'muted' }
}

/** The signed-out footer's line about where backups are. */
export function signedOutBackupLine(s: CloudStatus, l: L): string {
  return s.backup.githubRepo
    ? t(l, `Backups no GitHub (${s.backup.githubRepo}) e no disco.`, `Backups on GitHub (${s.backup.githubRepo}) and this disk.`)
    : t(l, 'Backup só neste computador (disco).', 'Backups on this computer only (disk).')
}

export function scheduleText(s: CloudStatus, l: L): string {
  if (s.backup.schedule === 'off') return t(l, 'sem agenda', 'no schedule')
  const at = s.backup.atHour === null ? '' : t(l, ` às ${s.backup.atHour}h`, ` at ${s.backup.atHour}:00`)
  if (s.backup.schedule === 'daily') return t(l, `diário${at}`, `daily${at}`)
  if (s.backup.schedule === 'weekly') return t(l, `semanal${at}`, `weekly${at}`)
  return t(l, 'agenda personalizada', 'custom schedule')
}

const METHOD_LABEL: Record<string, string> = { github: 'GitHub', google: 'Google', email: 'e-mail' }

/** "Connected via GitHub", or nothing when the Cloud did not say. */
export function signInMethodsText(methods: readonly string[], l: L): string {
  if (!methods.length) return ''
  return `${t(l, 'Conectado via ', 'Signed in with ')}${methods.map((m) => METHOD_LABEL[m] ?? m).join(', ')}`
}

/** The name the account goes by on screen: its e-mail, else the plain "signed in" words. */
export const accountTitle = (s: CloudStatus, l: L): string => s.account?.email ?? (backupOffered(s) ? t(l, 'Conectado à Cloud', 'Signed in to Cloud') : t(l, 'Conectado à sua conta', 'Signed in to your account'))

/** The "Cloud backup" switch: on only when this machine sends AND its backup consent is on. */
export const backupSwitchOn = (s: CloudStatus): boolean => switchOn(s.backup.toCloud) && s.machine?.flows.backup !== false

export const OS_LABEL: Record<string, string> = { linux: 'Linux', macos: 'macOS', windows: 'Windows', wsl: 'Linux (WSL)', other: '' }

// ── banners ────────────────────────────────────────────────────────────────────────────────

/** What the person has put away (stored with their other choices). */
export interface CloudNotices {
  /** "Remind me later" on the 24 words: when, and the reminder that had been raised by then. */
  wordsLater?: { at: number; toastAt: string | null }
  /** The one-time GitHub migration notice was closed. */
  migrationClosed?: boolean
  /** "That was me" on a new computer. */
  seenComputers?: string[]
}

export function readCloudNotices(raw: unknown): CloudNotices {
  if (!raw || typeof raw !== 'object') return {}
  const r = raw as Record<string, unknown>
  const w = r.wordsLater as Record<string, unknown> | undefined
  return {
    ...(w && typeof w.at === 'number' ? { wordsLater: { at: w.at, toastAt: typeof w.toastAt === 'string' ? w.toastAt : null } } : {}),
    ...(r.migrationClosed === true ? { migrationClosed: true } : {}),
    ...(Array.isArray(r.seenComputers) ? { seenComputers: r.seenComputers.filter((x): x is string => typeof x === 'string').slice(-100) } : {}),
  }
}

export const WORDS_SNOOZE_MS = 7 * 86_400_000

/** "Remind me later" hides the banner for 7 days or until the next reminder is raised, whichever first. */
export function wordsBannerVisible(s: CloudStatus | null, n: CloudNotices, nowMs: number): boolean {
  if (!s?.connected || !s.key?.wordsPending) return false
  const later = n.wordsLater
  if (!later) return true
  if (nowMs - later.at >= WORDS_SNOOZE_MS) return true
  return s.key.wordsToastAt !== later.toastAt
}

export type CloudBannerKind = 'recovery' | 'words' | 'key' | 'full' | 'migration' | 'left' | 'newpc'

/** Every banner to draw, most urgent first. */
export function banners(s: CloudStatus | null, n: CloudNotices, nowMs: number): CloudBannerKind[] {
  if (!s || !s.configured) return []
  const out: CloudBannerKind[] = []
  if (!s.connected) {
    if (s.pairAgain) out.push('left')
    return out
  }
  if (recoveryUntil(s, nowMs) !== null) out.push('recovery')
  if (newComputers(s, n).length) out.push('newpc')
  if (!backupOffered(s)) return out
  if (s.key?.waitingForKey) out.push('key')
  if (isFull(s)) out.push('full')
  if (wordsBannerVisible(s, n, nowMs)) out.push('words')
  if (s.backup.cloudActive && s.backup.githubRepo && !n.migrationClosed) out.push('migration')
  return out
}

export const newComputers = (s: CloudStatus, n: CloudNotices) => s.paired.filter((c) => !(n.seenComputers ?? []).includes(c.id))

// ── sign-in dialog ─────────────────────────────────────────────────────────────────────────

export type SignInStep = 'opening' | 'waiting' | 'code' | 'denied' | 'expired' | 'failed' | 'connected'

/** "Opening your browser" becomes "[Open again] [Use a code]" after the service's hint time. */
export function signInStep(login: CloudLogin, nowMs: number): SignInStep {
  if (login.phase === 'browser') return login.hintAt !== undefined && nowMs >= login.hintAt ? 'waiting' : 'opening'
  return login.phase
}

export function countdown(expiresAt: number, nowMs: number): string {
  const s = Math.max(0, Math.round((expiresAt - nowMs) / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** "KQ7M2XRP" is read off a screen in two halves. */
export const prettyCode = (c: string): string => (/^[A-Z0-9]{8}$/.test(c) ? `${c.slice(0, 4)}-${c.slice(4)}` : c)
