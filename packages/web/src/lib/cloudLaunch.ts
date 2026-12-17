/**
 * cloudLaunch.ts — the ONE switch behind every Agentistics Cloud entry a person can see.
 *
 * Owner, 2026-12-17: the Cloud is internal until the application is ready, and nothing about it may
 * reach a user before then — no "Run on…" button, no Cloud chip, banner or dialog, no Settings → Cloud
 * section, no backup-destination card. OFF by default; the day the Cloud launches this constant is
 * the one line that flips (tests flip it with `setCloudLaunchedForTests`).
 */
const CLOUD_LAUNCHED = false

let override: boolean | null = null

/** Has the Cloud launched? Every Cloud entry in the UI renders only when this is true. */
export function cloudLaunched(): boolean {
  return override ?? CLOUD_LAUNCHED
}

/** Test seam: force the flag on/off; `null` restores the real value. */
export function setCloudLaunchedForTests(value: boolean | null): void {
  override = value
}
