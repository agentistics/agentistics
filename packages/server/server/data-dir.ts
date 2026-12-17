/**
 * data-dir.ts — where this process may WRITE its own state, and the guard that keeps a TEST run
 * out of the owner's real `~/.agentistics`.
 *
 * WHY A GUARD AND NOT DISCIPLINE: a test that forgets ONE injection reaches the real store. It
 * happened: a test called a notifying function without injecting its notifier, the call fell
 * through to the real one, and the owner's bell showed fixture values in the real inbox
 * (`~/.agentistics/notifications.json`). A per-module seam fixes the module somebody noticed
 * and no other. Every persisted path in `config.ts` derives from `AGENTISTICS_DATA_DIR`, so
 * resolving THAT one value under test closes the whole class at once.
 *
 * The rules, in `resolveDataDir` (pure):
 *  - outside a test run, nothing changes: `AGENTISTICS_DIR` or `~/.agentistics`;
 *  - under `bun test` (it sets `NODE_ENV=test`) with no `AGENTISTICS_DIR`, a FRESH temporary
 *    directory per process — and the caller exports it back into `process.env`, so a module that
 *    reads the variable itself (`@agentistics/mcp`'s audit log) and any child process inherit it;
 *  - under test with `AGENTISTICS_DIR` pointing AT the real default, it REFUSES (throws). An
 *    explicit choice that lands on the owner's store is the leak spelled out, not an override.
 */
import { basename, join, resolve } from 'path'

export interface DataDirInputs {
  env: Record<string, string | undefined>
  home: string
  /** The OWNER's home as the account database records it (`os.userInfo().homedir`), which a test
   *  overriding `HOME` does not move. The refusal is about THAT store: a sandbox that sets
   *  `HOME=/tmp/x` and `AGENTISTICS_DIR=/tmp/x/.agentistics` is isolated and must be allowed. */
  ownerHome: string
  /** Creates (and returns) a fresh temporary directory. Injected so the rule stays pure. */
  makeTemp: () => string
}

export interface DataDirResult {
  dir: string
  /** True when the directory was minted for this test process and must be exported to env. */
  isolated: boolean
}

export function underTest(env: Record<string, string | undefined>): boolean {
  return env.NODE_ENV === 'test'
}

/** PURE. The default data directory under a home. The one place outside `config.ts` that spells its folder name. */
export function defaultDataDir(home: string): string {
  return join(home, '.agentistics')
}

export function resolveDataDir({ env, home, ownerHome, makeTemp }: DataDirInputs): DataDirResult {
  const real = defaultDataDir(home)
  const owners = defaultDataDir(ownerHome)
  const explicit = env.AGENTISTICS_DIR
  if (!underTest(env)) return { dir: explicit || real, isolated: false }
  if (explicit !== undefined && explicit !== '') {
    if (ownerHome && resolve(explicit) === resolve(owners)) {
      throw new Error(
        `refusing to run tests against the real data dir ${owners} — unset AGENTISTICS_DIR or point it at a temporary directory`,
      )
    }
    return { dir: explicit, isolated: false }
  }
  return { dir: makeTemp(), isolated: true }
}

// ── the sealed files of Agentistics Cloud ───────────────────────────────────────────────────
// Their names, paths and backup prefixes are built HERE and nowhere else.

export type CloudSealedKind = 'identity' | 'credential' | 'backup' | 'audit' | 'viewers'
export const CLOUD_SEALED_KINDS: readonly CloudSealedKind[] = ['identity', 'credential', 'backup', 'audit', 'viewers']

/** The vault purpose of one record; its file name and backup prefix derive from it. */
export function cloudPurpose<K extends CloudSealedKind>(kind: K): `cloud-${K}` {
  return `cloud-${kind}`
}

export function cloudSealedName(kind: CloudSealedKind): string {
  return `${cloudPurpose(kind)}.sealed`
}

/** The kinds that live under the Cloud machine key (identity, credential, audit): the rest stay behind the vault's data key. */
export const CLOUD_MACHINE_KINDS = ['identity', 'credential', 'audit'] as const satisfies readonly CloudSealedKind[]
export type CloudMachineKind = (typeof CLOUD_MACHINE_KINDS)[number]

/** The sibling of `cloudSealedName(kind)` sealed with the Cloud machine key; the backup prefix below covers it too. */
export function cloudMachineSealedName(kind: CloudMachineKind): string {
  return `${cloudPurpose(kind)}.machine.sealed`
}

/** PURE. Home-relative prefix for the backup plan and the restore hints. The trailing dot covers
 *  the sealed file and its crash leftovers, nothing else. */
export function cloudBackupPrefix(kind: CloudSealedKind): string {
  return `${basename(defaultDataDir(''))}/${cloudPurpose(kind)}.`
}

let processDir: string | undefined

/** `config.ts` hands over the data dir it resolved, once. */
export function rememberDataDir(dir: string): void {
  processDir = dir
}

/** The data dir this process resolved. Needs `config.ts` loaded; never guesses a location. */
export function resolvedDataDir(): string {
  if (processDir === undefined) throw new Error('the data dir is not resolved yet: import config first')
  return processDir
}

/** Home-relative prefix of the consolidated sessions, as a backup manifest names them. */
export const SESSIONS_BACKUP_PREFIX = `${basename(defaultDataDir(''))}/sessions/`

/** Where a Cloud restore puts what it downloads: beside the local backups. */
export function cloudDownloadDir(dir = resolvedDataDir()): string {
  return join(dir, 'backups')
}

export function cloudSealedPath(kind: CloudSealedKind, dir = resolvedDataDir()): string {
  return join(dir, cloudSealedName(kind))
}

export function cloudMachineSealedPath(kind: CloudMachineKind, dir = resolvedDataDir()): string {
  return join(dir, cloudMachineSealedName(kind))
}
