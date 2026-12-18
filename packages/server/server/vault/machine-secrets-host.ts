/**
 * vault/machine-secrets-host.ts — the real host wiring of `machineSecrets` (engine-api 1.23): where the machine key
 * lives (`<vault>/machine`, inside the vault directory so the backup plan's `.agentistics/vault` exclusion covers it),
 * which silent protectors may hold it, and where the weaker file mode reads the machine id from.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { EngineMachineSecrets } from '@agentistics/engine-api'
import { createCloudMachineKeyOnDisk, createMachineSecrets, removeEmptyDir } from './machine-secrets'
import { scrubFile } from '@agentistics/vault'
import { resolvedDataDir } from '../data-dir'
import { CLOUD_MK_DIR, CLOUD_MK_NAMING, type CloudMachineKey } from './cloud-machine-key'
import { REVERT_SENTENCES, confirmPass, migratePass, revertPass, type MigrateDeps, type RevertResult } from './cloud-machine-migrate'
import { ADMIN_SENTENCES, finishRotationPass, forgetPass, rotatePass, type AdminDeps, type AdminResult } from './cloud-machine-admin'
import {
  machineProtectorCandidates, openBytes, registerVaultMigrator, sealBytes, secretFs, vaultAudit, vaultDir, vaultIsOpen, vaultLang, withMigrationLock, writeSealedBytes,
} from './service'

/** The machine id of this host (Linux), or `null` when there is none to bind the weaker mode to. */
export function readMachineId(read: (p: string) => string = p => readFileSync(p, 'utf8')): string | null {
  for (const f of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
    try { const v = read(f).trim(); if (/^[0-9a-f]{16,64}$/i.test(v)) return v } catch { /* next */ }
  }
  return null
}

let cached: { dir: string; ms: ReturnType<typeof createMachineSecrets> } | null = null

export function engineMachineSecrets(): EngineMachineSecrets {
  const dir = join(vaultDir(), 'machine')
  if (cached?.dir !== dir) {
    cached?.ms.dispose()
    cached = { dir, ms: createMachineSecrets({ dir, protectors: () => machineProtectorCandidates(dir), machineId: () => readMachineId(), lang: vaultLang }) }
  }
  return cached.ms
}

let cloudCached: { dir: string; mk: CloudMachineKey } | null = null

/** The Cloud's machine key: `<vault>/cloud-machine`, the silent protectors of this platform, one per process. */
export function cloudMachineKey(): CloudMachineKey {
  const dir = join(vaultDir(), CLOUD_MK_DIR)
  if (cloudCached?.dir !== dir) {
    cloudCached?.mk.dispose()
    cloudCached = { dir, mk: createCloudMachineKeyOnDisk({ dir, protectors: (naming, d) => machineProtectorCandidates(d, naming), lang: vaultLang }) }
  }
  return cloudCached.mk
}

// ── CV.6-b S4: the move of the Cloud connection to the machine key (logic in `cloud-machine-migrate.ts`) ────────────────────

/** The real disk (the vault's own `secretFs`), the real vault and the real audit, in the shape the migration asks for. */
export function defaultMigrateDeps(): MigrateDeps {
  const mkDir = join(vaultDir(), CLOUD_MK_DIR)
  return {
    io: {
      lstat: p => secretFs().lstat(p),
      read: p => secretFs().readFile(p),
      readdir: p => secretFs().readdir(p),
      put: (p, bytes) => writeSealedBytes(p, bytes),
      scrub: p => scrubFile(secretFs(), p),
    },
    dataDir: resolvedDataDir(), mkDir, mk: cloudMachineKey(), vaultOpen: vaultIsOpen,
    sealLegacy: (purpose, plaintext) => sealBytes(purpose, purpose, plaintext),
    openLegacy: async (purpose, sealed) => { const r = await openBytes(purpose, purpose, sealed); return r.ok ? { ok: true, plaintext: r.plaintext } : { ok: false } },
    protectors: () => machineProtectorCandidates(mkDir, CLOUD_MK_NAMING),
    audit: (type, code) => vaultAudit(code ? { type, code } : { type }),
    lang: vaultLang,
    now: () => new Date().toISOString(),
  }
}

// ── CV.6-b S9: forget this computer, renew the key (logic in `cloud-machine-admin.ts`) ─────────────────────────────────────

/** The migration's deps plus what a rotation needs to make a SECOND key beside the live one and to clean up after it. */
export function defaultAdminDeps(): AdminDeps {
  const base = defaultMigrateDeps()
  return {
    ...base,
    newKey: dir => createCloudMachineKeyOnDisk({ dir, protectors: (naming, d) => machineProtectorCandidates(d, naming), lang: vaultLang }),
    protectorsAt: dir => machineProtectorCandidates(dir, CLOUD_MK_NAMING),
    removeDir: removeEmptyDir,
  }
}

const BUSY: AdminResult = { ok: false, code: 'busy', sentence: ADMIN_SENTENCES.busy.en }
const busy = (d: AdminDeps): AdminResult => ({ ...BUSY, sentence: ADMIN_SENTENCES.busy[d.lang()] })

/** `agentop cloud logout --forget` / Settings: everything of this computer's Cloud connection goes, the keystore entry last. Works with the Cloud unreachable, the vault locked and the key lost. */
export async function forgetCloudMachine(d: AdminDeps = defaultAdminDeps()): Promise<AdminResult> {
  return (await withMigrationLock(() => forgetPass(d))) ?? busy(d)
}

/** `agentop cloud machine-key rotate`: a new key, the three files re-sealed under it, the old entry removed last. */
export async function rotateCloudMachineKey(d: AdminDeps = defaultAdminDeps()): Promise<AdminResult> {
  return (await withMigrationLock(() => rotatePass(d))) ?? busy(d)
}

/** The shape `cloud/ops.ts` takes (it imports nothing from the vault): the three machine-key gestures. */
export function cloudMachineAdmin(): { forget(): Promise<AdminResult>; rotate(): Promise<AdminResult>; revert(): Promise<AdminResult> } {
  return {
    forget: () => forgetCloudMachine(),
    rotate: () => rotateCloudMachineKey(),
    revert: () => revertCloudMachineKey(),
  }
}

/** The default deps carry the admin members; a test's plain MigrateDeps does not. */
const isAdminDeps = (d: MigrateDeps): d is AdminDeps => 'newKey' in d && 'protectorsAt' in d && 'removeDir' in d

/** Service start, vault open or not: the confirmation needs only the key. Holds the migration lock; `false` when another process holds it. */
export async function confirmCloudMachineMigration(d?: MigrateDeps): Promise<boolean> {
  try {
    const r = await withMigrationLock(async () => {
      // a rotation a crash interrupted is settled first: the confirmation reads the live key
      const dd = d ?? defaultAdminDeps()
      if (isAdminDeps(dd)) await finishRotationPass(dd)
      return confirmPass(dd)
    })
    return r?.confirmed === true
  } catch { return false }
}

/** The explicit gesture (`agentop cloud machine-key revert`, Settings › Vault — S7/S9): under the migration lock. */
export async function revertCloudMachineKey(d?: MigrateDeps): Promise<RevertResult> {
  const dd = d ?? defaultAdminDeps()
  const r = await withMigrationLock(async () => {
    if (isAdminDeps(dd)) await finishRotationPass(dd)
    return revertPass(dd)
  })
  return r ?? { ok: false, code: 'busy', sentence: REVERT_SENTENCES.busy[dd.lang()] }
}

/**
 * The registered migrator's step, run by `runMigrations` (vault open, `migrate.lock` held): the confirmation FIRST (this may
 * be a later process than the one that staged), then the pass. Neither creates the machine key — that is the person's
 * pairing/unlock gesture; the pass only looks, and stages on the first run after the key exists.
 */
export async function runCloudMkMigration(d: MigrateDeps): Promise<void> {
  if ('newKey' in d) await finishRotationPass(d as AdminDeps)
  await confirmPass(d)
  await migratePass(d)
}

registerVaultMigrator({
  id: 'cloud-machine-key',
  // Nothing here is plaintext: this pass moves sealed files between two keys, so it never counts as a pending secret.
  async pending() { return 0 },
  async run() {
    await runCloudMkMigration(defaultAdminDeps())
    return { migrated: 0, lines: [] }
  },
})
