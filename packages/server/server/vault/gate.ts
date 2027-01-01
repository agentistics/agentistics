/**
 * vault/gate.ts — the authenticator gate on the vault's own actions (SECRETS.4 §2), the recovery
 * key's life (§4) and the presence enrolment flow (§1.2, §7.3), in the SERVICE.
 *
 * `requireVaultStepUp(action, ctx)` is THE one gate (VAULT.UI routed every action through it; this is
 * where it becomes real). Its table is §2.4, exactly, and `VAULT_ACTION_ROWS` cannot be extended without
 * choosing a row for the new action:
 *
 *   action                                    code  gesture  grant reuse
 *   unlock                                    *     yes      —            (two-phase, completeUnlock)
 *     * per the UNLOCK POLICY (unlock-policy.ts, owner decision 2026-10-02): 'always' asks the code every
 *       time; 'hello-only' never at unlock (every other row below still asks it); 'daily' (the default)
 *       asks it on the first unlock after the service starts and once the N-hour window, anchored to the
 *       last gesture+code unlock and held in memory only, has expired.
 *   list / lock (HTTP) / set-auto-lock        yes   no       5-min 'read' grant
 *   set-unlock-policy                         yes   yes      none — fresh each time
 *   lock-local (TTY, auto-lock, SIGTERM)      no    no       —            (reducing exposure is never gated)
 *   change-protector / rekey / enroll-presence / disable-presence / reset / rotate-recovery /
 *   enroll-runner / rotate-runner / enroll-authenticator / add-passphrase
 *                                             yes   yes      none — fresh each time
 *
 * "yes" applies once there is something to ask: the code only once an authenticator is ENROLLED, the
 * gesture only once the vault HAS a presence wrapper (a machine with presence off keeps the SECRETS.2
 * behaviour plus the code — §1.2). A FROZEN gate refuses everything gated; RECOVERY mode refuses
 * everything but the three re-enrolment steps (§4.3), which it allows without the lost factors.
 *
 * The TOTP seed is sealed IN the vault (`vault/totp-seed`); it is opened per check and zeroed. A code is
 * never logged or audited; failures are audited as `vault.stepup-failed` / `vault.stepup-frozen`.
 */
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { join } from 'node:path'
import {
  FRESH_STEPUP, base32Encode, confirmPositions, confirmWords, durationWords, enrollPresence, entropyToWords, hasPresence,
  isPresenceId, isSilentId, judgeCode, matchTotp, mergeStepUpState, newRecoveryEntropy, openRecord, otpauthUri, parseAutoLockMinutes,
  parseStepUpState, presenceCode, presenceSentence, presenceDetailWords, recoveryProtector, parseVaultJson, writeRecoveryVerified, newDataKey, finishRetirement, RECOVERY_FILE, serializeVaultJson, PRESENCE_GESTURES, effectiveUnlockPolicy, parseUnlockPolicy, unlockNeedsCode, unlockWindowEndsMs, type UnlockMode, setGestureListener, setupCodeCommand, setupCodeWhere, skewWords, wordsToEntropy, writePrivateAtomic, revealAsks,
  type HeldPresence, type Protector, type ProtectorId, type StepUpState, type VaultJson, type WrapperRecord,
  ACTION_KINDS, ACTION_KINDS_ORDER, choiceFor, choicesFor, parseAuthPolicy, proofsFor, type ActionKind, type AuthPolicy, type ProofChoice, type VaultProofs,
} from '@agentistics/vault'
import { passwordFailure, withoutAuthenticator, logBridge, touchIdFailureSentence } from '@agentistics/vault'
import { checkVaultPassword, vaultPasswordWeakSentence } from '@agentistics/core'
import { readAuthPolicy, writeAuthPolicy, type AuthPolicyRead } from './auth-policy'
import { currentVaultPassword } from './password-context'
import {
  abandonPending, adoptPending, ensureVaultOpen, lockVault, noteVaultActivity, openWithRecovery, pendingUnlock, protectorById,
  recoveryStepDone, recoveryTodo, refused, sealToFile, secretFs, sentence, setAutoLockPeriod, vaultAudit, vaultDir, vaultLang,
  presenceWord, presenceCandidates, presenceSoon, chooseAutoProtector, vaultStatus, noteCodeUnlock, dropUnlockWindow, unlockWindowAnchor, onVaultLock,
  consumeFreshPresence, mintFresh, notePasswordResult, passwordPaused, passwordRefusal,
} from './service'
import { AGENTISTICS_DATA_DIR, DEFAULT_AGENTISTICS_DATA_DIR } from '../config'
import { realProtectorIo } from './io'
import { finishBundleRestore, markBundleWipePending } from './bundle-io'
import { codeWindowOpen, consumeGestureToken, openCodeWindow, readMobile } from './mobile'
import { REKEY_SUFFIX, abandonRekey, finishRekey, finishRekeyIfPending, markCommitted, prepareRekey } from './rekey'

// ── the table ────────────────────────────────────────────────────────────────────────────────

export type VaultAction =
  | 'unlock' | 'list' | 'lock' | 'lock-local' | 'set-auto-lock' | 'extend-open' | 'set-unlock-policy'
  | 'change-protector' | 'rekey' | 'enroll-presence' | 'disable-presence' | 'reset' | 'rotate-recovery'
  | 'enroll-runner' | 'rotate-runner' | 'enroll-authenticator' | 'add-passphrase' | 'create-recovery'
  // VAULT.PERSONAL (spec 2026-10-03-vault-personal.md §3)
  | 'personal-list' | 'personal-create' | 'personal-reveal' | 'personal-edit' | 'personal-trash' | 'personal-restore'
  | 'personal-restore-version' | 'personal-purge' | 'personal-group-write' | 'personal-group-delete' | 'personal-import-env'
  // VAULT.PERSONAL §7 — the phone. Each raises Windows Hello ON THE COMPUTER, on purpose: adding a way to
  // reveal, removing one, and loosening reveal to the code are escalations made at the desk.
  | 'mobile-passkey-add' | 'mobile-passkey-remove' | 'mobile-code-reveal'
  // VAULT.PERSONAL §8: handing secrets to an agent session is a reveal by proxy — the gesture, fresh.
  | 'personal-grant' | 'personal-grant-open'
  // VAULT.PERSONAL backup: erase the vault's older bundles from the GitHub backup — irreversible, so code + gesture, fresh.
  | 'personal-backup-wipe'
  // VAULT.PERSONAL §10 — opening from a phone. The phone's REQUEST to be registered costs the code
  // (fresh, no grant: it starts an escalation); the computer's APPROVAL costs Windows Hello, fresh, and
  // only on loopback — together a stolen code alone cannot enrol a device.
  | 'phone-enrol-request' | 'phone-enrol-approve'
  // Owner decision 2026-10-06: choosing which proof each kind of action asks (action-policy.ts).
  | 'set-auth-policy'
  // VAULT.V4: confirm each use of a sensitive secret. Same row as the auto-lock: a setting, code once, 5-min read grant.
  | 'set-confirm-each-use'
  // ENTREGA.GARANTIDA §2.3.1: the owner's fresh proof for a delivery move. Decided ONLY by `requireDeliveryOwner`;
  // the row exists so the Record compiles and the vault screen can draw it. Never in ACTION_KIND_OF / REMOTE_ROWS.
  | 'delivery-owner'
  // NAVEGADOR S4b: the person's fresh proof before a session's browser is unlocked (they take the controls).
  // Same primitive as 'delivery-owner' (`requireBrowserUnlockOwner`); never in ACTION_KIND_OF / REMOTE_ROWS.
  | 'browser-unlock'
  // PV.4c: the person's own confirmation before backups start leaving this machine for Agentistics Cloud, and again
  // whenever the destination changes (vault.sock is reachable by any same-user process, so the socket alone is not consent).
  | 'cloud-backup-confirm'
  // V1V.7 (E12): the person's own confirmation before a new viewer (or another of their machines) is trusted to
  // reach this computer from afar. The six digits prove WHICH device; this proves the PERSON confirmed it here.
  | 'cloud-viewer-approve'

export interface ActionRow { code: boolean; gesture: boolean; grant: 'read' | 'delivery' | null }

/** §2.4, exactly. A `Record` so a new action does not compile until its row is chosen. */
export const VAULT_ACTION_ROWS: Readonly<Record<VaultAction, ActionRow>> = {
  unlock: { code: true, gesture: true, grant: null },
  // VAULT.UI2 auth policy (owner, 2026-10-04): the vault being OPEN is the proof for metadata — opening it
  // already cost Hello/biometrics + the code. Viewing the list asks nothing more; the authenticator code is
  // the SECOND factor for critical actions only (open, recovery, export/restore, security settings, deleting).
  list: { code: false, gesture: false, grant: null },
  lock: { code: false, gesture: false, grant: null }, // locking only REDUCES exposure
  'set-auto-lock': { code: true, gesture: false, grant: 'read' },
  'set-confirm-each-use': { code: true, gesture: false, grant: 'read' },
  // Keep-open owes a fresh Hello (computer) or passkey (phone), never a code or read grant.
  'extend-open': { code: false, gesture: true, grant: null },
  // Owner decision 2026-10-02: loosening what an unlock asks is an escalation — code AND gesture, fresh.
  'set-unlock-policy': { code: true, gesture: true, grant: null },
  'lock-local': { code: false, gesture: false, grant: null },
  'change-protector': { code: true, gesture: true, grant: null },
  rekey: { code: true, gesture: true, grant: null },
  'enroll-presence': { code: true, gesture: true, grant: null },
  'disable-presence': { code: true, gesture: true, grant: null },
  reset: { code: true, gesture: true, grant: null },
  'rotate-recovery': { code: true, gesture: true, grant: null },
  'enroll-runner': { code: true, gesture: true, grant: null },
  'rotate-runner': { code: true, gesture: true, grant: null },
  'enroll-authenticator': { code: true, gesture: true, grant: null },
  'add-passphrase': { code: true, gesture: true, grant: null },
  // Review S2: the FIRST recovery key, asked by a page outside its own wizard — it hands out the root
  // key, so it costs the code (no grant reuse); the gesture is not owed because nothing is replaced.
  'create-recovery': { code: true, gesture: false, grant: null },
  // VAULT.PERSONAL §3. Metadata work rides the 5-minute 'read' grant. Everything that changes or deletes
  // a secret asks the gesture FRESH (owner, 2026-10-03: editing and deleting are dangerous and need
  // Windows Hello); the code may come from the grant there. Restoring a version and deleting for good
  // ask both, fresh. Reveal is its own rule (`requirePersonalReveal`): this row only draws its icons.
  'personal-list': { code: false, gesture: false, grant: null },
  'personal-create': { code: false, gesture: false, grant: null },
  // Reveal and send: Hello (PC) / the passkey (phone), never the code — and only for a secret with
  // "Sempre confirmar" ON (the default). `requirePersonalReveal` / the grants route decide per secret.
  'personal-reveal': { code: false, gesture: true, grant: null },
  'personal-edit': { code: false, gesture: true, grant: null },
  'personal-trash': { code: true, gesture: true, grant: 'read' },
  'personal-restore': { code: false, gesture: true, grant: null },
  'personal-restore-version': { code: true, gesture: true, grant: null },
  'personal-purge': { code: true, gesture: true, grant: null },
  'personal-group-write': { code: false, gesture: false, grant: null },
  'personal-group-delete': { code: true, gesture: true, grant: 'read' },
  'personal-import-env': { code: false, gesture: false, grant: null },
  'mobile-passkey-add': { code: true, gesture: true, grant: null },
  'mobile-passkey-remove': { code: true, gesture: true, grant: null },
  'mobile-code-reveal': { code: true, gesture: true, grant: null },
  // Sending secrets to a session is a reveal by proxy: Hello/biometrics when any chosen secret says "Sempre
  // confirmar"; with every chosen secret OFF, an OPEN vault is the proof (`personal-grant-open`).
  'personal-grant': { code: false, gesture: true, grant: null },
  'personal-grant-open': { code: false, gesture: false, grant: null },
  'personal-backup-wipe': { code: true, gesture: true, grant: null },
  // COFRE.DESBLOQUEIO: the phone's REQUEST asked the code; with the code gone it asks nothing — a phone
  // has no proof of its own yet (it is enrolling one). The request only QUEUES: nothing is registered
  // until the computer approves it with its own proof, fresh, on loopback (`phone-enrol-approve`).
  'phone-enrol-request': { code: false, gesture: false, grant: null },
  'phone-enrol-approve': { code: false, gesture: true, grant: null },
  // Changing what the vault asks is itself a security setting: by default code AND gesture, fresh — and,
  // once chosen, whatever the 'settings' kind says (never nothing: it is critical).
  'set-auth-policy': { code: true, gesture: true, grant: null },
  // Dedicated gate, never generic: a fresh gesture/password proof against the open vault, every time.
  'delivery-owner': { code: false, gesture: true, grant: null },
  // Dedicated gate too (`requireBrowserUnlockOwner`): fresh proof, single-use grant for ONE browser.
  'browser-unlock': { code: false, gesture: true, grant: null },
  // Sending a copy of everything the backup holds somewhere new: the code AND the gesture, fresh, every time.
  'cloud-backup-confirm': { code: true, gesture: true, grant: null },
  // Widening who may reach this computer from afar: the code AND the gesture, fresh, every time.
  'cloud-viewer-approve': { code: true, gesture: true, grant: null },
}

/**
 * Owner decision 2026-10-06 — the per-action policy (action-policy.ts). The actions whose proof the person
 * chooses, by KIND. An action absent from this map keeps its row above, whatever the policy says (creating,
 * the list, the enrolments, the phone's own steps). A kind's DEFAULT reproduces these actions' rows exactly,
 * so a vault that never chose anything asks what it asked before.
 */
export const ACTION_KIND_OF: Readonly<Partial<Record<VaultAction, ActionKind>>> = {
  'personal-reveal': 'reveal', // decided in requirePersonalReveal; mapped so the screen's icons follow
  'personal-grant': 'use',
  'personal-edit': 'edit',
  'personal-restore': 'edit',
  'personal-trash': 'delete-secret',
  'personal-purge': 'delete-secret',
  'personal-group-delete': 'delete-secret',
  'mobile-passkey-remove': 'delete-device',
  'personal-backup-wipe': 'wipe',
  reset: 'wipe',
  'set-auth-policy': 'settings',
  'set-unlock-policy': 'settings',
  'mobile-code-reveal': 'settings',
  'mobile-passkey-add': 'settings',
  'rotate-recovery': 'recovery',
}

/**
 * PURE. The row THIS caller is held to once the policy and the vault's proofs are known. The kind's
 * DEFAULT returns the table's row untouched (today's behaviour, grant reuse included). Any other choice
 * asks what `proofsFor` decides; the 'read' grant still stands for the code only where the table's row
 * already let it. `none` off this computer is the list's remote row — the code, riding the 'read' grant —
 * because "ask nothing" is a decision about the person AT THIS COMPUTER (review M3).
 */
export function policyRow(action: VaultAction, ctx: { session: string; loopback?: boolean }, policy: AuthPolicy | null, has: VaultProofs): ActionRow {
  const base = rowFor(action, ctx)
  const kind = ACTION_KIND_OF[action]
  if (!kind) return base
  const choice = choiceFor(policy, kind)
  if (choice === ACTION_KINDS[kind].default) return base
  const p = proofsFor(choice, has)
  if (!p.code && !p.gesture) {
    if (choice === 'none' && !ctx.loopback && !fromSocket(ctx)) return { code: true, gesture: false, grant: 'read' }
    return { code: false, gesture: false, grant: null }
  }
  return { code: p.code, gesture: p.gesture, grant: p.code && base.code ? base.grant : null }
}

/**
 * Review M3: the rows above that ask NOTHING (the open vault is the proof) are a decision about the
 * person AT THIS COMPUTER. While the local server still listens beyond loopback (security S-1), a peer
 * on the LAN / tailnet would otherwise read every name, note and grant — and import — on an open vault.
 * So a caller that is neither a page on this computer (`ctx.loopback`) nor the local socket gets the row
 * these actions had before (the code, riding the 5-minute 'read' grant). A phone that opened the vault
 * already holds that grant (the unlock's code is its step-up), so an authenticated phone is not re-asked.
 */
export const REMOTE_ROWS: Readonly<Partial<Record<VaultAction, ActionRow>>> = {
  list: { code: true, gesture: false, grant: 'read' },
  'personal-list': { code: true, gesture: false, grant: 'read' },
  'personal-create': { code: true, gesture: false, grant: 'read' },
  'personal-group-write': { code: true, gesture: false, grant: 'read' },
  'personal-import-env': { code: true, gesture: false, grant: 'read' },
  'personal-grant-open': { code: true, gesture: false, grant: 'read' },
}

/** PURE. The row THIS caller is held to: the table's, or — off this computer — the remote one. */
export function rowFor(action: VaultAction, ctx: { session: string; loopback?: boolean }): ActionRow {
  const remote = !ctx.loopback && !fromSocket(ctx) ? REMOTE_ROWS[action] : undefined
  return remote ?? VAULT_ACTION_ROWS[action]
}

/**
 * The local CLI's channel (vault.sock, 0600). An HTTP session is always namespaced `http:<…>` by
 * http.ts, so no cookie value can claim this one.
 */
export const SOCKET_SESSION = 'socket'
function fromSocket(ctx: { session: string }): boolean { return ctx.session === SOCKET_SESSION }

/**
 * Review M2: recovery mode lets the three re-enrolment steps through WITHOUT the lost code and gesture
 * — and two of them hand out a NEW root secret (the 24 words, the authenticator seed). Without a proof
 * of its own, that is "one XSS (or any reader of an HTTP reply) from the root key" (§9.8). The proof is
 * the channel: the words were typed on a terminal (`agentop vault recover`, TTY only), so the steps
 * that follow answer that same local socket — `agentop vault enroll` — and never an HTTP route.
 */
function recoveryTtyOnly(): Refusal {
  return refused('recovery-tty-only', vaultLang() === 'pt'
    ? 'O cofre está em modo de recuperação. Termine a configuração no terminal desta máquina: rode `agentop vault enroll`. Uma página não recebe uma chave nova.'
    : 'The vault is in recovery mode. Finish setting it up on this machine\'s terminal: run `agentop vault enroll`. A page is never handed a new key.')
}

/** §4.3: what RECOVERY mode still lets through (without the lost code / gesture). */
const RECOVERY_ALLOWED: ReadonlySet<VaultAction> = new Set(['enroll-presence', 'enroll-authenticator', 'rotate-recovery', 'lock-local', 'lock'])

// ── the step-up state: stepup.json (integrity, not secret) AND memory, the larger wins ──────────

const SEED_PURPOSE = 'vault/totp-seed'
const SEED_NAME = 'totp-seed'
export function seedFile(): string { return join(vaultDir(), 'totp-seed.sealed') }
function stateFile(): string { return join(vaultDir(), 'stepup.json') }

let _mem: StepUpState = FRESH_STEPUP
let _now: () => number = () => Date.now()

async function loadState(): Promise<StepUpState> {
  const raw = await secretFs().readFile(stateFile()).catch(() => null)
  _mem = mergeStepUpState(parseStepUpState(raw ? new TextDecoder().decode(raw) : null), _mem)
  return _mem
}
async function saveState(s: StepUpState): Promise<void> {
  // Memory follows the DECISION just made (a success lowers the counter on purpose); the larger-wins
  // merge applies when READING, so an older file never lowers what memory holds.
  _mem = s
  await writePrivateAtomic(secretFs(), stateFile(), new TextEncoder().encode(JSON.stringify(s) + '\n')).catch(() => {})
}

export async function stepUpState(): Promise<StepUpState> { return loadState() }

// ── grants: an HMAC key minted at start, never on disk; bound to the session and the class ────────

const GRANT_TTL_MS = 5 * 60_000
const GRANT_DOMAIN = 'agentistics-vault-grant/v1'
let _grantKey = randomBytes(32)

function sessionTag(session: string): string { return createHash('sha256').update(session).digest('hex').slice(0, 32) }

export function mintGrant(session: string, cls: 'read', nowMs = _now()): string {
  const payload = `${nowMs + GRANT_TTL_MS}.${cls}.${sessionTag(session)}`
  return `${payload}.${createHmac('sha256', _grantKey).update(`${GRANT_DOMAIN}.${payload}`).digest('hex')}`
}

export function grantValid(token: string | null | undefined, session: string, cls: 'read' | 'delivery', nowMs = _now()): boolean {
  // A `delivery` grant is single-use and scoped: it is spent ONLY by `consumeDeliveryGrant`, never "valid" here.
  if (!token || cls !== 'read') return false
  const dot = token.lastIndexOf('.')
  if (dot === -1) return false
  const payload = token.slice(0, dot)
  const mac = Buffer.from(token.slice(dot + 1))
  const want = Buffer.from(createHmac('sha256', _grantKey).update(`${GRANT_DOMAIN}.${payload}`).digest('hex'))
  if (mac.length !== want.length || !timingSafeEqual(mac, want)) return false
  const [exp, c, tag] = payload.split('.')
  return Number(exp) > nowMs && c === cls && tag === sessionTag(session)
}

// ── checking a code ─────────────────────────────────────────────────────────────────────────

export type Refusal = { ok: false; code: string; sentence: string }

function stepupRefusal(v: Exclude<ReturnType<typeof judgeCode>, { ok: true }>): Refusal {
  const lang = vaultLang()
  switch (v.code) {
    case 'stepup-frozen': return refused('stepup-frozen', sentence('stepup-frozen'))
    case 'stepup-paused': return refused('stepup-paused', sentence('stepup-paused', { duration: durationWords(v.untilMs - _now(), lang) }))
    case 'stepup-replayed': return refused('stepup-replayed', sentence('stepup-replayed'))
    case 'stepup-clock': { const w = skewWords(v.skewSteps, lang); return refused('stepup-clock', sentence('stepup-clock', { n: w.n, direction: w.direction })) }
    case 'stepup-wrong': return refused('stepup-wrong', sentence('stepup-wrong', { left: v.left }))
  }
}

/** Judge `code` against the seed sealed under `dek`/`kid`; persist the outcome; audit failures. */
async function checkCodeWith(dek: Uint8Array, kid: string, code: string): Promise<{ ok: true } | Refusal> {
  const sealed = await secretFs().readFile(seedFile())
  if (!sealed) return refused('stepup-not-enrolled', vaultLang() === 'pt' ? 'Nenhum autenticador está configurado neste cofre.' : 'No authenticator is set up for this vault.')
  const o = openRecord({ dek, kid, purpose: SEED_PURPOSE, name: SEED_NAME, bytes: sealed })
  if (!o.ok) return refused(o.code, sentence(o.code === 'purpose' ? 'purpose' : 'tampered', { file: '~/.agentistics/vault/totp-seed.sealed', restoreWith: 'agentop vault recover' }))
  const before = await loadState()
  let v: ReturnType<typeof judgeCode>
  try { v = judgeCode(o.plaintext, code, _now(), before) } finally { o.plaintext.fill(0) }
  await saveState(v.state)
  if (v.ok) return { ok: true }
  if (v.code !== 'stepup-paused') {
    vaultAudit({ type: v.state.frozen ? 'vault.stepup-frozen' : 'vault.stepup-failed' })
    dropUnlockWindow() // any failed code: the next unlock owes the code again (unlock policy)
  }
  if (v.state.frozen) lockVault('stepup-frozen')
  return stepupRefusal(v)
}

/**
 * COFRE.DESBLOQUEIO (owner, 2026-11-07): the authenticator code is gone from every flow. A vault that
 * still RECORDS one (`v.stepup`) is treated as having none — its code is never asked — and the record
 * is dropped the moment a new way of confirming is set up (`retireAuthenticator`). Every row that used
 * to ask the code now asks the person's own proof instead (`asProof`).
 */
function enrolled(_v: VaultJson): boolean { return false }

/**
 * PURE. The row as the person's ONE proof: wherever the table asked the code, it now asks the method
 * this vault confirms with (Touch ID, Windows Hello, a key, the vault password). The 'read' grant still
 * rides where the row had one, so a setting changed twice in five minutes is confirmed once.
 */
export function asProof(row: ActionRow): ActionRow {
  return row.code ? { code: false, gesture: true, grant: row.grant } : row
}
/** The proofs this vault can ask at all — what `proofsFor` decides against. */
export function proofsOf(v: VaultJson): VaultProofs { return { hasAuthenticator: enrolled(v), hasPresence: hasPresence(v) } }

/** v2.98.1: a kind this platform has but this build never offers (the page shows it as "coming soon"). */
function presenceSoonRefusal(id: ProtectorId): Refusal | null {
  if (!presenceSoon().includes(id)) return null
  return refused('presence-soon', vaultLang() === 'pt'
    ? 'A chave de segurança pelo Windows chega em breve. Por enquanto, use o Windows Hello neste computador. Nada foi alterado.'
    : 'Security keys through Windows are coming soon. For now, use Windows Hello on this computer. Nothing was changed.')
}

/** §2.4: prove a human gesture NOW, against the open key (a presence unwrap must give the same DEK). */
async function proveGesture(open: { dek: Uint8Array; kid: string; vault: VaultJson }): Promise<{ ok: true } | Refusal> {
  const presence = open.vault.wrappers.filter(x => isPresenceId(x.type))
  // COFRE.DESBLOQUEIO: the vault password is a proof too. When this request carries one, it is tried
  // FIRST (nobody should get a Touch ID dialog after typing the password); without one, a gesture method
  // is tried first and the password is asked for only when it is the vault's only way.
  const typed = currentVaultPassword() !== undefined
  const ordered = [...presence].sort((a, b) => ((a.type === 'password') === typed ? -1 : 0) - ((b.type === 'password') === typed ? -1 : 0))
  for (const w of ordered) {
    if (w.type === 'password') return provePassword(open, w)
    const p = protectorById(w.type)
    if (!p) continue
    const u = await p.unwrap(w, open.kid)
    if (u.ok) {
      const same = u.dek.length === open.dek.length && timingSafeEqual(Buffer.from(u.dek), Buffer.from(open.dek))
      u.dek.fill(0)
      if (same) return { ok: true }
      return refused('presence-lost', sentence('presence-required', { presence: presenceWord(w.type) }))
    }
    if (u.kind === 'denied') return refused('presence-cancelled', sentence('presence-required', { presence: presenceWord(w.type) }))
  }
  return refused('presence-required', sentence('presence-required', { presence: presenceWord(open.vault.wrappers.find(x => isPresenceId(x.type))?.type) }))
}

// ── the vault password as a proof (COFRE.DESBLOQUEIO, 2026-11-07) ─────────────────────────────

export function passwordRequired(): Refusal { return passwordRefusal('password-required') }

/**
 * Check the password the request carried against the vault's own wrapper (the same DEK must come out).
 * Wrong tries share the unlock's pause (service.ts `notePasswordResult`): five free, then a minute,
 * doubling, capped at an hour — never a lockout, the 24 words always open the vault.
 */
async function provePassword(open: { dek: Uint8Array; kid: string }, w: WrapperRecord): Promise<{ ok: true } | Refusal> {
  if (currentVaultPassword() === undefined) return passwordRequired()
  const paused = passwordPaused()
  if (paused) return paused
  const p = protectorById('password')
  if (!p) return passwordRequired()
  const u = await p.unwrap(w, open.kid)
  if (u.ok) {
    const same = u.dek.length === open.dek.length && timingSafeEqual(Buffer.from(u.dek), Buffer.from(open.dek))
    u.dek.fill(0)
    if (same) { notePasswordResult(true); return { ok: true } }
    return refused('presence-lost', sentence('presence-required', { presence: presenceWord('password') }))
  }
  if (u.kind === 'missing') return refused('presence-lost', sentence('presence-required', { presence: presenceWord('password') }))
  if (passwordFailure(u.reason) === 'password-required') return passwordRequired()
  notePasswordResult(false)
  return passwordPaused() ?? passwordRefusal('password-wrong')
}

export interface GateContext {
  /** The authenticator code, when the caller has one. */
  code?: string
  /** A 'read' grant from an earlier step-up (HTTP). */
  grant?: string | null
  /** What a grant is bound to: the HTTP session, or 'socket' for the local CLI. */
  session: string
  /** Review S2: the one-time code the service printed locally — the proof a FIRST enrolment over HTTP needs. */
  setupCode?: string
  /**
   * v2.98.1: this HTTP request came from a page opened ON this computer — the socket peer, `Host` and
   * `Origin` all loopback, no proxy header (http.ts `loopbackRequest`). Only http.ts sets it; the local
   * proof and the page recovery are honoured ONLY while it is true, request by request.
   */
  loopback?: boolean
  /** VAULT.PERSONAL §7: a phone's single-use gesture token (from a verified passkey assertion), and the action target it is bound to. */
  gestureToken?: string
  binding?: string
  /**
   * Review H2: the single-use proof the reply to THIS page's unlock carried (`x-vault-fresh`). It stands
   * for the gesture only for the same session and the action the unlock was declared for.
   */
  fresh?: string | null
  /** Review S7: the 24 words, typed on a TTY and passed ONLY by the socket — never read from an HTTP body. */
  words?: string
  /**
   * Leader decision 2: no words at hand — make NEW recovery words after presence instead. The old words
   * stop working (the data key they wrap is replaced), and a recovery key is owed.
   */
  replaceRecovery?: boolean
}

export type GateResult = { ok: true; grant?: string } | Refusal

/**
 * THE gate. Every vault action goes through here; `ctx.code` is checked fresh, a grant is accepted
 * only for its class, the gesture is proven by a real presence unwrap. `unlock` is not decided here
 * (it is the two-phase flow) — asking for it is a programming error and refuses.
 */
export async function requireVaultStepUp(action: VaultAction, ctx: GateContext): Promise<GateResult> {
  if (!VAULT_ACTION_ROWS[action]) return refused('bad-request', 'unknown vault action')
  let row = rowFor(action, ctx)
  if (action === 'unlock') return refused('bad-request', 'unlock is the two-phase flow (completeUnlock)')
  // The generic tail passes any row that is not a no-proof one; this one must never ride it (§2.3.1 item 1).
  if (action === 'delivery-owner') return refused('bad-request', 'use requireDeliveryOwner')
  if (action === 'browser-unlock') return refused('bad-request', 'use requireBrowserUnlockOwner')
  if (action === 'personal-grant-open' && !row.code && !row.gesture) {
    // No proof — but the vault must BE open (a locked one is the composer's one inline unlock, not a grant).
    if (recoveryTodo()) return refused('recovery-mode', sentence('recovery-mode'))
    if (!(await ensureVaultOpen({ create: false, migrate: false }))) return refused('locked', sentence('locked'))
    noteVaultActivity()
    return { ok: true }
  }
  // Only locking passes unconditionally (it reduces exposure). A no-proof row (the list, creating, …) still
  // refuses in recovery, when frozen and when the vault is LOCKED — it just asks nothing more of the person.
  if (!row.code && !row.gesture && (action === 'lock' || action === 'lock-local')) return { ok: true }
  const todo = recoveryTodo()
  if (todo) {
    if (!RECOVERY_ALLOWED.has(action)) return refused('recovery-mode', sentence('recovery-mode'))
    if (action !== 'lock' && action !== 'lock-local' && !fromSocket(ctx) && !recoverPageHeld(ctx)) return recoveryTtyOnly()
    return { ok: true }
  }
  const state = await loadState()
  if (state.frozen) return refused('stepup-frozen', sentence('stepup-frozen'))
  const o = await ensureVaultOpen({ create: false, migrate: false })
  if (!o) {
    // A locked vault: only what reduces exposure needs no proof — everything else needs the vault open.
    if (action === 'lock') return { ok: true }
    if (action === 'reset') return resetUnopenable(ctx)
    return refused('locked', sentence('locked'))
  }
  if (action === 'cloud-viewer-approve') {
    // Every door reaches this gate, including same-user shell clients of vault.sock. A silent
    // protector is not a person's approval, even when the caller forges a loopback Origin.
    if (!hasPresence(o.vault)) return refused('no-presence', vaultLang() === 'pt'
      ? 'Ative o Windows Hello, Touch ID ou uma passkey no cofre para aprovar dispositivos.'
      : 'Turn on Windows Hello, Touch ID or a passkey in the vault to approve devices.')
  }
  if (action === 'extend-open') {
    if ((ctx.loopback || fromSocket(ctx)) && !hasPresence(o.vault)) return noPresenceRefusal()
    const g = await gestureFor(action, ctx, o)
    if (!g.ok) return g
    noteVaultActivity()
    return { ok: true }
  }
  // Owner decision 2026-10-06: the person's choice for this kind of action, against what the vault can ask.
  if (ACTION_KIND_OF[action]) row = policyRow(action, ctx, (await readAuthPolicy()).policy, proofsOf(o.vault))
  // COFRE.DESBLOQUEIO: a row that asked ONLY the code now asks the person's proof — and keeps its grant,
  // so a 'read' grant still stands for it within five minutes. A row that asked the gesture keeps asking
  // it FRESH (a grant never stood for a gesture, and still does not).
  if (row.code && !row.gesture && hasPresence(o.vault)) {
    if (!(row.grant === 'read' && grantValid(ctx.grant, ctx.session, 'read'))) {
      const g = await gestureFor(action, ctx, o)
      if (!g.ok) return g
      noteVaultActivity()
      return row.grant === 'read' ? { ok: true, grant: mintGrant(ctx.session, 'read') } : { ok: true }
    }
  }
  if (row.gesture && hasPresence(o.vault)) {
    const g = await gestureFor(action, ctx, o)
    if (!g.ok) return g
  }
  // A no-proof row (polled lists, the header's lock dot) is NOT use: counting it would keep an open tab's
  // vault from ever auto-locking.
  if (row.code || row.gesture) noteVaultActivity()
  return { ok: true }
}

/**
 * Review S3: reset of a vault that CANNOT open. Its sentence (protector-lost) tells the user to run
 * `agentop vault reset`, and the gate then refused it as "locked" — there is no code to check when the
 * seed is sealed inside the vault that will not open. A reset reveals nothing (it deletes), so when the
 * key is provably GONE (protector-lost, corrupt) the local terminal may reset with its own confirmation;
 * a vault that is merely locked must be unlocked first, so the code and gesture are still asked.
 */
async function resetUnopenable(ctx: GateContext): Promise<GateResult> {
  const st = (await vaultStatus()).state
  if ((st === 'protector-lost' || st === 'corrupt') && fromSocket(ctx)) return { ok: true }
  return refused('reset-needs-unlock', vaultLang() === 'pt'
    ? 'O cofre está trancado. Destranque-o primeiro (`agentop vault unlock`): apagar o cofre pede o seu código e a confirmação pessoal. Se a chave dele sumiu de vez, o terminal pode apagá-lo sem isso.'
    : 'The vault is locked. Unlock it first (`agentop vault unlock`): resetting it asks for your code and your presence. If its key is gone for good, the terminal can reset it without them.')
}

/**
 * VAULT.PERSONAL §3 — REVEAL. The gesture EVERY time (no grant ever stands for it); the code too when
 * the unlock policy is `always`; with no presence enrolled, the code alone, fresh; with neither, refused
 * (a reveal that asks nothing is not a gate). Frozen, recovery mode and a locked vault refuse as the
 * table does.
 */
export async function requirePersonalReveal(ctx: GateContext, opts: { confirm?: boolean } = {}): Promise<GateResult> {
  if (recoveryTodo()) return refused('recovery-mode', sentence('recovery-mode'))
  const state = await loadState()
  if (state.frozen) return refused('stepup-frozen', sentence('stepup-frozen'))
  const o = await ensureVaultOpen({ create: false, migrate: false })
  if (!o) return refused('locked', sentence('locked'))
  // "Sempre confirmar" OFF on this secret: the open vault is the proof (owner, 2026-10-04) — at THIS
  // computer. Off it, the remote row of the list applies (review M3): the code, or the 'read' grant.
  if (opts.confirm === false) {
    if (!ctx.loopback && !fromSocket(ctx)) return requireVaultStepUp('personal-list', ctx)
    noteVaultActivity()
    return { ok: true }
  }
  // Owner decision 2026-10-06: a choice other than today's goes its own, explicit way.
  const choice = choiceFor((await readAuthPolicy()).policy, 'reveal')
  if (choice !== ACTION_KINDS.reveal.default) return revealByPolicy(choice, ctx, o)
  // The authenticator code is never part of a reveal when a presence proof exists (Hello / passkey).
  const asks = revealAsks({ hasPresence: hasPresence(o.vault), hasAuthenticator: enrolled(o.vault), unlockMode: 'daily' })
  if (asks.blocked) return revealNeedsSetup()
  if (!ctx.loopback && asks.gesture) {
    // The phone (§7): a passkey token for THIS item+field, or — only when the owner opted in — the code,
    // which opens a 30-second reveal window for this session. Never a Hello prompt on the computer.
    if (consumeGestureToken(ctx.session, ctx.gestureToken, `personal-reveal:${ctx.binding ?? ''}`)) { noteVaultActivity(); return { ok: true } }
    if ((await readMobile()).codeReveal && enrolled(o.vault)) {
      if (codeWindowOpen(ctx.session)) { noteVaultActivity(); return { ok: true } }
      if (!ctx.code) return refused('stepup-required', sentence('stepup-required'))
      const c = await checkCodeWith(o.dek, o.kid, ctx.code)
      if (!c.ok) return c
      openCodeWindow(ctx.session)
      noteVaultActivity()
      return { ok: true }
    }
    return refused('mobile-gesture-required', vaultLang() === 'pt'
      ? 'Para ver um segredo neste aparelho, confirme com a digital (registre a passkey deste celular) ou peça ao computador para aceitar o código (Ajustes do cofre, no computador).'
      : 'To see a secret on this device, confirm with your biometrics (register this phone\'s passkey) or let the computer accept the code (vault settings, on the computer).')
  }
  if (asks.code) {
    if (!ctx.code) return refused('stepup-required', sentence('stepup-required'))
    const c = await checkCodeWith(o.dek, o.kid, ctx.code)
    if (!c.ok) return c
  }
  if (asks.gesture && !(ctx.loopback && consumeFreshPresence({ session: ctx.session, token: ctx.fresh, binding: `personal-reveal:${ctx.binding ?? ''}` }))) { const g = await proveGesture(o); if (!g.ok) return g }
  noteVaultActivity()
  return { ok: true }
}

/**
 * RN.6c — COPY a personal secret off this computer. Its own proof, never the reveal's: ALWAYS a presence gesture raised
 * NOW, whatever the person chose for "view" (`none` or `code` spare nothing here), whatever "always confirm" says, and
 * with no reusable token — so no proof of any other action stands for a copy, and a copy leaves none behind. Only on
 * this computer. With no presence method there is nothing to ask, so the copy is refused.
 */
export async function requirePersonalCopy(ctx: GateContext): Promise<GateResult> {
  if (recoveryTodo()) return refused('recovery-mode', sentence('recovery-mode'))
  const state = await loadState()
  if (state.frozen) return refused('stepup-frozen', sentence('stepup-frozen'))
  const o = await ensureVaultOpen({ create: false, migrate: false })
  if (!o) return refused('locked', sentence('locked'))
  if (!ctx.loopback) return phoneGestureRefusal()
  if (!hasPresence(o.vault)) {
    return refused('reveal-needs-setup', vaultLang() === 'pt'
      ? 'Copiar uma chave para fora deste computador sempre pede a sua confirmação na hora. Escolha no Cofre como ele confirma que é você (Touch ID ou senha do Mac, Windows Hello, ou uma senha do cofre) e tente de novo.'
      : 'Copying a key off this computer always asks you to confirm it right then. In the Vault, choose how it confirms it is you (Touch ID or the Mac password, Windows Hello, or a vault password) and try again.')
  }
  const g = await proveGesture(o)
  if (!g.ok) return g
  noteVaultActivity()
  return { ok: true }
}

function revealNeedsSetup(): Refusal {
  return refused('reveal-needs-setup', vaultLang() === 'pt'
    ? 'Para ver um segredo, o cofre precisa pedir uma confirmação sua. Escolha primeiro como ele confirma que é você (Touch ID ou senha do Mac, Windows Hello, ou uma senha do cofre).'
    : 'To see a secret, the vault must ask you to confirm. First choose how it confirms it is you (Touch ID or the Mac password, Windows Hello, or a vault password).')
}

function phoneGestureRefusal(): Refusal {
  return refused('mobile-gesture-required', vaultLang() === 'pt'
    ? 'Neste aparelho, confirme com a digital (a passkey registrada para o cofre). Sem ela, faça isto no computador.'
    : 'On this device, confirm with your biometrics (the passkey registered for the vault). Without it, do this on the computer.')
}

/**
 * A reveal under a choice the person made (action-policy.ts), other than today's default:
 *  - `none`: the open vault is the proof at this computer; off it, the list's remote row (the code / grant);
 *  - otherwise `proofsFor` decides against what the vault has. The code is checked FRESH (off this computer,
 *    a code-only reveal opens the same 30-second window the phone's opt-in uses); the gesture is the
 *    presence unwrap here and a phone passkey's single-use token off it — never a prompt on an empty desk.
 */
async function revealByPolicy(choice: ProofChoice, ctx: GateContext, o: { dek: Uint8Array; kid: string; vault: VaultJson }): Promise<GateResult> {
  const remote = !ctx.loopback && !fromSocket(ctx)
  if (choice === 'none') {
    if (remote) return requireVaultStepUp('personal-list', ctx)
    noteVaultActivity()
    return { ok: true }
  }
  const p = proofsFor(choice, proofsOf(o.vault))
  if (!p.code && !p.gesture) return revealNeedsSetup()
  const binding = `personal-reveal:${ctx.binding ?? ''}`
  if (p.code) {
    const windowed = remote && !p.gesture && codeWindowOpen(ctx.session)
    if (!windowed) {
      if (!ctx.code) return refused('stepup-required', sentence('stepup-required'))
      const c = await checkCodeWith(o.dek, o.kid, ctx.code)
      if (!c.ok) return c
      if (remote && !p.gesture) openCodeWindow(ctx.session)
    }
  }
  if (p.gesture) {
    if (remote) {
      if (!consumeGestureToken(ctx.session, ctx.gestureToken, binding)) return phoneGestureRefusal()
    } else if (!(ctx.loopback && consumeFreshPresence({ session: ctx.session, token: ctx.fresh, binding }))) {
      const g = await proveGesture(o)
      if (!g.ok) return g
    }
  }
  noteVaultActivity()
  return { ok: true }
}

/**
 * The gesture an action owes. On loopback (and on the socket) it is the vault's own presence unwrap —
 * Windows Hello on this computer. OFF loopback, for a personal-secret action, the service never raises
 * a prompt on an empty desk: the gesture is a phone passkey's single-use token, bound to this session
 * and to exactly this action and target (VAULT.PERSONAL §7).
 */
async function gestureFor(action: VaultAction, ctx: GateContext, o: { dek: Uint8Array; kid: string; vault: VaultJson }): Promise<{ ok: true } | Refusal> {
  // The Hello that just opened the vault covers the ONE send that follows it (single-use, 90 s) — only for
  // the page whose unlock reply carried the proof, in its session, for the session it declared (review H2).
  if (action === 'personal-grant' && ctx.loopback && consumeFreshPresence({ session: ctx.session, token: ctx.fresh, binding: `personal-grant:${ctx.binding ?? ''}` })) return { ok: true }
  if ((action.startsWith('personal-') || action === 'extend-open') && !ctx.loopback && !fromSocket(ctx)) {
    if (consumeGestureToken(ctx.session, ctx.gestureToken, `${action}:${ctx.binding ?? ''}`)) return { ok: true }
    return phoneGestureRefusal()
  }
  // COFRE.DESBLOQUEIO: what used to be the CODE is now this proof, and a code could be typed anywhere —
  // a Touch ID / Hello dialog cannot. Off this computer, a non-personal action never raises a dialog on
  // an empty desk: it is done at the computer (or rides the 'read' grant a phone's unlock already holds).
  if (!ctx.loopback && !fromSocket(ctx) && !(currentVaultPassword() !== undefined && o.vault.wrappers.some(w => w.type === 'password'))) return phoneGestureRefusal()
  return proveGesture(o)
}

// ── the owner's proof for a delivery move (ENTREGA.GARANTIDA §2.3.1) ─────────────────────────────

/** A `delivery` grant: scoped to ONE piece + move, bound to the browser session on loopback, ≤ 5 min, single-use. */
export interface DeliveryScope { pieceKey: string; move: string }
const _liveDeliveryGrants = new Map<string, number>() // nonce → expiry (ms)

function scopeTag(s: DeliveryScope): string { return createHash('sha256').update(`${s.pieceKey}\u0000${s.move}`).digest('hex').slice(0, 32) }
/** What the audit log and the REST principal carry instead of the token: a hash, never the grant itself. */
export function deliveryGrantHash(token: string): string { return createHash('sha256').update(token).digest('hex').slice(0, 16) }

/**
 * The two OWNER grant classes. Same shape, same single-use store, but the class is in the MAC'd payload: a
 * `delivery` grant never unlocks a browser and a `browser-unlock` grant never stands for a delivery move.
 */
type OwnerGrantClass = 'delivery' | 'browser-unlock' | 'browser-profiles'

function mintOwnerGrant(cls: OwnerGrantClass, session: string, scope: DeliveryScope, nowMs = _now()): string {
  const nonce = randomBytes(12).toString('hex')
  const exp = nowMs + GRANT_TTL_MS
  for (const [n, e] of _liveDeliveryGrants) if (e <= nowMs) _liveDeliveryGrants.delete(n)
  _liveDeliveryGrants.set(nonce, exp)
  const payload = `${exp}.${cls}.${sessionTag(session)}.${scopeTag(scope)}.${nonce}`
  return `${payload}.${createHmac('sha256', _grantKey).update(`${GRANT_DOMAIN}.${payload}`).digest('hex')}`
}

export type DeliveryGrantUse = { ok: true; grantId: string } | { ok: false; code: 'grant-invalid' | 'grant-scope' | 'owner-proof-local-only' }

function consumeOwnerGrant(cls: OwnerGrantClass, token: string | null | undefined, ctx: { session: string; loopback?: boolean }, scope: DeliveryScope, nowMs: number): DeliveryGrantUse {
  if (!ctx.loopback && !fromSocket(ctx)) return { ok: false, code: 'owner-proof-local-only' }
  if (!token) return { ok: false, code: 'grant-invalid' }
  const dot = token.lastIndexOf('.')
  if (dot === -1) return { ok: false, code: 'grant-invalid' }
  const payload = token.slice(0, dot)
  const mac = Buffer.from(token.slice(dot + 1))
  const want = Buffer.from(createHmac('sha256', _grantKey).update(`${GRANT_DOMAIN}.${payload}`).digest('hex'))
  if (mac.length !== want.length || !timingSafeEqual(mac, want)) return { ok: false, code: 'grant-invalid' }
  const [exp, c, stag, ctag, nonce] = payload.split('.')
  if (c !== cls || stag !== sessionTag(ctx.session) || !nonce || Number(exp) <= nowMs || (_liveDeliveryGrants.get(nonce) ?? 0) <= nowMs) return { ok: false, code: 'grant-invalid' }
  if (ctag !== scopeTag(scope)) return { ok: false, code: 'grant-scope' }
  _liveDeliveryGrants.delete(nonce)
  return { ok: true, grantId: deliveryGrantHash(token) }
}

/**
 * Spend a `delivery` grant for ONE move. Single-use: a success deletes it. A grant minted for another piece or
 * move is `grant-scope` and is NOT spent (it was not used); an expired, forged, unknown, other-session or
 * already-spent one is `grant-invalid`. A `read` grant never reaches here (its class differs) and this one never stands for a `read`.
 */
export function consumeDeliveryGrant(token: string | null | undefined, ctx: { session: string; loopback?: boolean }, scope: DeliveryScope, nowMs = _now()): DeliveryGrantUse {
  return consumeOwnerGrant('delivery', token, ctx, scope, nowMs)
}

/** NAVEGADOR S4b: the scope a browser-unlock grant is bound to — ONE session's browser. */
function browserScope(managedId: string): DeliveryScope { return { pieceKey: `browser:${managedId}`, move: 'unlock' } }

/**
 * Spend a `browser-unlock` grant for ONE session's browser. Same rules as `consumeDeliveryGrant`: single-use,
 * ≤ 5 min, loopback (or the CLI socket), this HTTP session; another browser's grant is `grant-scope` (not spent).
 */
export function consumeBrowserUnlockGrant(token: string | null | undefined, ctx: { session: string; loopback?: boolean }, managedId: string, nowMs = _now()): DeliveryGrantUse {
  if (!managedId) return { ok: false, code: 'grant-invalid' }
  return consumeOwnerGrant('browser-unlock', token, ctx, browserScope(managedId), nowMs)
}

/** NAVEGADOR S12 r4: the one scope "Delete profiles" is bound to (the personal profile's cookies and logins). */
const PROFILES_SCOPE: DeliveryScope = { pieceKey: 'browser:profiles', move: 'delete' }

/** Spend a `browser-profiles` grant (single-use, ≤ 5 min, loopback or the CLI socket, this HTTP session). */
export function consumeBrowserProfilesGrant(token: string | null | undefined, ctx: { session: string; loopback?: boolean }, nowMs = _now()): DeliveryGrantUse {
  return consumeOwnerGrant('browser-profiles', token, ctx, PROFILES_SCOPE, nowMs)
}

function ownerProofUnavailable(): Refusal {
  return refused('owner-proof-unavailable', vaultLang() === 'pt'
    ? 'Este cofre só tem proteção silenciosa (qualquer programa seu poderia pedir). Adicione uma senha ou o Windows Hello / Touch ID ao cofre para provar que é você.'
    : 'This vault has silent protection only (any program of yours could ask it). Add a password or Windows Hello / Touch ID to the vault to prove it is you.')
}
function ownerProofLocalOnly(): Refusal {
  return refused('owner-proof-local-only', vaultLang() === 'pt'
    ? 'Esta confirmação só pode ser feita neste computador.'
    : 'This confirmation can only be given on this computer.')
}

/**
 * THE owner's proof for a delivery move. Always a FRESH `proveGesture` against the open vault's DEK (the
 * typed vault password first, else the gesture of the vault's own presence wrapper) — "the vault is open" is
 * never sufficient, and nothing earlier (`fresh` token, `read` grant, policy `none`) stands for it. A vault
 * with silent wrappers only has no human to ask: `owner-proof-unavailable`. Off this computer: `owner-proof-local-only`.
 * Success mints a single-use `delivery` grant scoped to `scope`.
 */
export async function requireDeliveryOwner(ctx: GateContext, scope: DeliveryScope): Promise<GateResult> {
  if (!ctx.loopback && !fromSocket(ctx)) return ownerProofLocalOnly()
  if (!scope.pieceKey || !scope.move) return refused('bad-request', 'a delivery proof names the piece and the move')
  const proven = await proveOwnerFresh()
  if (!proven.ok) return proven
  const grant = mintOwnerGrant('delivery', ctx.session, scope)
  vaultAudit({ type: 'delivery.owner-proof', purpose: deliveryGrantHash(grant), name: `${scope.pieceKey}|${scope.move}`.slice(0, 200) })
  return { ok: true, grant }
}

/** The owner proof both dedicated gates share: never "the vault is open", always a fresh human proof. */
async function proveOwnerFresh(): Promise<{ ok: true } | Refusal> {
  if (recoveryTodo()) return refused('recovery-mode', sentence('recovery-mode'))
  const state = await loadState()
  if (state.frozen) return refused('stepup-frozen', sentence('stepup-frozen'))
  const o = await ensureVaultOpen({ create: false, migrate: false })
  if (!o) return refused('locked', sentence('locked'))
  if (!hasPresence(o.vault)) return ownerProofUnavailable()
  const g = await proveGesture(o)
  if (!g.ok) return g
  noteVaultActivity()
  return { ok: true }
}

function browserProofNoVault(): Refusal {
  return refused('owner-proof-unavailable', vaultLang() === 'pt'
    ? 'Para assumir o navegador de uma sessão, o agentistics precisa confirmar que é você. Abra o Cofre e crie uma senha (ou ative o Windows Hello / Touch ID); depois tente de novo.'
    : 'To take over a session\'s browser, agentistics needs to confirm it is you. Open the Vault and set a password (or turn on Windows Hello / Touch ID), then try again.')
}

/**
 * NAVEGADOR S4b — the person's proof before a session's browser is unlocked. The SAME primitive as
 * `requireDeliveryOwner` (fresh `proveGesture`: the typed vault password first, else the vault's own human
 * wrapper; silent-only → `owner-proof-unavailable`; off this computer → `owner-proof-local-only`), minting a
 * single-use `browser-unlock` grant bound to this HTTP session and to THAT browser only. Who the process is
 * (the socket check, `browser-caller.ts`) is a hint layered on top; this is the proof.
 */
export async function requireBrowserUnlockOwner(ctx: GateContext, managedId: string): Promise<GateResult> {
  if (!ctx.loopback && !fromSocket(ctx)) return ownerProofLocalOnly()
  if (typeof managedId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(managedId)) return refused('bad-request', 'a browser proof names the session (its managed id)')
  if ((await vaultStatus()).state === 'uninitialized') return browserProofNoVault()
  const proven = await proveOwnerFresh()
  if (!proven.ok) return proven.code === 'owner-proof-unavailable' ? browserProofNoVault() : proven
  const grant = mintOwnerGrant('browser-unlock', ctx.session, browserScope(managedId))
  vaultAudit({ type: 'browser.owner-proof', purpose: deliveryGrantHash(grant), name: managedId })
  return { ok: true, grant }
}

function profilesProofNoVault(): Refusal {
  return refused('owner-proof-unavailable', vaultLang() === 'pt'
    ? 'Para apagar os perfis do navegador, o agentistics precisa confirmar que é você. Abra o Cofre e crie uma senha (ou ative o Windows Hello / Touch ID); depois tente de novo.'
    : 'To delete the browser profiles, agentistics needs to confirm it is you. Open the Vault and set a password (or turn on Windows Hello / Touch ID), then try again.')
}

/**
 * NAVEGADOR S12 r4 — the person's proof before "Delete profiles". Same primitive as the padlock unlock (fresh
 * `proveGesture`), minting a single-use `browser-profiles` grant. The socket check is only a hint: a same-user
 * agent that escapes the process tree (`systemd-run --user`, `setsid -f env -i`) looks like the person.
 */
export async function requireBrowserProfilesOwner(ctx: GateContext): Promise<GateResult> {
  if (!ctx.loopback && !fromSocket(ctx)) return ownerProofLocalOnly()
  if ((await vaultStatus()).state === 'uninitialized') return profilesProofNoVault()
  const proven = await proveOwnerFresh()
  if (!proven.ok) return proven.code === 'owner-proof-unavailable' ? profilesProofNoVault() : proven
  const grant = mintOwnerGrant('browser-profiles', ctx.session, PROFILES_SCOPE)
  vaultAudit({ type: 'browser.owner-proof', purpose: deliveryGrantHash(grant), name: 'profiles-delete' })
  return { ok: true, grant }
}

function personalProofNoVault(): Refusal {
  return refused('owner-proof-unavailable', vaultLang() === 'pt'
    ? 'Para usar o navegador pessoal, o agentistics precisa confirmar que é você. Abra o Cofre e crie uma senha (ou ative o Windows Hello / Touch ID); depois tente de novo.'
    : 'To use your own browser, agentistics needs to confirm it is you. Open the Vault and set a password (or turn on Windows Hello / Touch ID), then try again.')
}

/**
 * The grant for the person's OWN browser (short-lived, random, in memory, revocable — `browser/personal-grant.ts`).
 *
 * BARRA-SEM-SENHA (owner 01/12 and 07/12): an identified person (`verifiedPerson`: this computer or the owner's
 * tailnet) gets it with no Vault at all — locked, absent or never set up. Every door still refuses a known session
 * holding it; a stored secret (a saved login) keeps its own vault ask, at its use.
 *
 * `vaultFallback` is the ONE case the Vault is still asked: a platform with no /proc (macOS, native Windows),
 * where the socket cannot name a local caller, on a page of this computer. Everyone else is refused in words
 * that never mention the Vault.
 */
export async function mintPersonalBrowserGrant(
  ctx: GateContext,
  opts: { verifiedPerson?: boolean; vaultFallback?: boolean; silent?: boolean } = {},
): Promise<{ ok: true; grant: string; expiresAt: number } | Refusal> {
  const { personalGrants, personalAccessSentence } = await import('../browser/personal-grant')
  const mint = (name: 'personal-socket' | 'personal') => {
    const minted = personalGrants().mint(ctx.session)
    vaultAudit({ type: 'browser.owner-proof', purpose: deliveryGrantHash(minted.token), name })
    return { ok: true as const, grant: minted.token, expiresAt: minted.expiresAt }
  }
  if (opts.verifiedPerson) return mint('personal-socket')
  if (!opts.vaultFallback || (!ctx.loopback && !fromSocket(ctx))) {
    return refused('personal-proof-required', personalAccessSentence(vaultLang() === 'pt' ? 'pt' : 'en'))
  }
  // The panel's own ask on opening: never a dialog nobody clicked for — the button is the explicit ask.
  if (opts.silent) {
    return refused('vault-proof-fallback', vaultLang() === 'pt'
      ? 'Para usar o navegador pessoal, confirme que é você com o Cofre (senha, Windows Hello ou Touch ID).'
      : 'To use your own browser, confirm it is you with the Vault (password, Windows Hello or Touch ID).')
  }
  if ((await vaultStatus()).state === 'uninitialized') return personalProofNoVault()
  const proven = await proveOwnerFresh()
  if (!proven.ok) return proven.code === 'owner-proof-unavailable' ? personalProofNoVault() : proven
  return mint('personal')
}

/**
 * Switch `delivery.ownerProof`. Owner-only in BOTH directions: a fresh vault proof (so a worker cannot flip it).
 * `required` is offered only where the vault has a human wrapper (`owner-proof-unavailable` otherwise — the proof
 * itself refuses a silent-only vault). The proof's grant is spent here; nothing leaks to the caller.
 */
export async function setOwnerProofMode(mode: unknown, ctx: GateContext): Promise<GateResult> {
  if (mode !== 'legacy' && mode !== 'required') return refused('bad-request', 'mode must be legacy or required')
  const r = await requireDeliveryOwner(ctx, { pieceKey: '*', move: `mode:${mode}` })
  if (!r.ok) return r
  const { writeOwnerProofMode } = await import('../delivery/owner-mode')
  await writeOwnerProofMode(mode)
  return { ok: true }
}

/** True when this vault can give an owner proof at all (a human wrapper). `false` for silent-only; `null` when the vault is not open to ask. */
export async function ownerProofAvailable(): Promise<boolean | null> {
  const s = await vaultStatus()
  if (s.state === 'uninitialized') return false
  const o = await ensureVaultOpen({ create: false, migrate: false })
  return o ? hasPresence(o.vault) : null
}

/** HTTP `POST /api/vault/stepup`: a code in, a 'read' grant out (5 min, this session only). */
export async function stepUpForRead(ctx: { session: string; loopback?: boolean; gestureToken?: string }): Promise<GateResult> {
  // COFRE.DESBLOQUEIO: the 'read' grant is earned by the person's proof (the gesture here, the vault
  // password in its header), never a code. The page asks it once and rides the grant for 5 minutes.
  return requireVaultStepUp('set-auto-lock', ctx)
}

/** VAULT.PERSONAL §10: what refuses a phone unlock before anything is unwrapped (recovery mode, frozen). */
export async function phoneUnlockGuard(): Promise<Refusal | null> {
  if (recoveryTodo()) return refused('recovery-mode', sentence('recovery-mode'))
  if ((await loadState()).frozen) return refused('stepup-frozen', sentence('stepup-frozen'))
  return null
}

/** A keep-open challenge proves nothing yet: no code, grant, Hello or idle-clock activity. */
export async function prepareExtendOpenGesture(): Promise<GateResult> {
  const denied = await phoneUnlockGuard()
  if (denied) return denied
  if (!(await ensureVaultOpen({ create: false, migrate: false }))) return refused('locked', sentence('locked'))
  return { ok: true }
}

// ── §2.2 phase 2: the code that completes an unlock ─────────────────────────────────────────────

/** `audit: false` — the caller writes its own line (the phone's "opened from <label>", §10). */
export async function completeUnlock(code: string, opts: { audit?: boolean } = {}): Promise<{ ok: true } | Refusal> {
  const p = pendingUnlock()
  if (!p) return refused('no-pending-unlock', vaultLang() === 'pt' ? 'Nenhum desbloqueio está esperando um código (passaram-se 120 segundos?). Rode `agentop vault unlock` de novo.' : 'No unlock is waiting for a code (did 120 seconds pass?). Run `agentop vault unlock` again.')
  // Review S7: a rotation a crash left between commit and finish still has the authenticator seed
  // sealed under the OLD kid. Finishing only renames records already verified under this key — it
  // reveals nothing — so the gesture-opened key may complete it BEFORE the code is checked.
  await finishRekeyIfPending(p.kid).catch(() => {})
  const c = await checkCodeWith(p.dek, p.kid, code)
  if (!c.ok) {
    abandonPending() // §2.2: a wrong code zeroes the key at once
    return c
  }
  adoptPending()
  noteCodeUnlock() // the per-day window is anchored HERE, to a gesture+code unlock
  if (opts.audit !== false) vaultAudit({ type: 'vault.unlock' })
  return { ok: true }
}

// ── §2.5 enrolling the authenticator ────────────────────────────────────────────────────────

/** The seed of an enrolment in progress — in memory only, ≤ 10 min, served ONCE. */
let _enrolSeed: { seed: Uint8Array; served: boolean; expiresMs: number } | null = null
const ENROL_TTL_MS = 10 * 60_000

function dropEnrolSeed(): void { _enrolSeed?.seed.fill(0); _enrolSeed = null }

/**
 * Begin: a fresh 160-bit seed in memory and its otpauth URI, served EXACTLY ONCE (a second ask is
 * refused). The URI is the one secret that leaves the service on purpose — it must be scanned. The
 * caller (route / socket op) sends it with `Cache-Control: no-store` and never logs it.
 */
export async function beginAuthenticator(ctx: GateContext, machineLabel: string): Promise<{ ok: true; uri: string; secret: string } | Refusal> {
  // COFRE.DESBLOQUEIO (owner, 2026-11-07): no authenticator is ever set up again.
  void ctx; void machineLabel
  return authenticatorRetired()
}

export function authenticatorRetired(): Refusal {
  return refused('authenticator-retired', vaultLang() === 'pt'
    ? 'O cofre não usa mais código de aplicativo. Ele confirma com o que o computador já tem (Touch ID ou senha do Mac, Windows Hello) ou com uma senha do cofre.'
    : 'The vault no longer uses an app code. It confirms with what the computer already has (Touch ID or the Mac password, Windows Hello) or with a vault password.')
}

/**
 * An enrolment in progress (owner decision 2026-10-02, superseding §2.5's two codes): once the ONE
 * verified code has proved the app holds the seed, the rest of THIS wizard (recovery key, presence)
 * does not ask for it again. Memory only, 10 minutes, cleared when presence is enrolled or the vault locks.
 */
let _flow: { until: number; session: string } | null = null
/** The wizard flow belongs to the session that verified the code — another session is not "inside" it. */
const flowActive = (ctx: { session: string }): boolean => _flow !== null && _now() < _flow.until && _flow.session === ctx.session

// ── review S2: the FIRST enrolment over HTTP needs a proof from this machine ─────────────────────
//
// Before an authenticator exists there is no code to ask, so a page reaching this API (an XSS, a
// mistaken exposure) could enrol ITS authenticator and receive the first 24 words — after which the
// owner is locked out of every gated action. The proof is a one-time SETUP CODE that only this machine
// can read: `agentop vault setup-code`, on a TERMINAL, mints it. It is NEVER written to a log (leader
// decision: logs get copied — backups, support, bug reports), never minted because a page asked, and
// each request mints a NEW one (an earlier code shown on some other screen stops working). 8 digits,
// 10 minutes, single use, five wrong tries burn it. The local terminal (vault.sock) needs none.

const SETUP_TTL_MS = 10 * 60_000
const SETUP_MAX_WRONG = 5
let _setup: { code: string; until: number; wrong: number } | null = null

/** Mint a NEW setup code (replacing any live one). Only the socket op calls it, for a terminal. */
export function mintSetupCode(): { code: string; expiresInMs: number } {
  _setup = { code: String(randomInt(0, 100_000_000)).padStart(8, '0'), until: _now() + SETUP_TTL_MS, wrong: 0 }
  return { code: _setup.code, expiresInMs: SETUP_TTL_MS }
}

function setupRequired(): Refusal {
  // Nothing is minted or reported here: the code exists only once a terminal asks for one.
  const cmd = setupCodeCommand(AGENTISTICS_DATA_DIR, DEFAULT_AGENTISTICS_DATA_DIR)
  return refused('setup-code-required', vaultLang() === 'pt'
    ? `Para a primeira configuração pela página, digite o código de configuração desta máquina: rode \`${cmd}\`. ${setupCodeWhere('pt')}`
    : `For the first setup from a page, type this machine's setup code: run \`${cmd}\`. ${setupCodeWhere('en')}`)
}

/** Spend the setup code: right → consumed; wrong → counted, and the 5th wrong burns it. */
function spendSetupCode(given: string | undefined): boolean {
  const s = _setup
  if (!s || _now() >= s.until || !given) return false
  const a = Buffer.from(given.replace(/\s/g, '')), b = Buffer.from(s.code)
  if (a.length === b.length && timingSafeEqual(a, b)) { _setup = null; return true }
  if (++s.wrong >= SETUP_MAX_WRONG) _setup = null
  return false
}

/**
 * The setup code, already spent by THIS session at the start of its wizard (owner, 2026-10-02: the
 * page used to ask for it only after the Hello gestures, as a red failure). Memory only, bound to the
 * session that typed it, 10 minutes — the window the code itself would have had.
 */
let _setupProof: { until: number; session: string } | null = null
const setupProofHeld = (ctx: { session: string }): boolean => _setupProof !== null && _now() < _setupProof.until && _setupProof.session === ctx.session

/** A first enrolment (nothing to ask a code for yet): the socket, this session's proof, or the setup code. */
function firstEnrolProof(ctx: GateContext): { ok: true } | Refusal {
  if (fromSocket(ctx) || setupProofHeld(ctx) || localProofHeld(ctx)) return { ok: true }
  return spendSetupCode(ctx.setupCode) ? { ok: true } : setupRequired()
}

/** Over the vault file + this session: does a page starting the setup still owe the setup code? */
export function setupCodeOwed(alreadyProtected: boolean, ctx: { session: string; loopback?: boolean }): boolean {
  return !alreadyProtected && !recoveryTodo() && !fromSocket(ctx) && !setupProofHeld(ctx) && !localProofHeld(ctx)
}

// ── v2.98.1: the FIRST enrolment from a page ON this computer — a gesture instead of the setup code ──
//
// Owner rule: users never run commands. The setup code exists because, before an authenticator, a page
// reaching this API (an XSS, a mistaken exposure) could enrol ITS authenticator. Two facts now stand
// for "a person at this computer" without a terminal:
//  - the request is LOOPBACK (socket peer, Host and Origin all localhost, no proxy header) — so the LAN,
//    a tunnel and remote access are out: they cannot produce that combination (docs/security.md §7b);
//  - ONE presence gesture (Windows Hello / a key touch) that the OS draws and a script cannot answer.
// Held in memory for THIS session, 10 minutes, and honoured only on loopback requests. Without a
// presence device, or from anywhere else, the setup code from the terminal remains the proof.

const LOCAL_PROOF_TTL_MS = 10 * 60_000
let _localProof: { session: string; until: number } | null = null
function localProofHeld(ctx: { session: string; loopback?: boolean }): boolean {
  return ctx.loopback === true && _localProof !== null && _now() < _localProof.until && _localProof.session === ctx.session
}

/** The presence kind that can give the local proof on this machine, or null (then the setup code stays). */
export function localProofKind(): ProtectorId | null {
  return presenceCandidates().find(p => typeof p.proveHuman === 'function')?.id ?? null
}

function notLoopback(): Refusal {
  return refused('not-loopback', vaultLang() === 'pt'
    ? 'Isto só pode ser feito numa página aberta no próprio computador (endereço localhost), não pela rede, por um túnel ou por acesso remoto.'
    : 'This can only be done from a page opened on this computer itself (a localhost address), not over the network, a tunnel or remote access.')
}

/** `POST /api/vault/local-proof`: ONE gesture on a loopback page; the first enrolment then needs no setup code. */
export async function proveLocalHuman(ctx: GateContext): Promise<{ ok: true; kind: ProtectorId | null } | Refusal> {
  if (!ctx.loopback || fromSocket(ctx)) return notLoopback()
  const o = await ensureVaultOpen({ create: false, migrate: false })
  if (!o) return refused('locked', sentence('locked'))
  if (!setupCodeOwed(hasPresence(o.vault), ctx)) return { ok: true, kind: null }
  const p = presenceCandidates().find(x => typeof x.proveHuman === 'function')
  if (!p) {
    return refused('no-local-proof', vaultLang() === 'pt'
      ? 'Este computador não tem Windows Hello nem chave de segurança para confirmar que é você. Use o código de configuração.'
      : 'This computer has no Windows Hello or security key to confirm it is you. Use the setup code.')
  }
  const r = await countGestures(ctx, p.id, 1, () => p.proveHuman!())
  if (!r.ok) return enrolFailure(p.id, r.reason)
  _localProof = { session: ctx.session, until: _now() + LOCAL_PROOF_TTL_MS }
  vaultAudit({ type: 'vault.local-proof', protector: p.id })
  return { ok: true, kind: p.id }
}

// ── v2.98.1: recovery from a page ON this computer (the same checks as `agentop vault recover`) ─────
//
// The 24 words arrive in ONE loopback request, go straight into `recoverWithWords` (the very function
// the terminal's `vault recover` calls), and their entropy is zeroed there; the route never logs or
// echoes them. The session that recovered may then finish the re-enrolment from the same loopback page
// (review M2's "the proof is the channel" — the channel is now this computer, not only its terminal).
// Five wrong tries pause it for ten minutes: 256 bits are not guessable, the pause is for the noise.

const RECOVER_PAGE_TTL_MS = 30 * 60_000
const RECOVER_PAGE_MAX_WRONG = 5
const RECOVER_PAGE_PAUSE_MS = 10 * 60_000
let _recoverPage: { session: string; until: number } | null = null
let _recoverWrong: { n: number; pausedUntil: number } = { n: 0, pausedUntil: 0 }
function recoverPageHeld(ctx: { session: string; loopback?: boolean }): boolean {
  return ctx.loopback === true && _recoverPage !== null && _now() < _recoverPage.until && _recoverPage.session === ctx.session
}

export async function recoverFromPage(words: string, ctx: GateContext): Promise<{ ok: true; todo: string[] } | Refusal> {
  if (!ctx.loopback || fromSocket(ctx)) return notLoopback()
  const lang = vaultLang()
  if (_now() < _recoverWrong.pausedUntil) {
    return refused('recover-paused', sentence('stepup-paused', { duration: durationWords(_recoverWrong.pausedUntil - _now(), lang) }))
  }
  const r = await recoverWithWords(words)
  if (!r.ok) {
    if (r.code === 'recovery-denied' || r.code === 'recovery-words') {
      if (++_recoverWrong.n >= RECOVER_PAGE_MAX_WRONG) _recoverWrong = { n: 0, pausedUntil: _now() + RECOVER_PAGE_PAUSE_MS }
    }
    return r
  }
  _recoverWrong = { n: 0, pausedUntil: 0 }
  _recoverPage = { session: ctx.session, until: _now() + RECOVER_PAGE_TTL_MS }
  vaultAudit({ type: 'vault.recover-page' })
  return r
}

/**
 * The wizard's FIRST step when `setupCodeOwed`: spend the code BEFORE any gesture, and hold the proof
 * for this session so the steps that follow (the device check, the authenticator, the first words) do
 * not ask again. Not owed → nothing to check. Wrong → the same refusal, and the 5th wrong burns the code.
 */
export async function acceptSetupCode(ctx: GateContext): Promise<{ ok: true } | Refusal> {
  const o = await ensureVaultOpen({ create: false, migrate: false })
  if (!o) return refused('locked', sentence('locked'))
  if (!setupCodeOwed(hasPresence(o.vault), ctx)) return { ok: true }
  if (!spendSetupCode(ctx.setupCode)) return setupRequired()
  _setupProof = { until: _now() + SETUP_TTL_MS, session: ctx.session }
  return { ok: true }
}
let _enrolWrong = 0
const ENROL_MAX_WRONG = 5

/**
 * Confirm with ONE code (±1 step, so a slow typist or a small clock skew still passes), then seal the
 * seed. The accepted step becomes the replay floor, so the same code never works twice; five wrong
 * codes drop the seed and the QR must be fetched again. The verified code (plus the open vault) is
 * what the caller turns into the 5-minute 'read' grant, so the screen needs no second code after.
 */
export async function confirmAuthenticator(code: string, ctx: { session: string } = { session: SOCKET_SESSION }): Promise<{ ok: true; step: number } | Refusal> {
  void code; void ctx
  return authenticatorRetired()
}

/**
 * COFRE.DESBLOQUEIO migration: a new way of confirming was just set up, so the authenticator this vault
 * may still RECORD is dropped — `stepup` (and its unlock policy) leave vault.json, the sealed seed and the
 * failure counter are deleted. Before this the vault kept opening with the old record present; the code
 * was simply never asked. Best effort on the files: a seed left behind is sealed and asked by nothing.
 */
async function retireAuthenticator(o: { vault: VaultJson }): Promise<void> {
  const had = Boolean(o.vault.stepup)
  if (had || o.vault.unlockPolicy) {
    const v = withoutAuthenticator(o.vault)
    await writeVaultJson(v)
    o.vault = v
  }
  await secretFs().unlink(seedFile()).catch(() => {})
  await secretFs().unlink(stateFile()).catch(() => {})
  _mem = { ...FRESH_STEPUP }
  if (had) vaultAudit({ type: 'vault.authenticator-retired' })
}

/**
 * §7.3 step 1, BEFORE anything is changed: is this presence device here and usable? NO gesture
 * (owner decision 2026-10-02): `IsSupportedAsync` for Hello, "plugged in and offers hmac-secret" for a
 * key. Nothing is written and nothing is created. Gated like the enrolment it precedes, unless it is part of the first
 * enrolment (no authenticator yet).
 */
export async function probePresence(id: ProtectorId, ctx: GateContext): Promise<{ ok: true } | Refusal> {
  const lang = vaultLang()
  if (!isPresenceId(id)) return refused('bad-request', 'not a presence protector')
  const soon = presenceSoonRefusal(id)
  if (soon) return soon
  const o = await ensureVaultOpen({ create: false, migrate: false })
  if (!o) return refused('locked', sentence('locked'))
  if (hasPresence(o.vault) && !flowActive(ctx) && !recoveryTodo()) {
    const g = await requireVaultStepUp('enroll-presence', ctx)
    if (!g.ok) return g
  } else if (!hasPresence(o.vault) && !recoveryTodo()) {
    // A first enrolment from a page: the setup code comes BEFORE any gesture, never after them.
    const p = firstEnrolProof(ctx)
    if (!p.ok) return p
  }
  const presence = presenceCandidates().find(p => p.id === id) ?? protectorById(id)
  if (!presence) return refused('presence-unavailable', lang === 'pt' ? 'Esse tipo de confirmação não existe nesta plataforma.' : 'That kind of confirmation does not exist on this platform.')
  // NO gesture (PRESENCE_GESTURES.probe = 0, owner decision 2026-10-02): the presence protector's own
  // probe is `IsSupportedAsync` / "the key is here and offers hmac-secret". The enrolment proves it
  // works; the first real unlock proves it reproduces.
  const r = await presence.probe().catch(() => ({ ok: false as const, reason: 'presence-unavailable: bridge-failed' }))
  if (!r.ok) return enrolFailure(id, r.reason)
  return { ok: true }
}

// ── live gesture progress (owner, 2026-10-02): "confirmation i of n" while the dialogs are up ────

let _gestures: { session: string; kind: ProtectorId; done: number; total: number } | null = null

/** Run `fn` while counting the gestures it raises, for THIS session's page to poll. */
async function countGestures<T>(ctx: { session: string }, kind: ProtectorId, total: number, fn: () => Promise<T>): Promise<T> {
  const mine = { session: ctx.session, kind, done: 0, total }
  _gestures = mine
  setGestureListener(() => { mine.done = Math.min(mine.total, mine.done + 1) })
  try { return await fn() } finally {
    setGestureListener(null)
    if (_gestures === mine) _gestures = null
  }
}

/** What the page draws while its gesture request is in flight; another session sees nothing. */
export function gestureProgress(ctx: { session: string }): { kind: ProtectorId; done: number; total: number } | null {
  const g = _gestures
  return g && g.session === ctx.session ? { kind: g.kind, done: g.done, total: g.total } : null
}

async function writeVaultJson(v: VaultJson): Promise<void> {
  await realProtectorIo().writeFile(join(vaultDir(), 'vault.json'), serializeVaultJson(v))
}

// ── §4.2 the recovery key: shown once, confirmed by three words, then written ─────────────────────

let _recovery: { entropy: Uint8Array; words: string[]; positions: number[]; expiresMs: number; presenceKid?: string } | null = null
function dropRecovery(): void { _recovery?.entropy.fill(0); _recovery = null }
let _presenceCommitActive = false
function presenceCommitBusy(): Refusal {
  return refused('enrol-busy', vaultLang() === 'pt' ? 'A configuração do cofre está sendo salva. Aguarde a conclusão antes de tentar de novo.' : 'Vault setup is being saved. Wait for it to finish before retrying.')
}


/** Generate the 24 words. The FIRST recovery key needs only the open vault; a rotation is gated. */
export async function beginRecoveryKey(ctx: GateContext): Promise<{ ok: true; words: string[]; positions: number[] } | Refusal> {
  if (_presenceCommitActive) return presenceCommitBusy()
  const o = await ensureVaultOpen({ create: false, migrate: false })
  if (!o) return refused('locked', sentence('locked'))
  if (o.vault.wrappers.some(w => w.type === 'recovery') && !presenceHeldFor(ctx)) {
    // (Presence HELD for this session: these words are the ones that commit it — the enrolment that
    // took the gestures was already gated, and the old words stop working the moment it commits.)
    const g = await requireVaultStepUp('rotate-recovery', ctx)
    if (!g.ok) return g
  } else if (!recoveryTodo() && !fromSocket(ctx) && !flowActive(ctx) && !presenceHeldFor(ctx)) {
    // Review S2: the FIRST 24 words, to a page outside its own wizard — the vault's own proof if it has
    // one, else the first-enrolment proof (nothing else on this machine can be asked yet).
    if (hasPresence(o.vault)) {
      const g = await requireVaultStepUp('create-recovery', ctx)
      if (!g.ok) return g
    } else {
      const p = firstEnrolProof(ctx)
      if (!p.ok) return p
    }
  }
  if (_presenceCommitActive) return presenceCommitBusy()
  dropRecovery()
  const entropy = newRecoveryEntropy()
  const words = entropyToWords(entropy)
  _recovery = { entropy, words, positions: confirmPositions(), expiresMs: _now() + ENROL_TTL_MS,
    ...(presenceHeldFor(ctx) && _heldPresence ? { presenceKid: _heldPresence.next.kid } : {}),
  }
  return { ok: true, words, positions: _recovery.positions }
}

/** The three typed words; only then is `dek.recovery` written and the previous one replaced. */
export async function confirmRecoveryKey(typed: readonly string[], ctx: { session: string } = { session: SOCKET_SESSION }): Promise<{ ok: true } | Refusal> {
  if (_presenceCommitActive) return presenceCommitBusy()
  const r = _recovery
  if (!r || _now() > r.expiresMs) { dropRecovery(); return refused('no-recovery-pending', vaultLang() === 'pt' ? 'Nenhuma chave de recuperação está esperando confirmação.' : 'No recovery key is waiting to be confirmed.') }
  if (!confirmWords(r.words, r.positions, typed)) return refused('recovery-confirm-wrong', vaultLang() === 'pt' ? 'Essas não são as palavras daquelas posições. Confira o papel e tente de novo.' : 'Those are not the words at those positions. Check your copy and try again.')
  const o = await ensureVaultOpen({ create: false, migrate: false })
  if (!o) return refused('locked', sentence('locked'))
  // Leader decision 2026-10-02: presence taken earlier in THIS wizard commits HERE, as the last step —
  // the silent wrapper is retired only now, after the words are confirmed.
  if (_presenceCommitActive) return presenceCommitBusy()
  if (_recovery !== r) return refused('no-recovery-pending', vaultLang() === 'pt' ? 'As palavras desta configuração mudaram. Guarde e confirme as novas palavras.' : 'The words for this setup changed. Save and confirm the new words.')
  const h = presenceHeldFor(ctx) ? _heldPresence : null
  if (r.presenceKid && h?.next.kid !== r.presenceKid) {
    dropRecovery()
    return refused('presence-held-stale', vaultLang() === 'pt'
      ? 'A confirmação pessoal desta configuração expirou ou mudou. Escolha a confirmação de novo ou use a senha do cofre e guarde as novas palavras. Nada foi alterado.'
      : 'Personal confirmation for this setup expired or changed. Choose confirmation again or use the vault password and save the new words. Nothing was changed.')
  }
  if (h) {
    if (h.oldKid !== o.kid) {
      dropHeldPresence({ removeCredential: true }); dropRecovery()
      return refused('presence-held-stale', vaultLang() === 'pt' ? 'A chave do cofre mudou desde a etapa da confirmação pessoal. Nada foi alterado; ligue a confirmação pessoal de novo.' : 'The vault key changed since the presence step. Nothing was changed; turn presence on again.')
    }
    const epoch = _heldEpoch
    // Detach during IO so a concurrent lock cannot zero keys partway through a disk transaction.
    // The lock epoch still prevents restoring an old proof after the person has locked the vault.
    _heldPresence = null
    _presenceCommitActive = true
    let c: Awaited<ReturnType<typeof commitHeldPresence>>
    try { c = await commitHeldPresence(h, r.entropy, o) } finally { _presenceCommitActive = false }
    // A pre-commit failure keeps the same bounded, session-owned proof AND recovery words. Retrying
    // must commit both together; dropping them used to let a retry save recovery with only Keychain.
    if (!c.ok) {
      if (_heldEpoch === epoch && _now() <= h.until) _heldPresence = h
      else {
        dropRecovery()
        h.next.dek.fill(0)
        if (h.protector.discardHeld) await h.protector.discardHeld(h.held, h.next.kid).catch(() => {})
        else h.held.kek.fill(0)
      }
      return c
    }
    if (_heldEpoch !== epoch) h.next.dek.fill(0) // the vault was locked while the authorized save finished
    _heldPresence = null
    dropRecovery()
    await retireAuthenticator(o)
    recoveryStepDone('presence'); recoveryStepDone('recovery')
    dropUnlockWindow() // a protector change
    _flow = null
    vaultAudit({ type: 'vault.enroll-presence', protector: h.id })
    vaultAudit({ type: 'vault.rekey', protector: h.id })
    void markBundleWipePending() // the next confirmed backup erases the bundles under the OLD key
    vaultAudit({ type: 'vault.rotate-recovery' })
    return { ok: true }
  }
  try {
    // Review S6: staged, verified from disk, THEN it replaces the old wrapper — a failure keeps the old words.
    const w = await writeRecoveryVerified(realProtectorIo(), vaultDir(), o.dek, o.kid, r.entropy)
    if (!w.ok) {
      return refused('recovery-write-failed', vaultLang() === 'pt'
        ? 'A nova chave de recuperação não pôde ser gravada. A chave anterior continua valendo; nada foi alterado.'
        : 'The new recovery key could not be written. Your previous recovery key still works; nothing was changed.')
    }
    const vault: VaultJson = { ...o.vault, v: 2, wrappers: [...o.vault.wrappers.filter(x => x.type !== 'recovery'), w.record] }
    await writeVaultJson(vault)
    o.vault = vault
    // The recovery key is the LAST step of the wizard (leader decision 2): once it exists and presence is
    // on (or this machine has none), the wizard's one-code window has nothing left to stand for.
    if (hasPresence(vault) || presenceCandidates().length === 0) _flow = null
    void ctx
  } finally { dropRecovery() }
  recoveryStepDone('recovery')
  vaultAudit({ type: 'vault.rotate-recovery' })
  return { ok: true }
}

/** §4.3 `agentop vault recover`: 24 words (TTY only — the CLI enforces it) → recovery mode. */
export async function recoverWithWords(words: string): Promise<{ ok: true; todo: string[] } | Refusal> {
  const e = wordsToEntropy(words)
  if (!e.ok) {
    const lang = vaultLang()
    const why = e.reason === 'count' ? (lang === 'pt' ? `São 24 palavras; chegaram ${e.got}.` : `It is 24 words; ${e.got} arrived.`)
      : e.reason === 'unknown-word' ? (lang === 'pt' ? `A palavra ${e.position} não está na lista.` : `Word ${e.position} is not in the list.`)
        : (lang === 'pt' ? 'Uma das palavras está errada (a soma de verificação não fecha).' : 'One of the words is wrong (the checksum does not match).')
    return refused('recovery-words', why)
  }
  try {
    const r = await openWithRecovery(e.entropy)
    if (!r.ok) return r
  } finally { e.entropy.fill(0) }
  // The old words were just typed: they are considered exposed, and rotated (§4.3 c). A frozen gate is
  // lifted only by re-enrolling the authenticator, which recovery mode now allows.
  _mem = { ...FRESH_STEPUP }
  await saveState(_mem)
  // VAULT.PERSONAL backup: a bundle staged on this machine is written back now that the key is open.
  await finishBundleRestore().catch(() => null)
  return { ok: true, todo: recoveryTodo() ?? [] }
}

// ── §1.2 / §7.3 step 4: enrolling presence ──────────────────────────────────────────────────

/**
 * Presence becomes the primary and the silent OS wrapper is retired — only after the authenticator and
 * a recovery key exist (otherwise a lost device would lose the vault), and through `enrollPresence`,
 * whose wrap checks its own seal in memory before anything is removed (no verifying gesture — the first
 * real unlock is the reproducibility check, owner decision 2026-10-02).
 */
export async function enrolPresence(id: ProtectorId, ctx: GateContext): Promise<{ ok: true; removed: ProtectorId[]; recoveryOwed: boolean } | Refusal> {
  if (_presenceCommitActive) return presenceCommitBusy()
  const lang = vaultLang()
  if (!isPresenceId(id)) return refused('bad-request', 'not a presence protector')
  const soon = presenceSoonRefusal(id)
  if (soon) return soon
  const o = await ensureVaultOpen({ create: false, migrate: false })
  if (!o) return refused('locked', sentence('locked'))
  if (recoveryTodo() && !fromSocket(ctx) && !recoverPageHeld(ctx)) return recoveryTtyOnly()
  if (!recoveryTodo()) {
    // Review S7: known BEFORE any proof is spent — otherwise the terminal would ask for a proof, learn
    // the words are needed, and ask again.
    if (o.vault.wrappers.some(w => isSilentId(w.type)) && o.vault.wrappers.some(w => w.type === 'recovery')
      && !(ctx.words && fromSocket(ctx)) && ctx.replaceRecovery !== true) return needsRecoveryWords()
    // COFRE.DESBLOQUEIO (2026-11-07): the FIRST way of confirming needs no authenticator before it —
    // it needs the first-enrolment proof (this computer's terminal, its setup code, or one gesture on a
    // page opened here). Adding a SECOND way costs the first one's proof.
    if (!hasPresence(o.vault)) {
      const p = firstEnrolProof(ctx)
      if (!p.ok) return p
    } else if (!flowActive(ctx)) {
      const g = await requireVaultStepUp('enroll-presence', ctx)
      if (!g.ok) return g
    }
    // The vault password must meet the rules HERE, on the server — a page that skipped its own check is refused.
    if (id === 'password') {
      const pw = currentVaultPassword()
      if (pw === undefined) return passwordRequired()
      const c = checkVaultPassword(pw)
      if (!c.ok) return refused('password-weak', vaultPasswordWeakSentence(c, lang))
    }
  }
  // v2.98.1 (the owner's machine): this kind ALREADY protects the vault and nothing silent is left to
  // retire — there is nothing to enrol. The gate above has just proved the gesture works, so say so and
  // touch nothing (re-running the enrolment is what failed with "a credential with this name already exists").
  if (!recoveryTodo() && o.vault.wrappers.some(w => w.type === id) && !o.vault.wrappers.some(w => isSilentId(w.type))) {
    return { ok: true, removed: [], recoveryOwed: afterPresence(o.vault) }
  }
  const presence = presenceCandidates().find(p => p.id === id) ?? protectorById(id)
  if (!presence) return refused('presence-unavailable', lang === 'pt' ? 'Esse tipo de confirmação não existe nesta plataforma.' : 'That kind of confirmation does not exist on this platform.')
  const all: Protector[] = [presence, ...o.vault.wrappers.map(w => protectorById(w.type)).filter((p): p is Protector => p !== null)]
  // Review S7: retiring a SILENT wrapper means a NEW data key — the old one survives in every earlier
  // copy of that wrapper. A second presence credential (no silent wrapper left) keeps the key.
  if (o.vault.wrappers.some(w => isSilentId(w.type))) {
    // Leader decision 2026-10-02: the silent OS wrapper goes ONLY as the wizard's very last step, after
    // the recovery key is confirmed. Unless the 24 words are typed for THIS call (the terminal, a
    // recovery key that already exists), the gestures are taken now and NOTHING is written: the KEK is
    // held in memory and the one rekey + retirement happens inside `confirmRecoveryKey`. Quitting
    // before that leaves the vault exactly as it was — openable in silence.
    const deferred = await maybeHoldPresence(id, presence, o, ctx)
    if (deferred) return deferred
    const k = await countGestures(ctx, id, PRESENCE_GESTURES.enroll, () => enrolWithNewKey(id, presence, all, o, ctx))
    if (!k.ok) return k
    await retireAuthenticator(o)
    recoveryStepDone('presence')
    vaultAudit({ type: 'vault.enroll-presence', protector: id })
    dropUnlockWindow() // a protector change
    vaultAudit({ type: 'vault.rekey', protector: id })
    void markBundleWipePending()
    return { ok: true, removed: k.removed, recoveryOwed: afterPresence(o.vault) }
  }
  const r = await countGestures(ctx, id, PRESENCE_GESTURES.enroll, () => enrollPresence(realProtectorIo(), vaultDir(), { state: 'open', kid: o.kid, dek: o.dek, vault: o.vault, via: 'memory' }, presence, all))
  if (!r.ok) return enrolFailure(id, r.reason)
  o.vault = r.vault
  await retireAuthenticator(o)
  recoveryStepDone('presence')
  vaultAudit({ type: 'vault.enroll-presence', protector: id })
  return { ok: true, removed: r.removed, recoveryOwed: afterPresence(o.vault) }
}

/**
 * After presence: is the recovery key still owed? While it is, the wizard's one-code window stays
 * open for its LAST step (leader decision 2); once it exists, the window closes.
 */
function afterPresence(v: VaultJson): boolean {
  const owed = !v.wrappers.some(w => w.type === 'recovery')
  if (!owed) _flow = null
  return owed
}

function needsRecoveryWords(): Refusal {
  return refused('presence-needs-recovery-words', vaultLang() === 'pt'
    ? 'Ligar a confirmação pessoal troca a chave do cofre, e a chave de recuperação precisa acompanhar. Digite as suas 24 palavras num terminal (`agentop vault enroll --presence`), ou crie palavras de recuperação novas agora — as antigas deixam de funcionar. Nada foi alterado.'
    : 'Turning presence on replaces the vault key, and the recovery key has to follow it. Type your 24 words in a terminal (`agentop vault enroll --presence`), or make new recovery words now — your old words will stop working. Nothing was changed.')
}

/**
 * Review S7 — the first presence enrolment, under a NEW data key (rekey.ts has the phases):
 * prepare (every record re-sealed and verified beside the old one) → wrap the new key under presence
 * (create + ONE sign, its seal checked in memory) and under the recovery key (staged, verified) → ONE vault.json write naming
 * the new kid (the silent wrappers retired with their OLD kid) → finish (staged records replace the
 * old) → the old key leaves memory. Any failure before the vault.json write leaves the vault exactly
 * as it was; any crash after it is finished on the next open.
 */
// ── presence held until the LAST step (leader decision 2026-10-02) ─────────────────────────────

/**
 * The presence KEK derived at the wizard's presence step, waiting for the recovery key to be confirmed.
 * MEMORY ONLY, bound to the session that took the gestures and to the vault key it was taken under,
 * 10 minutes, zeroed on lock / expiry / a new attempt. While it waits nothing on disk has changed.
 */
let _heldPresence: {
  id: ProtectorId; protector: Protector; held: HeldPresence; next: { dek: Uint8Array; kid: string }
  oldKid: string; session: string; until: number; replacesRecovery: boolean
} | null = null
let _heldEpoch = 0

function dropHeldPresence(opts: { removeCredential: boolean } = { removeCredential: false }): void {
  _heldEpoch++
  const h = _heldPresence
  _heldPresence = null
  if (!h) return
  h.next.dek.fill(0)
  if (opts.removeCredential && h.protector.discardHeld) void h.protector.discardHeld(h.held, h.next.kid).catch(() => {})
  else h.held.kek.fill(0)
}
onVaultLock(() => dropHeldPresence({ removeCredential: true }))

/** Is a presence enrolment waiting for this session's recovery key? (The view and the CLI say so.) */
export function presenceHeldFor(ctx: { session: string }): ProtectorId | null {
  const h = _heldPresence
  if (!h) return null
  if (_now() > h.until) { dropHeldPresence({ removeCredential: true }); return null }
  return h.session === ctx.session ? h.id : null
}

/**
 * The deferred half of `enrolPresence` for a vault that still has its silent wrapper. Returns null when
 * this call must take the immediate path instead (the 24 words were typed for it on the terminal).
 */
async function maybeHoldPresence(
  id: ProtectorId, presence: Protector, o: { dek: Uint8Array; kid: string; vault: VaultJson }, ctx: GateContext,
): Promise<{ ok: true; removed: ProtectorId[]; recoveryOwed: boolean; held: true } | Refusal | null> {
  if (_presenceCommitActive) return presenceCommitBusy()
  const lang = vaultLang()
  if (o.vault.wrappers.some(w => w.type === 'passphrase')) {
    return refused('presence-passphrase-wrapper', lang === 'pt'
      ? 'Este cofre também abre com uma senha, e ligar a confirmação pessoal troca a chave do cofre — a senha não pode acompanhar. Nada foi alterado.'
      : 'This vault also opens with a passphrase, and turning presence on replaces the vault key — the passphrase cannot follow it. Nothing was changed.')
  }
  const inRecovery = recoveryTodo()?.includes('recovery') === true
  const hasRecovery = o.vault.wrappers.some(w => w.type === 'recovery')
  if (!inRecovery && hasRecovery) {
    if (ctx.words && fromSocket(ctx)) return null // the words follow the new key in THIS call
    if (ctx.replaceRecovery !== true) return needsRecoveryWords()
  }
  dropHeldPresence({ removeCredential: true }) // a new attempt replaces any earlier one
  const next = newDataKey()
  const d = await countGestures(ctx, id, PRESENCE_GESTURES.enroll, () => derivePresence(presence, next.kid))
  if (!d.ok) { next.dek.fill(0); return enrolFailure(id, d.reason) }
  _heldPresence = { id, protector: presence, held: d.held, next, oldKid: o.kid, session: ctx.session, until: _now() + ENROL_TTL_MS, replacesRecovery: hasRecovery }
  vaultAudit({ type: 'vault.presence-held', protector: id })
  return { ok: true, removed: [], recoveryOwed: true, held: true }
}

/** A protector without the two-phase API (a test fake) holds nothing and wraps — with its gesture — at commit. */
async function derivePresence(p: Protector, kid: string): Promise<{ ok: true; held: HeldPresence } | { ok: false; reason: string }> {
  return p.derive ? p.derive(kid) : { ok: true, held: { kek: new Uint8Array(32), fields: {} } }
}
async function sealPresence(p: Protector, held: HeldPresence, dek: Uint8Array, kid: string): Promise<{ ok: true; record: WrapperRecord } | { ok: false; reason: string }> {
  return p.sealHeld ? p.sealHeld(held, dek, kid) : p.wrap(dek, kid)
}

/**
 * The wizard's LAST step when presence is held: ONE rekey under a new data key — presence sealed with
 * the HELD KEK (no gesture, verified to open with it), the recovery key from the words just confirmed
 * (staged, verified), then ONE vault.json write naming the new kid with the silent wrappers retired,
 * then the retirement. Any failure before that write leaves the vault exactly as it was.
 */
async function commitHeldPresence(
  h: NonNullable<typeof _heldPresence>, entropy: Uint8Array, o: { dek: Uint8Array; kid: string; vault: VaultJson },
): Promise<{ ok: true; removed: ProtectorId[] } | Refusal> {
  const all: Protector[] = [h.protector, ...o.vault.wrappers.map(w => protectorById(w.type)).filter((p): p is Protector => p !== null)]
  const recFile = join(vaultDir(), RECOVERY_FILE)
  let committed = false
  // The presence wrapper file is written straight to its final name (not staged), so an abandoned
  // attempt must put it back exactly as it was: remove it when there was none, restore a prior one.
  const presenceFile = h.id === 'touchid' ? join(vaultDir(), 'dek.touchid') : null
  // Only a missing file (readFile answers null for ENOENT) means "there was none"; any other read
  // error refuses BEFORE anything is written, so abandon can never delete a prior valid wrapper.
  let priorPresence: Uint8Array | null = null
  if (presenceFile) {
    try { priorPresence = await secretFs().readFile(presenceFile) } catch (err) {
      return enrolFailure(h.id, 'presence-file-read-failed', (err as Error)?.message ?? 'read failed')
    }
  }
  const restorePresenceFile = async () => {
    if (!presenceFile) return
    try {
      if (priorPresence) await writePrivateAtomic(secretFs(), presenceFile, priorPresence)
      else await realProtectorIo().removeFile(presenceFile)
    } catch { /* best effort: the file is unreferenced by vault.json either way */ }
  }
  const prep = await prepareRekey({ dek: o.dek, kid: o.kid }, h.next, [recFile])
  if (!prep.ok) return enrolFailure(h.id, prep.code, prep.reason)
  const files = [...prep.files, recFile]
  const abandon = async () => { await abandonRekey(files); await restorePresenceFile() }
  let stage = 'presence-file-write-failed'
  try {
    const w = await sealPresence(h.protector, h.held, h.next.dek, h.next.kid)
    if (!w.ok) { await abandon(); return enrolFailure(h.id, w.reason) }
    stage = 'recovery-write-failed'
    const rp = recoveryProtector({ io: realProtectorIo(), vaultDir: vaultDir(), entropy, file: RECOVERY_FILE + REKEY_SUFFIX })
    const rw = await rp.wrap(h.next.dek, h.next.kid)
    const rb = rw.ok ? await rp.unwrap(rw.record, h.next.kid) : null
    const rsame = rb?.ok === true && timingSafeEqual(Buffer.from(rb.dek), Buffer.from(h.next.dek))
    if (rb?.ok) rb.dek.fill(0)
    if (!rsame) { await abandon(); return enrolFailure(h.id, 'recovery-verify-failed', !rw.ok ? rw.reason : rb && !rb.ok ? rb.reason : 'recovery wrapper did not return the new data key') }
    const recRecord: VaultJson['wrappers'][number] = { type: 'recovery', createdAt: new Date(_now()).toISOString(), params: { file: RECOVERY_FILE } }
    const silent = o.vault.wrappers.filter(x => isSilentId(x.type)).map(x => ({ ...x, params: { ...(x.params ?? {}), kid: o.kid } }))
    const kept = o.vault.wrappers.filter(x => !isSilentId(x.type) && x.type !== h.protector.id && x.type !== 'recovery')
    const vault: VaultJson = { ...o.vault, v: 2, kid: h.next.kid, wrappers: [w.record, ...kept, recRecord], retired: [...(o.vault.retired ?? []), ...silent] }
    stage = 'vault-write-failed'
    await writeVaultJson(vault)
    committed = true
    const oldKid = o.kid
    const oldDek = o.dek
    o.dek = h.next.dek; o.kid = h.next.kid; o.vault = vault
    oldDek.fill(0)
    await markCommitted({ oldKid, newKid: h.next.kid, files })
    await finishRekey(files)
    const done = await finishRetirement(realProtectorIo(), vaultDir(), vault, all)
    o.vault = done.vault
    return { ok: true, removed: done.removed }
  } catch (err) {
    // Once vault.json names the new kid, crash recovery must finish it; never say "nothing changed".
    if (committed || String((err as Error)?.message).startsWith('injected crash')) throw err
    // writeVaultJson can throw AFTER its rename (the directory sync failed): vault.json may already
    // name the new kid and reference the files below. Never abandon on a guess — read it back.
    let onDisk: string | null
    try { onDisk = parseVaultJson(await realProtectorIo().readFile(join(vaultDir(), 'vault.json')))?.kid ?? null } catch { onDisk = null }
    if (onDisk === h.next.kid) { committed = true; throw err } // crash recovery finishes this transaction
    if (onDisk === null && stage === 'vault-write-failed') {
      // Cannot tell: leave inert orphans rather than delete something vault.json may reference.
      return enrolFailure(h.id, stage, (err as Error)?.message ?? 'write failed')
    }
    await abandon()
    return enrolFailure(h.id, stage, (err as Error)?.message ?? 'write failed')
  } finally {
    if (committed) {
      h.held.kek.fill(0)
      // A post-commit failure belongs to crash recovery. A later request must never reseal this
      // transaction with an already-zeroed KEK, or reuse words for a transaction already committed.
      if (_heldPresence === h) _heldPresence = null
      dropRecovery()
    }
  }
}

async function enrolWithNewKey(
  id: ProtectorId, presence: Protector, all: Protector[],
  o: { dek: Uint8Array; kid: string; vault: VaultJson }, ctx: GateContext,
): Promise<{ ok: true; removed: ProtectorId[] } | Refusal> {
  const lang = vaultLang()
  if (o.vault.wrappers.some(w => w.type === 'passphrase')) {
    return refused('presence-passphrase-wrapper', lang === 'pt'
      ? 'Este cofre também abre com uma senha, e ligar a confirmação pessoal troca a chave do cofre — a senha não pode acompanhar. Nada foi alterado.'
      : 'This vault also opens with a passphrase, and turning presence on replaces the vault key — the passphrase cannot follow it. Nothing was changed.')
  }
  // The recovery wrapper must follow the new key. Leader decision 2: words are NEVER kept across steps,
  // so they are either typed on the terminal for THIS call (zeroed when it returns), or the old wrapper
  // is DROPPED and new words are made after presence — when there is none yet (the wizard's order:
  // authenticator → presence → recovery), when the person chose new words, or in RECOVERY mode (the old
  // words were just typed and are treated as exposed).
  const inRecovery = recoveryTodo()?.includes('recovery') === true
  const hasRecovery = o.vault.wrappers.some(w => w.type === 'recovery')
  let entropy: Uint8Array | null = null
  let typed: Uint8Array | null = null
  if (!inRecovery && hasRecovery) {
    if (ctx.words && fromSocket(ctx)) {
      const e = wordsToEntropy(ctx.words)
      if (e.ok) {
        if (await wordsOpenThisVault(ctx.words, o)) typed = entropy = e.entropy
        else e.entropy.fill(0)
      }
      if (!entropy) return refused('recovery-denied', lang === 'pt' ? 'Essas palavras não abrem este cofre. Nada foi alterado.' : 'Those words do not open this vault. Nothing was changed.')
    }
    if (!entropy && ctx.replaceRecovery !== true) return needsRecoveryWords()
  }
  const next = newDataKey()
  const recFile = join(vaultDir(), RECOVERY_FILE)
  let committed = false
  try {
    const prep = await prepareRekey({ dek: o.dek, kid: o.kid }, next, entropy ? [recFile] : [])
    if (!prep.ok) return enrolFailure(id, prep.code, prep.reason)
    const files = entropy ? [...prep.files, recFile] : prep.files
    const abandon = async () => { await abandonRekey(files) }
    // Presence under the NEW key: create/make + ONE sign/assert, the seal checked in memory by the
    // protector itself (owner decision 2026-10-02 — no verifying gesture; the first real unlock is
    // the reproducibility check, and its failure is sent to the recovery key in words).
    const w = await presence.wrap(next.dek, next.kid)
    if (!w.ok) { await abandon(); return enrolFailure(id, w.reason) }
    // Recovery under the NEW key, staged as `dek.recovery.rekey` (FINISH renames it over the old one).
    let recRecord: VaultJson['wrappers'][number] | null = null
    if (entropy) {
      const rp = recoveryProtector({ io: realProtectorIo(), vaultDir: vaultDir(), entropy, file: RECOVERY_FILE + REKEY_SUFFIX })
      const rw = await rp.wrap(next.dek, next.kid)
      const rb = rw.ok ? await rp.unwrap(rw.record, next.kid) : null
      const rsame = rb?.ok === true && timingSafeEqual(Buffer.from(rb.dek), Buffer.from(next.dek))
      if (rb?.ok) rb.dek.fill(0)
      if (!rsame) { await presence.remove(w.record, next.kid).catch(() => {}); await abandon(); return enrolFailure(id, 'recovery-verify-failed', !rw.ok ? rw.reason : rb && !rb.ok ? rb.reason : 'recovery wrapper did not return the new data key') }
      recRecord = { type: 'recovery', createdAt: new Date(_now()).toISOString(), params: { file: RECOVERY_FILE } }
    }
    // COMMIT — the one write that makes the new key the vault's.
    const silent = o.vault.wrappers.filter(x => isSilentId(x.type)).map(x => ({ ...x, params: { ...(x.params ?? {}), kid: o.kid } }))
    const kept = o.vault.wrappers.filter(x => !isSilentId(x.type) && x.type !== presence.id && x.type !== 'recovery')
    const vault: VaultJson = {
      ...o.vault, v: 2, kid: next.kid,
      wrappers: [w.record, ...kept, ...(recRecord ? [recRecord] : [])],
      retired: [...(o.vault.retired ?? []), ...silent],
    }
    await writeVaultJson(vault)
    committed = true
    await markCommitted({ oldKid: o.kid, newKid: next.kid, files })
    // The open vault now holds the NEW key; the old one leaves memory.
    const oldDek = o.dek
    o.dek = next.dek; o.kid = next.kid; o.vault = vault
    oldDek.fill(0)
    await finishRekey(files)
    // Dropped (new words to come): the old file wraps a key that no longer opens anything; remove it too.
    if (!entropy && hasRecovery) await realProtectorIo().removeFile(recFile).catch(() => {})
    const done = await finishRetirement(realProtectorIo(), vaultDir(), vault, all)
    o.vault = done.vault
    return { ok: true, removed: done.removed }
  } finally {
    if (!committed) next.dek.fill(0)
    typed?.fill(0)
  }
}

/**
 * A failed presence enrolment, said to a PERSON. A protector's reason is `<code>: <detail-key>` — a
 * fact for the code, never a sentence: the UI once showed
 * `presence-unavailable: System.Management.Automation.PSInvalidCastException` verbatim.
 */
function enrolFailure(id: ProtectorId, reason: string, raw = reason): Refusal {
  // These reasons are generated stages, OS errors and paths, never key material or recovery words.
  logBridge(`enrol ${id} ${reason}: ${raw}`)
  const lang = vaultLang()
  const word = presenceWord(id)
  const pw = passwordFailure(reason)
  if (pw === 'password-required') return passwordRequired()
  if (pw === 'password-weak') return refused('password-weak', vaultPasswordWeakSentence(checkVaultPassword(currentVaultPassword() ?? ''), lang))
  const code = presenceCode(reason)
  if (code) return refused(code, id === 'touchid' ? touchIdFailureSentence(reason, lang) : presenceSentence(code, lang, word, reason))
  const stages: Record<string, { en: string; pt: string }> = {
    'rekey-read-failed': { en: 'A saved vault item could not be read.', pt: 'Não foi possível ler um item salvo no cofre.' },
    'rekey-open-failed': { en: 'A saved vault item could not be opened with the current key.', pt: 'Um item salvo no cofre não abriu com a chave atual.' },
    'rekey-verify-failed': { en: 'The new copy of a vault item could not be verified.', pt: 'Não foi possível conferir a nova cópia de um item do cofre.' },
    'presence-file-read-failed': { en: 'The file for personal confirmation could not be read.', pt: 'Não foi possível ler o arquivo da confirmação pessoal.' },
    'presence-file-write-failed': { en: 'The file for personal confirmation could not be saved.', pt: 'Não foi possível salvar o arquivo da confirmação pessoal.' },
    'recovery-write-failed': { en: 'The recovery key could not be saved.', pt: 'Não foi possível salvar a chave de recuperação.' },
    'recovery-verify-failed': { en: 'The saved recovery key could not be verified.', pt: 'Não foi possível conferir a chave de recuperação gravada.' },
    'vault-write-failed': { en: 'The vault settings could not be saved.', pt: 'Não foi possível salvar a configuração do cofre.' },
  }
  const stage = stages[reason]
  if (stage) return refused(reason, stage[lang] + (lang === 'pt'
    ? ' Nada foi alterado. Confira se há espaço livre e permissão para gravar nesta conta e tente de novo.'
    : ' Nothing was changed. Check free disk space and write permission for this account, then retry.'))
  if (reason.startsWith('no-hmac-secret')) {
    return refused('presence-no-hmac-secret', lang === 'pt'
      ? 'Esta chave de segurança não suporta hmac-secret, que o cofre exige. Use uma YubiKey 5, SoloKey 2, Nitrokey 3 ou outra chave que liste hmac-secret. Nada foi alterado.'
      : 'This security key does not support hmac-secret, which the vault needs. Use a YubiKey 5, SoloKey 2, Nitrokey 3 or another key that lists hmac-secret. Nothing was changed.')
  }
  if (id === 'touchid') return refused('presence-enrol-failed', touchIdFailureSentence(reason, lang))
  return refused('presence-enrol-failed', lang === 'pt'
    ? `Não foi possível ligar ${word} (o cofre não pôde ser gravado). Nada foi alterado; o cofre continua como estava.`
    : `${word} could not be turned on (the vault could not be written). Nothing was changed; the vault is as it was.`)
}

// ── §7.1 / §7.4: what the Presence section lists, turning presence off, the owner's machine ──────

export interface CredentialRow { type: ProtectorId; label: string; createdAt: string }

/** The presence credentials this vault holds (never a key, never a handle) — gated like `list`. */
export async function listCredentials(ctx: GateContext): Promise<
  { ok: true; grant?: string; credentials: CredentialRow[]; recoveryCreatedAt: string | null; requirePresence: boolean } | Refusal
> {
  const g = await requireVaultStepUp('list', ctx)
  if (!g.ok) return g
  const o = await ensureVaultOpen({ create: false, migrate: false })
  if (!o) return refused('locked', sentence('locked'))
  const lang = vaultLang()
  const credentials = o.vault.wrappers.filter(w => isPresenceId(w.type)).map(w => ({
    type: w.type, label: protectorById(w.type)?.label(lang) ?? w.type, createdAt: w.createdAt,
  }))
  const rec = o.vault.wrappers.find(w => w.type === 'recovery')
  return { ok: true, ...(g.grant ? { grant: g.grant } : {}), credentials, recoveryCreatedAt: rec?.createdAt ?? null, requirePresence: o.vault.requirePresence === true }
}

/** The 24 words open THIS vault's recovery wrapper? (typed on a TTY only — never reaches a web route). */
async function wordsOpenThisVault(words: string, o: { dek: Uint8Array; kid: string; vault: VaultJson }): Promise<boolean> {
  const rec = o.vault.wrappers.find(w => w.type === 'recovery')
  const e = wordsToEntropy(words)
  if (!rec || !e.ok) return false
  try {
    const u = await recoveryProtector({ io: realProtectorIo(), vaultDir: vaultDir(), entropy: e.entropy }).unwrap(rec, o.kid)
    if (!u.ok) return false
    const same = u.dek.length === o.dek.length && timingSafeEqual(Buffer.from(u.dek), Buffer.from(o.dek))
    u.dek.fill(0)
    return same
  } finally { e.entropy.fill(0) }
}

/**
 * §7.1 "Turn presence off" (code + gesture). The silent OS wrapper comes back FIRST (written and read
 * back), only then are the presence keys removed — the same crash-safe order as enrolment, reversed.
 * On the owner's machine (`requirePresence`) it additionally needs the recovery key (§7.4), which is
 * typed on a terminal and never here in a web form: the caller passes `words` only from the socket.
 */
export async function disablePresence(ctx: GateContext, words?: string): Promise<{ ok: true; replacedBy: ProtectorId } | Refusal> {
  const lang = vaultLang()
  const o = await ensureVaultOpen({ create: false, migrate: false })
  if (!o) return refused('locked', sentence('locked'))
  if (!hasPresence(o.vault)) return refused('no-presence', lang === 'pt' ? 'Este cofre não usa a confirmação pessoal.' : 'This vault does not use presence.')
  if (o.vault.requirePresence && !words) {
    return refused('recovery-required', lang === 'pt'
      ? 'Esta é a máquina principal: desligar a confirmação pessoal exige a chave de recuperação, digitada em um terminal (`agentop vault disable-presence`).'
      : 'This is the main machine: turning presence off needs the recovery key, typed on a terminal (`agentop vault disable-presence`).')
  }
  const g = await requireVaultStepUp('disable-presence', ctx)
  if (!g.ok) return g
  if (o.vault.requirePresence && !(await wordsOpenThisVault(words!, o))) {
    return refused('recovery-denied', lang === 'pt' ? 'Essas palavras não abrem este cofre. Nada foi alterado.' : 'Those words do not open this vault. Nothing was changed.')
  }
  const c = await chooseAutoProtector()
  if (!c.ok) {
    return refused('no-protector', c.kind === 'unavailable'
      ? (lang === 'pt' ? `Não há protetor do sistema para assumir (${presenceDetailWords(c.reason, 'pt')}). A confirmação pessoal continua ligada.` : `There is no system protector to take over (${presenceDetailWords(c.reason, 'en')}). Personal confirmation stays on.`)
      : (lang === 'pt' ? 'Nenhum protetor do sistema respondeu. A confirmação pessoal continua ligada.' : 'No system protector answered. Personal confirmation stays on.'))
  }
  const w = await c.protector.wrap(o.dek, o.kid)
  if (!w.ok) return disableFailed()
  const back = await c.protector.unwrap(w.record, o.kid)
  const same = back.ok && back.dek.length === o.dek.length && timingSafeEqual(Buffer.from(back.dek), Buffer.from(o.dek))
  if (back.ok) back.dek.fill(0)
  if (!same) { await c.protector.remove(w.record, o.kid); return disableFailed() }
  const gone = o.vault.wrappers.filter(x => isPresenceId(x.type))
  const next: VaultJson = { ...o.vault, v: 2, wrappers: [w.record, ...o.vault.wrappers.filter(x => !isPresenceId(x.type) && !isSilentId(x.type))] }
  delete next.requirePresence
  await writeVaultJson(next)
  o.vault = next
  for (const r of gone) await protectorById(r.type)?.remove(r, o.kid).catch(() => {})
  vaultAudit({ type: 'vault.disable-presence', protector: c.protector.id })
  dropUnlockWindow() // a protector change
  return { ok: true, replacedBy: c.protector.id }
}

/** A failed "turn off" said to a PERSON — the protector's own reason is a fact for the log, never a sentence. */
function disableFailed(): Refusal {
  return refused('presence-disable-failed', vaultLang() === 'pt'
    ? 'Não foi possível desligar a confirmação pessoal: o protetor do sistema não devolveu a mesma chave. Nada foi alterado; ela continua ligada.'
    : 'Personal confirmation could not be turned off: the system protector did not give back the same key. Nothing was changed; it stays on.')
}

/** §7.4 `agentop vault enroll --require-presence`: mark THIS machine as the owner's. Only ever strengthens. */
export async function requirePresenceHere(): Promise<{ ok: true } | Refusal> {
  const o = await ensureVaultOpen({ create: false, migrate: false })
  if (!o) return refused('locked', sentence('locked'))
  if (o.vault.requirePresence) return { ok: true }
  const vault: VaultJson = { ...o.vault, v: 2, requirePresence: true }
  await writeVaultJson(vault)
  o.vault = vault
  vaultAudit({ type: 'vault.require-presence' })
  return { ok: true }
}

// ── §5.1 the idle period ────────────────────────────────────────────────────────────────────

export async function setAutoLockMinutes(minutes: unknown, ctx: GateContext): Promise<GateResult> {
  const m = parseAutoLockMinutes(minutes)
  if (m === null) return refused('bad-request', vaultLang() === 'pt' ? 'O bloqueio automático vai de 5 a 480 minutos; não existe "nunca".' : 'Auto-lock is 5 to 480 minutes; there is no "never".')
  const g = await requireVaultStepUp('set-auto-lock', ctx)
  if (!g.ok) return g
  const o = await ensureVaultOpen({ create: false, migrate: false })
  if (!o) return refused('locked', sentence('locked'))
  const vault: VaultJson = { ...o.vault, v: 2, autoLock: { minutes: m } }
  await writeVaultJson(vault)
  o.vault = vault
  setAutoLockPeriod(m)
  vaultAudit({ type: 'vault.set-auto-lock' })
  return g
}

/** VAULT.V4: persist `confirmEachUse` (default OFF — absent reads as off). Step-up gated and audited, like the auto-lock. */
export async function setConfirmEachUse(enabled: unknown, ctx: GateContext): Promise<GateResult> {
  if (typeof enabled !== 'boolean') return refused('bad-request', vaultLang() === 'pt' ? 'Informe se o cofre deve confirmar cada uso.' : 'Say whether the vault should confirm each use.')
  const g = await requireVaultStepUp('set-confirm-each-use', ctx)
  if (!g.ok) return g
  const o = await ensureVaultOpen({ create: false, migrate: false })
  if (!o) return refused('locked', sentence('locked'))
  const { confirmEachUse: _prev, ...rest } = o.vault
  const vault: VaultJson = { ...rest, v: 2, ...(enabled ? { confirmEachUse: true } : {}) }
  await writeVaultJson(vault)
  o.vault = vault
  vaultAudit({ type: 'vault.set-confirm-each-use' })
  return g
}

/**
 * Owner decision 2026-10-02: choose what an unlock asks besides the gesture (unlock-policy.ts). Gated
 * by the code AND the gesture. The per-day window already running is kept: it is anchored to a real
 * gesture+code unlock, and a shorter `hours` applies to it at once.
 */
export async function setUnlockPolicy(policy: unknown, ctx: GateContext): Promise<GateResult> {
  const p = parseUnlockPolicy(policy)
  if (p === null) return refused('bad-request', vaultLang() === 'pt' ? 'Escolha um dos três modos; a janela diária vai de 1 a 24 horas.' : 'Pick one of the three modes; the daily window is 1 to 24 hours.')
  const g = await requireVaultStepUp('set-unlock-policy', ctx)
  if (!g.ok) return g
  const o = await ensureVaultOpen({ create: false, migrate: false })
  if (!o) return refused('locked', sentence('locked'))
  const vault: VaultJson = { ...o.vault, v: 2, unlockPolicy: p }
  await writeVaultJson(vault)
  o.vault = vault
  vaultAudit({ type: 'vault.set-unlock-policy' })
  return g
}

/**
 * Owner decision 2026-10-06: choose which proof each kind of action asks (action-policy.ts). The NEW
 * policy is parsed first and refused whole when any critical kind says `none`; the change itself is gated
 * by the CURRENT 'settings' choice (never nothing — it is critical). The record is sealed (auth-policy.ts).
 */
export async function setAuthPolicy(policy: unknown, ctx: GateContext): Promise<GateResult> {
  const p = parseAuthPolicy(policy)
  if (p === null) {
    return refused('bad-request', vaultLang() === 'pt'
      ? 'Escolha uma confirmação válida para cada ação. Excluir, apagar, os ajustes de segurança e a recuperação sempre pedem a sua confirmação.'
      : 'Pick a valid choice for each action. Deleting, wiping, the security settings and recovery always ask you to confirm.')
  }
  const g = await requireVaultStepUp('set-auth-policy', ctx)
  if (!g.ok) return g
  if (!(await ensureVaultOpen({ create: false, migrate: false }))) return refused('locked', sentence('locked'))
  await writeAuthPolicy(p)
  vaultAudit({ type: 'vault.set-auth-policy' })
  return g
}

/** What the screen draws for the policy: one row per kind, its choice, the choices it may take, the default. */
export async function authPolicyView(read?: AuthPolicyRead): Promise<{ state: 'default' | 'stored' | 'unreadable' | 'locked'; rows: { kind: ActionKind; choice: ProofChoice; choices: readonly ProofChoice[]; critical: boolean; read: boolean; default: ProofChoice }[] }> {
  const r = read ?? await readAuthPolicy()
  // COFRE.DESBLOQUEIO: with the code gone there is ONE proof — the way this vault confirms it is you —
  // so a kind either asks it ("gesture") or, for a read at this computer, asks nothing ("none"). A stored
  // "code" or "both" from before reads as that one proof (the gate already asks it: `proofsFor`).
  const one = (c: ProofChoice): ProofChoice => (c === 'none' ? 'none' : 'gesture')
  return {
    state: r.state,
    rows: ACTION_KINDS_ORDER.map(kind => ({
      kind, choice: one(choiceFor(r.policy, kind)), choices: choicesFor(kind).filter(c => c === 'gesture' || c === 'none'),
      critical: ACTION_KINDS[kind].critical, read: ACTION_KINDS[kind].read, default: one(ACTION_KINDS[kind].default),
    })),
  }
}

/** What the screen states about the policy in force: the mode, the hours, and whether the NEXT unlock owes the code. */
export function unlockPolicyView(v: VaultJson | null, hint?: number | null): { mode: UnlockMode; hours: number; chosen: boolean; codeNextUnlock: boolean; windowEndsAt: string | null } {
  const p = effectiveUnlockPolicy(v?.unlockPolicy)
  // `hint`: the window as the screen may state it on a cold service (service.ts `unlockWindowHint`).
  const anchor = unlockWindowAnchor() ?? hint ?? null
  const ends = unlockWindowEndsMs(p, anchor)
  return {
    mode: p.mode, hours: p.hours, chosen: Boolean(v?.unlockPolicy),
    codeNextUnlock: unlockNeedsCode(p, anchor, _now()),
    windowEndsAt: ends !== null && ends > _now() ? new Date(ends).toISOString() : null,
  }
}

/** §4.3: a passphrase wrapper only where the vault has no protector of its own. */
export function addPassphraseAllowed(v: VaultJson): { ok: true } | Refusal {
  const other = v.wrappers.find(w => w.type !== 'passphrase' && w.type !== 'recovery' && w.type !== 'memory')
  if (!other) return { ok: true }
  return refused('passphrase-replaced', sentence('passphrase-replaced', { protector: protectorById(other.type)?.label(vaultLang()) ?? other.type }))
}

// ── test seams ───────────────────────────────────────────────────────────────────────────────

export function __resetGateForTests(now?: () => number): void {
  _mem = { ...FRESH_STEPUP }
  _now = now ?? (() => Date.now())
  _grantKey = randomBytes(32)
  _liveDeliveryGrants.clear()
  dropEnrolSeed()
  dropRecovery()
  _flow = null
  _setup = null
  _setupProof = null
  _localProof = null
  _recoverPage = null
  _recoverWrong = { n: 0, pausedUntil: 0 }
  _gestures = null
  dropHeldPresence()
  _enrolWrong = 0
}



// ── VAULT.V4 §3.3: approving ONE use request — its own gate, never `requireVaultStepUp` ──────────
// No code, no read grant, no "nothing is enrolled so nothing is asked": a vault with no presence device
// REFUSES (§3.5) instead of letting any local process approve its own request.

const noPresenceRefusal = (): Refusal => refused('no-presence', vaultLang() === 'pt'
  ? 'Para confirmar cada uso, cadastre o Windows Hello ou uma passkey no cofre — ou desligue "Sempre confirmar" neste segredo.'
  : 'To confirm each use, enrol Windows Hello or a passkey in the vault — or turn "Always confirm" off for this secret.')

/** The card's own Approve click raises the computer's gesture HERE and hands back a single-use proof bound to this request. */
export async function proveUseApproval(ctx: { session: string; loopback: boolean; id: string }): Promise<{ ok: true; fresh: string } | Refusal> {
  if (!ctx.loopback || fromSocket(ctx)) return refused('mobile-gesture-required', vaultLang() === 'pt' ? 'Confirme este uso com a digital do celular.' : 'Confirm this use with your phone biometrics.')
  if (recoveryTodo()) return refused('recovery-mode', sentence('recovery-mode'))
  if ((await loadState()).frozen) return refused('stepup-frozen', sentence('stepup-frozen'))
  const o = await ensureVaultOpen({ create: false, migrate: false })
  if (!o) return refused('locked', sentence('locked'))
  if (!hasPresence(o.vault)) return noPresenceRefusal()
  const g = await proveGesture(o)
  if (!g.ok) return g
  const fresh = mintFresh({ session: ctx.session, binding: `use-approve:${ctx.id}` })
  if (!fresh) return refused('bad-request', 'bad request id')
  noteVaultActivity()
  return { ok: true, fresh }
}

/** Decides whether this caller may approve use request `id`. Raises no gesture itself — it only consumes a proof. */
export async function requireUseApproval(ctx: { session: string; loopback: boolean; id: string; fresh?: string | null; gestureToken?: string }): Promise<GateResult> {
  if (fromSocket(ctx)) return refused('mobile-gesture-required', vaultLang() === 'pt' ? 'O agente não aprova o próprio pedido.' : 'The agent cannot approve its own request.')
  if (recoveryTodo()) return refused('recovery-mode', sentence('recovery-mode'))
  const binding = `use-approve:${ctx.id}`
  if (!ctx.loopback) {
    if (consumeGestureToken(ctx.session, ctx.gestureToken, binding)) return { ok: true }
    return phoneGestureRefusal()
  }
  const o = await ensureVaultOpen({ create: false, migrate: false })
  if (!o) return refused('locked', sentence('locked'))
  if (!hasPresence(o.vault)) return noPresenceRefusal()
  if (!consumeFreshPresence({ session: ctx.session, token: ctx.fresh, binding })) {
    return refused('presence-required', vaultLang() === 'pt' ? 'Aprove pelo cartão do pedido: o Windows Hello é pedido ali, ligado a este pedido.' : 'Approve from the request card: Windows Hello is asked there, bound to this request.')
  }
  noteVaultActivity()
  return { ok: true }
}
