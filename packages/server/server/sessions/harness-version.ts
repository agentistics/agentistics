import { HERMES_PINNED_COMMIT, hermesManagedDir, parseHarnessVersion } from './harness-install-plan'
import { userSearchPath } from './user-path'
import { homedir } from 'node:os'

const TTL_MS = 30_000
const cache = new Map<string, { at: number; version: string | undefined }>()

/**
 * `<bin> --version`, parsed. Total: a binary that is missing from PATH, hangs or prints junk yields
 * `undefined` — never a throw, because this runs inside `/api/chat-harnesses`, which must still
 * answer. `~/.local/bin` is searched first (where the official installers put things) even when
 * the server was started with a PATH that lacks it. Cached briefly: the Settings page re-polls
 * every few seconds while something is not ready.
 */
export async function readHarnessVersion(bin: string, now = Date.now()): Promise<string | undefined> {
  const hit = cache.get(bin)
  if (hit && now - hit.at < TTL_MS) return hit.version
  let version: string | undefined
  try {
    const env = { ...process.env, PATH: userSearchPath() }
    const proc = Bun.spawn([bin, '--version'], { stdout: 'pipe', stderr: 'ignore', stdin: 'ignore', env })
    const timer = setTimeout(() => proc.kill(), 5_000)
    const output = await new Response(proc.stdout).text().catch(() => '')
    await proc.exited.catch(() => 1)
    clearTimeout(timer)
    version = parseHarnessVersion(output) ?? undefined
  } catch { version = undefined }
  cache.set(bin, { at: now, version })
  return version
}

/** Forget a cached answer — called after an install/update so the badge reads the new version. */
export function forgetHarnessVersion(bin?: string): void {
  if (bin) cache.delete(bin); else cache.clear()
}

/**
 * HERMES, MANAGED — is there an update to offer? agentistics pins ONE commit (`HERMES_PINNED_COMMIT`) and the install
 * script records it in `<managed dir>/pin` as its last step. A managed copy whose pin is not the current one (or has
 * none: an older agentistics installed it) is offered the same pinned reinstall (`planHermesManagedInstall`); a copy
 * installed some other way is not ours to replace, and every other harness keeps its own updater (no update here).
 * PURE over what was read: the managed binary exists, and the pin recorded beside it (or `null`).
 */
export function hermesNeedsUpdate(managedBinExists: boolean, recordedPin: string | null): boolean {
  if (!managedBinExists) return false
  return (recordedPin ?? '').trim() !== HERMES_PINNED_COMMIT
}

export async function hermesUpdateAvailable(home: string = homedir()): Promise<boolean> {
  const dir = hermesManagedDir(home)
  const pin = await Bun.file(`${dir}/pin`).text().catch(() => null)
  return hermesNeedsUpdate(await Bun.file(`${dir}/bin/hermes`).exists(), pin)
}

export async function harnessUpdateAvailable(harness: string, installed: boolean, home?: string): Promise<boolean> {
  return harness === 'hermes' && installed && await hermesUpdateAvailable(home)
}

/**
 * The version an update would install, when one is KNOWN. Hermes is pinned to a commit (`HERMES_PINNED_COMMIT`),
 * and no release number has been verified for that tree (the nearest tag predates it), so it states none: a made-up
 * "v0.10.0" would be worse than the pill saying only the version you are on. Every other harness updates itself.
 */
export function harnessLatestVersion(_harness: string): string | undefined {
  return undefined
}
