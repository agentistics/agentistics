/**
 * cloud/launch.ts — the server/TUI mirror of `web/src/lib/cloudLaunch.ts`: the ONE switch behind every Cloud
 * entry the terminal or the CLI-fed UI shows.
 *
 * Owner, 2026-12-17: the Cloud is internal until the application is ready; nothing about it may reach a
 * user before then. OFF by default; the day the Cloud launches this and the web constant flip together
 * (`cloudLaunch.mirror.test.ts` fails when only one does). Tests flip it with `setCloudLaunchedForTests`.
 */
export const CLOUD_LAUNCHED = false

let override: boolean | null = null

export function cloudLaunched(): boolean {
  return override ?? CLOUD_LAUNCHED
}

/** Test seam: force the flag on/off; `null` restores the real value. */
export function setCloudLaunchedForTests(value: boolean | null): void {
  override = value
}

/**
 * Whether a CLI/terminal surface may NAME the Cloud: the flag is on, or the person set a Cloud URL themselves
 * (env or preferences). The built-in default account URL never counts — it is not a choice anybody made.
 */
export function cloudVisible(env: Record<string, string | undefined>, prefs: { cloud?: { url?: string } }): boolean {
  return cloudLaunched() || Boolean(env.AGENTISTICS_CLOUD_URL?.trim() || prefs.cloud?.url?.trim())
}
