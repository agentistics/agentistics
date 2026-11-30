/**
 * cloud/backup-keys.ts — the backup key of the person and this device's sender key, SEALED by the
 * machine's vault (`cloud-backup.sealed`, purpose `cloud-backup`; a `secret` row in backup-plan.ts).
 * Runs only in the service (the sealed file opens only there).
 *
 *   setup   begin: make BK (X25519) + the 24 recovery words, held in MEMORY only, words handed out once;
 *           commit: the person typed 3 of them back → PUT the key (public half, fingerprint, the
 *           recovery wrap), seal BK private here, publish this device's sender certificate.
 *   recover a machine of a person who already has a BK in the Cloud: the words open the wrap, the
 *           PUBLIC key derived from the opened private key must be the one the Cloud lists, BK is
 *           sealed here, a sender key of this device is made and certified.
 *
 * No failure carries a word, a key or a token; the words are never stored or logged.
 */
import { randomUUID } from 'node:crypto'
// The pure modules by path: the package index also carries the vault's file writers, which this module must not reach.
import { backupPublicKeyOf, newBackupKeypair, type BackupKeypair } from '../../../vault/src/artifact/backup-key'
import { makeRecoveryWrap, openRecoveryWrap } from '../../../vault/src/artifact/backup-recovery'
import { makeSenderCert } from '../../../vault/src/artifact/backup-sender-cert'
import { confirmPositions, confirmWords, entropyToWords, newRecoveryEntropy, wordsToEntropy } from '../../../vault/src/recovery-words'
import type { BackupKey, SenderCert } from '@agentistics/contract'
import { cloudPurpose, cloudSealedName } from '../data-dir'
import { BackupApi, BackupApiError } from './backup-api'
import { fingerprintOf, type SealedStore } from './identity'

export const BACKUP_FILE = cloudSealedName('backup')
export const BACKUP_PURPOSE = cloudPurpose('backup')

/** The DER header in front of a raw X25519 public key (RFC 8410): the Cloud keeps the SPKI form. */
const SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex')
export const spkiOfRaw = (raw: Uint8Array): string => Buffer.concat([SPKI_PREFIX, raw]).toString('base64')
const rawOfSpki = (spki: string): Uint8Array | null => {
  const der = Buffer.from(spki, 'base64')
  return der.length === SPKI_PREFIX.length + 32 && der.subarray(0, SPKI_PREFIX.length).equals(SPKI_PREFIX) ? new Uint8Array(der.subarray(SPKI_PREFIX.length)) : null
}

export interface BackupState {
  version: 1
  /** Standard base64 of the raw 32-byte keys. */
  backupKey: { publicKey: string; privateKey: string; fingerprint: string }
  sender: { publicKey: string; privateKey: string }
  /** What the person confirmed for backups to leave this machine (cloud-backup-confirm); null = nothing yet. */
  confirmed: { destination: string; at: string } | null
  /** Where the BK came from: born on this machine at sign-in, or opened from outside (words, passkey, transfer). Absent = legacy setup. */
  origin?: 'born-here' | 'external'
  /** The 24 words of a key born at sign-in, kept SEALED here until the person confirms three of them; then deleted. */
  pendingWords?: { words: string[]; createdAt: string }
  /** When the person confirmed they wrote the words down. */
  wordsSavedAt?: string
  /** The last time the unsaved-words toast was raised. */
  wordsToastAt?: string
  /** Recovery passkey state, written by the passkey enrolment (PV.7b) when it exists; absent = unknown. */
  recoveryPasskey?: { active: boolean; tested: boolean }
}

export class BackupKeysError extends Error {
  override readonly name = 'BackupKeysError'
  constructor(readonly code: string, message: string) { super(message) }
}

const enc = (v: unknown) => new TextEncoder().encode(JSON.stringify(v))

export async function readBackupState(store: SealedStore): Promise<BackupState | null> {
  const bytes = await store.read(BACKUP_FILE, BACKUP_PURPOSE)
  if (bytes === null) return null
  try {
    const s = JSON.parse(new TextDecoder().decode(bytes)) as BackupState
    if (s?.version !== 1 || typeof s.backupKey?.privateKey !== 'string' || typeof s.sender?.privateKey !== 'string') throw new Error('shape')
    return s
  } catch {
    throw new BackupKeysError('damaged', `${BACKUP_FILE} is damaged and was left as it is. Delete it and run \`agentop cloud keys recover\` with your 24 recovery words.`)
  } finally {
    bytes.fill(0)
  }
}

export const writeBackupState = (store: SealedStore, s: BackupState): Promise<void> => store.write(BACKUP_FILE, BACKUP_PURPOSE, enc(s))

const raw = (b64: string) => new Uint8Array(Buffer.from(b64, 'base64'))
export const keypairOf = (k: { publicKey: string; privateKey: string }): BackupKeypair => ({ publicKey: raw(k.publicKey), privateKey: raw(k.privateKey) })

export const backupKeyOf = (s: BackupState): BackupKeypair => keypairOf(s.backupKey)
export const senderOf = (s: BackupState): BackupKeypair => keypairOf(s.sender)

const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64')

function stateFrom(bk: BackupKeypair, sender: BackupKeypair): BackupState {
  return {
    version: 1,
    backupKey: { publicKey: b64(bk.publicKey), privateKey: b64(bk.privateKey), fingerprint: fingerprintOf(spkiOfRaw(bk.publicKey)) },
    sender: { publicKey: b64(sender.publicKey), privateKey: b64(sender.privateKey) },
    confirmed: null,
  }
}

/** This device's sender certificate, made while BK is in hand. */
export const senderCertOf = (s: BackupState): SenderCert => makeSenderCert(raw(s.backupKey.privateKey), raw(s.sender.publicKey))

interface PendingSetup { bk: BackupKeypair; entropy: Uint8Array; words: string[]; positions: number[]; expiresAt: number; tries: number }
const pending = new Map<string, PendingSetup>()
const SETUP_TTL_MS = 30 * 60_000
const MAX_TRIES = 5

function sweep(now: number): void {
  for (const [h, p] of pending) if (p.expiresAt <= now) { p.bk.privateKey.fill(0); p.entropy.fill(0); pending.delete(h) }
}

export type KeysReply<T = Record<string, never>> = ({ ok: true } & T) | { ok: false; code: string; sentence: string }
const refuse = (code: string, sentence: string): { ok: false; code: string; sentence: string } => ({ ok: false, code, sentence })

export function describeKeysError(e: unknown): { ok: false; code: string; sentence: string } | null {
  if (e instanceof BackupKeysError) return refuse(e.code, e.message)
  if (e instanceof BackupApiError) return refuse(e.code, e.sentence)
  return null
}

/** Is there a BK on this machine, and does the Cloud hold one? Never opens a word. */
export async function keysStatus(store: SealedStore, api: BackupApi): Promise<KeysReply<{ local: boolean; cloud: boolean; fingerprint: string | null; confirmedDestination: string | null }>> {
  try {
    const state = await readBackupState(store)
    const cloudKey = await api.getBackupKey()
    return { ok: true, local: state !== null, cloud: cloudKey !== null, fingerprint: cloudKey?.fingerprint ?? state?.backupKey.fingerprint ?? null, confirmedDestination: state?.confirmed?.destination ?? null }
  } catch (e) {
    return describeKeysError(e) ?? refuse('failed', 'Could not read the backup key state.')
  }
}

/** Step 1: nothing is sent to the Cloud and nothing is sealed until the words are confirmed. */
export async function beginSetup(store: SealedStore, api: BackupApi, now = Date.now()): Promise<KeysReply<{ handle: string; words: string[]; positions: number[] }>> {
  try {
    if (await readBackupState(store)) return refuse('already_local', 'This machine already has the backup key. Nothing to set up.')
    if (await api.getBackupKey()) return refuse('already_set', 'The Cloud already holds a backup key for you. Run `agentop cloud keys recover` and type your 24 recovery words.')
    sweep(now)
    const entropy = newRecoveryEntropy()
    const words = entropyToWords(entropy)
    const handle = randomUUID()
    const positions = confirmPositions(3)
    pending.set(handle, { bk: newBackupKeypair(), entropy, words, positions, expiresAt: now + SETUP_TTL_MS, tries: 0 })
    return { ok: true, handle, words, positions }
  } catch (e) {
    return describeKeysError(e) ?? refuse('failed', 'Could not start the backup key setup.')
  }
}

/** Step 2: the person typed 3 of the words back. Only now does anything leave this machine. */
export async function commitSetup(store: SealedStore, api: BackupApi, handle: string, typed: readonly string[], now = Date.now()): Promise<KeysReply<{ fingerprint: string }>> {
  sweep(now)
  const p = pending.get(handle)
  if (!p) return refuse('no_setup', 'That setup is no longer waiting. Run `agentop cloud keys setup` again.')
  if (!confirmWords(p.words, p.positions, typed)) {
    if (++p.tries >= MAX_TRIES) { p.bk.privateKey.fill(0); p.entropy.fill(0); pending.delete(handle) }
    return refuse('wrong_words', 'Those are not the words at those positions. Look at what you wrote down and try again.')
  }
  try {
    const wrap = makeRecoveryWrap(p.bk.privateKey, p.entropy)
    const sender = newBackupKeypair()
    const state: BackupState = { ...stateFrom(p.bk, sender), origin: 'born-here' }
    await api.setBackupKey({ publicKey: spkiOfRaw(p.bk.publicKey), fingerprint: state.backupKey.fingerprint, recoveryWrap: wrap })
    await writeBackupState(store, state)
    await api.putSenderCert(senderCertOf(state))
    return { ok: true, fingerprint: state.backupKey.fingerprint }
  } catch (e) {
    return describeKeysError(e) ?? refuse('failed', 'Could not finish the backup key setup.')
  } finally {
    p.bk.privateKey.fill(0); p.entropy.fill(0); pending.delete(handle)
  }
}

/** A machine of a person who already has the BK in the Cloud: the words open it, locally. */
export async function recoverKeys(store: SealedStore, api: BackupApi, words: string | readonly string[]): Promise<KeysReply<{ fingerprint: string; senders: number }>> {
  try {
    if (await readBackupState(store)) return refuse('already_local', 'This machine already has the backup key.')
    const parsed = wordsToEntropy(words)
    if (!parsed.ok) return refuse('bad_words', parsed.reason === 'count' ? 'A recovery phrase has exactly 24 words.' : parsed.reason === 'checksum' ? 'The words do not pass the checksum: one is misspelled or out of place.' : 'One of those is not a recovery word.')
    parsed.entropy.fill(0)
    const key: BackupKey | null = await api.getBackupKey()
    if (!key) return refuse('not_set', 'You have no backup key in the Cloud yet. Run `agentop cloud keys setup` first.')
    const opened = openRecoveryWrap(key.recoveryWrap, words)
    if (!opened.ok) return refuse(opened.code, opened.code === 'wrong-words' ? 'Those words do not open your backup key. Check them and try again.' : 'The backup key the Cloud holds cannot be read by this version.')
    try {
      // The public key is DERIVED from the opened private key; what the Cloud lists next to the wrap is only compared.
      const derived = spkiOfRaw(backupPublicKeyOf(opened.privateKey))
      const listed = rawOfSpki(key.publicKey)
      if (!listed || derived !== key.publicKey || fingerprintOf(derived) !== key.fingerprint) {
        return refuse('key_mismatch', 'The key the Cloud lists is not the one your words open. Nothing was stored.')
      }
      const sender = newBackupKeypair()
      const state: BackupState = { ...stateFrom({ publicKey: backupPublicKeyOf(opened.privateKey), privateKey: opened.privateKey }, sender), origin: 'external' }
      await writeBackupState(store, state)
      await api.putSenderCert(senderCertOf(state))
      return { ok: true, fingerprint: state.backupKey.fingerprint, senders: key.senderCerts.length + 1 }
    } finally {
      opened.privateKey.fill(0)
    }
  } catch (e) {
    return describeKeysError(e) ?? refuse('failed', 'Could not recover the backup key.')
  }
}

export type AutoOutcome = 'created' | 'already_local' | 'waiting_for_key'

/**
 * (PV.9c, L5/L6) Right after a sign-in. No BK in the Cloud: make it HERE, with the 24 words, upload the wrap and this
 * device's certificate, seal the key and the words, and record the destination (`cloudUrl|workspaceId|fingerprint`, see `destinationOf`) as confirmed: the sign-in is the consent
 * for the first destination of a key born on this machine. A BK already in the Cloud and not here: nothing is done
 * ("waiting for your key": the pin of the public key comes from the local unwrap, never from the Cloud). 409
 * `already_set` (another machine won the race) is the same case.
 */
export async function autoSetup(store: SealedStore, api: BackupApi, where: { cloudUrl: string; workspaceId: string }, now = Date.now()): Promise<KeysReply<{ outcome: AutoOutcome; fingerprint: string | null }>> {
  try {
    const local = await readBackupState(store)
    if (local) return { ok: true, outcome: 'already_local', fingerprint: local.backupKey.fingerprint }
    if (await api.getBackupKey()) return { ok: true, outcome: 'waiting_for_key', fingerprint: null }
    const bk = newBackupKeypair()
    const entropy = newRecoveryEntropy()
    try {
      const words = entropyToWords(entropy)
      const sender = newBackupKeypair()
      const base = stateFrom(bk, sender)
      const state: BackupState = {
        ...base, origin: 'born-here', confirmed: { destination: `${where.cloudUrl}|${where.workspaceId}|${base.backupKey.fingerprint}`, at: new Date(now).toISOString() },
        pendingWords: { words, createdAt: new Date(now).toISOString() },
      }
      try {
        await api.setBackupKey({ publicKey: spkiOfRaw(bk.publicKey), fingerprint: base.backupKey.fingerprint, recoveryWrap: makeRecoveryWrap(bk.privateKey, entropy) })
      } catch (e) {
        if (e instanceof BackupApiError && e.code === 'already_set') return { ok: true, outcome: 'waiting_for_key', fingerprint: null }
        throw e
      }
      await writeBackupState(store, state)
      await api.putSenderCert(senderCertOf(state))
      return { ok: true, outcome: 'created', fingerprint: base.backupKey.fingerprint }
    } finally {
      bk.privateKey.fill(0); entropy.fill(0)
    }
  } catch (e) {
    return describeKeysError(e) ?? refuse('failed', 'Could not set up the backup key.')
  }
}

interface PendingWords { positions: number[]; expiresAt: number; tries: number }
const pendingWords = new Map<string, PendingWords>()

/** Shows the saved words again (the caller has already passed the vault gesture) with three positions to type back. */
export async function wordsBegin(store: SealedStore, now = Date.now()): Promise<KeysReply<{ handle: string; words: string[]; positions: number[] }>> {
  try {
    const s = await readBackupState(store)
    if (!s?.pendingWords) return refuse('no_pending_words', 'There are no recovery words waiting to be written down: you already confirmed them.')
    for (const [h, p] of pendingWords) if (p.expiresAt <= now) pendingWords.delete(h)
    const handle = randomUUID()
    const positions = confirmPositions(3)
    pendingWords.set(handle, { positions, expiresAt: now + SETUP_TTL_MS, tries: 0 })
    return { ok: true, handle, words: [...s.pendingWords.words], positions }
  } catch (e) {
    return describeKeysError(e) ?? refuse('failed', 'Could not read the recovery words.')
  }
}

/** Three words typed back: the words are deleted from this machine (the key stays) and the notice goes away. */
export async function wordsConfirm(store: SealedStore, handle: string, typed: readonly string[], now = Date.now()): Promise<KeysReply<object>> {
  try {
    const p = pendingWords.get(handle)
    if (!p || p.expiresAt <= now) { pendingWords.delete(handle); return refuse('no_setup', 'That confirmation is no longer waiting. Ask for the words again.') }
    const s = await readBackupState(store)
    if (!s?.pendingWords) { pendingWords.delete(handle); return refuse('no_pending_words', 'There are no recovery words waiting to be written down.') }
    if (!confirmWords(s.pendingWords.words, p.positions, typed)) {
      if (++p.tries >= MAX_TRIES) pendingWords.delete(handle)
      return refuse('wrong_words', 'Those are not the words at those positions. Look at what you wrote down and try again.')
    }
    pendingWords.delete(handle)
    const { pendingWords: _gone, ...rest } = s
    await writeBackupState(store, { ...rest, wordsSavedAt: new Date(now).toISOString() })
    return { ok: true }
  } catch (e) {
    return describeKeysError(e) ?? refuse('failed', 'Could not confirm the recovery words.')
  }
}
