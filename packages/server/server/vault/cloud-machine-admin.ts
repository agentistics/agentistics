/**
 * vault/cloud-machine-admin.ts — the two gestures that END or RENEW the Cloud machine key: FORGET this computer and ROTATE
 * the key. (The third, reverting to the vault's key, is `revertPass` in `cloud-machine-migrate.ts`.) Like the migration this
 * module holds no writer and no vault import: every effect goes through the injected `AdminDeps`, bound in
 * `machine-secrets-host.ts`, and every pass runs inside `withCloudFiles` (the store's own queue) and the migration lock.
 *
 * FORGET (spec §0.5/§2/T4, Q3 "sign out = credential + queue; forget = everything"). Removes this computer's identity,
 * credential and audit queue (both formats and every leftover of them: `.rekey`, `.prev`, `.tmp-…`), then the key: first the
 * entry in the OS keystore, then the key's own files and directory. It needs NOTHING from the Cloud, the vault or the key:
 * it works with the Cloud unreachable, the vault locked and the key `lost` (nothing is opened, only removed). The backup
 * and viewers files stay: they are the person's, behind the vault's key.
 *   ORDER, and why: the sealed files go FIRST (they are all the key protects), the keystore entry next, the meta LAST. The
 *   entry is only findable through the meta (its kid), so deleting the meta first would orphan the entry for good on a crash
 *   between the two; with the meta last, a crash anywhere leaves a state that a second `forget` finishes (every step is a
 *   no-op on what is already gone). Entries of keys that `recreate()` set aside (`machine.json.lost-<ts>`) and of a
 *   half-made rotation are removed too: forgetting a computer leaves no entry of it in the keystore. The opt-out marker goes
 *   with the rest: forgetting returns the directory to "never paired".
 *
 * ROTATE (spec T6, the shape of `vault/rekey.ts`). A NEW key is made beside the old one in `<key dir>/rotate/` (its own
 * meta, its own protector blob, its own keystore entry), then:
 *   1. STAGE     every machine file is opened with the old key, sealed with the new one to `<file>.rekey` and read back from
 *                disk. Journal `rotate.json`: `staging` → `prepared`. A crash leaves the old key untouched; the next pass
 *                removes the staged files and the half-made new entry.
 *   2. COMMIT    the old meta and blob are copied to `rotate/old.*`, the journal says `committing`, the new key's blob (for the
 *                protectors that keep one) is copied over the live one and THEN the new meta is published (one atomic write —
 *                the commit point, the same move `vault.json` is in a rekey). Which key is live is decided by the meta
 *                alone, never by the journal: a crash between the blob and the meta is rolled back from the `old.*` copies.
 *   3. FINISH    each `<file>.rekey` replaces its machine file (until it does, `cloudSealedStore.read` falls back to it),
 *                the migration journal's hashes follow, and only then is the OLD keystore entry removed — the very last step,
 *                so a crash before it leaves the old entry as garbage and never a key that cannot open. A protector that keeps
 *                one blob per directory (DPAPI, systemd-creds) has no separate old entry: the commit already replaced it.
 *   Recovery (`finishRotationPass`, run before every migration pass and by the next rotation): the live meta names the new
 *   kid → finish; names the old kid → roll back; anything else → left alone, reported.
 *
 * Audit: `{at, type, code?}` with a `CloudMkCode` from the closed enum. No value, path, kid, size, hash or stderr — and no
 * sentence is ever built from a protector's reason.
 */
import { join } from 'node:path'
import { CLOUD_MACHINE_KINDS, type CloudMachineKind, cloudMachineSealedName } from '../data-dir'
import { CLOUD_MK_PROTECTOR_FILES, type CloudMachineKey, type CloudMkCode } from './cloud-machine-key'
import {
  OPT_OUT_FILE, journalAfterMachineWrite, withCloudFiles, type EntryRemover, type MigrateDeps, migrateJournalPath,
} from './cloud-machine-migrate'

export const ROTATE_JOURNAL = 'rotate.json'
export const ROTATE_DIR = 'rotate'
const META = 'machine.json'
const KEY_FILE = 'machine.key'
export const REKEY_SUFFIX = '.rekey'
/** The blob files the protectors keep (one per directory): rotating copies the new one over the live one. */
const BLOB_PROTECTORS = new Set(['dpapi', 'systemd-creds'])

export interface AdminDeps extends MigrateDeps {
  /** A SECOND key instance living in `dir` (its own meta, protector blob and keystore entry). */
  newKey(dir: string): CloudMachineKey
  /** The OS protectors as they would act for the key living in `dir` (to remove an entry of a key that is not the live one). */
  protectorsAt(dir: string): EntryRemover[]
  /** Remove an EMPTY directory; no-op when it is not there or not empty. */
  removeDir(dir: string): Promise<void>
}

export type AdminCode = CloudMkCode | 'locked' | 'busy' | 'not-reversible'
export type AdminResult = { ok: true; already?: boolean } | { ok: false; code: AdminCode; sentence: string }

const S = {
  'key-absent': { en: 'This computer has no Cloud connection key to renew.', pt: 'Este computador não tem uma chave de ligação com a Cloud para renovar.' },
  'key-none': { en: 'This computer keeps its Cloud connection in your vault, so there is no separate key to renew.', pt: 'Este computador guarda a ligação com a Cloud no seu cofre, então não há uma chave separada para renovar.' },
  'key-unavailable': { en: 'The keychain of this computer did not answer just now, so nothing was changed. Try again in a moment.', pt: 'O chaveiro deste computador não respondeu agora, então nada foi alterado. Tente de novo em instantes.' },
  'key-denied': { en: 'The keychain of this computer did not allow it just now, so nothing was changed.', pt: 'O chaveiro deste computador não permitiu agora, então nada foi alterado.' },
  'key-lost': { en: 'This computer can no longer open its Cloud connection, so it cannot be renewed. Connect this computer to the Cloud again.', pt: 'Este computador não consegue mais abrir a ligação com a Cloud, então ela não pode ser renovada. Conecte este computador à Cloud de novo.' },
  'verify-failed': { en: 'The renewed copy did not read back correctly, so nothing was changed.', pt: 'A cópia renovada não foi lida de volta corretamente, então nada foi alterado.' },
  busy: { en: 'Another step is changing the Cloud connection right now. Try again in a moment.', pt: 'Outra etapa está mexendo na ligação com a Cloud agora. Tente de novo em instantes.' },
  pending: { en: 'A renewal of the Cloud connection key was interrupted and could not be settled, so nothing was changed.', pt: 'Uma renovação da chave da ligação com a Cloud foi interrompida e não pôde ser resolvida, então nada foi alterado.' },
  // every other code a pass can name is said in words too — a code is never shown to a person in place of a sentence
  conflict: { en: 'The Cloud connection exists in two different copies, so nothing was changed. Connect this computer to the Cloud again.', pt: 'A ligação com a Cloud existe em duas cópias diferentes, então nada foi alterado. Conecte este computador à Cloud de novo.' },
  'legacy-unreadable': { en: 'The copy of the Cloud connection kept in your vault could not be read, so nothing was changed.', pt: 'A cópia da ligação com a Cloud guardada no seu cofre não pôde ser lida, então nada foi alterado.' },
  'vault-locked': { en: 'Unlock the vault first.', pt: 'Destrave o cofre primeiro.' },
  locked: { en: 'Unlock the vault first.', pt: 'Destrave o cofre primeiro.' },
  'not-reversible': { en: 'The Cloud connection cannot be moved safely right now, so nothing was changed.', pt: 'A ligação com a Cloud não pode ser movida com segurança agora, então nada foi alterado.' },
} as const satisfies Record<AdminCode | 'pending', { en: string; pt: string }>
type SentenceKey = keyof typeof S
const say = (d: Pick<AdminDeps, 'lang'>, k: SentenceKey) => S[k][d.lang()]
const fail = (d: Pick<AdminDeps, 'lang'>, code: AdminCode): AdminResult => ({ ok: false, code, sentence: say(d, code) })
export const ADMIN_SENTENCES = S

// ── test seam: the crash matrix iterates every point ───────────────────────────────────────────────────────────────────────
let _crashAt: string | null = null
let _seen: string[] = []
export function __cloudMkAdminCrashAt(point: string | null): void { _crashAt = point }
export function __cloudMkAdminPoints(): string[] { return [..._seen] }
export function __resetCloudMkAdminForTests(): void { _crashAt = null; _seen = [] }
function crash(point: string): void {
  _seen.push(point)
  if (_crashAt === point) { _crashAt = null; throw new Error(`injected crash at ${point}`) }
}

// ── small helpers (all effects through `d.io`) ─────────────────────────────────────────────────────────────────────────────
const enc = (v: unknown) => new TextEncoder().encode(JSON.stringify(v) + '\n')
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && Buffer.from(a).equals(Buffer.from(b))
const tooOpen = (mode: number) => (mode & 0o077) !== 0
type MkPurpose = Parameters<CloudMachineKey['unseal']>[0]
const purposeOf = (k: CloudMachineKind) => `cloud-${k}` as MkPurpose

interface MetaFacts { kid: string; type: string | null }
/** The kid and protector id a key meta names; `null` when absent or not a meta. Never returns the wrapper's contents. */
async function readMeta(d: Pick<AdminDeps, 'io'>, path: string): Promise<MetaFacts | null> {
  const raw = await d.io.read(path)
  if (!raw) return null
  try {
    const m = JSON.parse(new TextDecoder().decode(raw)) as { kid?: unknown; wrapper?: { type?: unknown } }
    return typeof m.kid === 'string' ? { kid: m.kid, type: typeof m.wrapper?.type === 'string' ? m.wrapper.type : null } : null
  } catch { return null }
}

/** Remove the keystore entry a meta names, through the protector that made it. Best effort and silent: a missing entry is the goal. */
async function removeEntry(protectors: EntryRemover[], meta: MetaFacts | null, raw: Uint8Array | null): Promise<void> {
  if (!meta?.type || !raw) return
  let wrapper: unknown
  try { wrapper = (JSON.parse(new TextDecoder().decode(raw)) as { wrapper?: unknown }).wrapper } catch { return }
  const p = protectors.find(x => x.id === meta.type)
  if (p && wrapper) await p.remove(wrapper as never, meta.kid).catch(() => {})
}

/**
 * Every file in `dir`, scrubbed; then the directory itself. A name that is a sub-directory is skipped (never recursed), and a
 * `dir` that is a symbolic link is never listed: the link alone is removed (the target is somebody else's).
 */
async function emptyDir(d: AdminDeps, dir: string): Promise<void> {
  const st = await d.io.lstat(dir)
  if (st?.isSymlink) { await d.io.scrub(dir).catch(() => {}); return }
  for (const n of await d.io.readdir(dir).catch(() => [] as string[])) {
    if ((await d.io.lstat(join(dir, n)))?.isDir) continue
    await d.io.scrub(join(dir, n)).catch(() => {})
  }
  await d.removeDir(dir).catch(() => {})
}

/** PURE. Every name in the data dir that belongs to a machine-key kind: both formats and all of their leftovers. */
export function cloudFilesOf(names: readonly string[]): string[] {
  const prefixes = CLOUD_MACHINE_KINDS.map(k => `cloud-${k}.`)
  return names.filter(n => prefixes.some(p => n.startsWith(p)))
}

// ── FORGET ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Forget this computer's Cloud connection locally. Idempotent. The CALLER holds the migration lock. */
export function forgetPass(d: AdminDeps): Promise<AdminResult> { return withCloudFiles(() => forgetNow(d)) }

async function forgetNow(d: AdminDeps): Promise<AdminResult> {
  // the key directory itself may have been replaced by a link: it is never listed or followed, only the link is removed
  const mkLink = (await d.io.lstat(d.mkDir))?.isSymlink === true
  if (mkLink) await d.io.scrub(d.mkDir).catch(() => {})
  const present = (await d.io.readdir(d.dataDir).catch(() => [] as string[]))
  const mkNames = mkLink ? [] : await d.io.readdir(d.mkDir).catch(() => [] as string[])
  const already = cloudFilesOf(present).length === 0 && mkNames.length === 0

  // Everything the entries are named by, read BEFORE anything goes (the meta is the only place a kid is written).
  const liveRaw = await d.io.read(join(d.mkDir, META))
  const entries: { dir: string; meta: MetaFacts | null; raw: Uint8Array | null }[] = [{ dir: d.mkDir, meta: await readMeta(d, join(d.mkDir, META)), raw: liveRaw }]
  const stageDir = join(d.mkDir, ROTATE_DIR)
  const stageRaw = (await d.io.lstat(stageDir))?.isSymlink ? null : await d.io.read(join(stageDir, META))
  if (stageRaw) entries.push({ dir: stageDir, meta: await readMeta(d, join(stageDir, META)), raw: stageRaw })
  for (const n of mkNames.filter(x => x.startsWith(`${META}.lost-`))) {
    const raw = await d.io.read(join(d.mkDir, n))
    entries.push({ dir: d.mkDir, meta: await readMeta(d, join(d.mkDir, n)), raw })
  }

  // 1. the sealed files, every format, every leftover — the only things the key protected
  for (const n of cloudFilesOf(present)) await d.io.scrub(join(d.dataDir, n))
  crash('forget:files')

  // 2. a half-made rotation's own files, then every entry in the keystore: the live one, the set-aside ones, the staged one
  await emptyDir(d, stageDir)
  crash('forget:stage')
  for (const e of entries) await removeEntry(e.dir === stageDir ? d.protectorsAt(stageDir) : d.protectors(), e.meta, e.raw)
  crash('forget:entry')

  // 3. the key's own files, the meta LAST (it is how the entry was found), then the directory
  const rest = (await d.io.readdir(d.mkDir).catch(() => [] as string[])).filter(n => n !== META)
  for (const n of rest) await d.io.scrub(join(d.mkDir, n)).catch(() => {})
  crash('forget:key-files')
  await d.io.scrub(join(d.mkDir, META))
  crash('forget:meta')
  await d.removeDir(d.mkDir).catch(() => {})
  d.mk.dispose()
  if (already) return { ok: true, already: true }
  d.audit('cloud.mk-forgotten')
  return { ok: true }
}

// ── ROTATE ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export type RotatePhase = 'staging' | 'prepared' | 'committing'
export interface RotateJournal { v: 1; phase: RotatePhase; oldKid: string; oldType: string | null; kinds: CloudMachineKind[]; newKid?: string }

const rotateJournalPath = (d: Pick<AdminDeps, 'mkDir'>) => join(d.mkDir, ROTATE_JOURNAL)
const stageDirOf = (d: Pick<AdminDeps, 'mkDir'>) => join(d.mkDir, ROTATE_DIR)
const rekeyPath = (d: Pick<AdminDeps, 'dataDir'>, k: CloudMachineKind) => join(d.dataDir, cloudMachineSealedName(k) + REKEY_SUFFIX)

/** PURE. A journal's bytes, or `null` when absent or not ours. */
export function parseRotateJournal(raw: Uint8Array | null): RotateJournal | null {
  if (!raw) return null
  try {
    const j = JSON.parse(new TextDecoder().decode(raw)) as RotateJournal
    return j && j.v === 1 && (j.phase === 'staging' || j.phase === 'prepared' || j.phase === 'committing') && typeof j.oldKid === 'string' && Array.isArray(j.kinds) ? j : null
  } catch { return null }
}
async function writeRotateJournal(d: AdminDeps, j: RotateJournal): Promise<void> { await d.io.put(rotateJournalPath(d), enc(j)) }

/** Remove what a rotation staged: the `.rekey` files, the new key's keystore entry and directory, and (with `restore`) put the old blob and meta back. */
async function abandonRotation(d: AdminDeps, j: RotateJournal, restore: boolean): Promise<void> {
  const dir = stageDirOf(d)
  if (restore) {
    // a crash between the blob copy and the meta publish: the old blob must be live again, or the old key cannot open
    // A protector file the OLD key never had (old key in a keychain, new one a blob) is the new key's: it goes, or it is an orphan.
    for (const f of CLOUD_MK_PROTECTOR_FILES) {
      const old = await d.io.read(join(dir, `old.${f}`))
      if (old) await d.io.put(join(d.mkDir, f), old)
      else await d.io.scrub(join(d.mkDir, f))
    }
    crash('rotate:rollback:blob')
  }
  for (const k of j.kinds) await d.io.scrub(rekeyPath(d, k))
  await removeEntry(d.protectorsAt(dir), await readMeta(d, join(dir, META)), await d.io.read(join(dir, META)))
  crash('rotate:rollback:entry')
  await emptyDir(d, dir)
  await d.io.scrub(rotateJournalPath(d))
}

/** Settle a rotation a crash interrupted: finish it when the new meta is live, roll it back when the old one is. */
export function finishRotationPass(d: AdminDeps): Promise<{ settled: boolean; pending: boolean }> { return withCloudFiles(() => finishNow(d)) }

async function finishNow(d: AdminDeps): Promise<{ settled: boolean; pending: boolean }> {
  const j = parseRotateJournal(await d.io.read(rotateJournalPath(d)))
  if (!j) {
    // a journal that is there and unreadable cannot be acted on; one that is absent has nothing to settle
    return { settled: false, pending: (await d.io.lstat(rotateJournalPath(d))) !== null }
  }
  const live = await readMeta(d, join(d.mkDir, META))
  if (live && j.newKid && live.kid === j.newKid) { await finishRotation(d, j); return { settled: true, pending: false } }
  if (live && live.kid === j.oldKid) { await abandonRotation(d, j, j.phase === 'committing'); return { settled: true, pending: false } }
  if (!live && j.phase !== 'committing') { await abandonRotation(d, j, false); return { settled: true, pending: false } }
  return { settled: false, pending: true }
}

/** Phase 3: files over the machine files, the journal's hashes, the OLD entry LAST. Idempotent. */
async function finishRotation(d: AdminDeps, j: RotateJournal): Promise<void> {
  d.mk.dispose() // the process may still hold the old key in memory; the next look reads the live meta
  for (const k of j.kinds) {
    const staged = await d.io.read(rekeyPath(d, k))
    if (!staged) continue
    const target = join(d.dataDir, cloudMachineSealedName(k))
    const jp = migrateJournalPath(d.mkDir)
    const current = await d.io.read(target)
    // Only a file the live key does NOT open yet is swapped. One that already opens was written (or swapped) after the new key
    // went live: the staged copy is older than it, and replacing it would undo that write. One that is gone (a sign-out) stays gone.
    const probe = current ? await d.mk.unseal(purposeOf(k), purposeOf(k), current) : null
    const opens = probe?.ok === true
    if (probe?.ok) probe.plaintext.fill(0) // only whether it opens matters; the plaintext is not kept
    if (current && !opens) {
      await d.io.put(target, staged)
      crash(`rotate:swapped:${k}`)
      const next = journalAfterMachineWrite(await d.io.read(jp), k, staged)
      if (next) await d.io.put(jp, next)
    } else if (current && same(current, staged)) {
      const next = journalAfterMachineWrite(await d.io.read(jp), k, staged) // swapped before a crash: the journal still follows
      if (next) await d.io.put(jp, next)
    }
    await d.io.scrub(rekeyPath(d, k))
  }
  // the old entry: a protector that keeps ONE blob per directory has no separate old entry (the commit replaced it)
  const live = await readMeta(d, join(d.mkDir, META))
  const keepsBlob = j.oldType !== null && j.oldType === live?.type && BLOB_PROTECTORS.has(j.oldType)
  if (j.oldType && !keepsBlob) {
    const p = d.protectors().find(x => x.id === j.oldType)
    if (p) await p.remove(null as never, j.oldKid).catch(() => {})
  }
  crash('rotate:old-entry')
  await emptyDir(d, stageDirOf(d))
  await d.io.scrub(rotateJournalPath(d))
  crash('rotate:journal-dropped')
  d.audit('cloud.mk-rotated')
}

/** Renew the machine key: a new key, every machine file re-sealed under it, the old entry removed last. The CALLER holds the migration lock. */
export function rotatePass(d: AdminDeps): Promise<AdminResult> { return withCloudFiles(() => rotateNow(d)) }

const SKIP_CODE: Record<string, CloudMkCode> = { unsettled: 'key-absent', none: 'key-none', unavailable: 'key-unavailable', denied: 'key-denied', lost: 'key-lost' }

async function rotateNow(d: AdminDeps): Promise<AdminResult> {
  const left = await finishNow(d)
  if (left.pending) return { ok: false, code: 'busy', sentence: say(d, 'pending') }
  if ((await d.io.lstat(join(d.mkDir, OPT_OUT_FILE))) !== null) return fail(d, 'key-none')

  const oldStatus = await d.mk.look()
  if (oldStatus.state !== 'os') { const c = SKIP_CODE[oldStatus.state] ?? 'key-unavailable'; d.audit('cloud.mk-skipped', c); return fail(d, c) }
  const oldRaw = await d.io.read(join(d.mkDir, META))
  const oldMeta = await readMeta(d, join(d.mkDir, META))
  if (!oldMeta) return fail(d, 'key-absent')

  // read and open everything BEFORE anything is created: a file the old key cannot open stops the rotation here
  const plain: Partial<Record<CloudMachineKind, Uint8Array>> = {}
  const kinds: CloudMachineKind[] = []
  for (const k of CLOUD_MACHINE_KINDS) {
    const path = join(d.dataDir, cloudMachineSealedName(k))
    const st = await d.io.lstat(path)
    if (!st) continue
    const bytes = st && !tooOpen(st.mode) ? await d.io.read(path) : null
    const o = bytes ? await d.mk.unseal(purposeOf(k), purposeOf(k), bytes) : null
    if (!o?.ok) { d.audit('cloud.mk-skipped', 'verify-failed'); return fail(d, 'verify-failed') }
    plain[k] = o.plaintext
    kinds.push(k)
  }

  const j: RotateJournal = { v: 1, phase: 'staging', oldKid: oldMeta.kid, oldType: oldMeta.type, kinds }
  await writeRotateJournal(d, j)
  crash('rotate:journal-staging')
  const dir = stageDirOf(d)
  const stage = d.newKey(dir)
  try {
    const st = await stage.ready() // the gesture: a person asked for this
    crash('rotate:new-key')
    if (st.state !== 'os') throw new StageRefused(SKIP_CODE[st.state] ?? 'key-unavailable')
    const newMeta = await readMeta(d, join(dir, META))
    if (!newMeta || newMeta.kid === oldMeta.kid) throw new StageRefused('verify-failed')
    j.newKid = newMeta.kid
    for (const k of kinds) {
      const sealed = await stage.seal(purposeOf(k), purposeOf(k), plain[k]!)
      if (!sealed.ok) throw new StageRefused('key-unavailable')
      await d.io.put(rekeyPath(d, k), sealed.sealed)
      crash(`rotate:staged:${k}`)
      const back = await d.io.read(rekeyPath(d, k))
      const vo = back ? await stage.unseal(purposeOf(k), purposeOf(k), back) : null
      if (!back || !vo?.ok || !same(vo.plaintext, plain[k]!)) throw new StageRefused('verify-failed')
    }
    j.phase = 'prepared'
    await writeRotateJournal(d, j)
    crash('rotate:prepared')
  } catch (e) {
    stage.dispose()
    if (e instanceof StageRefused) { await abandonRotation(d, j, false); d.audit('cloud.mk-skipped', e.code); return fail(d, e.code) }
    throw e // an injected crash (or a defect): the journal stays, the next pass settles it
  } finally { for (const p of Object.values(plain)) p?.fill(0) }
  stage.dispose()

  // COMMIT — the old meta and blob are kept first so a crash between the blob and the meta can be undone
  for (const f of CLOUD_MK_PROTECTOR_FILES) { const b = await d.io.read(join(d.mkDir, f)); if (b) await d.io.put(join(dir, `old.${f}`), b) }
  if (oldRaw) await d.io.put(join(dir, `old.${META}`), oldRaw)
  j.phase = 'committing'
  await writeRotateJournal(d, j)
  crash('rotate:committing')
  for (const f of CLOUD_MK_PROTECTOR_FILES) { const b = await d.io.read(join(dir, f)); if (b) await d.io.put(join(d.mkDir, f), b) }
  crash('rotate:blob')
  const newRaw = await d.io.read(join(dir, META))
  if (!newRaw) { await abandonRotation(d, j, true); return fail(d, 'verify-failed') }
  await d.io.put(join(d.mkDir, META), newRaw)// THE COMMIT POINT
  crash('rotate:published')

  await finishRotation(d, j)
  const after = await d.mk.look()
  if (after.state !== 'os') { d.audit('cloud.mk-skipped', SKIP_CODE[after.state] ?? 'key-unavailable') }
  return { ok: true }
}

class StageRefused extends Error { constructor(readonly code: CloudMkCode) { super(code) } }

