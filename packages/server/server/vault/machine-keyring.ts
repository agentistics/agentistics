/**
 * vault/machine-keyring.ts — a MACHINE KEY (MK): 32 random bytes held by the platform's SILENT protector and used to
 * seal values that must open while the vault is locked. It is the generic engine behind `machine-secrets.ts` (the
 * engine's unattended keys) and is written so a second, separate instance can exist beside it with its own directory,
 * its own protector entry and a STRICTER policy.
 *
 * What one instance is: `<dir>/machine.json` (the meta: kid + the protector's wrapper record), the protector's own
 * entry (named by `service`), and — only when `allowFileStrength` — `<dir>/machine.key`, the weaker mode where the MK is
 * encrypted under a key derived from the machine id. The vault's lock state is not consulted anywhere in this file.
 *
 * The knobs are the whole difference between instances:
 *  - `purposes(p)`          which purposes may be sealed/opened; anything else is refused before it reaches crypto.
 *  - `allowFileStrength`    `true` (default): with no protector the weaker file mode is taken. `false`: it is NEVER
 *                           written and never read — no `machine.key` is created, the state is `none`, and a meta
 *                           that says `file` is `lost`.
 *  - `deniedIsLost`         `true` (default): a protector that answers "denied" counts as the key being gone. `false`:
 *                           `denied` is a TEMPORARY refusal like `unavailable` — retried on the next use, never
 *                           recreated, never recorded as lost.
 *  - `autoRecreate`         `true` (default): an explicit `seal` after the key was lost for good starts a new one.
 *                           `false`: nothing is recreated unless the caller makes the gesture (`recreate()`).
 *  - `service`              the naming of the entry kept in the OS keystore (`ProtectorNaming`), handed to `protectors`.
 *  - `use`                  an optional tag written to the meta and REQUIRED on read: a meta copied from an instance
 *                           with another `use` is `lost`, never adopted.
 *
 * The envelope is `seal.ts`'s (AES-256-GCM, per-purpose HKDF subkey, AAD = purpose + name + kid) with the MK as the
 * "data key": a blob sealed on another machine, or by the vault, carries another kid and refuses `wrong-machine`.
 * The MK is held in memory for the process; the secrets it protects are handed out per call as fresh buffers the caller
 * zeroes. Nothing here logs, and no refusal sentence is built from input.
 */
import { createHash, hkdfSync, randomBytes } from 'node:crypto'
import { join } from 'node:path'
import type { OpenResult, SealResult, VaultRefusal } from '@agentistics/engine-api'

/**
 * Everything that touches the disk or the vault's crypto is HANDED IN (`KeyringOptions.io`), so this module holds no
 * raw writer and imports neither `fs` nor `@agentistics/vault`: the writers stay where the delivery guard's pinned
 * inventory already lists them (`machine-secrets.ts` supplies the real ones) and the repo-wide set does not grow. The
 * types below are structural mirrors of the vault's `Protector`/`WrapperRecord`/seal functions; the instance that
 * passes the real ones is type-checked against them.
 */
export interface KeyringWrapper { type: string; createdAt: string; params?: Record<string, string | number> }
export type KeyringUnwrap =
  | { ok: true; dek: Uint8Array }
  | { ok: false; kind: 'missing' | 'unavailable' | 'denied'; reason: string }
export interface KeyringProtector {
  readonly id: string
  label(lang: 'en' | 'pt'): string
  probe(): Promise<{ ok: true } | { ok: false; reason: string }>
  wrap(dek: Uint8Array, kid: string): Promise<{ ok: true; record: KeyringWrapper } | { ok: false; reason: string }>
  unwrap(record: KeyringWrapper, kid: string): Promise<KeyringUnwrap>
}
/** The naming handed to the protectors (`ProtectorNaming` in the vault package). */
export interface KeyringNaming { service?: string; label?: string }
/** The disk operations the keyring needs, as whole gestures — each one is implemented once, by the instance that binds the real disk. */
export interface KeyringDisk {
  /** Read a file; `null` when it cannot be read. */
  readOrNull(path: string): Promise<Uint8Array | null>
  /** Create `dir` (0700) and write `name` in it atomically (temp file + rename, 0600). */
  writeAtomic(dir: string, name: string, data: Uint8Array): Promise<void>
  /** Publish `name` only if it does not exist yet: `false` when another process published first. */
  publishNew(dir: string, name: string, data: Uint8Array): Promise<boolean>
  /** Create `dir` (0700) if missing. */
  ensureDir(dir: string): Promise<void>
  /** Take the exclusive creation lock (an atomic directory create): `false` when someone holds it. */
  tryLock(lock: string): Promise<boolean>
  /** How long ago the lock was last touched (ms); `0` when it cannot be read. */
  lockAgeMs(lock: string): Promise<number>
  /** Refresh the lock's mtime so a live creator is never mistaken for a crashed one. */
  touch(lock: string): Promise<void>
  /** Release (or break) the lock. */
  unlock(lock: string): Promise<void>
  /** Rename each of `names` in `dir` to `<name>.lost-<stamp>` (best effort): set aside, never deleted. */
  setAside(dir: string, names: string[], stamp: number): Promise<void>
}
/** The refusals of openRecord (a type, not a notification the server emits). */
type RecordRefusal = 'tampered' | 'wrong-machine' | 'purpose'
export interface KeyringCrypto {
  aeadOpen(key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, sealed: Uint8Array): Uint8Array | null
  aeadSeal(key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, plaintext: Uint8Array): Uint8Array
  newDataKey(): { dek: Uint8Array; kid: string }
  openRecord(i: { dek: Uint8Array; kid: string; purpose: string; name: string; bytes: Uint8Array }): { ok: true; plaintext: Uint8Array } | { ok: false; code: RecordRefusal }
  sealToBytes(i: { dek: Uint8Array; kid: string; purpose: string; name: string; plaintext: Uint8Array }): Uint8Array
}
export interface KeyringIo { disk: KeyringDisk; crypto: KeyringCrypto }

const META = 'machine.json'
const FILE_KEY = 'machine.key'

interface MachineMeta {
  v: 1
  kid: string
  createdAt: string
  /** `os`: a protector's wrapper record. `file`: the MK is in `machine.key`. */
  strength: 'os' | 'file'
  wrapper?: KeyringWrapper
  protectorLabel?: string
  /** The instance tag (`KeyringOptions.use`); absent for an instance that sets none. */
  use?: string
}

/** Where the key stands. `unsettled` = nothing has looked yet; `none` = no protector answered and the weaker mode is off or impossible. */
export type KeyringState = 'unsettled' | 'os' | 'file' | 'none' | 'unavailable' | 'denied' | 'lost'

export interface KeyringStatus {
  available: boolean
  protector: string | null
  strength: 'os' | 'file' | null
  sentence: string | null
  state: KeyringState
}

export interface KeyringOptions {
  /** The instance directory — created 0700. */
  dir: string
  /** The disk and crypto this instance runs on (see `KeyringIo`). */
  io: KeyringIo
  /** The SILENT OS protectors for this platform, best first, built with the instance's `service` naming. Never a presence protector. */
  protectors: (naming?: KeyringNaming, dir?: string) => KeyringProtector[]
  /** The machine id for the weaker file mode; `null` = none (then that mode is unavailable). Not consulted when `allowFileStrength` is false. */
  machineId: () => string | null
  /** Which purposes this instance may seal and open. */
  purposes: (purpose: string) => boolean
  /** Take the weaker file mode when no protector answers. Default true. */
  allowFileStrength?: boolean
  /** A protector's `denied` means the key is gone (true, default) or is a temporary refusal (false). */
  deniedIsLost?: boolean
  /** An explicit `seal` after the key was lost for good starts a new key (true, default); false = only `recreate()`. */
  autoRecreate?: boolean
  /** `seal` may create the key when none exists (true, default). false = only `ready()` creates (and `recreate()` replaces): `seal` settles without creating and refuses `uninitialized` when there is no key. */
  createOnSeal?: boolean
  /** Once `ready()` found no protector (`none`), `look()`/`recreate()`/`seal` keep saying `none` instead of falling back to `unsettled` (default false: the engine's behaviour). */
  stickyNone?: boolean
  /** Extra files of the instance directory set aside together with the meta by `recreate()` (the protectors' own blobs), so a new key never overwrites the old one's. */
  asideFiles?: readonly string[]
  /** The sentence for a key lost for good; default is the engine's ("Store the key again…"). */
  lostSentence?: { en: string; pt: string }
  /** Naming of the entry kept in the OS keystore; absent = the vault's own names. */
  service?: KeyringNaming
  /** Instance tag stamped into the meta and required when reading it. */
  use?: string
  lang?: () => 'en' | 'pt'
  /** The sentence for a refused purpose; default is generic. */
  purposeSentence?: { en: string; pt: string }
  /** Pauses (ms) before re-probing a DPAPI that did not answer: WSL interop can fail transiently right after login, and the weaker file mode must not be chosen for good because of one hiccup. Default [1500, 4000]. */
  retryMs?: number[]
}

export interface Keyring {
  status(): KeyringStatus
  /** Settle the key, creating it when none exists yet. */
  ready(): Promise<KeyringStatus>
  /** Settle the key WITHOUT creating one (a read-only look). */
  look(): Promise<KeyringStatus>
  /** The explicit gesture: set a key that was lost for good aside and make a new one. Works whatever `autoRecreate` says. */
  recreate(): Promise<KeyringStatus>
  seal(purpose: string, name: string, plaintext: Uint8Array): Promise<SealResult>
  /** Open a sealed blob (named `unseal`, not `open`, so no caller reads it as a file open). */
  unseal(purpose: string, name: string, sealed: Uint8Array): Promise<OpenResult>
  dispose(): void
}

const T = {
  none: { en: 'No keystore on this machine answered and there is no machine id, so keys cannot be stored encrypted here.', pt: 'Nenhum chaveiro desta máquina respondeu e não há identificador da máquina, então as chaves não podem ser guardadas cifradas aqui.' },
  noneStrict: { en: 'No keystore on this machine answered, so keys cannot be stored encrypted here.', pt: 'Nenhum chaveiro desta máquina respondeu, então as chaves não podem ser guardadas cifradas aqui.' },
  weak: { en: 'This is the WEAKER mode: no keystore on this machine answered, so keys are encrypted with a key derived from the machine id. Another process of this user on this machine could open them.', pt: 'Este é o modo MAIS FRACO: nenhum chaveiro desta máquina respondeu, então as chaves são cifradas com uma chave derivada do identificador da máquina. Outro processo deste usuário nesta máquina poderia abri-las.' },
  lost: { en: 'The machine key can no longer be opened by its protector. Store the key again to start a new one (keys stored before cannot be opened any more).', pt: 'A chave da máquina não abre mais pelo protetor dela. Guarde a chave de novo para começar uma nova (as chaves guardadas antes não abrem mais).' },
  denied: { en: 'The keystore of this machine refused to open the machine key just now. It will be tried again.', pt: 'O chaveiro desta máquina recusou abrir a chave da máquina agora. Vamos tentar de novo.' },
  copied: { en: 'This sealed file belongs to another machine or vault.', pt: 'Este arquivo selado pertence a outra máquina ou cofre.' },
  tampered: { en: 'This sealed file is damaged or was changed.', pt: 'Este arquivo selado está danificado ou foi alterado.' },
  purpose: { en: 'This key may only seal and open its own kind of secret.', pt: 'Esta chave só pode selar e abrir o próprio tipo de segredo.' },
} as const

const refuse = <C extends VaultRefusal>(code: C, sentence: string): { ok: false; code: C; sentence: string } => ({ ok: false, code, sentence })

/** The key the file mode derives from the machine id; the kid and a salt bind it to this machine key. */
function fileKek(machineId: string, salt: Uint8Array, kid: string): Uint8Array {
  const ikm = createHash('sha256').update(`agentistics-machine-file/v1\n${machineId}`).digest()
  return new Uint8Array(hkdfSync('sha256', ikm, salt, `agentistics machine-file ${kid}`, 32))
}
const fileAad = (kid: string) => new TextEncoder().encode(`agentistics-machine-file/v1/${kid}`)

export function createKeyring(o: KeyringOptions): Keyring {
  // `asideFiles` are renamed inside `dir` by `recreate()`: a name that could leave it (`../dek.dpapi`) would set aside ANOTHER instance's key
  for (const f of o.asideFiles ?? []) if (typeof f !== 'string' || f === '' || f.includes('/') || f.includes('\\') || f.includes('..')) throw new Error('asideFiles must be plain file names inside the instance directory')
  const { crypto: cr } = o.io
  const { disk } = o.io
  const { readOrNull, writeAtomic, publishNew } = disk
  const lang = () => o.lang?.() ?? 'en'
  const say = (k: keyof typeof T) => (k === 'lost' && o.lostSentence ? o.lostSentence : T[k])[lang()]
  const createOnSeal = o.createOnSeal !== false
  const stickyNone = o.stickyNone === true
  const allowFile = o.allowFileStrength !== false
  const deniedIsLost = o.deniedIsLost !== false
  const autoRecreate = o.autoRecreate !== false
  const protectors = () => o.protectors(o.service, o.dir)
  let mk: { key: Uint8Array; kid: string } | null = null
  let st: KeyringStatus = { available: false, protector: null, strength: null, sentence: null, state: 'unsettled' }
  let recovering: Promise<boolean> | null = null
  let settling: Promise<KeyringStatus> | null = null
  let settlingCreates = false
  /** The refusal that explains why `mk` is missing, for seal/open. */
  let why: { code: VaultRefusal; sentence: string } | null = null

  const metaPath = join(o.dir, META)
  const adopt = (key: Uint8Array, kid: string, s: KeyringStatus) => { mk?.key.fill(0); mk = { key, kid }; st = s; why = null }
  const down = (code: VaultRefusal, sentence: string, state: KeyringState = code === 'protector-lost' ? 'lost' : 'none') => {
    mk?.key.fill(0); mk = null; st = { available: false, protector: null, strength: null, sentence, state }; why = { code, sentence }
  }
  const noneSentence = () => say(allowFile ? 'none' : 'noneStrict')
  const metaOk = (j: MachineMeta | null | undefined): j is MachineMeta => !!j && j.v === 1 && typeof j.kid === 'string' && j.use === o.use

  async function openExisting(meta: MachineMeta): Promise<boolean> {
    if (meta.strength === 'file') {
      const id = allowFile ? o.machineId() : null
      const raw = allowFile ? await readOrNull(join(o.dir, FILE_KEY)) : null
      if (!id || !raw || raw.length < 16 + 12 + 17) { down('protector-lost', say('lost')); return false }
      const kek = fileKek(id, raw.subarray(0, 16), meta.kid)
      try {
        const key = cr.aeadOpen(kek, raw.subarray(16, 28), fileAad(meta.kid), raw.subarray(28))
        if (!key) { down('protector-lost', say('lost')); return false }
        adopt(key, meta.kid, { available: true, protector: 'machine id (file)', strength: 'file', sentence: say('weak'), state: 'file' })
        return true
      } finally { kek.fill(0) }
    }
    const p = protectors().find(x => x.id === meta.wrapper?.type)
    if (!p || !meta.wrapper) { down('protector-lost', say('lost')); return false }
    const r = await p.unwrap(meta.wrapper, meta.kid).catch(() => ({ ok: false as const, kind: 'unavailable' as const, reason: '' }))
    if (!r.ok) {
      // `unavailable` is retried on the next use (nothing cached); `missing` means the key is gone for good; `denied` is gone only when the instance says so
      const gone = r.kind === 'missing' || (r.kind === 'denied' && deniedIsLost)
      const state: KeyringState = gone ? 'lost' : r.kind === 'denied' ? 'denied' : 'unavailable'
      st = { available: false, protector: null, strength: null, sentence: gone ? say('lost') : r.kind === 'denied' ? say('denied') : noneSentence(), state }
      why = { code: gone ? 'protector-lost' : 'uninitialized', sentence: st.sentence! }
      return false
    }
    adopt(r.dek, meta.kid, { available: true, protector: meta.protectorLabel ?? p.label(lang()), strength: 'os', sentence: null, state: 'os' })
    return true
  }

  /** Create the machine key under an exclusive lock (`mkdir` is atomic): of two processes starting at once ONE creates it, the other waits and opens the winner's.
   * The lock is broken only when its mtime is old (a crashed creator), never by counting waits; the creator touches it while it works.
   * `force` (an explicit new `seal` after the old key was lost for good): the lost files are set aside, not deleted, then a new key is made. */
  const LOCK_STALE_MS = 30_000
  let lockPath = ''
  const touch = () => disk.touch(lockPath)
  async function createNew(force = false): Promise<boolean> {
    await disk.ensureDir(o.dir)
    const lock = join(o.dir, '.create.lock')
    for (;;) {
      if (await disk.tryLock(lock)) break
      if (!force) { const raw = await readOrNull(metaPath); if (raw) return reopen(raw) }
      if (await disk.lockAgeMs(lock) > LOCK_STALE_MS) await disk.unlock(lock) // a crashed creator's lock
      else await new Promise(r => setTimeout(r, 50))
    }
    lockPath = lock
    try {
      const raw = await readOrNull(metaPath) // the winner may have finished between our check and our lock
      if (raw && (!force || await reopen(raw))) return !force ? reopen(raw) : true
      if (raw && why?.code !== 'protector-lost') return false // merely unreachable right now: never replace it
      if (raw) await disk.setAside(o.dir, [META, FILE_KEY, ...(o.asideFiles ?? [])], Date.now())
      return await createLocked()
    } finally { await disk.unlock(lock) }
  }
  async function reopen(raw: Uint8Array): Promise<boolean> {
    try { const j = JSON.parse(new TextDecoder().decode(raw)) as MachineMeta; if (metaOk(j)) return await openExisting(j) } catch { /* unreadable */ }
    down('protector-lost', say('lost')); return false
  }

  /** Someone else published a machine key first: use theirs. */
  async function reopenPublished(): Promise<boolean> { const raw = await readOrNull(metaPath); return raw ? reopen(raw) : (down('protector-lost', say('lost')), false) }

  const metaBytes = (m: MachineMeta) => new TextEncoder().encode(JSON.stringify(m, null, 2) + '\n')

  async function createLocked(): Promise<boolean> {
    const { dek, kid } = cr.newDataKey()
    await touch()
    for (const p of protectors()) {
      let probe = await p.probe().catch(() => ({ ok: false as const, reason: '' }))
      if (!probe.ok && p.id === 'dpapi') for (const wait of o.retryMs ?? [1500, 4000]) {
        await new Promise(r => setTimeout(r, wait)); await touch()
        probe = await p.probe().catch(() => ({ ok: false as const, reason: '' }))
        if (probe.ok) break
      }
      if (!probe.ok) continue
      await disk.ensureDir(o.dir)
      const w = await p.wrap(dek, kid).catch(() => ({ ok: false as const, reason: '' }))
      if (!w.ok) continue
      const meta: MachineMeta = { v: 1, kid, createdAt: new Date().toISOString(), strength: 'os', wrapper: w.record, protectorLabel: p.label(lang()), ...(o.use !== undefined ? { use: o.use } : {}) }
      await touch()
      if (!(await publishNew(o.dir, META, metaBytes(meta)))) { dek.fill(0); return reopenPublished() }
      adopt(dek, kid, { available: true, protector: meta.protectorLabel!, strength: 'os', sentence: null, state: 'os' })
      return true
    }
    // No protector answered. The weaker file mode is taken only when the instance allows it AND a machine id exists.
    const id = allowFile ? o.machineId() : null
    if (!id) { dek.fill(0); down('uninitialized', noneSentence(), 'none'); return false }
    if (await readOrNull(metaPath)) { dek.fill(0); return reopenPublished() } // never write machine.key over a published machine
    const salt = new Uint8Array(randomBytes(16)), nonce = new Uint8Array(randomBytes(12))
    const kek = fileKek(id, salt, kid)
    try {
      const ct = cr.aeadSeal(kek, nonce, fileAad(kid), dek)
      const blob = new Uint8Array(16 + 12 + ct.length); blob.set(salt, 0); blob.set(nonce, 16); blob.set(ct, 28)
      await writeAtomic(o.dir, FILE_KEY, blob)
    } finally { kek.fill(0) }
    const meta: MachineMeta = { v: 1, kid, createdAt: new Date().toISOString(), strength: 'file', ...(o.use !== undefined ? { use: o.use } : {}) }
    if (!(await publishNew(o.dir, META, metaBytes(meta)))) { dek.fill(0); return reopenPublished() }
    adopt(dek, kid, { available: true, protector: 'machine id (file)', strength: 'file', sentence: say('weak'), state: 'file' })
    return true
  }

  /** Settle the machine key once (a failure is not cached: the next use tries again). */
  function settle(create: boolean): Promise<KeyringStatus> {
    if (mk) return Promise.resolve(st)
    // a `ready()` that arrives while a non-creating settle (seal/look) is in flight must still create: wait for that one, then settle again with `create`
    if (settling && create && !settlingCreates) return settling.then(() => settle(true))
    if (!settling) settlingCreates = create
    return (settling ??= (async () => {
      try {
        const raw = await readOrNull(metaPath)
        let meta: MachineMeta | null = null
        if (raw) { try { const j = JSON.parse(new TextDecoder().decode(raw)) as MachineMeta; if (metaOk(j)) meta = j } catch { /* unreadable: treated as lost below */ } }
        if (raw && !meta) down('protector-lost', say('lost'))
        else if (meta) await openExisting(meta)
        else if (create) await createNew()
        else if (stickyNone && st.state === 'none') { /* a look that finds nothing new keeps the earlier answer */ }
        else st = { available: false, protector: null, strength: null, sentence: null, state: 'unsettled' }
      } catch { down('uninitialized', noneSentence(), 'none') }
      return st
    })().finally(() => { settling = null }))
  }

  /** Start a new key over one that was lost for good. Never over one that is merely unreachable. */
  async function recreateNow(): Promise<void> {
    if (!mk && why?.code === 'protector-lost') { await (recovering ??= createNew(true).catch(() => false).finally(() => { recovering = null })) }
  }

  return {
    status: () => ({ ...st }),
    ready: () => settle(true),
    look: () => settle(false),
    async recreate() { await settle(false); await recreateNow(); return { ...st } },
    async seal(purpose, name, plaintext): Promise<SealResult> {
      if (!o.purposes(purpose) || typeof name !== 'string' || name === '') return refuse('purpose', (o.purposeSentence ?? T.purpose)[lang()])
      await settle(createOnSeal)
      // the old machine key is gone for good: an explicit seal starts a new one (what was sealed before is unrecoverable anyway and stays refused) — only when the instance says so
      if (autoRecreate) await recreateNow()
      if (!mk) return why ? refuse(why.code, why.sentence) : refuse('uninitialized', noneSentence())
      return { ok: true, sealed: cr.sealToBytes({ dek: mk.key, kid: mk.kid, purpose, name, plaintext }) }
    },
    async unseal(purpose, name, sealed): Promise<OpenResult> {
      if (!o.purposes(purpose) || typeof name !== 'string' || name === '') return refuse('purpose', (o.purposeSentence ?? T.purpose)[lang()])
      await settle(false)
      // no machine key yet (never sealed here): whatever the file is, it is not ours
      if (!mk) return why ? refuse(why.code, why.sentence) : refuse('wrong-machine', say('copied'))
      const r = cr.openRecord({ dek: mk.key, kid: mk.kid, purpose, name, bytes: sealed })
      if (r.ok) return { ok: true, plaintext: r.plaintext }
      return refuse(r.code === 'wrong-machine' ? 'wrong-machine' : r.code === 'purpose' ? 'purpose' : 'tampered', say(r.code === 'wrong-machine' ? 'copied' : r.code === 'purpose' ? 'purpose' : 'tampered'))
    },
    dispose() { mk?.key.fill(0); mk = null },
  }
}
