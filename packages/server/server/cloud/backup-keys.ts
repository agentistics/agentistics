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
import { b64u, bkFingerprint32, confirmationCode, keysUrl, openPrfWrap, openRelaySeal, parsePasteText, sealPrfWrap, unb64u, type RelaySeal } from '../../../vault/src/artifact/backup-passkey'
import { makeRecoveryWrap, openRecoveryWrap } from '../../../vault/src/artifact/backup-recovery'
import { makeSenderCert } from '../../../vault/src/artifact/backup-sender-cert'
import { confirmPositions, confirmWords, entropyToWords, newRecoveryEntropy, wordsToEntropy } from '../../../vault/src/recovery-words'
import type { BackupKey, SenderCert } from '@agentistics/contract'
import { cloudPurpose, cloudSealedName } from '../data-dir'
import { BackupApi, BackupApiError } from './backup-api'
import type { MachineClient } from './client'
import type { CloudReply } from './ops'
import { fingerprintOf, type SealedStore } from './identity'

export const BACKUP_FILE = cloudSealedName('backup')
export const BACKUP_PURPOSE = cloudPurpose('backup')

/** The DER header in front of a raw X25519 public key (RFC 8410): the Cloud keeps the SPKI form. */
const SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex')
export const spkiOfRaw = (raw: Uint8Array): string => Buffer.concat([SPKI_PREFIX, raw]).toString('base64')
export const rawOfSpki = (spki: string): Uint8Array | null => {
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

/** (1.4) The approved recovery passkeys of the person's key, as `GET …/keys/backup` lists them (wrap left out). */
export interface PasskeyListing { credentialId: string; label: string; createdAt: string }
export type HeldPrfWrap = { credentialId: string; label: string; wrap: unknown; createdAt: string }
/** The 1.4 fields of `BackupKey` (the contract's TS type predates them; the schema has them). */
export const prfOf = (key: BackupKey | null): { prfUserHandle: string | null; prfWraps: HeldPrfWrap[] } => {
  const k = (key ?? {}) as { prfUserHandle?: unknown; prfWraps?: unknown }
  return { prfUserHandle: typeof k.prfUserHandle === 'string' ? k.prfUserHandle : null, prfWraps: Array.isArray(k.prfWraps) ? k.prfWraps as HeldPrfWrap[] : [] }
}
export const passkeysOf = (key: BackupKey | null): PasskeyListing[] =>
  prfOf(key).prfWraps.map(w => ({ credentialId: String(w.credentialId), label: String(w.label), createdAt: String(w.createdAt) }))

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
    throw new BackupKeysError('damaged', `${BACKUP_FILE} is damaged and was left as it is. Delete it and run \`agentop cloud keys recover\` with your 24 recovery words or a recovery passkey.`)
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
export async function keysStatus(store: SealedStore, api: BackupApi): Promise<KeysReply<{ local: boolean; cloud: boolean; fingerprint: string | null; confirmedDestination: string | null; passkeys: PasskeyListing[] }>> {
  try {
    const state = await readBackupState(store)
    const cloudKey = await api.getBackupKey()
    return { ok: true, local: state !== null, cloud: cloudKey !== null, fingerprint: cloudKey?.fingerprint ?? state?.backupKey.fingerprint ?? null, confirmedDestination: state?.confirmed?.destination ?? null, passkeys: passkeysOf(cloudKey) }
  } catch (e) {
    return describeKeysError(e) ?? refuse('failed', 'Could not read the backup key state.')
  }
}

/** Step 1: nothing is sent to the Cloud and nothing is sealed until the words are confirmed. */
export async function beginSetup(store: SealedStore, api: BackupApi, now = Date.now()): Promise<KeysReply<{ handle: string; words: string[]; positions: number[] }>> {
  try {
    if (await readBackupState(store)) return refuse('already_local', 'This machine already has the backup key. Nothing to set up.')
    if (await api.getBackupKey()) return refuse('already_set', 'The Cloud already holds a backup key for you. Run `agentop cloud keys recover` and use your 24 recovery words or a recovery passkey.')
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
      return await adoptOpenedKey(store, api, key, opened.privateKey, 'The key the Cloud lists is not the one your words open. Nothing was stored.')
    } finally {
      opened.privateKey.fill(0)
    }
  } catch (e) {
    return describeKeysError(e) ?? refuse('failed', 'Could not recover the backup key.')
  }
}

/**
 * A BK opened from outside (the words, or a recovery passkey, PV.7b): the PUBLIC key is DERIVED from the opened
 * private key and must be the one the Cloud lists; then BK is sealed here and this device's sender key is certified.
 * The caller zeroes `privateKey`.
 */
export async function adoptOpenedKey(store: SealedStore, api: BackupApi, key: BackupKey, privateKey: Uint8Array, mismatch: string): Promise<KeysReply<{ fingerprint: string; senders: number }>> {
  const derived = spkiOfRaw(backupPublicKeyOf(privateKey))
  const listed = rawOfSpki(key.publicKey)
  if (!listed || derived !== key.publicKey || fingerprintOf(derived) !== key.fingerprint) return refuse('key_mismatch', mismatch)
  const sender = newBackupKeypair()
  const state: BackupState = { ...stateFrom({ publicKey: backupPublicKeyOf(privateKey), privateKey }, sender), origin: 'external' }
  await writeBackupState(store, state)
  await api.putSenderCert(senderCertOf(state))
  return { ok: true, fingerprint: state.backupKey.fingerprint, senders: key.senderCerts.length + 1 }
}

export type AutoOutcome = 'created' | 'already_local' | 'waiting_for_key'

/**
 * (PV.9c, L5/L6) Right after a sign-in. No BK in the Cloud: make it HERE, with the 24 words, upload the wrap and this
 * device's certificate, seal the key and the words, and record the destination (`cloudUrl|workspaceId|fingerprint`, see `destinationOf`) as confirmed: the sign-in is the consent
 * for the first destination of a key born on this machine. A BK already in the Cloud and not here: nothing is done
 * ("waiting for your key": the pin of the public key comes from the local unwrap, never from the Cloud). 409
 * `already_set` (another machine won the race) is the same case.
 */
export async function autoSetup(store: SealedStore, api: BackupApi, where: { cloudUrl: string; workspaceId: string }, now = Date.now()): Promise<KeysReply<{ outcome: AutoOutcome; fingerprint: string | null; passkeys?: number }>> {
  try {
    const local = await readBackupState(store)
    if (local) return { ok: true, outcome: 'already_local', fingerprint: local.backupKey.fingerprint }
    const held = await api.getBackupKey()
    // `passkeys`: how many approved recovery passkeys could open it here, so the sign-in can name that way.
    if (held) return { ok: true, outcome: 'waiting_for_key', fingerprint: null, passkeys: passkeysOf(held).length }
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

// ── the recovery passkey (PV.7b) ─────────────────────────────────────────────────────────────
// Kept in this module (not a new one) so it adds no importer to the raw-writer helper inventory (delivery/doors.lint).
/**
 * the recovery PASSKEY of the backup key, the machine's side (PV.7b; design
 * `2026-11-28-pv7-recuperacao.md` §3–§4). Runs only in the SERVICE (dispatched from backup-ops.ts): the ephemeral
 * X25519 key of a ceremony, the PRF output and BK_priv exist only in this process, in memory, and are zeroed after use.
 * A reply carries the keys page URL, the 6-character check code, states and sentences — never a key, a PRF output
 * or a wrap.
 *
 *   begin   `register` (needs BK here), `unlock` (a new machine: no BK here) or `test` (an unlock against THIS
 *           machine's BK that only proves the passkey works). Opens a prf-session with a fresh ephemeral key.
 *   poll    one long-poll (≤ 25 s). When the page's sealed answer arrives it is opened here and the ceremony finishes:
 *           register → the PrfWrap is PUT (pending until the person approves it in the browser);
 *           unlock   → the wrap of that passkey opens BK, its public key must be the Cloud's, BK is sealed here;
 *           test     → the opened key must be the one this machine holds; then `recoveryPasskey` = active + tested.
 *   paste   the same, with the `agk1.` text the page shows when it cannot reach the relay.
 *   list / remove   the approved passkeys; a machine that holds BK removes a wrap without step-up (it only reduces access).
 */
const refuseP = (code: string, sentence: string): CloudReply => ({ ok: false, code, sentence })
export type PasskeyPurpose = 'register' | 'unlock' | 'test'

interface Ceremony {
  purpose: PasskeyPurpose
  ephemeral: { publicKey: Uint8Array; privateKey: Uint8Array }
  sessionId: string
  label: string
  expiresAt: number
  /** `test`: the passkey being tested. */
  credentialId?: string
}

const ceremonies = new Map<string, Ceremony>()
const MAX_CEREMONIES = 4
const LABEL_MAX = 64

const drop = (handle: string) => { const c = ceremonies.get(handle); if (c) { c.ephemeral.privateKey.fill(0); ceremonies.delete(handle) } }
function sweepCeremonies(now: number): void { for (const [h, c] of ceremonies) if (c.expiresAt <= now) drop(h) }

/** Trimmed, 1–64 characters, no control characters (the contract's rule). */
export function cleanLabel(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const t = v.trim()
  return t.length >= 1 && t.length <= LABEL_MAX && !/[\u0000-\u001f\u007f-\u009f]/.test(t) ? t : null
}

/** Where the keys page lives: the published origin, or a local one for development (`AGENTISTICS_KEYS_URL`). */
export function keysOrigin(env: Record<string, string | undefined> = process.env): string | undefined {
  const v = env.AGENTISTICS_KEYS_URL?.trim().replace(/\/+$/, '')
  if (!v) return undefined
  try {
    const u = new URL(v)
    const local = u.hostname === '127.0.0.1' || u.hostname === 'localhost'
    return u.protocol === 'https:' || (u.protocol === 'http:' && local) ? u.origin : undefined
  } catch { return undefined }
}

/** The page shows this under the passkey; the machine knows no e-mail, so it names the product (decision PV.7b). */
export const PASSKEY_DISPLAY_NAME = 'agentistics backup key'

export interface PasskeyDeps {
  store: SealedStore
  api: BackupApi
  client: MachineClient
  now: () => number
  where: { cloudUrl: string; workspaceId: string }
  /** The vault's gesture, asked before an unlock seals an external key here (as `cloud-keys-recover` does). */
  confirm?: (header: Record<string, unknown>) => Promise<{ ok: true } | { ok: false; code: string; sentence: string }>
  /** Called after an unlock adopted the key: records the confirmed destination. */
  onAdopted?: (st: BackupState) => Promise<void>
  env?: Record<string, string | undefined>
}

export async function passkeyBegin(h: Record<string, unknown>, d: PasskeyDeps): Promise<CloudReply> {
  const purpose = h.purpose
  if (purpose !== 'register' && purpose !== 'unlock' && purpose !== 'test') return refuseP('bad-request', 'bad request')
  const lang = h.lang === 'pt' ? 'pt' : 'en'
  const now = d.now()
  sweepCeremonies(now)
  const local = await readBackupState(d.store)
  const label = purpose === 'register' ? cleanLabel(h.label ?? 'passkey') : ''
  if (label === null) return refuseP('bad-request', 'A passkey name is 1 to 64 characters, with no control characters.')
  if (purpose === 'register' || purpose === 'test') {
    if (!local) return refuseP('no_local_key', 'This machine does not have your backup key, so it cannot add or test a passkey. Open your key here first (`agentop cloud keys recover`).')
  } else if (local) return refuseP('already_local', 'This machine already has the backup key.')

  const key = await d.api.getBackupKey()
  if (!key) return refuseP('not_set', 'You have no backup key in the Cloud yet.')
  if (local && key.fingerprint !== local.backupKey.fingerprint) return refuseP('key_mismatch', 'The backup key in the Cloud is not the one this machine holds.')
  const passkeys = passkeysOf(key)
  let credentialIds: string[] = []
  let credentialId: string | undefined
  if (purpose === 'unlock') {
    credentialIds = passkeys.map(p => p.credentialId)
    if (!credentialIds.length) return refuseP('no_prf_wraps', 'You have no approved recovery passkey. Use your 24 recovery words instead.')
  } else if (purpose === 'test') {
    if (!passkeys.length) return refuseP('no_prf_wraps', 'You have no approved recovery passkey yet: approve it in the browser first (the link was shown when you added it), then test it.')
    const want = typeof h.credentialId === 'string' ? h.credentialId : passkeys.length === 1 ? passkeys[0]!.credentialId : ''
    if (!want) return refuseP('bad-request', 'Name the passkey to test (`agentop cloud backup passkey list`).')
    if (!passkeys.some(p => p.credentialId === want)) return refuseP('not_approved', 'That passkey is not approved yet: approve it in the browser first (the link was shown when you added it), then test it.')
    credentialId = want
    credentialIds = [want]
  }

  const ephemeral = newBackupKeypair()
  let opened: { sessionId: string; expiresIn: number; prfUserHandle?: string }
  try {
    opened = await d.api.openPrfSession(purpose === 'register' ? 'register' : 'unlock', b64u(ephemeral.publicKey), purpose === 'test')
  } catch (e) { ephemeral.privateKey.fill(0); throw e }
  const userHandle = purpose === 'register' ? unb64u(opened.prfUserHandle ?? prfOf(key).prfUserHandle) : null
  if (purpose === 'register' && userHandle?.length !== 16) {
    ephemeral.privateKey.fill(0)
    return refuseP('invalid_response', 'The Cloud did not hand out the passkey user handle this version needs.')
  }
  while (ceremonies.size >= MAX_CEREMONIES) drop(ceremonies.keys().next().value!)
  const handle = randomUUID()
  const expiresAt = now + opened.expiresIn * 1000
  ceremonies.set(handle, { purpose, ephemeral, sessionId: opened.sessionId, label: label ?? '', expiresAt, ...(credentialId ? { credentialId } : {}) })
  const url = keysUrl({
    op: purpose === 'register' ? 'register' : 'unlock', sessionId: opened.sessionId, machinePublicKey: ephemeral.publicKey, lang,
    expiresAt: Math.floor(expiresAt / 1000), ...(keysOrigin(d.env) ? { origin: keysOrigin(d.env)! } : {}),
    ...(purpose === 'register' ? { userHandle: userHandle!, maskedEmail: PASSKEY_DISPLAY_NAME } : { credentialIds }),
  })
  return {
    ok: true, handle, url, code: confirmationCode(ephemeral.publicKey), expiresIn: opened.expiresIn,
    ...(purpose !== 'register' ? { passkeys: passkeys.filter(p => credentialIds.includes(p.credentialId)).map(p => p.label) } : {}),
  }
}

export async function passkeyPoll(h: Record<string, unknown>, d: PasskeyDeps): Promise<CloudReply> {
  const handle = typeof h.handle === 'string' ? h.handle : ''
  const c = ceremonies.get(handle)
  // Its own ten minutes are up: said as the state it is, once; then the handle is gone.
  if (c && c.expiresAt <= d.now()) { drop(handle); return { ok: true, state: 'expired' } }
  sweepCeremonies(d.now())
  if (!c) return refuseP('no_ceremony', 'That passkey ceremony is no longer waiting (it expired, or the service restarted). Start again.')
  let r: Awaited<ReturnType<BackupApi['pollPrfSession']>>
  try {
    r = await d.api.pollPrfSession(c.sessionId, typeof h.wait === 'number' ? h.wait : 25)
  } catch (e) {
    if (e instanceof BackupApiError && e.code === 'prf_session_not_found') { drop(handle); return { ok: true, state: 'expired' } }
    throw e
  }
  if (r.state === 'waiting') return { ok: true, state: 'waiting' }
  if (r.state !== 'delivered' || !r.seal) {
    drop(handle)
    return r.state === 'consumed'
      ? refuseP('consumed', 'The keys page\'s answer was already taken by another request. Start again.')
      : { ok: true, state: 'expired' }
  }
  return finish(handle, c, r.seal, d, h)
}

export async function passkeyPaste(h: Record<string, unknown>, d: PasskeyDeps): Promise<CloudReply> {
  const handle = typeof h.handle === 'string' ? h.handle : ''
  const c = ceremonies.get(handle)
  if (!c || c.expiresAt <= d.now()) { drop(handle); return refuseP('no_ceremony', 'That passkey ceremony is no longer waiting. Start again.') }
  const seal = typeof h.text === 'string' ? parsePasteText(h.text) : null
  if (!seal) return refuseP('bad_paste', 'That is not the text the keys page shows (it starts with `agk1.`). Copy it again.')
  return finish(handle, c, seal, d, h)
}

const UNSUPPORTED: Record<string, string> = {
  prf_disabled: 'This password manager cannot hold backup keys yet (no PRF). Use Chrome with Google Password Manager or an iPhone with iCloud Keychain, or keep using your words.',
  prf_not_supported: 'This browser cannot hold backup keys yet (no PRF). Use Chrome with Google Password Manager or an iPhone with iCloud Keychain, or keep using your words.',
  prf_no_output: 'The passkey answered without the secret a backup key needs. Try again, or use your words.',
}

async function finish(handle: string, c: Ceremony, seal: RelaySeal, d: PasskeyDeps, h: Record<string, unknown>): Promise<CloudReply> {
  const opened = openRelaySeal(c.ephemeral.privateKey, c.sessionId, seal)
  if (!opened.ok) {
    // A seal that does not open for THIS ceremony: another session's, a tampered one, or junk. The ceremony stays
    // open for the relay or another paste until it expires.
    return refuseP('seal_refused', 'That answer does not belong to this ceremony (another link, or it was altered). Nothing was changed.')
  }
  drop(handle)
  const report = async (ok: boolean, credentialId?: string) => {
    if (c.purpose === 'register') return
    await d.api.finishPrfSession(c.sessionId, { ok, ...(credentialId ? { credentialId } : {}) }).catch(() => {})
  }
  if (opened.kind === 'unsupported') {
    await report(false)
    return { ok: true, state: 'unsupported', reason: opened.reason, sentence: UNSUPPORTED[opened.reason] }
  }
  const credentialId = b64u(opened.credentialId)
  try {
    const self = await d.client.getMachine()
    if (c.purpose === 'register') {
      const st = await readBackupState(d.store)
      if (!st) return refuseP('no_local_key', 'This machine no longer holds the backup key.')
      const bk = backupKeyOf(st)
      try {
        const wrap = sealPrfWrap(bk.privateKey, opened.prfFirst, opened.credentialId, { userId: self.ownerUserId, bkFingerprint: bkFingerprint32(bk.publicKey) })
        const put = await d.api.putPrfWrap(credentialId, { sessionId: c.sessionId, label: c.label, wrap })
        return { ok: true, state: 'pending', credentialId, label: c.label, approveUrl: put.approveUrl, pendingUntil: put.pendingUntil }
      } finally { bk.privateKey.fill(0) }
    }

    if (c.purpose === 'test' && c.credentialId !== credentialId) { await report(false); return refuseP('other_passkey', 'The page used another passkey than the one being tested. Nothing was changed.') }
    const key = await d.api.getBackupKey()
    if (!key) { await report(false); return refuseP('not_set', 'You have no backup key in the Cloud.') }
    const held = prfOf(key).prfWraps.find(w => w.credentialId === credentialId)
    const pub = rawOfSpki(key.publicKey)
    if (!held || !pub) { await report(false, credentialId); return refuseP('prf_wrap_not_found', 'The Cloud holds no approved wrap for that passkey.') }
    const r = openPrfWrap(held.wrap, opened.prfFirst, { userId: self.ownerUserId, bkFingerprint: bkFingerprint32(pub) })
    if (!r.ok) {
      await report(false, credentialId)
      return refuseP('wrap_refused', r.code === 'wrong-key'
        ? 'The passkey opened a key that is not your backup key. Nothing was stored.'
        : 'That passkey does not open the wrap the Cloud holds (it may have been altered). Nothing was stored. Use your 24 recovery words.')
    }
    try {
      if (c.purpose === 'test') {
        const st = await readBackupState(d.store)
        const same = !!st && Buffer.from(backupKeyOf(st).privateKey).equals(Buffer.from(r.privateKey))
        await report(same, credentialId)
        if (!same || !st) return refuseP('key_mismatch', 'The passkey opens a different key than the one this machine holds.')
        await writeBackupState(d.store, { ...st, recoveryPasskey: { active: true, tested: true } })
        return { ok: true, state: 'tested', credentialId, label: held.label }
      }
      if (d.confirm) {
        const g = await d.confirm(h)
        if (!g.ok) { await report(false, credentialId); return g }
      }
      const adopted = await adoptOpenedKey(d.store, d.api, key, r.privateKey, 'The key the Cloud lists is not the one your passkey opens. Nothing was stored.')
      await report(adopted.ok, credentialId)
      if (!adopted.ok) return adopted
      const st = await readBackupState(d.store)
      if (st) {
        // Opened with a passkey that just worked: it is active and its unlock is proven.
        const next: BackupState = { ...st, recoveryPasskey: { active: true, tested: true } }
        await writeBackupState(d.store, next)
        await d.onAdopted?.(next)
      }
      return { ok: true, state: 'opened', credentialId, label: held.label, fingerprint: adopted.fingerprint }
    } finally { r.privateKey.fill(0) }
  } finally {
    opened.prfFirst.fill(0)
  }
}

export async function passkeyList(d: PasskeyDeps): Promise<CloudReply> {
  const key = await d.api.getBackupKey()
  const st = await readBackupState(d.store).catch(() => null)
  return { ok: true, cloud: key !== null, passkeys: passkeysOf(key), recoveryPasskey: st?.recoveryPasskey ?? null }
}

export async function passkeyRemove(h: Record<string, unknown>, d: PasskeyDeps): Promise<CloudReply> {
  const id = typeof h.credentialId === 'string' && /^[A-Za-z0-9_-]{6,86}$/.test(h.credentialId) ? h.credentialId : ''
  if (!id) return refuseP('bad-request', 'bad request')
  const st = await readBackupState(d.store)
  if (!st) return refuseP('no_local_key', 'Only a machine that holds your backup key removes a passkey from here; otherwise remove it in the Cloud (browser).')
  const key = await d.api.getBackupKey()
  const all = passkeysOf(key)
  // A short id (the last characters the list shows) is accepted when it names exactly one passkey.
  const matches = all.filter(p => p.credentialId === id || p.credentialId.endsWith(id))
  const target = matches.length === 1 ? matches[0]!.credentialId : id
  await d.api.deletePrfWrap(target)
  const left = all.filter(p => p.credentialId !== target).length
  if (left === 0 && st.recoveryPasskey) await writeBackupState(d.store, { ...st, recoveryPasskey: { active: false, tested: false } })
  return { ok: true, removed: target, left }
}

/** Test seam. */
export const __resetPasskeyCeremonies = (): void => { for (const h of [...ceremonies.keys()]) drop(h) }
