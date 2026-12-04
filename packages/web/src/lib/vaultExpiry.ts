import { minutesLeft } from './vaultApi'

/**
 * The auto-lock warning (owner, 2026-10-04; proportional since 2026-12-02): shortly before the vault
 * locks itself the person is ASKED whether to keep it open. Pure half: when to ask, only once per
 * window, and the sentence.
 *
 * "Shortly" is 20% of the lock period, never under 1 minute nor over 5 — and never before half the
 * period has gone by, so a short lock cannot warn right after unlocking. `autoLockInMs` is the
 * server's own countdown (`/api/vault`), which resets on any use of the vault, so `period − countdown`
 * is the time since the last opening/extension, and "already warned" is forgotten the moment the
 * countdown climbs back out of the window. Nothing here ever extends anything: that is a click.
 */
export function warnBeforeMs(periodMs: number): number {
  return Math.min(5 * 60_000, Math.max(60_000, periodMs * 0.2))
}

/** PURE. Is the warning true right now? An unknown period or a vault that is not open says nothing. */
export function warnDue(autoLockInMs: number | null, periodMs: number | null): boolean {
  if (autoLockInMs === null || periodMs === null || autoLockInMs <= 0) return false
  return autoLockInMs <= warnBeforeMs(periodMs) && periodMs - autoLockInMs >= periodMs / 2
}

export interface WarnState { warned: boolean }
export const WARN_INITIAL: WarnState = { warned: false }

export function nextWarn(s: WarnState, autoLockInMs: number | null, periodMs: number | null): { state: WarnState; fire: boolean } {
  // Already due: the lock is about to be reported, so nothing is asked and nothing is forgotten.
  if (autoLockInMs !== null && autoLockInMs <= 0) return { state: s, fire: false }
  if (!warnDue(autoLockInMs, periodMs)) return { state: WARN_INITIAL, fire: false }
  if (s.warned) return { state: s, fire: false }
  return { state: { warned: true }, fire: true }
}

/** PURE. The warning's sentence with the real time left: minutes (rounded up), then seconds. */
export function expiryTitle(autoLockInMs: number, pt: boolean): string {
  // Judged on the rounded seconds, so a hair under a minute reads "1 min", never "60 s".
  const s = Math.max(1, Math.ceil(autoLockInMs / 1000))
  const left = s >= 60 ? `${minutesLeft(s * 1000)} min` : `${s} s`
  return pt ? `Seu cofre tranca em ${left}` : `Your vault locks in ${left}`
}

/** PURE. Is this page served from the machine itself? Off-loopback the browser is a phone/other device,
 *  so the card says "passkey" from the first frame instead of flashing the Windows Hello sentence. */
export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '')
  return h === 'localhost' || h === '::1' || h === '' || /^127(\.\d{1,3}){3}$/.test(h) || h.endsWith('.localhost')
}

/** PURE. The sentence shown while the confirmation is pending. */
export function confirmSentence(phone: boolean, pt: boolean): string {
  return phone ? (pt ? 'Confirme com a passkey do aparelho.' : 'Confirm with this device’s passkey.')
    : (pt ? 'Confirme no Windows Hello.' : 'Confirm with Windows Hello.')
}

/** PURE. The keep-open button's label: stable width, never a bare spinner. */
export function extendLabel(busy: boolean, pt: boolean): string {
  return busy ? (pt ? 'Confirmando…' : 'Confirming…') : (pt ? 'Manter aberto' : 'Keep open')
}
