/**
 * vault/machine-secrets.ts — engine-api 1.23 `machineSecrets`: secrets sealed to THIS MACHINE, usable with the vault locked.
 *
 * The vault (`engine-secrets.ts`) is the right home for values handed to models during a session: it locks, and a
 * person unlocks it. A model-provider key is different — it has to work every time, unattended — yet it must still be
 * encrypted at rest and never printed. So an engine's unattended keys are sealed under a MACHINE KEY (MK): 32 random
 * bytes, wrapped by the platform's SILENT protector (macOS Keychain, Windows DPAPI also from WSL, Secret Service,
 * systemd-creds — the same adapters the vault uses, never a presence one), stored in `<vault>/machine/machine.json`
 * and never by the vault's own data key. The vault's lock state is not consulted anywhere in this file.
 *
 * The machinery is `machine-keyring.ts` (generic, with the policy knobs); this file is the ENGINE's instance of it with
 * today's defaults and nothing else: the weaker file mode allowed, a `denied` protector counted as lost, an explicit
 * `seal` after a loss starting a new key, the vault's own protector entry names, and only `engine/…` purposes. It is
 * also where the real disk and crypto are bound (`keyringIo`): the keyring itself takes them as arguments and holds no
 * writer of its own, so the set of raw writers in the repository is the one it always was.
 *
 * When no silent protector answers, the fallback is EXPLICIT and weaker (`strength: 'file'`): the MK sits in
 * `machine.key` (0600), encrypted under a key derived from the machine id. That stops a copied file from opening
 * elsewhere and plaintext from ever reaching disk, but not another process of the same user on this machine; `status()`
 * says so. With neither a protector nor a machine id the answer is `uninitialized` — plaintext is NEVER stored.
 */
import { randomBytes } from 'node:crypto'
import { chmod, link, mkdir, readFile, rename, rmdir, stat, unlink, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { EngineMachineSecrets, EngineMachineSecretsStatus } from '@agentistics/engine-api'
import { aeadOpen, aeadSeal, isEnginePurpose, newDataKey, openRecord, sealToBytes, type Protector } from '@agentistics/vault'
import { createKeyring, type KeyringIo } from './machine-keyring'
import { createCloudMachineKey, type CloudMachineKey, type CloudMachineKeyOptions } from './cloud-machine-key'

export interface MachineSecretsOptions {
  /** `<vault dir>/machine` — created 0700. */
  dir: string
  /** The SILENT OS protectors for this platform, best first. Never a presence protector. */
  protectors: () => Protector[]
  /** The machine id for the weaker file mode; `null` = none (then that mode is unavailable). */
  machineId: () => string | null
  lang?: () => 'en' | 'pt'
  /** Pauses (ms) before re-probing a DPAPI that did not answer: WSL interop can fail transiently right after login, and the weaker file mode must not be chosen for good because of one hiccup. Default [1500, 4000]. */
  retryMs?: number[]
}

async function writeAtomic(dir: string, name: string, data: Uint8Array): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await chmod(dir, 0o700).catch(() => {})
  const tmp = join(dir, `.tmp-${process.pid}-${randomBytes(4).toString('hex')}`)
  await writeFile(tmp, data, { mode: 0o600 })
  await rename(tmp, join(dir, name))
}
/** Publish `name` only if it does not exist yet (`link` fails with EEXIST): returns false when another process published first. */
async function publishNew(dir: string, name: string, data: Uint8Array): Promise<boolean> {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await chmod(dir, 0o700).catch(() => {})
  const tmp = join(dir, `.tmp-${process.pid}-${randomBytes(4).toString('hex')}`)
  await writeFile(tmp, data, { mode: 0o600 })
  try { await link(tmp, join(dir, name)); return true } catch (e) { if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false; throw e } finally { await unlink(tmp).catch(() => {}) }
}
const readOrNull = async (p: string): Promise<Uint8Array | null> => { try { return new Uint8Array(await readFile(p)) } catch { return null } }

/** The real disk and the vault's crypto, in the shape `createKeyring` asks for (a mismatch is a compile error here). */
export const keyringIo: KeyringIo = {
  disk: {
    readOrNull, writeAtomic, publishNew,
    ensureDir: async dir => { await mkdir(dir, { recursive: true, mode: 0o700 }) },
    tryLock: async lock => { try { await mkdir(lock); return true } catch (e) { if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false; throw e } },
    lockAgeMs: lock => stat(lock).then(x => Date.now() - x.mtimeMs, () => 0),
    touch: lock => utimes(lock, new Date(), new Date()).catch(() => {}),
    unlock: lock => rmdir(lock).catch(() => {}),
    // the rename is written as it always was, so the delivery guard's pinned inventory still recognises it
    setAside: async (dir, names, t) => { const o = { dir }; for (const f of names) await rename(join(o.dir, f), join(o.dir, `${f}.lost-${t}`)).catch(() => {}) },
  },
  crypto: { aeadOpen, aeadSeal, newDataKey, openRecord, sealToBytes },
}

const PURPOSE = {
  en: 'An engine may only seal and open its own secrets (a purpose starting with `engine/`).',
  pt: 'Um motor só pode selar e abrir os próprios segredos (um propósito que começa com `engine/`).',
} as const

const shape = (s: { available: boolean; protector: string | null; strength: 'os' | 'file' | null; sentence: string | null }): EngineMachineSecretsStatus =>
  ({ available: s.available, protector: s.protector, strength: s.strength, sentence: s.sentence })

export function createMachineSecrets(o: MachineSecretsOptions): EngineMachineSecrets & { dispose(): void } {
  const k = createKeyring({
    dir: o.dir, io: keyringIo, protectors: () => o.protectors(), machineId: o.machineId, lang: o.lang, retryMs: o.retryMs,
    purposes: isEnginePurpose, purposeSentence: PURPOSE,
    allowFileStrength: true, deniedIsLost: true, autoRecreate: true,
  })
  return {
    status: () => shape(k.status()),
    ready: async () => shape(await k.ready()),
    seal: (purpose, name, plaintext) => k.seal(purpose, name, plaintext),
    open: (purpose, name, sealed) => k.unseal(purpose, name, sealed),
    dispose: () => k.dispose(),
  }
}

/** The Cloud's instance of the keyring on the real disk (see `cloud-machine-key.ts`). */
export const createCloudMachineKeyOnDisk = (o: Omit<CloudMachineKeyOptions, 'io'>): CloudMachineKey => createCloudMachineKey({ ...o, io: keyringIo })

/** Remove a directory only when it is EMPTY (`rmdir` refuses otherwise); a directory that is not there is not an error. */
export async function removeEmptyDir(dir: string): Promise<void> { await rmdir(dir).catch(() => {}) }

export async function removeMachineKeyForTests(dir: string): Promise<void> {
  for (const f of ['machine.json', 'machine.key']) await unlink(join(dir, f)).catch(() => {})
}
