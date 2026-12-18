/**
 * vault/cloud-machine-key.ts — the second, SEPARATE machine key: the one that seals what ties this computer to Agentistics
 * Cloud (its identity, its credential, its audit queue) so those open while the vault is locked.
 *
 * It is `machine-keyring.ts` configured STRICTER than the engine's instance (`machine-secrets.ts`), and nothing else:
 *  - its own directory, `<vault>/cloud-machine`, with `use: 'cloud'` in the meta — an engine meta copied here is `lost`,
 *    a cloud meta copied there is `lost`;
 *  - its own entry in the OS keystore, named `agentistics-cloud-machine` (Keychain / Secret Service service, DPAPI
 *    entropy prefix, systemd credential name), and its protector files (`dek.dpapi`, `dek.cred`) are written under THIS
 *    directory only — the factory is handed the instance's `dir`, so neither instance can read or overwrite the
 *    other's blob, and neither can touch the vault's own;
 *  - a CLOSED set of purposes: `cloud-identity`, `cloud-credential`, `cloud-audit`. Anything else (`cloud-backup`,
 *    `cloud-viewers`, an engine purpose) is refused before it reaches crypto — those stay behind the vault's data key;
 *  - `allowFileStrength: false`: with no OS protector the answer is `none` and the caller keeps the vault-sealed files.
 *    The weaker machine-id mode is never written and never read here;
 *  - `deniedIsLost: false`: a refused Keychain prompt is a temporary refusal (`denied`), retried, never recreated;
 *  - `autoRecreate: false`: a key lost for good is replaced only by the explicit gesture `recreate()`.
 *
 * `status()` and `cloudKeyState` answer from the keyring alone. The vault's lock state is not consulted anywhere in this
 * file, and the probe of every protector keeps its test value on stdin, never on an argv.
 *
 * Nothing here is wired into a store yet. The refusal vocabulary is the closed `CloudKeyState`: no stderr, path, kid or
 * protector text is ever copied into a status.
 */
import type { OpenResult, SealResult } from '@agentistics/engine-api'
import { createKeyring, type KeyringIo, type KeyringProtector, type KeyringNaming, type KeyringState } from './machine-keyring'

/** Where the instance lives, relative to the vault directory. */
export const CLOUD_MK_DIR = 'cloud-machine'
/** The entry's name in every OS keystore; the vault's own is `agentistics-vault`, the engine's reuses it under its own directory. */
export const CLOUD_MK_SERVICE = 'agentistics-cloud-machine'
const CLOUD_MK_LABEL = 'agentistics Cloud (this computer)'
export const CLOUD_MK_NAMING: Readonly<KeyringNaming> = Object.freeze({ service: CLOUD_MK_SERVICE, label: CLOUD_MK_LABEL })
/** The meta tag: a meta from another instance is refused on read. */
export const CLOUD_MK_USE = 'cloud'

/** The only purposes this key seals and opens. */
export const CLOUD_MK_PURPOSES = ['cloud-identity', 'cloud-credential', 'cloud-audit'] as const
export type CloudMkPurpose = (typeof CLOUD_MK_PURPOSES)[number]
export const isCloudMkPurpose = (p: unknown): p is CloudMkPurpose => typeof p === 'string' && (CLOUD_MK_PURPOSES as readonly string[]).includes(p)

/**
 * Where the key stands, in the words the screens and the migration share.
 *  - `os`          opened by the OS protector; the files sealed by it open with the vault locked.
 *  - `none`        no OS protector answered: the vault keeps the files (nothing was created here).
 *  - `unavailable` a protector exists and did not answer now; retried on the next use, never recreated, never rebased.
 *  - `denied`      the keystore prompt was refused; same handling as `unavailable`.
 *  - `lost`        the protector answered "no such key", or the meta/blob is not this instance's: reconnect.
 *  - `unsettled`   nothing has looked yet (only before the first `look()`/`ready()`).
 */
export type CloudKeyState = 'unsettled' | 'os' | 'none' | 'unavailable' | 'denied' | 'lost'

/** Pure: the keyring's state, as the Cloud's. `file` cannot be produced by this instance and, if it ever shows, is `lost`. */
export function cloudKeyState(s: { state: KeyringState }): CloudKeyState {
  switch (s.state) {
    case 'os': case 'none': case 'unavailable': case 'denied': case 'lost': case 'unsettled': return s.state
    default: return 'lost'
  }
}

/**
 * The closed vocabulary the migration's audit lines may carry: a code, never a sentence, a path, a protector's stderr or a
 * length. `vault/audit.jsonl` receives `{at, type, code?}` for the `cloud.mk-*` events and nothing else.
 */
export const CLOUD_MK_CODES = ['key-absent', 'key-none', 'key-unavailable', 'key-denied', 'key-lost', 'legacy-unreadable', 'verify-failed', 'conflict', 'vault-locked', 'not-reversible'] as const
export type CloudMkCode = (typeof CLOUD_MK_CODES)[number]

/** The audit types of the Cloud key's migration (`vault/audit.jsonl`): a type, plus at most a `CloudMkCode`. */
export type CloudMkAuditType = 'cloud.mk-migrated' | 'cloud.mk-skipped' | 'cloud.mk-confirmed' | 'cloud.mk-reverted' | 'cloud.mk-rotated' | 'cloud.mk-forgotten'

export interface CloudKeyStatus { state: CloudKeyState; available: boolean }

export interface CloudMachineKey {
  /** What the last look found (no I/O). */
  status(): CloudKeyStatus
  /** Settle the key, creating it when none exists yet. Only with a person present (see the migration and the pairing). */
  ready(): Promise<CloudKeyStatus>
  /** Settle the key WITHOUT creating one. */
  look(): Promise<CloudKeyStatus>
  /** The explicit gesture: set a key that was lost for good aside and make a new one. */
  recreate(): Promise<CloudKeyStatus>
  seal(purpose: CloudMkPurpose, name: string, plaintext: Uint8Array): Promise<SealResult>
  open(purpose: CloudMkPurpose, name: string, sealed: Uint8Array): Promise<OpenResult>
  /** The same as `open`, under the name the sealed-file store calls it by (`open` is also an fs writer name to the doors lint). */
  unseal(purpose: CloudMkPurpose, name: string, sealed: Uint8Array): Promise<OpenResult>
  dispose(): void
}

export interface CloudMachineKeyOptions {
  /** The disk and crypto (this file holds no writer of its own: `machine-secrets.ts` binds the real ones). */
  io: KeyringIo
  /** `<vault dir>/cloud-machine`. */
  dir: string
  /** The SILENT OS protectors, best first. Called with the instance's naming AND its directory: build them under that directory and no other. */
  protectors: (naming: KeyringNaming, dir: string) => KeyringProtector[]
  lang?: () => 'en' | 'pt'
  retryMs?: number[]
}

const PURPOSE = {
  en: 'This key only seals the Cloud connection of this computer (identity, credential and audit).',
  pt: 'Esta chave só sela a ligação deste computador com a Cloud (identidade, credencial e auditoria).',
} as const

/** The protectors' own blobs inside the instance directory (DPAPI, systemd-creds): set aside with the meta by `recreate()`, never overwritten. */
export const CLOUD_MK_PROTECTOR_FILES: readonly string[] = Object.freeze(['dek.dpapi', 'dek.cred'])

/** What a refusal says when the key was lost: reconnecting, never "store the key again" (storing does not recreate it here). */
const LOST = {
  en: 'The key that ties this computer to the Cloud can no longer be opened. Connect this computer to the Cloud again.',
  pt: 'A chave que liga este computador à Cloud não abre mais. Conecte este computador à Cloud de novo.',
} as const

const toStatus = (s: { state: KeyringState }): CloudKeyStatus => { const state = cloudKeyState(s); return { state, available: state === 'os' } }

export function createCloudMachineKey(o: CloudMachineKeyOptions): CloudMachineKey {
  const k = createKeyring({
    dir: o.dir, io: o.io, lang: o.lang, retryMs: o.retryMs,
    protectors: (naming, dir) => o.protectors({ ...CLOUD_MK_NAMING, ...naming }, dir ?? o.dir),
    machineId: () => null, // the machine-id mode does not exist here
    purposes: isCloudMkPurpose, purposeSentence: PURPOSE,
    allowFileStrength: false, deniedIsLost: false, autoRecreate: false,
    createOnSeal: false, stickyNone: true, asideFiles: CLOUD_MK_PROTECTOR_FILES, lostSentence: LOST,
    service: CLOUD_MK_NAMING, use: CLOUD_MK_USE,
  })
  return {
    status: () => toStatus(k.status()),
    ready: async () => toStatus(await k.ready()),
    look: async () => toStatus(await k.look()),
    recreate: async () => toStatus(await k.recreate()),
    seal: (purpose, name, plaintext) => k.seal(purpose, name, plaintext),
    open: (purpose, name, sealed) => k.unseal(purpose, name, sealed),
    unseal: (purpose, name, sealed) => k.unseal(purpose, name, sealed),
    dispose: () => k.dispose(),
  }
}
