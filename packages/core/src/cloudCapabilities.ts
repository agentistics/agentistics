/**
 * cloudCapabilities.ts — PURE: what an account server says it offers (`MachineAccount.capabilities`), and how a client
 * reads it. One rule for the server, the web and the CLI.
 *
 * - ABSENT list = an older server: only what already existed (backup, history) is offered. A capability that is NEW
 *   (e.g. `bugreport`) is never inferred from silence.
 * - PRESENT list = exactly what it names, nothing more.
 */

/** The names the Cloud emits. Open set on the wire; these are the ones this app acts on. */
export const CLOUD_CAPABILITY = {
  account: 'account',
  backup: 'backup',
  history: 'history',
  bugreport: 'bugreport',
} as const
export type CloudCapabilityName = (typeof CLOUD_CAPABILITY)[keyof typeof CLOUD_CAPABILITY]

/** What a server that predates the field offered. */
export const LEGACY_CLOUD_CAPABILITIES: readonly string[] = [CLOUD_CAPABILITY.backup, CLOUD_CAPABILITY.history]

/** Does this server offer `name`? `capabilities` is the raw field: undefined = an older server. */
export function cloudOffers(capabilities: readonly string[] | undefined | null, name: string): boolean {
  if (!Array.isArray(capabilities)) return LEGACY_CLOUD_CAPABILITIES.includes(name)
  return capabilities.includes(name)
}

/** The list as a client keeps it: only strings, bounded; `undefined` stays `undefined` (absent is not empty). */
export function readCloudCapabilities(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined
  return raw.filter((x): x is string => typeof x === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(x)).slice(0, 32)
}

/** An ISO time a recovery wait ends, only while it is still in the future; anything else is "none pending". */
export function pendingRecoveryUntil(raw: unknown, nowMs: number): string | null {
  if (typeof raw !== 'string') return null
  const t = Date.parse(raw)
  return Number.isFinite(t) && t > nowMs ? raw : null
}
