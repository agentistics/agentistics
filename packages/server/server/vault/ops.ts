/**
 * vault/ops.ts — what the SERVICE does when another process asks over `vault.sock` (SECRETS.4 §5.2).
 *
 * The closed list of ops, and the rule each one is held to: NO op returns a human-scope plaintext.
 *
 *   fresh-spawn                 non-secret CLI startup result, recorded in server memory; shares
 *                               this socket without a vault key or an unlocked vault
 *   status / lock / unlock      the vault's state; drop the key; give a passphrase vault its passphrase
 *   seal                        plaintext in (the body), the SEALED bytes out — for a CLI that has a
 *                               value the user just typed and must store it
 *   github-config               the GitHub-backup config with the token REMOVED (`hasToken` instead)
 *   github-fetch                one GitHub REST call to the CONFIGURED repository, the token added
 *                               here; the reply is GitHub's answer (never the token)
 *   cloud-login-start / cloud-login-par / cloud-login-exchange / cloud-login-poll / cloud-status / cloud-logout
 *                               Agentistics Cloud pairing, run where the sealed keys are
 *                               (cloud/ops.ts); no reply carries a code, token or private key
 *   vault-init / vault-rekey / vault-add-passphrase / vault-reset
 *                               the vault's own administration, run where the key is
 *
 * Every op validates its own inputs; an unknown op is `bad-request`. `ops.test.ts` runs each op with
 * a marker secret in the vault and asserts the marker appears in no reply and no reply body.
 */
import { join } from 'node:path'
import { HARNESS_ORDER, type HarnessId } from '@agentistics/core'
import type { SealedStore } from '../cloud/identity'
import { noteFreshSpawn } from '../sessions/harness-spawnable'
import { grantedRef, hookRefs, noteHookRefs, scrubFor, scrubWithinLimit, scrubsSession, useRef } from './grants'
import { buildVaultBundle, stageBundleRestore } from './bundle-io'
import {
  VaultRefusalError, addPassphraseWrapper, destroyVault, initSentence, isModeTooOpen, rekeyVault, scopeOfPurpose, scrubFile, setupCodeCommand, setupCodeTtyRefusal, type ProtectorId,
} from '@agentistics/vault'
import { AGENTISTICS_DATA_DIR, DEFAULT_AGENTISTICS_DATA_DIR } from '../config'
import { CLOUD_MACHINE_KINDS, type CloudMachineKind, cloudDownloadDir, cloudMachineSealedName, cloudSealedName, resolvedDataDir } from '../data-dir'
import { CLOUD_MK_DIR, isCloudMkPurpose, type CloudMachineKey, type CloudMkPurpose } from './cloud-machine-key'
import { cloudMachineAdmin, cloudMachineKey } from './machine-secrets-host'
import { firstUnreadableLegacy, journalAfterMachineWrite, journalAllowsLegacy, migrateJournalPath, withCloudFiles } from './cloud-machine-migrate'
import {
  adoptCreated, chooseAutoProtector, createVault, ensureVaultOpen, lockVault, protectorById, protectorLabel,
  refused, runMigrations, sealBytes, sentence, unlockWithGesture, vaultAudit, vaultDir, vaultExists, vaultLang,
  vaultIsOpen, vaultRole, vaultStatus, withSecret, noteVaultActivity, dropUnlockWindow, openFromFile, sealToFile, secretFs, writeSealedBytes,
} from './service'
import {
  addPassphraseAllowed, beginAuthenticator, mintSetupCode, beginRecoveryKey, completeUnlock, confirmAuthenticator, confirmRecoveryKey,
  disablePresence, enrolPresence, recoverWithWords, requireDeliveryOwner, requirePresenceHere, requireVaultStepUp, setAutoLockMinutes, type GateContext, type VaultAction,
} from './gate'
import { readVaultView } from './inventory'
import { setVaultOpHandler, type OpContext, type OpResult } from './socket'
import { passwordInput, withVaultPassword } from './password-context'
import { isUnlockMethod } from '@agentistics/vault'
import { MAX_BODY } from './wire'
import { CappedBodyError, readCappedBytes } from '../cloud/capped-body'
import { realProtectorIo, realStreamFiles } from './io'

type Reply = OpResult['reply']
// Reports may be delayed by startup polling; accept at most five minutes of clock skew or delay.
const FRESH_SPAWN_SKEW_MS = 5 * 60_000
const bad = (): OpResult => ({ reply: refused('bad-request', 'bad request') })
const str = (v: unknown, max = 4096): v is string => typeof v === 'string' && v.length > 0 && v.length <= max

/** Gate hook for S4.7 (`requireVaultStepUp` over the socket). */
export type SocketGate = (action: string, header: Record<string, unknown>) => Promise<{ ok: true } | { ok: false; code: string; sentence: string }>
/**
 * Review N1: until `installVaultOps` installs the real gate, every gated op is REFUSED. Every real
 * path installs it (holder.ts, startVaultSocket), but an allow-all default is one refactor away from
 * a bypass, and failing closed costs nothing when the wiring is right.
 */
export const DEFAULT_SOCKET_GATE: SocketGate = async () => refused('not-ready', 'the vault service is still starting; try again')
let _gate: SocketGate = DEFAULT_SOCKET_GATE
export function setSocketGate(g: SocketGate): void { _gate = g }

async function gated(action: string, h: Record<string, unknown>, run: () => Promise<OpResult>): Promise<OpResult> {
  const g = await _gate(action, h)
  if (!g.ok) return { reply: { ok: false, code: g.code, sentence: g.sentence } }
  return run()
}

// ── status / lock / unlock ───────────────────────────────────────────────────────────────────

async function opStatus(): Promise<OpResult> {
  return { reply: { ok: true, status: await vaultStatus() } }
}
async function opLock(h: Record<string, unknown>): Promise<OpResult> {
  // §2.4: a lock from a local TTY is never gated — reducing exposure must always work.
  return gated('lock-local', h, async () => { lockVault('user'); return { reply: { ok: true, status: await vaultStatus() } } })
}
/** §2.2 phase 1: raise the gesture (or use the passphrase / OS wrapper); may leave a code owed. */
async function opUnlock(h: Record<string, unknown>): Promise<OpResult> {
  if (h.passphrase !== undefined && !str(h.passphrase, 1024)) return bad()
  if (h.code !== undefined && !str(h.code, 16)) return bad()
  const u = await unlockWithGesture(typeof h.passphrase === 'string' ? h.passphrase : undefined)
  if (!u.ok) return { reply: { ok: false, code: u.code, sentence: u.sentence } }
  if (u.state === 'pending-stepup' && typeof h.code === 'string') return opUnlockCode(h)
  return { reply: { ok: true, unlock: u.state, status: await vaultStatus() } }
}
/** §2.2 phase 2: the authenticator code for the pending key. */
async function opUnlockCode(h: Record<string, unknown>): Promise<OpResult> {
  if (!str(h.code, 16)) return bad()
  const r = await completeUnlock(h.code)
  if (!r.ok) return { reply: r }
  return { reply: { ok: true, unlock: 'open', status: await vaultStatus() } }
}

// ── seal ────────────────────────────────────────────────────────────────────────────────────

async function opSeal(ctx: OpContext): Promise<OpResult> {
  const { purpose, name } = ctx.header
  if (!str(purpose, 128) || !str(name, 256) || !ctx.body) return bad()
  // Only the human scope's purposes; the runner scope has its own process path (§6.3). And never a
  // RESERVED `vault/*` purpose (review S1): the service is the only writer of its own records — a
  // same-user process that could seal `vault/totp-seed` would choose the seed, and so every future
  // authenticator code.
  // The Cloud's two records are the service's own too: a caller that could seal them would choose
  // this machine's keys, or where its credential is sent.
  if (scopeOfPurpose(purpose) !== 'human' || purpose.startsWith('vault/') || purpose.startsWith('cloud-')) return { reply: refused('purpose', sentence('purpose')) }
  try {
    const sealed = await sealBytes(purpose, name, ctx.body)
    return { reply: { ok: true }, body: sealed }
  } catch (err) {
    const e = err as { code?: string; message?: string }
    return { reply: refused(e.code ?? 'locked', e.code ? e.message ?? sentence('locked') : sentence('locked')) }
  }
}

// ── GitHub backup ───────────────────────────────────────────────────────────────────────────

async function opGithubConfig(): Promise<OpResult> {
  const { readGithubConfigDetailed } = await import('../backup/github-store')
  const r = await readGithubConfigDetailed()
  if (r.state !== 'ok') return { reply: { ok: true, state: r.state, ...(r.state === 'refused' ? { sentence: r.sentence } : {}) } }
  const { token, ...rest } = r.config
  return { reply: { ok: true, state: 'ok', config: rest, hasToken: token !== '' } }
}

const GH_HEADERS_IN = new Set(['accept', 'content-type', 'x-github-api-version'])
const GH_HEADERS_OUT = ['content-type', 'link', 'location', 'retry-after', 'x-ratelimit-remaining', 'x-ratelimit-reset']
const GH_METHODS = new Set(['GET', 'POST', 'PATCH', 'PUT', 'DELETE'])

/** PURE. May the token be sent to `url`? Only the configured repository, on GitHub's own API hosts. */
export function githubUrlAllowed(url: string, owner: string, repo: string): boolean {
  let u: URL
  try { u = new URL(url) } catch { return false }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return false
  if (u.hostname !== 'api.github.com' && u.hostname !== 'uploads.github.com') return false
  const prefix = `/repos/${owner}/${repo}`
  return u.pathname === prefix || u.pathname.startsWith(prefix + '/')
}

async function opGithubFetch(ctx: OpContext, fetchImpl: typeof fetch = fetch): Promise<OpResult> {
  const { method, url, headers } = ctx.header
  if (!str(method, 8) || !GH_METHODS.has(method) || !str(url, 2048)) return bad()
  const { GITHUB_BACKUP_SEALED_FILE } = await import('../backup/github-store')
  // Per use: the config (token included) is opened for this one call and zeroed afterwards.
  const r = await withSecret('github-backup', 'github-backup', GITHUB_BACKUP_SEALED_FILE, async (plain) => {
    let cfg: { owner?: unknown; repo?: unknown; token?: unknown }
    try { cfg = JSON.parse(new TextDecoder().decode(plain)) } catch { return { reply: refused('tampered', sentence('tampered', { file: '~/.agentistics/github-backup.sealed' })) } as OpResult }
    if (typeof cfg.owner !== 'string' || typeof cfg.repo !== 'string' || typeof cfg.token !== 'string' || !cfg.token) {
      return { reply: refused('absent', 'no GitHub token is stored') } as OpResult
    }
    if (!githubUrlAllowed(url, cfg.owner, cfg.repo)) return { reply: refused('refused', 'the stored GitHub token is only used for the configured backup repository') } as OpResult
    const h: Record<string, string> = {}
    if (headers && typeof headers === 'object') {
      for (const [k, v] of Object.entries(headers as Record<string, unknown>)) if (GH_HEADERS_IN.has(k.toLowerCase()) && typeof v === 'string') h[k] = v
    }
    h.Authorization = `Bearer ${cfg.token}`
    let res: Response
    try {
      res = await fetchImpl(url, { method, headers: h, ...(ctx.body ? { body: ctx.body as unknown as BodyInit } : {}) })
    } catch {
      return { reply: refused('network', 'GitHub could not be reached') } as OpResult
    }
    let body: Uint8Array
    try { body = await readCappedBytes(res, MAX_BODY) } catch (e) {
      if (e instanceof CappedBodyError && e.code === 'response_too_large') return { reply: refused('too-large', 'GitHub answered with more than the vault socket carries') } as OpResult
      return { reply: refused('network', 'GitHub could not be reached') } as OpResult
    }
    if (body.length > MAX_BODY) return { reply: refused('too-large', 'GitHub answered with more than the vault socket carries') } as OpResult
    const outHeaders: Record<string, string> = {}
    for (const k of GH_HEADERS_OUT) { const v = res.headers.get(k); if (v !== null) outHeaders[k] = v }
    return { reply: { ok: true, httpStatus: res.status, headers: outHeaders }, body } as OpResult
  })
  if (r.ok) return r.value
  return { reply: r.absent ? refused('absent', 'no GitHub backup is configured') : refused(r.code ?? 'locked', r.sentence ?? sentence('locked')) }
}

// ── Agentistics Cloud ───────────────────────────────────────────────────────────────────────

/**
 * The sealed files behind cloud/identity.ts (which holds no file access of its own).
 *
 * Three kinds — identity, credential, audit — live under the Cloud machine key (`<purpose>.machine.sealed`), so they open
 * with the vault locked; backup and viewers stay behind the vault's data key (`<purpose>.sealed`), always.
 *  - READ prefers the machine file. Only when it is ABSENT does the read reach the legacy file, and that opens through the
 *    vault, so a locked vault refuses (no plaintext, no silent `null`). A machine file that exists and cannot be opened
 *    is a refusal, never a fall-through to an older copy: a stale audit queue read as current loses entries. The two
 *    exceptions are the migration journal's (`journalAllowsLegacy`): its automatic reversal, and a legacy copy provably
 *    NEWER than the machine file (an older binary re-paired after the migration) — that one answers, never the stale one.
 *  - WRITE seals with the machine key when it answers (`os`); a refusal `uninitialized` (no key, or a `seal` that raced the
 *    `ready()` that was settling it) is retried ONCE after the key settles. Any key that still does not answer sends the
 *    write to the legacy file — unless a machine file already exists for the kind, when it is refused instead (never
 *    `os` → vault without a gesture).
 *    A successful machine write removes the legacy file of the SAME kind, after the write, never before it, and never
 *    when the machine write failed.
 *  - REMOVE takes both copies of the kind.
 *  - WRITE and REMOVE of the three kinds run in the migration's in-process queue (`withCloudFiles`), never between a
 *    migration step's read and its write.
 * `mk` is injectable for tests; the default is the process's one Cloud machine key.
 */
export function cloudSealedStore(dir = resolvedDataDir(), mk: () => CloudMachineKey = cloudMachineKey, mkDir?: string): SealedStore {
  const scrub = (file: string) => scrubFile(secretFs(), join(dir, file))
  const machinePath = (purpose: string) => join(dir, cloudMachineSealedName(purpose.slice('cloud-'.length) as CloudMachineKind))
  const refusal = (r: { code: string; sentence: string }) => new VaultRefusalError(r.code as ConstructorParameters<typeof VaultRefusalError>[0], r.sentence)
  const readLegacy = async (file: string, purpose: string) => {
    const r = await openFromFile(join(dir, file), purpose, purpose)
    if (r.ok) return r.plaintext
    if (r.absent) return null
    throw new VaultRefusalError(r.code, r.sentence)
  }
  return {
    dir,
    async read(file, purpose) {
      if (!isCloudMkPurpose(purpose)) return readLegacy(file, purpose)
      const path = machinePath(purpose)
      const st = await secretFs().lstat(path)
      const sealed = st ? await secretFs().readFile(path) : null
      if (!st || !sealed) return readLegacy(file, purpose)
      // From here a machine file EXISTS: if it does not open it is a refusal, never the legacy copy — with ONE exception, the
      // migration's own automatic reversal (spec §3.3): the journal says this kind is staged and not yet confirmed, and both
      // files are byte-identical to what the migration wrote and migrated (`journalAllowsLegacy`; never for audit). Even
      // then the legacy copy is read through the vault, so a locked vault still refuses.
      // The same journal also says when a legacy copy is NEWER than the machine file (an older binary re-paired after the
      // machine copy was written, spec §3.4): that copy answers even when the machine file opens — never the stale one.
      const kind = purpose.slice('cloud-'.length) as CloudMachineKind
      // The legacy bytes when the journal says that copy answers, else `null`.
      const legacyAnswers = async (machineOpens: boolean): Promise<Uint8Array | null> => {
        const legacy = await secretFs().lstat(join(dir, file)).then(l => (l && !isModeTooOpen(l.mode) ? secretFs().readFile(join(dir, file)) : null))
        return legacy && journalAllowsLegacy(await secretFs().readFile(migrateJournalPath(mkDir ?? join(vaultDir(), CLOUD_MK_DIR))), kind, sealed, legacy, machineOpens) ? legacy : null
      }
      const refuseOrRevert = async (refusalToThrow: unknown): Promise<Uint8Array | null> => {
        if (await legacyAnswers(false)) return readLegacy(file, purpose)
        throw refusalToThrow
      }
      if (isModeTooOpen(st.mode)) return refuseOrRevert(new VaultRefusalError('tampered', sentence('tampered', { file: `${purpose}.machine.sealed (mode ${st.mode.toString(8)})`, restoreWith: '' })))
      const r = await mk().unseal(purpose, purpose, sealed)
      if (!r.ok) {
        // A key rotation published its new key and has not swapped the files yet (`cloud-machine-admin.ts`): the staged copy,
        // sealed by the new key and verified from disk, answers meanwhile — the same fallback `openFromFile` gives a rekey.
        const staged = await secretFs().readFile(`${path}.rekey`)
        const viaStaged = staged ? await mk().unseal(purpose, purpose, staged) : null
        if (viaStaged?.ok) return viaStaged.plaintext
        return refuseOrRevert(refusal(r))
      }
      const newer = await legacyAnswers(true)
      if (!newer) return r.plaintext
      try { return await readLegacy(file, purpose) } catch (e) {
        // B3: a newer-looking legacy copy that does not open while the vault IS open is damaged, not newer: the intact machine
        // copy answers, and the damage is audited once per copy. With the vault locked nothing tells the two apart: refuse.
        if (!(e instanceof VaultRefusalError) || e.code === 'locked' || !vaultIsOpen()) throw e
        if (firstUnreadableLegacy(kind, newer)) vaultAudit({ type: 'cloud.mk-skipped', code: 'legacy-unreadable' })
        return r.plaintext
      }
    },
    // Writes and removes of the three Cloud files queue behind the migration's steps (`withCloudFiles`): a write never lands
    // between a step's read and its write, where it would be overwritten by older content.
    write: (file, purpose, plaintext) => (isCloudMkPurpose(purpose) ? withCloudFiles(() => writeCloud(file, purpose, plaintext)) : sealToFile(join(dir, file), purpose, purpose, plaintext)),
    remove: file => withCloudFiles(async () => {
      // The leftovers go FIRST and `file` LAST: a vault key rotation finishing in this same process renames `<file>.rekey` over
      // `file`, and if that rename lands between a `file` scrub and the listing, the credential is back and no longer listed
      // under `<file>.`. Scrubbing `file` after the sweep deletes it whichever side of the sweep the rename fell on.
      for (const kind of CLOUD_MACHINE_KINDS) {
        if (file !== cloudSealedName(kind)) continue
        const machine = cloudMachineSealedName(kind)
        // what a write or a rotation left beside the machine file (`.rekey`, `.prev`, a crashed `.tmp-…`): a staged copy left
        // behind would bring the credential back on the next rotation pass
        // and the same beside the vault-format file (`cloud-<kind>.sealed.rekey`, `.prev`, `.tmp-…`, `.scrub`): a vault key
        // rotation interrupted before the removal would swap that copy back at the next unlock. The prefix keeps its dot, so a
        // `cloud-<kind>.sealed.` name can never match another kind's file, nor the machine format (`….machine.sealed.`).
        const leftovers = [`${machine}.`, `${file}.`]
        for (const n of await secretFs().readdir(dir).catch(() => [] as string[])) if (leftovers.some(p => n.startsWith(p))) await scrub(n)
        await scrub(machine)
      }
      await scrub(file)
    }),
  }
  async function writeCloud(file: string, purpose: string, plaintext: Uint8Array): Promise<void> {
    const key = mk()
    let r = await key.seal(purpose as CloudMkPurpose, purpose, plaintext)
    if (!r.ok && r.code === 'uninitialized') {
      await key.look() // a seal that raced a ready() in flight: let it settle, then ask once more
      r = await key.seal(purpose as CloudMkPurpose, purpose, plaintext)
    }
    if (r.ok) {
      await writeSealedBytes(machinePath(purpose), r.sealed)
      // B2: the journal's recorded machine hash follows this legitimate write (same queue), or a legacy copy an older binary
      // writes after it could no longer be told apart from a conflict.
      const jPath = migrateJournalPath(mkDir ?? join(vaultDir(), CLOUD_MK_DIR))
      const next = journalAfterMachineWrite(await secretFs().readFile(jPath), purpose.slice('cloud-'.length) as CloudMachineKind, r.sealed)
      if (next) await writeSealedBytes(jPath, next)
      // a rotation's staged copy of this kind is older than what was just written: it must never be swapped over it
      await scrub(`${cloudMachineSealedName(purpose.slice('cloud-'.length) as CloudMachineKind)}.rekey`).catch(() => {})
      await scrub(file).catch(() => {}) // the machine copy is already the truth; a leftover legacy copy is never read first
      // …and so is whatever sits beside it (`.rekey`, `.prev`, `.tmp-…`): a staged vault rotation of the superseded copy
      for (const n of await secretFs().readdir(dir).catch(() => [] as string[])) if (n.startsWith(`${file}.`)) await scrub(n).catch(() => {})
      return
    }
    // No machine key answered (none, unavailable, denied, lost, still settling): keep the vault's file — but never
    // beside a machine file that already holds this kind, which would split it across two keys.
    if (!(await secretFs().lstat(machinePath(purpose)))) return sealToFile(join(dir, file), purpose, purpose, plaintext)
    throw refusal(r)
  }
}

// ── the vault's own administration ──────────────────────────────────────────────────────────

const ADMIN_PROTECTORS: ProtectorId[] = ['keychain', 'dpapi', 'libsecret', 'systemd-creds', 'passphrase']

export async function opInit(h: Record<string, unknown>): Promise<OpResult> {
  const asked = h.protector
  if (asked !== undefined && !ADMIN_PROTECTORS.includes(asked as ProtectorId)) return bad()
  if (h.passphrase !== undefined && !str(h.passphrase, 1024)) return bad()
  if (vaultExists()) {
    const o = await ensureVaultOpen({ create: false, migrate: false })
    const r = o ? await runMigrations(true) : { migrated: 0, lines: [] }
    return { reply: { ok: true, existed: true, lines: r.lines, migrated: r.migrated, status: await vaultStatus() } }
  }
  const pass = typeof h.passphrase === 'string' ? h.passphrase : undefined
  let protector
  if (asked) {
    protector = protectorById(asked as ProtectorId, pass)
    if (!protector) return bad()
    if (asked === 'passphrase' && !pass) return { reply: refused('needs-passphrase', 'a passphrase is required') }
    const probe = await protector.probe()
    if (!probe.ok) return { reply: refused('probe-failed', `${asked} — ${probe.reason}`) }
  } else {
    const choice = await chooseAutoProtector()
    if (choice.ok) protector = choice.protector
    else if (choice.kind === 'unavailable') return { reply: refused('protector-unavailable', sentence('protector-unavailable', { protector: choice.protector.label(vaultLang()), reason: choice.reason })) }
    else if (!pass) return { reply: { ok: false, code: 'no-protector', sentence: sentence('no-protector', { checked: choice.checked.map(c => `${c.id} — ${c.reason}`).join('; ') }) } }
    else protector = protectorById('passphrase', pass)!
  }
  const made = await createVault(protector, pass)
  if (!made.ok) return { reply: refused('init-failed', made.reason) }
  adoptCreated(made.state)
  vaultAudit({ type: 'vault.init', protector: protector.id })
  const r = await runMigrations(true)
  return { reply: { ok: true, existed: false, said: initSentence(protector.label(vaultLang()), vaultLang()), lines: r.lines, migrated: r.migrated, status: await vaultStatus() } }
}

async function openOrRefuse(): Promise<{ ok: true; o: NonNullable<Awaited<ReturnType<typeof ensureVaultOpen>>> } | { ok: false; reply: Reply }> {
  const o = await ensureVaultOpen({ create: false, migrate: false })
  if (o) return { ok: true, o }
  const s = await vaultStatus()
  return { ok: false, reply: refused(s.state, s.sentence ?? sentence('locked')) }
}

async function opRekey(h: Record<string, unknown>): Promise<OpResult> {
  const id = h.protector as ProtectorId
  if (!ADMIN_PROTECTORS.includes(id)) return bad()
  if (h.passphrase !== undefined && !str(h.passphrase, 1024)) return bad()
  return gated('rekey', h, async () => {
    const r = await openOrRefuse()
    if (!r.ok) return { reply: r.reply }
    const pass = typeof h.passphrase === 'string' ? h.passphrase : undefined
    if (id === 'passphrase' && !pass) return { reply: refused('needs-passphrase', 'a passphrase is required') }
    const next = protectorById(id, pass)
    if (!next) return bad()
    const probe = await next.probe()
    if (!probe.ok) return { reply: refused('probe-failed', `${id} — ${probe.reason}`) }
    const old = r.o.vault.wrappers.map(w => protectorById(w.type)).filter((p): p is NonNullable<typeof p> => p !== null)
    const k = await rekeyVault(realProtectorIo(), vaultDir(), { state: 'open', ...r.o }, next, old)
    if (!k.ok) return { reply: refused('rekey-failed', k.reason) }
    r.o.vault = k.vault
    vaultAudit({ type: 'vault.rekey', protector: id })
    dropUnlockWindow() // a protector change
    return { reply: { ok: true, protectorLabel: protectorLabel(id) } }
  })
}

async function opAddPassphrase(h: Record<string, unknown>): Promise<OpResult> {
  if (!str(h.passphrase, 1024)) return bad()
  return gated('add-passphrase', h, async () => {
    const r = await openOrRefuse()
    if (!r.ok) return { reply: r.reply }
    // §4.3: the recovery key replaces the recovery passphrase wherever a protector exists.
    const allowed = addPassphraseAllowed(r.o.vault)
    if (!allowed.ok) return { reply: allowed }
    const k = await addPassphraseWrapper(realProtectorIo(), vaultDir(), { state: 'open', ...r.o }, protectorById('passphrase', h.passphrase as string)!)
    if (!k.ok) return { reply: refused('add-passphrase-failed', k.reason) }
    r.o.vault = k.vault
    vaultAudit({ type: 'vault.add-passphrase' })
    return { reply: { ok: true } }
  })
}

/**
 * DECISION (CV.6-b S9): a vault reset does NOT touch the Cloud machine key (`<vault>/cloud-machine`, its keystore entry, the
 * `*.machine.sealed` files). That key is this computer's, not the vault's: it exists so the pairing opens with the vault
 * locked, and a reset is about the person's own secrets — wiping the pairing as a side effect would silently disconnect the
 * computer from the Cloud and orphan its entry there. What a reset DOES leave behind is nothing readable (the machine files
 * open only by that key, and `destroyVault` removes only the vault's own file and wrappers); the way to end the connection
 * is its own gesture, `agentop cloud logout --forget`, which removes the key too. Pinned by `cloud-forget.test.ts`.
 */
async function opReset(h: Record<string, unknown>): Promise<OpResult> {
  return gated('reset', h, async () => {
    const s = await vaultStatus()
    const protectors = s.wrappers.map(w => protectorById(w)).filter((p): p is NonNullable<typeof p> => p !== null)
    lockVault()
    await destroyVault(realProtectorIo(), vaultDir(), protectors)
    vaultAudit({ type: 'vault.reset' })
    dropUnlockWindow()
    return { reply: { ok: true } }
  })
}

// ── SECRETS.4 §2 / §4 / §5.1 ─────────────────────────────────────────────────────────────────

const SOCKET: GateContext['session'] = 'socket'
const codeOf = (h: Record<string, unknown>) => (typeof h.code === 'string' && h.code.length <= 16 ? h.code : undefined)

async function opRecover(h: Record<string, unknown>): Promise<OpResult> {
  if (!str(h.words, 1024)) return bad()
  const r = await recoverWithWords(h.words)
  return { reply: r.ok ? { ok: true, todo: r.todo } : r }
}

/** Hands out a NEW seed's otpauth URI — once, by design: it must be scanned (§2.5). */
async function opAuthenticatorBegin(h: Record<string, unknown>): Promise<OpResult> {
  const label = typeof h.label === 'string' && /^[\w .@-]{1,64}$/.test(h.label) ? h.label : 'this machine'
  const r = await beginAuthenticator({ code: codeOf(h), session: SOCKET }, label)
  return { reply: r.ok ? { ok: true, uri: r.uri, secret: r.secret } : r }
}
async function opAuthenticatorConfirm(h: Record<string, unknown>): Promise<OpResult> {
  if (!str(h.code, 16)) return bad()
  const r = await confirmAuthenticator(h.code, { session: SOCKET })
  return { reply: r.ok ? { ok: true } : r }
}
/** Hands out the NEW 24 words — once, by design: they are written on paper (§4.2). */
/** Review S2: the one-time code a page needs for a FIRST enrolment — printed to this machine's terminal. */
async function opSetupCode(h: Record<string, unknown>): Promise<OpResult> {
  // Leader decision 3: shown ONLY on a terminal. The CLI checks its own stdin/stdout and says so; a
  // caller that does not is refused (a same-user process could claim it — the socket's boundary is the
  // OS account — but no script, pipe or log is ever handed one by accident).
  if (h.tty !== true) return { reply: refused('tty-only', setupCodeTtyRefusal(vaultLang(), setupCodeCommand(AGENTISTICS_DATA_DIR, DEFAULT_AGENTISTICS_DATA_DIR))) }
  const r = mintSetupCode()
  return { reply: { ok: true, code: r.code, expiresInMs: r.expiresInMs } }
}
async function opRecoveryBegin(h: Record<string, unknown>): Promise<OpResult> {
  const r = await beginRecoveryKey({ code: codeOf(h), session: SOCKET })
  return { reply: r.ok ? { ok: true, words: r.words, positions: r.positions } : r }
}
async function opRecoveryConfirm(h: Record<string, unknown>): Promise<OpResult> {
  if (!Array.isArray(h.typed) || h.typed.length !== 3 || !h.typed.every(w => str(w, 16))) return bad()
  const r = await confirmRecoveryKey(h.typed as string[], { session: SOCKET })
  return { reply: r.ok ? { ok: true } : r }
}
async function opPresenceEnroll(h: Record<string, unknown>): Promise<OpResult> {
  if (!isUnlockMethod(h.protector)) return bad()
  if (h.words !== undefined && !str(h.words, 1024)) return bad()
  // Review S7: the 24 words (typed on the TTY) — only ever from the socket, so the new data key can be
  // wrapped under the recovery key when it was not confirmed in this same setup.
  const r = await enrolPresence(h.protector, { code: codeOf(h), session: SOCKET, ...(typeof h.words === 'string' ? { words: h.words } : {}), ...(h.replaceRecovery === true ? { replaceRecovery: true } : {}) })
  return { reply: r.ok ? { ok: true, removed: r.removed, recoveryOwed: r.recoveryOwed, ...('held' in r && r.held ? { held: true } : {}) } : r }
}
/** §7.4: the 24 words are typed on the TTY and arrive here only from the socket (never HTTP). */
async function opPresenceDisable(h: Record<string, unknown>): Promise<OpResult> {
  if (h.words !== undefined && !str(h.words, 1024)) return bad()
  const r = await disablePresence({ code: codeOf(h), session: SOCKET }, typeof h.words === 'string' ? h.words : undefined)
  return { reply: r.ok ? { ok: true, replacedBy: r.replacedBy } : r }
}
async function opRequirePresence(): Promise<OpResult> {
  const r = await requirePresenceHere()
  return { reply: r.ok ? { ok: true } : r }
}
/** The metadata the web's sections read (no inventory): authenticator, credentials, auto-lock, hardening. */
async function opView(): Promise<OpResult> {
  return { reply: { ok: true, view: await readVaultView([], async () => []) } }
}
async function opSetAutoLock(h: Record<string, unknown>): Promise<OpResult> {
  const r = await setAutoLockMinutes(h.minutes, { code: codeOf(h), session: SOCKET })
  return { reply: r.ok ? { ok: true } : r }
}

// ── VAULT.PERSONAL §8.3: what a hook inside a granted session may ask ─────────────────────────────
//
// `personal-ref` is the DELIBERATE exception to "no op returns a human-scope plaintext" (client.ts):
// the person granted THIS managed session THIS reference, and the value goes to the command that is
// executing with it — never into a reply a page reads, never to a session without the grant. Every use
// is audited as the act. `personal-refs` and `personal-scrub` return no value at all.
const sessionIdOf = (h: Record<string, unknown>) => (typeof h.managedId === 'string' && /^[A-Za-z0-9_:-]{1,80}$/.test(h.managedId) ? h.managedId : null)

async function opPersonalRefs(h: Record<string, unknown>): Promise<OpResult> {
  const sid = sessionIdOf(h)
  // The hook rewrites exactly these: each personal ref and its `vault://me.` alias, and each organization/workspace
  // ref granted with a Cloud grant (CLOUD.COFRE §6). An ungranted or refused `vault://org.x` is left as typed.
  // `used` = the org/ws refs the command names: an ungranted one is queued for the Cloud's audit (CLOUD.U13b).
  if (sid && Array.isArray(h.used)) noteHookRefs(sid, h.used.filter((r): r is string => str(r, 200)).slice(0, 50))
  return { reply: { ok: true, refs: sid ? hookRefs(sid) : [] } }
}
async function opPersonalRef(h: Record<string, unknown>): Promise<OpResult> {
  const sid = sessionIdOf(h)
  if (!sid || typeof h.ref !== 'string') return bad()
  const r = await useRef(sid, h.ref, { command: typeof h.command === 'string' ? h.command : null, harness: typeof h.harness === 'string' ? h.harness : 'unknown', callId: typeof h.callId === 'string' ? h.callId : undefined, sink: 'process' })
  if (!r.ok) {
    const sentences: Record<string, [string, string]> = { 'not-granted': ['Este segredo não foi liberado para esta sessão.', 'This secret was not granted to this session.'], 'secret-gone': ['Este segredo não existe mais no cofre.', 'This secret no longer exists in the vault.'], 'use-pending': ['A confirmação do uso ainda está pendente.', 'Use confirmation is still pending.'], 'use-busy': ['Há confirmações demais pendentes.', 'Too many use confirmations are pending.'], 'use-denied': ['O uso foi negado.', 'Use was denied.'], 'vault-locked': ['O cofre está trancado.', 'The vault is locked.'], 'use-unsupported': ['Esta chave ainda não pode ser usada nesta máquina.', 'This key cannot be used on this machine yet.'], 'remote-revoked': ['O acesso a esta chave foi retirado. Peça uma nova liberação.', 'Access to this key was taken back. Ask for a new grant.'], 'remote-unavailable': ['Não foi possível buscar esta chave na Cloud agora. Tente de novo.', 'This key could not be fetched from the Cloud right now. Try again.'] }
    const s = sentences[r.code] ?? sentences['use-pending']!
    return { reply: refused(r.code, vaultLang() === 'pt' ? s[0] : s[1]) }
  }
  return { reply: { ok: true, value: r.value } }
}
async function opPersonalScrub(h: Record<string, unknown>): Promise<OpResult> {
  const sid = sessionIdOf(h)
  if (!sid || typeof h.text !== 'string' || h.text.length > 4 * 1024 * 1024) return bad()
  // Only a session with a grant is counted or limited: one that never had a secret has nothing to hold back (§3.11-B exception).
  if (scrubsSession(sid) && !scrubWithinLimit(sid)) {
    // §3.6: over the limit the WHOLE output is replaced by the sentence — an answer that is ok, never an error (a hook treats an error as "pass the output through").
    vaultAudit({ type: 'vault.personal-reveal-refused', purpose: 'scrub-limit' })
    return { reply: { ok: true, changed: true, text: JSON.stringify(vaultLang() === 'pt' ? '«saída retida pelo cofre: limite»' : '«output held back by the vault: limit»') } }
  }
  const text = await scrubFor(sid, h.text)
  return { reply: { ok: true, changed: text !== h.text, text } }
}

/** The backup's vault bundle — CIPHERTEXT only (VAULT.PERSONAL backup): nothing in it opens without the 24 words. */
async function opVaultBundle(): Promise<OpResult> {
  const b = await buildVaultBundle()
  if (!b.ok) return { reply: refused(b.code, b.code === 'vault-locked' ? sentence('locked') : (vaultLang() === 'pt' ? 'O cofre não tem chave de recuperação; sem ela, um backup do cofre nunca poderia ser restaurado.' : 'The vault has no recovery key; without one, a backup of the vault could never be restored.')) }
  vaultAudit({ type: 'vault.bundle-built' })
  return { reply: { ok: true, bundle: JSON.stringify(b.bundle), count: b.count } }
}

/** A restore's bundle, staged by the service that holds the vault (an empty first-use vault is set aside; one holding secrets never is). */
async function opVaultStageBundle(ctx: OpContext): Promise<OpResult> {
  if (!ctx.body || ctx.body.length > 64 * 1024 * 1024) return bad()
  const r = await stageBundleRestore(new TextDecoder().decode(ctx.body))
  return { reply: r.ok ? { ok: true, replacedEmpty: r.replacedEmpty } : refused(r.code, r.code === 'vault-exists'
    ? (vaultLang() === 'pt' ? 'Este computador já tem segredos no cofre; o cofre do backup não é aplicado por cima deles.' : 'This computer already holds secrets in its vault; the backup\'s vault is not applied over them.')
    : (vaultLang() === 'pt' ? 'Isto não é um cofre de backup do Agentistics.' : 'This is not an Agentistics vault backup.')) }
}

// ── dispatch ────────────────────────────────────────────────────────────────────────────────

/** The socket verbs a person runs (`agentop vault …`); every other op is machine traffic. */
const HUMAN_OPS: ReadonlySet<string> = new Set([
  'unlock-code', 'recover', 'authenticator-begin', 'authenticator-confirm', 'recovery-begin', 'setup-code',
  'recovery-confirm', 'presence-enroll', 'presence-disable', 'require-presence', 'view', 'set-auto-lock', 'activity', 'unlock',
  'vault-init', 'vault-rekey', 'vault-add-passphrase', 'vault-reset', 'delivery-owner',
])

export async function handleVaultOp(ctx: OpContext, deps: { fetch?: typeof fetch } = {}): Promise<OpResult> {
  // Only the holder answers; a client process that somehow listened would have no key to use.
  if (vaultRole() !== 'holder') return { reply: refused('service-only', sentence('service-only')) }
  const h = ctx.header
  // §5.1: only a HUMAN verb renews the idle clock. Refs, scrubs, service fetches and bundles are
  // called by harnesses, hooks and services — an agent loop must never keep the vault open.
  if (typeof h.op === 'string' && HUMAN_OPS.has(h.op)) noteVaultActivity()
  switch (h.op) {
    case 'fresh-spawn': {
      const now = Date.now()
      if (!HARNESS_ORDER.includes(h.harness as HarnessId)
        || typeof h.startedAt !== 'number' || !Number.isSafeInteger(h.startedAt) || h.startedAt < 0
        || Math.abs(h.startedAt - now) > FRESH_SPAWN_SKEW_MS
        || typeof h.died !== 'boolean'
        || (h.status !== undefined && (typeof h.status !== 'number' || !Number.isSafeInteger(h.status) || h.status < 0))) return bad()
      noteFreshSpawn(h.harness as HarnessId, { died: h.died, status: h.status as number | undefined, message: '' }, h.startedAt, now)
      return { reply: { ok: true } }
    }
    case 'delivery-owner': {
      // ENTREGA.GARANTIDA §2.3.1: the terminal's fresh owner proof (`agentop flow approve --owner`). The grant is
      // not handed back — the CLI acts in-process, so the proof's success IS the authorization for that one move.
      if (!str(h.pieceKey, 200) || !str(h.move, 200)) return bad()
      const r = await requireDeliveryOwner({ session: SOCKET }, { pieceKey: h.pieceKey, move: h.move })
      return { reply: r.ok ? { ok: true } : r }
    }
    case 'status': return opStatus()
    case 'unlock-code': return opUnlockCode(h)
    case 'recover': return opRecover(h)
    case 'authenticator-begin': return opAuthenticatorBegin(h)
    case 'authenticator-confirm': return opAuthenticatorConfirm(h)
    case 'recovery-begin': return opRecoveryBegin(h)
    case 'setup-code': return opSetupCode(h)
    case 'recovery-confirm': return opRecoveryConfirm(h)
    case 'presence-enroll': return opPresenceEnroll(h)
    case 'presence-disable': return opPresenceDisable(h)
    case 'require-presence': return opRequirePresence()
    case 'view': return opView()
    case 'set-auto-lock': return opSetAutoLock(h)
    case 'activity': return { reply: { ok: true } }
    case 'lock': return opLock(h)
    case 'unlock': return opUnlock(h)
    case 'seal': return opSeal(ctx)
    case 'github-config': return opGithubConfig()
    case 'github-fetch': return opGithubFetch(ctx, deps.fetch)
    case 'cloud-login-start':
    case 'cloud-login-par':
    case 'cloud-login-exchange':
    case 'cloud-login-poll':
    case 'cloud-status':
    case 'cloud-logout':
    case 'cloud-forget':
    case 'cloud-mk-rotate':
    case 'cloud-mk-revert':
    case 'cloud-account':
    case 'cloud-run-intent':
    case 'cloud-consent-set':
    case 'cloud-tunnel': {
      const { handleCloudOp } = await import('../cloud/ops')
      const fetchImpl = deps.fetch
      return { reply: await handleCloudOp(h.op, h, { store: cloudSealedStore(), machine: cloudMachineAdmin(), remoteSessions: async () => (await (await import('../preferences')).readPreferences()).cloud?.remoteSessions === true, stepUp: hh => _gate('cloud-viewer-approve', hh), ...(fetchImpl ? { fetch: (req: Request) => fetchImpl(req) } : {}) }) }
    }
    case 'cloud-proxy': {
      // The answer's body is raw bytes in the frame: it does not fit a header.
      const [{ handleProxyOp }, { engineProxyAllows }] = await Promise.all([import('../cloud/proxy-op'), import('../engine/load')])
      const fetchImpl = deps.fetch
      return handleProxyOp(h, ctx.body ?? null, { store: cloudSealedStore(), allows: engineProxyAllows, ...(fetchImpl ? { fetch: (req: Request) => fetchImpl(req) } : {}) })
    }
    case 'cloud-handoff': {
      const { handleHandoffOp } = await import('../cloud/handoff/op')
      const fetchImpl = deps.fetch
      return { reply: await handleHandoffOp(h, { store: cloudSealedStore(), ...(fetchImpl ? { fetch: (req: Request) => fetchImpl(req) } : {}) }) }
    }
    case 'cloud-export': {
      const { handleExportOp } = await import('../cloud/export/op')
      const fetchImpl = deps.fetch
      return { reply: await handleExportOp(h, { store: cloudSealedStore(), ...(fetchImpl ? { fetch: (req: Request) => fetchImpl(req) } : {}) }) }
    }
    case 'cloud-keys-status':
    case 'cloud-keys-setup-begin':
    case 'cloud-keys-setup-commit':
    case 'cloud-keys-recover':
    case 'cloud-backup-confirm':
    case 'cloud-backup-upload':
    case 'cloud-backup-list':
    case 'cloud-backup-download':
    case 'cloud-backup-notices':
    case 'cloud-keys-auto':
    case 'cloud-keys-words-begin':
    case 'cloud-keys-words-confirm':
    case 'cloud-keys-words-toasted':
    case 'cloud-passkey-begin':
    case 'cloud-passkey-poll':
    case 'cloud-passkey-paste':
    case 'cloud-passkey-list':
    case 'cloud-passkey-remove': {
      const { handleCloudBackupOp } = await import('../cloud/backup-ops')
      const fetchImpl = deps.fetch
      return {
        reply: await handleCloudBackupOp(h.op, h, {
          store: cloudSealedStore(),
          files: realStreamFiles,
          destRoot: cloudDownloadDir(),
          ...(fetchImpl ? { fetch: (req: Request) => fetchImpl(req) } : {}),
          log: line => ctx.emit('out', `${line}\n`),
          confirm: hh => _gate('cloud-backup-confirm', hh),
        }),
      }
    }
    case 'vault-init': return opInit(h)
    case 'vault-rekey': return opRekey(h)
    case 'vault-add-passphrase': return opAddPassphrase(h)
    case 'vault-reset': return opReset(h)
    case 'personal-refs': return opPersonalRefs(h)
    case 'personal-ref': return opPersonalRef(h)
    case 'personal-scrub': return opPersonalScrub(h)
    case 'vault-bundle': return opVaultBundle()
    case 'vault-stage-bundle': return opVaultStageBundle(ctx)
    default: return bad()
  }
}

/**
 * The closed list, for the tests that walk every op. Two ops hand a NEW secret to the caller ONCE, by
 * design, and never one the vault already held: `authenticator-begin` (the seed's otpauth URI, to be
 * scanned) and `recovery-begin` (the 24 words, to be written down).
 */
export const VAULT_OPS = [
  'fresh-spawn', 'status', 'lock', 'unlock', 'unlock-code', 'recover', 'authenticator-begin', 'authenticator-confirm',
  'recovery-begin', 'recovery-confirm', 'setup-code', 'presence-enroll', 'set-auto-lock', 'activity', 'seal', 'github-config', 'github-fetch',
  'cloud-login-start', 'cloud-login-par', 'cloud-login-exchange', 'cloud-login-poll', 'cloud-status', 'cloud-logout', 'cloud-forget', 'cloud-mk-rotate', 'cloud-mk-revert', 'cloud-account', 'cloud-run-intent', 'cloud-consent-set', 'cloud-tunnel', 'cloud-proxy', 'cloud-handoff', 'cloud-export',
  'cloud-keys-status', 'cloud-keys-setup-begin', 'cloud-keys-setup-commit', 'cloud-keys-recover',
  'cloud-backup-confirm', 'cloud-backup-upload', 'cloud-backup-list', 'cloud-backup-download', 'cloud-backup-notices',
  'cloud-keys-auto', 'cloud-keys-words-begin', 'cloud-keys-words-confirm', 'cloud-keys-words-toasted',
  'cloud-passkey-begin', 'cloud-passkey-poll', 'cloud-passkey-paste', 'cloud-passkey-list', 'cloud-passkey-remove',
  'vault-init', 'vault-rekey', 'vault-add-passphrase', 'vault-reset',
  'personal-refs', 'personal-ref', 'personal-scrub', 'vault-bundle', 'vault-stage-bundle',
] as const

let _installed = false
export function installVaultOps(): void {
  if (_installed) return
  // COFRE.DESBLOQUEIO: the terminal sends the vault password, when it has one, as the op's `password`
  // field; it is held for THIS op only (password-context.ts), exactly as the page's header is.
  setVaultOpHandler(ctx => withVaultPassword(passwordInput(ctx.header.password), () => handleVaultOp(ctx)))
  // The CLI proves the code with each gated op (no grants on the socket: a CLI call is one action).
  setSocketGate(async (action, h) => {
    const map: Record<string, VaultAction> = { 'lock-local': 'lock-local', rekey: 'rekey', 'add-passphrase': 'add-passphrase', reset: 'reset', 'cloud-backup-confirm': 'cloud-backup-confirm', 'cloud-viewer-approve': 'cloud-viewer-approve' }
    const a = map[action]
    if (!a) return { ok: false, code: 'bad-request', sentence: 'unknown vault action' }
    const g = await requireVaultStepUp(a, { code: codeOf(h), session: SOCKET })
    return g.ok ? { ok: true } : g
  })
  _installed = true
}
export function opsInstalled(): boolean { installVaultOps(); return _installed }
