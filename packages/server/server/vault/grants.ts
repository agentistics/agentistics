/**
 * vault/grants.ts — VAULT.PERSONAL P2: which personal secrets a SESSION may use (spec §8), and since CLOUD.COFRE
 * M.2 which ORGANIZATION / WORKSPACE keys it may use (plan §6).
 *
 * A grant names items (and optionally whole groups, expanded to the items they hold AT GRANT TIME — an
 * item added to the group later is not in an existing grant). It lives in MEMORY only: it dies when the
 * vault locks (auto-lock, sleep, SIGTERM, a restart — the service starts locked), when the person revokes
 * it, or when the session is told to forget it. A grant holds ids and reference names, never a value:
 * values are opened at the moment of use (`resolveGrant`) and handed to exactly two consumers — the env
 * of a process being spawned, and the scrubber that watches that session's output.
 *
 * The REMOTE half (§6) is kept apart, in `_remote`, because its life is different:
 *   - it is BORN IN THE CLOUD: `POST /v1/vault/grants` under the account's step-up, in the browser. This
 *     module only records the Cloud's `grantId` for the session — no local door makes one (an agent with the
 *     local service cannot grant itself), and a forged or foreign `grantId` opens nothing: the Cloud binds a
 *     grant to this machine and session, and the AAD the machine rebuilds says which session it asked for.
 *   - its VALUES are leased: `POST /v1/vault/use` (DPoP) answers the value sealed to this machine's X25519
 *     key (HPKE, `@agentistics/vault` hpke.ts), opened in memory and kept until `min(expiresAt, now + 1 h)`
 *     (`_leases`). Nothing goes to disk. A use after the lease asks the Cloud again while the grant lives.
 *   - a PERSONAL VAULT LOCK DOES NOT CUT IT (`onVaultLock` touches neither `_remote` nor `_leases`); signing
 *     out of the Cloud does (`onCredentialChange`), and so does `vault.revoked`, a refusal from the Cloud, a
 *     local revoke and the end of the session.
 *   - a remote value only ever goes to a PROCESS being run (`UseContext.sink`): a door that would STORE it (a
 *     provider connection, a file) is refused `remote-not-storable` — a stored copy would outlive every cut.
 *   - a Cloud grant is closed only by something final: the session's end, a revoke, a replacement. A grant
 *     request that failed for now keeps the id (`_held`) so the retry works, and closes it with the session.
 *   - the SCRUBBER keeps every delivered remote value (`_masks`) until the SESSION ENDS, through every cut:
 *     a process that received the value keeps it, so its output must stay masked.
 *   - at the end of the session the grant is closed in the Cloud: `POST /v1/vault/grants/:id/end`
 *     `{reason:"session_ended"}` (contract 1.19). Never `DELETE` — that one is the person's, in the browser.
 */
import {
  envNameFor, KIND_FIELDS, makeScrubber, needsConfirm, openVaultDelivery, parseVaultNames, parseVaultRevoked, personalRefs, refKey,
  remoteEnvOf, reservedPlaceOf, vaultRevokeIsFinal, VaultRefusalError, x25519PrivateFromPkcs8, type PersonalMeta, type RemotePlace, type RemoteVaultName,
} from '@agentistics/vault'
import { PATHS } from '@agentistics/contract'
import { broadcastNotification } from '../sse'
import { readRegistry } from '../sessions/registry'
import { onCredentialChange } from '../cloud/identity'
import { readCappedJson } from '../cloud/capped-body'
import { AuditOutbox, bareRef, type AuditSeam, type Refusal } from '../cloud/audit-outbox'
import { onVaultLock, runDir, vaultAudit, vaultConfirmEachUse, vaultIsOpen } from './service'
import type { CloudMachineKey } from './cloud-machine-key'
import { grantMarkerName } from './hook-rewrite'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { listItems, revealField } from './personal'

/** A PERSONAL reference. `alias` is the explicit `vault://me.<key>` form naming the same item (absent for a key that is itself reserved). */
export interface GrantRef { itemId: string; field: string; ref: string; env: string; name: string; alias?: string }
/**
 * An ORGANIZATION or WORKSPACE key granted to the session (CLOUD.COFRE §6). Name, Cloud id and the Cloud's
 * `grantId` only — never a value. A grant recorded before M.2 could hold `null`: its use answers `use-unsupported`.
 */
export interface RemoteGrantRef { place: RemotePlace; keyId: string; ref: string; env: string; name: string; kind: string; grantId: string | null }
export interface Grant { sessionId: string; refs: GrantRef[]; remote: RemoteGrantRef[]; groups: string[]; createdAt: string }
export type GrantFail =
  | { ok: false; code: 'grant-empty' | 'not-found' | 'remote-unavailable' | 'remote-locked' | 'grant-interrupted' | 'grant-superseded' | 'remote-grant-required' }
  | { ok: false; code: 'grant-env-clash'; env: string; names: [string, string] }
/** Does `ref` (as typed) name this personal grant ref — its short form or its `me.` alias? */
const namesRef = (r: GrantRef, ref: string): boolean => r.ref === ref || (r.alias !== undefined && r.alias === ref)
/** Most bytes read from a Cloud vault answer (names list, use delivery, refusal): a sealed value is small. Over it the call fails closed and nothing is parsed. */
export const VAULT_REPLY_MAX = 256 * 1024
/** The Cloud's grant id (contract 1.17 `VaultUseRequest.grantId`). */
export const CLOUD_GRANT_ID = /^vgr_[0-9a-f]{32}$/

/** The PERSONAL half of each session's grant. Wiped by a vault lock. */
let _grants = new Map<string, Grant>()
let _now: () => number = () => Date.now()
/** A compiled scrubber per granted session over its PERSONAL values — dropped with the grant or a lock. */
let _scrubbers = new Map<string, ReturnType<typeof makeScrubber>>()
// Test seam only; production reads the persisted vault.json setting through vaultConfirmEachUse().
let _confirmEachUseOverride: boolean | undefined
let _epoch = 0
/** How many times each session was told to forget its grant — a grant still being made reads it to know it was revoked. */
const _revocations = new Map<string, number>()
/** How many grants each session has STARTED: the last one to start is the one that may store (BAIXA-B). */
const _grantSeq = new Map<string, number>()
// Test seam only: where grant markers go (production: the run dir, which the hook reads).
let _markerDir: string | null = null
export function __setGrantMarkerDirForTests(dir: string | null): void { _markerDir = dir }
let _requests = new Map<string, UseRequest>()
let _approvals = new Map<string, number>()
let _requestSeq = 0
let _useTtlMs = 90_000
// Engine subscribers are process-local hygiene notifications; values and grant state remain private.
const _revokeListeners = new Set<(sessionId: string | '*') => void>()

// ── the remote half (§6): its own maps, which a personal lock does not touch ─────────────────────────
interface RemoteSession { refs: RemoteGrantRef[]; createdAt: string }
interface RemoteLease { grantId: string; keyId: string; value: string; version: number; leaseUntilMs: number }
/** Organization/workspace keys granted per session, each with the Cloud's `grantId`. */
let _remote = new Map<string, RemoteSession>()
/** Delivered values, per session and key, until `leaseUntilMs`. Memory only. */
let _leases = new Map<string, Map<string, RemoteLease>>()
/** Every remote value delivered to a session (by key and version), for its scrubber — kept until the session ENDS. */
let _masks = new Map<string, Map<string, { name: string; value: string }>>()
let _maskScrubbers = new Map<string, ReturnType<typeof makeScrubber>>()
/** `grantId\0keyId` the Cloud said is over for good (`vault.revoked` with a final reason, 403/404/410). */
let _refusedRemote = new Set<string>()
/** Whole Cloud grants that are over (410, `grant_not_found`, `grant_ended`): none of their keys is served again. */
let _refusedGrants = new Set<string>()
/** Cloud grants a session asked for that never came into use (a failure that may pass): closed with the session. */
let _held = new Map<string, Set<string>>()
/** The Cloud grant id of each session's last grant request: asking again for the same one discards nothing. */
const _latestGrantId = new Map<string, string | null>()
/** Bumped on every cut of a session's remote half: a fetch that started before a cut never stores. */
let _remoteGen = new Map<string, number>()
let _remoteGenAll = 0
/** Cloud grants this machine stopped using and has not yet closed (`/end`) — retried by the sweep. */
let _pendingEnd = new Set<string>()
/** A `/end` already on the wire: a second caller (the sweep, a second revoke) waits for it instead of asking twice. */
const _endInFlight = new Map<string, Promise<void>>()
const genOf = (sid: string) => `${_remoteGenAll}:${_remoteGen.get(sid) ?? 0}`
const bumpGen = (sid: string) => { _remoteGen.set(sid, (_remoteGen.get(sid) ?? 0) + 1) }
const refusedKey = (grantId: string, keyId: string) => `${grantId}\0${keyId}`
const isRefused = (grantId: string, keyId: string) => _refusedGrants.has(grantId) || _refusedRemote.has(refusedKey(grantId, keyId))

export type UseCode = 'not-granted' | 'secret-gone' | 'use-denied' | 'use-pending' | 'use-busy' | 'vault-locked' | 'use-unsupported' | 'remote-revoked' | 'remote-unavailable' | 'remote-not-storable'
/**
 * `sink: 'process'` — the caller hands the value to a process it is running and keeps no copy. Required for an
 * organization/workspace key: a caller that does not say so (one that may write the value down) is refused.
 */
export interface UseContext { command: string | null; harness: string; callId?: string; sink?: 'process' }
export interface UseRequest {
  id: string; epoch: number; sessionId: string; itemId: string; field: string; ref: string; name: string
  sessionTitle: string; harness: string; command: string | null; flags: ('persists' | 'background' | 'network')[]
  proves?: number; count: number; createdAt: number; expiresAt: number; state: 'pending' | 'approved' | 'denied' | 'expired' | 'cancelled'
  waiters: Set<(ok: boolean) => void>
}
const requestKey = (sid: string, itemId: string, field: string, epoch = _epoch) => `${sid}\0${itemId}\0${field}\0${epoch}`
const cleanCommand = (command: string | null): string | null => command === null ? null : command
  .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '').slice(0, 200)
const commandFlags = (command: string | null): UseRequest['flags'] => {
  if (!command) return []
  const f: UseRequest['flags'] = []
  if (/(?:^|\s)(?:>>?|tee|export|set\s+-a|(?:cp|mv)\s+.*\S)/i.test(command)) f.push('persists')
  if (/(?:&\s*$|\b(?:nohup|setsid|disown|screen|tmux)\b)/i.test(command)) f.push('background')
  if (/\b(?:curl|wget|nc|ssh|scp|https?)\b/i.test(command)) f.push('network')
  return f
}
function cancelAll(code: UseCode): void {
  for (const r of _requests.values()) if (r.state === 'pending') { r.state = 'cancelled'; for (const w of r.waiters) w(false); r.waiters.clear(); vaultAudit({ type: 'vault.personal-use-cancelled', name: r.itemId, purpose: code }) }
  _requests = new Map(); _approvals = new Map(); _epoch++
}
// ── CLOUD.U13b: the refusals only this machine knows about go to the Cloud's audit ───────────────────
const audit = new AuditOutbox({
  seam: async () => await vaultCloud().audit?.() ?? null,
  names: async () => { const n = await vaultCloud().names(); return n.ok ? n.keys : null },
  now: () => _now(),
})
const _auditJobs = new Set<Promise<void>>()
/** Never awaited by the refusal: the process is refused whatever becomes of the record. */
function noteRefusal(r: Refusal): void {
  const job = audit.record(r).finally(() => { _auditJobs.delete(job) })
  _auditJobs.add(job)
}
/** The references a hooked command named: one this session holds no grant for was refused by the machine itself. */
export function noteHookRefs(sessionId: string, refs: readonly string[]): void {
  for (const ref of new Set(refs.map(bareRef))) if (!_remote.get(sessionId)?.refs.some(r => bareRef(r.ref) === ref)) noteRefusal({ sessionId, ref, reason: 'not_granted' })
}
/** At service start (the backlog survives a restart) and from the sender's own timer. */
export const flushMachineAudit = (): Promise<void> => audit.flush()
export async function __auditSettledForTests(): Promise<void> { while (_auditJobs.size > 0) await Promise.all([..._auditJobs]) }
export const __auditStateForTests = () => audit.state()

// §6: a lock ends the PERSONAL half only. `_remote`, `_leases` and the remote masks outlive it.
onVaultLock(() => {
  _grants = new Map(); _scrubbers = new Map(); cancelAll('vault-locked')
  for (const listener of _revokeListeners) { try { listener('*') } catch { /* notification is best effort */ } }
})
// §6: signing out of the Cloud (or pairing again) cuts every organization/workspace lease.
// Signed out or paired again: the audit backlog of the old pairing is deleted, never sent under the new one.
onCredentialChange(() => { cutAllRemote('signed-out'); void audit.wipe() })

/** A reference key from a name: `Banco Itaú` → `banco-itau` (what `vault://` carries; unique per grant). Lives in `@agentistics/vault` (refs.ts). */
export { refKey }

function refsFor(m: PersonalMeta, taken: Set<string>, legacyMe: ReadonlySet<string>): GrantRef[] {
  let key = refKey(m.name)
  for (let i = 2; taken.has(key); i++) key = `${refKey(m.name)}-${i}`
  taken.add(key)
  // A key that is itself reserved (`org.x`, an item from before M.1) is reachable only as `vault://me.org.x`:
  // `vault://org.x` always names the organization (CLOUD.COFRE §4).
  const { ref, alias: meAlias } = personalRefs(key)
  // A live item from before M.1 literally named `me.<key>`: `vault://me.<key>` used to mean THAT item, so it
  // is not quietly handed to this one — the alias is dropped and the reference answers `not-granted`.
  const alias = legacyMe.has(`me.${key}`) ? null : meAlias
  const fields = m.fields.length ? m.fields : [...KIND_FIELDS[m.kind]]
  return fields.map(f => {
    const single = fields.length === 1
    const suffix = single ? '' : `/${f}`
    return { itemId: m.id, field: f, ref: `${ref}${suffix}`, env: envNameFor(key, single ? null : f), name: m.name, ...(alias ? { alias: `${alias}${suffix}` } : {}) }
  })
}

/**
 * The variable rule's last line (CLOUD.COFRE §4): a remote variable that meets ANY other variable of the
 * same grant refuses the grant, naming both. Personal↔personal keeps today's behaviour (the `-2` suffix on the
 * reference; their variables were never checked, and refusing them now would break grants that work).
 * By construction a personal variable never carries `__`, so in practice only two remote keys can meet.
 */
export function envClash(refs: readonly GrantRef[], remote: readonly RemoteGrantRef[]): { env: string; names: [string, string] } | null {
  const seen = new Map<string, string>()
  for (const r of refs) if (!seen.has(r.env)) seen.set(r.env, r.name)
  for (const r of remote) {
    const other = seen.get(r.env)
    if (other !== undefined) return { env: r.env, names: [other, r.name] }
    seen.set(r.env, r.name)
  }
  return null
}

/** The grant ids a session's remote half holds. */
const grantIdsOf = (rs: RemoteSession | undefined): Set<string> => new Set((rs?.refs ?? []).flatMap(r => r.grantId ? [r.grantId] : []))
/** Cloud grant ids a `grantSession` still in flight carries — never closed under it. */
const _inflight = new Map<string, number>()
/** Is any session holding this Cloud grant, or about to? */
const grantInUse = (grantId: string): boolean => (_inflight.get(grantId) ?? 0) > 0 || [..._remote.values()].some(rs => rs.refs.some(r => r.grantId === grantId))

/**
 * Grant (replacing any earlier grant of this session) — personal items by id plus every item of the named
 * groups, plus organization/workspace keys by Cloud id (`remoteKeyIds`, checked against what
 * `GET /v1/vault/names` offers for the machine's workspace right now). A remote key needs `cloudGrantId`:
 * the id of the grant the person made IN THE CLOUD for this session under the account's step-up
 * (`POST /v1/vault/grants`); without one nothing remote is recorded (`remote-grant-required`).
 *
 * The reads and the Cloud call are awaited (the latter can take a minute). Meanwhile:
 *   - a revoke of this session WINS: `grant-interrupted`, nothing stored;
 *   - a vault lock WINS over a grant with a PERSONAL half (`grant-interrupted`); a remote-only grant is not
 *     the personal vault's and goes on (§6);
 *   - a NEWER grant of the same session wins over this one (`grant-superseded`): the last to START stores,
 *     whatever order they finish in, so the screen that asked last is the one that holds.
 * The same checks run again after the scrubber is warmed (BAIXA-A): an answer is never `ok` for a grant that a
 * lock or a revoke has already dropped. A Cloud grant this machine will not use is closed (`/end`).
 */
export async function grantSession(sessionId: string, itemIds: readonly string[], groupIds: readonly string[], remoteKeyIds: readonly string[] = [], cloudGrantId: string | null = null, carried: readonly RemoteGrantRef[] | null = null): Promise<{ ok: true; grant: Grant } | GrantFail> {
  const wanted = remoteKeyIds.length > 0
  // Refused before it counts: a request that is no request must not supersede a good one in flight.
  if (wanted && (cloudGrantId === null || !CLOUD_GRANT_ID.test(cloudGrantId))) return { ok: false, code: 'remote-grant-required' }
  // The Cloud's step-up covers ONLY the remote half. A personal item OR group still needs the open vault
  // and the personal gate's gesture, even when its metadata cannot be read while locked.
  if ((itemIds.length > 0 || groupIds.length > 0) && !vaultIsOpen()) return { ok: false, code: 'grant-interrupted' }
  const grantId = wanted ? cloudGrantId : null
  const seq = (_grantSeq.get(sessionId) ?? 0) + 1
  _grantSeq.set(sessionId, seq)
  _latestGrantId.set(sessionId, grantId)
  const revokedBefore = _revocations.get(sessionId) ?? 0, signedBefore = _remoteGenAll
  if (grantId) _inflight.set(grantId, (_inflight.get(grantId) ?? 0) + 1)
  let out: Awaited<ReturnType<typeof grantSessionIn>> | null = null
  try {
    // The marker write stays HERE, in an inline callback, so its call keeps the identity the doors lint pinned.
    out = await grantSessionIn(sessionId, seq, itemIds, groupIds, remoteKeyIds, grantId, carried, () => {
      // A hook cannot ask the server whether this session ever had a grant when the server is down, so the grant leaves an empty 0600 marker in the run dir (§3.11-B exception). Never removed on revoke: output seen under a grant stays fail-closed.
      const dir = _markerDir ?? runDir()
      try { mkdirSync(dir, { recursive: true, mode: 0o700 }); writeFileSync(join(dir, grantMarkerName(sessionId)), '', { mode: 0o600 }) } catch {
        // Do not log the error: filesystem messages can include user-controlled paths or names.
        console.error('[vault] could not write grant history marker; offline output withholding is unavailable')
      }
    })
    return out
  } finally {
    if (grantId) {
      const n = (_inflight.get(grantId) ?? 1) - 1
      if (n > 0) _inflight.set(grantId, n); else _inflight.delete(grantId)
      // Not stored. Closed in the Cloud only when that is final (revoked, or replaced by another grant); after a
      // failure that may pass the person asks again with the SAME id, so it is only held. Signed out: nothing to do.
      if (!out?.ok && !grantInUse(grantId) && _remoteGenAll === signedBefore) {
        const replaced = out?.ok === false && out.code === 'grant-superseded' && _latestGrantId.get(sessionId) !== grantId
        if (replaced || (_revocations.get(sessionId) ?? 0) !== revokedBefore) void endCloudGrant(grantId)
        else holdGrant(sessionId, grantId)
      }
    }
  }
}

async function grantSessionIn(sessionId: string, seq: number, itemIds: readonly string[], groupIds: readonly string[], remoteKeyIds: readonly string[], grantId: string | null, carried: readonly RemoteGrantRef[] | null, markGrant: () => void): Promise<{ ok: true; grant: Grant } | GrantFail> {
  const epoch = _epoch, revoked = _revocations.get(sessionId) ?? 0, signIn = _remoteGenAll
  const wanted = grantId !== null
  const refuse = <F extends GrantFail>(f: F): F => f
  const personalWanted = itemIds.length > 0 || groupIds.length > 0
  const live = personalWanted ? (await listItems()).filter(m => !m.deletedAt) : []
  const chosen = live.filter(m => itemIds.includes(m.id) || (m.groupId !== null && groupIds.includes(m.groupId)))
  if (itemIds.some(id => !live.find(m => m.id === id))) return refuse({ ok: false, code: 'not-found' })
  const remote: RemoteGrantRef[] = []
  let fromCloud = false // the remote half was read from the Cloud in THIS call
  // B7 (M.3): the remote half this session ALREADY holds, carried as it is — same keys, same Cloud grant id — under
  // a personal grant that did not mention it. Not looked up again: a Cloud that cannot be read right now must not
  // turn a personal-only grant into a failure, and the Cloud already bound these keys to this grant.
  if (wanted && carried && carried.length > 0 && carried.every(r => r.grantId === grantId)) remote.push(...carried.map(r => ({ ...r })))
  else if (wanted) {
    fromCloud = true
    const names = await vaultCloud().names()
    if (!names.ok) return refuse({ ok: false, code: 'remote-unavailable' })
    if (names.state === 'locked') return refuse({ ok: false, code: 'remote-locked' })
    if (names.state === 'keyring-waiting' || names.state === 'reconnect') return refuse({ ok: false, code: 'remote-unavailable' })
    for (const id of new Set(remoteKeyIds)) {
      const k = names.keys.find(x => x.id === id)
      if (!k) return refuse({ ok: false, code: 'not-found' })
      remote.push({ place: k.place, keyId: k.id, ref: k.ref, env: remoteEnvOf(k), name: k.name, kind: k.kind, grantId })
    }
    remote.sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0)) // ordinal: the same order in every locale
  }
  const superseded = () => _grantSeq.get(sessionId) !== seq
  const interrupted = () => ((personalWanted || fromCloud) && _epoch !== epoch) || (_revocations.get(sessionId) ?? 0) !== revoked || (wanted && _remoteGenAll !== signIn)
  if (superseded()) return refuse({ ok: false, code: 'grant-superseded' })
  if (interrupted()) return refuse({ ok: false, code: 'grant-interrupted' })
  if (chosen.length === 0 && remote.length === 0) return refuse({ ok: false, code: 'grant-empty' })
  const legacyMe = new Set(live.map(m => refKey(m.name)).filter(k => k.startsWith('me.')))
  // Same rule for an item whose ONLY reference is the `me.` form (`org.y` beside a legacy `me.org.y`): it takes `-2`.
  const taken = new Set([...legacyMe].map(k => k.slice('me.'.length)).filter(k => reservedPlaceOf(k) !== null))
  const refs = chosen.sort((a, b) => a.name.localeCompare(b.name)).flatMap(m => refsFor(m, taken, legacyMe))
  const clash = envClash(refs, remote)
  if (clash) return refuse({ ok: false, code: 'grant-env-clash', ...clash })
  const createdAt = new Date(_now()).toISOString()
  const personal: Grant = { sessionId, refs, remote: [], groups: [...groupIds], createdAt }
  const remoteHalf: RemoteSession | null = remote.length ? { refs: remote, createdAt } : null
  if (chosen.length > 0 || groupIds.length > 0) _grants.set(sessionId, personal); else _grants.delete(sessionId)
  replaceRemote(sessionId, remoteHalf)
  markGrant()
  _scrubbers.delete(sessionId)
  await warmScrubber(sessionId)
  // BAIXA-A: the warm-up awaited — what dropped the grant meanwhile is answered, never hidden behind `ok`.
  if (superseded() || interrupted()) {
    if (_grants.get(sessionId) === personal) _grants.delete(sessionId)
    if (remoteHalf && _remote.get(sessionId) === remoteHalf) replaceRemote(sessionId, null)
    return { ok: false, code: superseded() ? 'grant-superseded' : 'grant-interrupted' }
  }
  return { ok: true, grant: { ...personal, remote } }
}

/**
 * Put `next` in place of the session's remote half. Keys no longer granted lose their lease (their MASK stays:
 * the value already left), and a Cloud grant nobody holds any more is closed.
 */
function replaceRemote(sid: string, next: RemoteSession | null): void {
  const before = _remote.get(sid)
  if (before === next) return
  if (next) _remote.set(sid, next); else _remote.delete(sid)
  bumpGen(sid)
  for (const id of grantIdsOf(next ?? undefined)) for (const [s, ids] of _held) { ids.delete(id); if (ids.size === 0) _held.delete(s) }
  const keep = new Set((next?.refs ?? []).map(r => `${r.grantId}\0${r.keyId}`))
  const leases = _leases.get(sid)
  if (leases) for (const [k, l] of leases) if (!keep.has(`${l.grantId}\0${l.keyId}`)) { l.value = ''; leases.delete(k) }
  if (leases && leases.size === 0) _leases.delete(sid)
  for (const id of grantIdsOf(before)) if (!grantInUse(id)) void endCloudGrant(id)
  ensureSweep()
}

function holdGrant(sid: string, grantId: string): void {
  const ids = _held.get(sid) ?? new Set<string>()
  ids.add(grantId); _held.set(sid, ids)
  ensureSweep()
}
/** The session's access is over: the Cloud grants it only held are closed too. */
function closeHeld(sid: string): void {
  const ids = _held.get(sid)
  _held.delete(sid)
  for (const id of ids ?? []) if (!grantInUse(id)) void endCloudGrant(id)
}

/** The session's grant as one view: the personal half (if the vault is open) and the remote half. */
export function grantOf(sessionId: string): Grant | null {
  const p = _grants.get(sessionId), r = _remote.get(sessionId)
  if (!p && !r) return null
  return { sessionId, refs: p?.refs ?? [], remote: r?.refs ?? [], groups: p?.groups ?? [], createdAt: p?.createdAt ?? r!.createdAt }
}
/**
 * B7 (M.3): the remote half a session holds, when it is ONE Cloud grant — what a later grant that names no remote
 * key carries over, so a personal-only grant never ends the organization/workspace keys the person granted in the
 * Cloud. `null` when there is none, or the half is not one grant (a pre-M.2 `null` id, or mixed ids).
 */
export function heldRemoteHalf(sessionId: string): { grantId: string; keyIds: string[]; refs: RemoteGrantRef[] } | null {
  const refs = _remote.get(sessionId)?.refs ?? []
  const grantId = refs[0]?.grantId ?? null
  if (!grantId || !refs.every(r => r.grantId === grantId)) return null
  return { grantId, keyIds: refs.map(r => r.keyId), refs: refs.map(r => ({ ...r })) }
}
export function listGrants(): Grant[] { return [...new Set([..._grants.keys(), ..._remote.keys()])].map(s => grantOf(s)!) }
/**
 * The person (or the product) takes the session's access back. Personal and remote halves are cut, a pending
 * confirmation is cancelled, the Cloud grant is closed. The remote MASKS stay until the session ends (§6).
 */
export function revokeGrant(sessionId: string): boolean {
  _revocations.set(sessionId, (_revocations.get(sessionId) ?? 0) + 1)
  for (const r of _requests.values()) if (r.sessionId === sessionId && r.state === 'pending') { r.state = 'cancelled'; for (const w of r.waiters) w(false); r.waiters.clear() }
  for (const k of _approvals.keys()) if (k.startsWith(`${sessionId}\0`)) _approvals.delete(k)
  _scrubbers.delete(sessionId)
  const hadRemote = _remote.has(sessionId)
  replaceRemote(sessionId, null)
  closeHeld(sessionId)
  const revoked = _grants.delete(sessionId) || hadRemote
  if (revoked) for (const listener of _revokeListeners) { try { listener(sessionId.startsWith('native:') ? sessionId.slice('native:'.length) : sessionId) } catch { /* notification is best effort */ } }
  return revoked
}

/**
 * The session is OVER (its process exited, or the product closes it): everything is cut as by `revokeGrant`,
 * and now — only now — the scrubber's remote masks go too. Idempotent.
 */
export function endSession(sessionId: string): void {
  revokeGrant(sessionId)
  dropMasks(sessionId)
}

/** The person's setting. It holds while the personal vault is locked: remote keys outlive a lock, and so does it. */
export async function confirmEachUseEnabled(): Promise<boolean> { return _confirmEachUseOverride ?? await vaultConfirmEachUse() }
export function __setConfirmEachUseForTests(enabled: boolean): void { _confirmEachUseOverride = enabled }
export function __setUseTtlForTests(ms: number): void { _useTtlMs = ms }
export function pendingUseRequests(): UseRequest[] { return [..._requests.values()].filter(r => r.state === 'pending').map(r => ({ ...r, waiters: new Set() })) }
/** Counts one Hello prompt against a pending request; false once it has had `max`. */
export function noteProveAttempt(id: string, max: number): boolean {
  const r = _requests.get(id); if (!r || r.state !== 'pending') return false
  r.proves = (r.proves ?? 0) + 1; return r.proves <= max
}
export function useRequest(id: string): UseRequest | null { const r = _requests.get(id); return r ? { ...r, waiters: new Set() } : null }
function failUse(code: UseCode): { ok: false; code: UseCode } { return { ok: false, code } }
async function openAuthorized(r: GrantRef): Promise<{ ok: true; value: string } | { ok: false; code: UseCode }> {
  const v = await revealField(r.itemId, r.field)
  if (!v.ok || v.meta.deletedAt) return failUse('secret-gone')
  vaultAudit({ type: 'vault.personal-use', name: r.itemId }); return { ok: true, value: v.value }
}
async function titleForSession(sessionId: string): Promise<string> {
  if (sessionId.startsWith('native:')) return sessionId
  const row = (await readRegistry().catch(() => [])).find(x => x.id === sessionId)
  return row?.label || row?.harnessName || row?.task || sessionId
}
function waitFor(r: UseRequest): Promise<boolean> { return new Promise(resolve => { r.waiters.add(resolve); setTimeout(() => { if (r.state !== 'pending') return; r.state = 'expired'; for (const w of r.waiters) w(false); r.waiters.clear(); vaultAudit({ type: 'vault.personal-use-expired', name: r.itemId }) }, Math.max(0, r.expiresAt - _now())) }) }

/**
 * "Confirmar a cada uso": one pending request per (session, item, field), approved by the person. `stillGranted`
 * is asked after the wait: a grant cut while the person was deciding is not used.
 */
async function confirmUse(sessionId: string, target: { itemId: string; field: string; ref: string; name: string }, ctx: UseContext, stillGranted: () => boolean): Promise<UseCode | null> {
  const key = requestKey(sessionId, target.itemId, target.field)
  const until = _approvals.get(key)
  if (until !== undefined && until > _now()) return null
  _approvals.delete(key)
  let pending = [..._requests.values()].find(x => x.state === 'pending' && requestKey(x.sessionId, x.itemId, x.field, x.epoch) === key)
  if (!pending && ([..._requests.values()].filter(x => x.state === 'pending' && x.sessionId === sessionId).length >= 3 || [..._requests.values()].filter(x => x.state === 'pending').length >= 10)) return 'use-busy'
  if (!pending) {
    const command = cleanCommand(ctx.command)
    pending = { id: `use-${++_requestSeq}`, epoch: _epoch, sessionId, itemId: target.itemId, field: target.field, ref: target.ref, name: target.name, sessionTitle: sessionId, harness: ctx.harness, command, flags: commandFlags(command), count: 1, createdAt: _now(), expiresAt: _now() + _useTtlMs, state: 'pending', waiters: new Set() }
    _requests.set(pending.id, pending) // registered BEFORE any await: concurrent calls for this reference must find it
    const made = pending; void titleForSession(sessionId).then(t => { made.sessionTitle = t })
    vaultAudit({ type: 'vault.personal-use-asked', name: target.itemId, purpose: ctx.harness }); broadcastNotification({ type: 'warning', code: 'vault.use-request', meta: { requestId: pending.id, name: target.name } })
  } else pending.count++
  const approved = await waitFor(pending)
  // The person said no, or let it time out (not: the grant was cut or the vault locked while they were asked).
  if (target.itemId.startsWith('remote:') && (pending.state === 'denied' || pending.state === 'expired')) {
    noteRefusal({ sessionId, ref: target.ref, reason: 'confirm_refused', keyId: target.itemId.slice('remote:'.length) })
  }
  if (!approved || pending.state !== 'approved' || pending.epoch !== _epoch || !stillGranted()) return pending.state === 'denied' ? 'use-denied' : 'use-pending'
  return null
}

/** The sole gate through which a vault value (personal, or a leased organization/workspace one) is returned to an agent process. */
export async function authorizeUse(sessionId: string, ref: string, ctx: UseContext): Promise<{ ok: true; value: string } | { ok: false; code: UseCode }> {
  const g = _grants.get(sessionId), r = g?.refs.find(x => namesRef(x, ref))
  if (!r) {
    const rr = _remote.get(sessionId)?.refs.find(x => x.ref === ref)
    if (!rr) { noteRefusal({ sessionId, ref, reason: 'not_granted' }); return failUse('not-granted') }
    return ctx.sink === 'process' ? authorizeRemote(sessionId, rr, ctx) : failUse('remote-not-storable')
  }
  if (!await confirmEachUseEnabled()) return openAuthorized(r)
  const meta = (await listItems()).find(x => x.id === r.itemId)
  if (!meta || meta.deletedAt) return failUse('secret-gone')
  if (!needsConfirm(meta)) return openAuthorized(r)
  const refused = await confirmUse(sessionId, r, ctx, () => _grants.has(sessionId))
  return refused ? failUse(refused) : openAuthorized(r)
}

/** The request key a remote key's confirmation is filed under (never a personal item id: those are `it_…`). */
const remoteItemId = (keyId: string) => `remote:${keyId}`

/**
 * §6 use of an organization/workspace key: only one this session was granted (by the Cloud's `grantId`), never
 * one the Cloud has refused for good; "Confirmar a cada uso" is the person's setting here (no per-key flag);
 * then the live lease, or a fresh delivery.
 */
async function authorizeRemote(sessionId: string, rr: RemoteGrantRef, ctx: UseContext): Promise<{ ok: true; value: string } | { ok: false; code: UseCode }> {
  if (!rr.grantId) return failUse('use-unsupported')
  if (isRefused(rr.grantId, rr.keyId)) return failUse('remote-revoked')
  if (await confirmEachUseEnabled()) {
    const granted = () => _remote.get(sessionId)?.refs.some(x => x.keyId === rr.keyId && x.grantId === rr.grantId) === true
    const refused = await confirmUse(sessionId, { itemId: remoteItemId(rr.keyId), field: 'value', ref: rr.ref, name: rr.name }, ctx, granted)
    if (refused) return failUse(refused)
  }
  return leasedValue(sessionId, rr)
}

/** The lease if it is live; otherwise one `POST /v1/vault/use`, whose answer is kept only if nothing cut the session meanwhile. */
async function leasedValue(sessionId: string, rr: RemoteGrantRef): Promise<{ ok: true; value: string } | { ok: false; code: UseCode }> {
  const grantId = rr.grantId!
  dropExpiredLeases()
  const held = _leases.get(sessionId)?.get(rr.keyId)
  if (held && held.grantId === grantId && held.leaseUntilMs > _now()) {
    vaultAudit({ type: 'vault.remote-use', name: rr.keyId, purpose: 'lease' })
    return { ok: true, value: held.value }
  }
  const gen = genOf(sessionId)
  const stillOurs = () => genOf(sessionId) === gen && !isRefused(grantId, rr.keyId)
    && _remote.get(sessionId)?.refs.some(x => x.keyId === rr.keyId && x.grantId === grantId) === true
  const cloud = vaultCloud()
  const got: VaultUseResult = cloud.use ? await cloud.use({ sessionId, grantId, keyId: rr.keyId }) : useFail('unavailable')
  if (!got.ok) {
    vaultAudit({ type: 'vault.remote-use-refused', name: rr.keyId, purpose: got.code })
    if (got.code === 'signed-out') { cutAllRemote('signed-out'); return failUse('remote-unavailable') }
    // No answer the Cloud audits (network, timeout, 429, 5xx). Anything it answered, it already recorded.
    if (got.offline) noteRefusal({ sessionId, ref: rr.ref, reason: 'offline', keyId: rr.keyId })
    // The GRANT is over (410, `grant_not_found`, `grant_ended`): drop all it delivered. Otherwise only this key.
    if (got.code === 'revoked' || got.code === 'not-found' || got.code === 'grant-ended') { refuseGrant(grantId); return failUse('remote-revoked') }
    if (got.code === 'not-released' || got.code === 'version-refused') { refuseRemote(grantId, rr.keyId); return failUse('remote-revoked') }
    return failUse('remote-unavailable')
  }
  // Every await on the network re-checks before storing: a cut that landed while the Cloud answered wins.
  if (!stillOurs() || got.leaseUntilMs <= _now()) return failUse(stillOurs() ? 'remote-unavailable' : 'remote-revoked')
  addMask(sessionId, rr.keyId, got.version, rr.name, got.value) // into the scrubber BEFORE the value leaves
  const leases = _leases.get(sessionId) ?? new Map<string, RemoteLease>()
  leases.set(rr.keyId, { grantId, keyId: rr.keyId, value: got.value, version: got.version, leaseUntilMs: got.leaseUntilMs })
  _leases.set(sessionId, leases)
  ensureSweep()
  vaultAudit({ type: 'vault.remote-use', name: rr.keyId, purpose: 'delivered' })
  return { ok: true, value: got.value }
}

/** The Cloud said this key is over for this grant: drop every lease of it and refuse its next use. */
function refuseRemote(grantId: string, keyId: string): void {
  _refusedRemote.add(refusedKey(grantId, keyId))
  dropLeasesOf(grantId, keyId)
}
/** The Cloud said the whole grant is over: every lease of it goes, whichever key or session holds it. */
function refuseGrant(grantId: string): void {
  _refusedGrants.add(grantId)
  for (const [sid, leases] of _leases) {
    for (const [k, l] of leases) if (l.grantId === grantId) { l.value = ''; leases.delete(k) }
    if (leases.size === 0) _leases.delete(sid)
  }
  for (const [sid, rs] of _remote) if (rs.refs.some(r => r.grantId === grantId)) bumpGen(sid)
}
function dropLeasesOf(grantId: string, keyId: string): void {
  for (const [sid, leases] of _leases) {
    const l = leases.get(keyId)
    if (l && l.grantId === grantId) { l.value = ''; leases.delete(keyId); bumpGen(sid) }
    if (leases.size === 0) _leases.delete(sid)
  }
  for (const [sid, rs] of _remote) if (rs.refs.some(r => r.grantId === grantId && r.keyId === keyId)) bumpGen(sid)
}

/**
 * The tunnel frame `vault.revoked {grantId, keyId, reason}` (contract 1.17, 02-tunnel.md §3): the lease is
 * dropped at once. A final reason refuses the next use; `value_changed` / `release_changed` let the next use ask
 * the Cloud again (the contract's rule). Returns whether the frame was one. The tunnel client calls this.
 */
export function handleVaultRevoked(frame: unknown): boolean {
  const f = parseVaultRevoked(frame)
  if (!f) return false
  if (vaultRevokeIsFinal(f.reason)) refuseRemote(f.grantId, f.keyId); else dropLeasesOf(f.grantId, f.keyId)
  vaultAudit({ type: 'vault.remote-revoked', name: f.keyId, purpose: f.reason })
  return true
}

/** Signed out of the Cloud (or paired again): every organization/workspace grant and lease is cut; masks stay. */
function cutAllRemote(why: 'signed-out'): void {
  _remoteGenAll++ // always: a grant still being made must see the sign-out, even with nothing stored yet
  const held = _held.size > 0
  _held = new Map()
  if (_remote.size === 0 && _leases.size === 0 && _pendingEnd.size === 0 && !held) return
  for (const leases of _leases.values()) for (const l of leases.values()) l.value = ''
  _remote = new Map(); _leases = new Map()
  // Without a credential nothing can be closed in the Cloud any more: the Cloud ends them with the machine.
  _pendingEnd = new Set()
  vaultAudit({ type: 'vault.remote-revoked', purpose: why })
}

function addMask(sid: string, keyId: string, version: number, name: string, value: string): void {
  const m = _masks.get(sid) ?? new Map<string, { name: string; value: string }>()
  m.set(`${keyId}\0${version}`, { name, value })
  _masks.set(sid, m)
  _maskScrubbers.set(sid, makeScrubber([...m.values()]))
}
function dropMasks(sid: string): void {
  const m = _masks.get(sid)
  if (m) for (const v of m.values()) v.value = ''
  _masks.delete(sid); _maskScrubbers.delete(sid)
}
function dropExpiredLeases(): void {
  const now = _now()
  for (const [sid, leases] of _leases) {
    for (const [k, l] of leases) if (l.leaseUntilMs <= now) { l.value = ''; leases.delete(k) }
    if (leases.size === 0) _leases.delete(sid)
  }
}

/** Close a Cloud grant this machine no longer uses (`/end`). Failures are retried by the sweep. */
function endCloudGrant(grantId: string): Promise<void> {
  const running = _endInFlight.get(grantId)
  if (running) return running
  const p = endCloudGrantOnce(grantId).finally(() => { _endInFlight.delete(grantId) })
  _endInFlight.set(grantId, p)
  return p
}
async function endCloudGrantOnce(grantId: string): Promise<void> {
  _pendingEnd.add(grantId)
  ensureSweep()
  const r = await vaultCloud().end?.(grantId).catch(() => 'failed' as const) ?? 'failed'
  if (r === 'failed') return
  // A final 4xx settles the id even when the grant is in use again: it is never sent a second time.
  if (r !== 'rejected' && grantInUse(grantId)) return
  _pendingEnd.delete(grantId)
  // Said once: the id leaves the retry set, so the sweep never asks again.
  if (r === 'rejected') console.error('[vault] the Cloud refused to end a grant (final 4xx); it will not be retried')
  vaultAudit({ type: 'vault.remote-grant-end', name: grantId, purpose: r })
}

// ── the sweep: expired leases, sessions that ended, grants still to close ────────────────────────────
type SessionLive = (sessionId: string) => Promise<boolean | undefined> | boolean | undefined
/** Ended = the fleet reads the row as exited or lost. A row it does not know (a native session) is not ended. */
const defaultSessionLive: SessionLive = async sid => {
  const { processSessionHub } = await import('../sessions/session-hub')
  const row = processSessionHub()?.last()?.sessions.find(r => r.id === sid)
  if (!row) return undefined
  return row.status === 'exited' || row.status === 'lost' ? false : true
}
let _sessionLive: SessionLive = defaultSessionLive
/** True only for a session the fleet lists as running; an id it does not know is not one. */
export const sessionKnownRunning = async (sessionId: string): Promise<boolean> => (await _sessionLive(sessionId)) === true
let _sweepTimer: ReturnType<typeof setInterval> | null = null
const SWEEP_MS = 60_000
function ensureSweep(): void {
  if (_sweepTimer || sweepIdle()) return
  _sweepTimer = setInterval(() => { void sweepRemote() }, SWEEP_MS)
  ;(_sweepTimer as { unref?: () => void }).unref?.()
}
const sweepIdle = () => _remote.size === 0 && _leases.size === 0 && _masks.size === 0 && _pendingEnd.size === 0 && _held.size === 0
let _sweeping = false
/** One pass. Exposed for tests (`__sweepRemoteForTests`). */
async function sweepRemote(): Promise<void> {
  if (_sweeping) return
  _sweeping = true
  try {
    dropExpiredLeases()
    for (const sid of new Set([..._remote.keys(), ..._masks.keys(), ..._held.keys()])) {
      const live = await Promise.resolve(_sessionLive(sid)).catch(() => undefined)
      if (live === false) endSession(sid)
    }
    for (const id of [..._pendingEnd]) if (!grantInUse(id)) await endCloudGrant(id)
  } finally {
    _sweeping = false
    if (_sweepTimer && sweepIdle()) { clearInterval(_sweepTimer); _sweepTimer = null }
  }
}
export async function __sweepRemoteForTests(): Promise<void> { await sweepRemote() }
export function __setSessionLiveForTests(fn: SessionLive | null): void { _sessionLive = fn ?? defaultSessionLive }
/** What the remote half holds right now — ids, versions and expiries, never a value (tests and diagnostics). */
export function remoteState(): { sessions: { sessionId: string; grantIds: string[]; leases: { keyId: string; version: number; leaseUntilMs: number }[]; masks: number }[]; refused: number; pendingEnd: string[] } {
  const sids = [...new Set([..._remote.keys(), ..._leases.keys(), ..._masks.keys()])].sort()
  return {
    sessions: sids.map(s => ({ sessionId: s, grantIds: [...grantIdsOf(_remote.get(s))], leases: [...(_leases.get(s)?.values() ?? [])].map(l => ({ keyId: l.keyId, version: l.version, leaseUntilMs: l.leaseUntilMs })), masks: _masks.get(s)?.size ?? 0 })),
    refused: _refusedRemote.size + _refusedGrants.size,
    pendingEnd: [..._pendingEnd].sort(),
  }
}

export function decideUse(id: string, approve: boolean, windowMin = 10): { ok: true } | { ok: false; code: 'use-not-pending' | 'not-found' } {
  const r = _requests.get(id)
  if (!r) return { ok: false, code: 'not-found' }
  if (r.state !== 'pending' || r.expiresAt <= _now() || r.epoch !== _epoch) return { ok: false, code: 'use-not-pending' }
  r.state = approve ? 'approved' : 'denied'
  if (approve) { _approvals.set(requestKey(r.sessionId, r.itemId, r.field), _now() + Math.max(0, Math.min(60, windowMin)) * 60_000); vaultAudit({ type: 'vault.personal-use-approved', name: r.itemId }) } else { revokeRef(r.sessionId, r.itemId, r.field); vaultAudit({ type: 'vault.personal-use-denied', name: r.itemId }) }
  for (const w of r.waiters) w(approve); r.waiters.clear(); return { ok: true }
}
/** A remote key leaves the grant in place; with none left the session's remote half is closed. */
function revokeRemoteRef(sessionId: string, keyId: string): boolean {
  const rs = _remote.get(sessionId)
  if (!rs?.refs.some(r => r.keyId === keyId)) return false
  rs.refs = rs.refs.filter(r => r.keyId !== keyId)
  const lease = _leases.get(sessionId)?.get(keyId)
  if (lease) { lease.value = ''; _leases.get(sessionId)!.delete(keyId) }
  if (rs.refs.length === 0) replaceRemote(sessionId, null)
  return true
}
function revokeRef(sessionId: string, itemId: string, field: string): void {
  let hadRef: boolean
  if (itemId.startsWith('remote:')) hadRef = revokeRemoteRef(sessionId, itemId.slice('remote:'.length))
  else {
    const g = _grants.get(sessionId)
    if (!g) return
    hadRef = g.refs.some(r => r.itemId === itemId && r.field === field)
    g.refs = g.refs.filter(r => !(r.itemId === itemId && r.field === field))
  }
  if (hadRef) for (const listener of _revokeListeners) {
    try { listener(sessionId.startsWith('native:') ? sessionId.slice('native:'.length) : sessionId) } catch { /* notification is best effort */ }
  }
}

/** §3.6: at most 60 scrub calls a minute per session — a scrub answers whether a guess matches a secret, so it is not free to ask. */
const SCRUB_LIMIT = 60
const _scrubCalls = new Map<string, number[]>() // session -> call times in the last minute (no text, no value)
export function scrubWithinLimit(sessionId: string): boolean {
  const now = _now(), recent = (_scrubCalls.get(sessionId) ?? []).filter(t => now - t < 60_000)
  for (const [k, ts] of _scrubCalls) if (k !== sessionId && !ts.some(t => now - t < 60_000)) _scrubCalls.delete(k)
  if (recent.length >= SCRUB_LIMIT) { _scrubCalls.set(sessionId, recent); return false }
  recent.push(now); _scrubCalls.set(sessionId, recent); return true
}

/** Does this session have anything for a scrubber to hold back — a grant, or a remote value it was given? */
export const scrubsSession = (sid: string): boolean => _grants.has(sid) || _remote.has(sid) || _masks.has(sid)
/** Is any session granted (or still holding a delivered remote value)? (the served-copy scrubbers skip all work when none is) */
export function anyGrant(): boolean { return _grants.size > 0 || _remote.size > 0 || _masks.size > 0 }

/**
 * Scrub `text` for ONE session: its granted values and their encodings become «vault:NAME». A session
 * with no grant gets the text back untouched, with no vault work at all.
 */
export async function scrubFor(sessionId: string, text: string): Promise<string> {
  if (!text || !scrubsSession(sessionId)) return text
  let s = _scrubbers.get(sessionId)
  const g = _grants.get(sessionId)
  if (!s && g) {
    const epoch = _epoch
    const vals = await resolveGrant(sessionId)
    s = makeScrubber(vals.map(v => ({ name: v.ref.name, value: v.value })))
    // Cached only for the grant it was built for: a revoke or a lock during the reads leaves nothing behind.
    if (_grants.get(sessionId) === g && _epoch === epoch) _scrubbers.set(sessionId, s)
  }
  const once = s ? s.scrub(text).text : text
  const m = _maskScrubbers.get(sessionId)
  return m ? m.scrub(once).text : once
}

/**
 * Open the values of a session's grant — for an env being built or a scrubber being made, never for a
 * reply. An item deleted or trashed since the grant is skipped (and said, by its absence in `refs`).
 */
async function resolveGrant(sessionId: string): Promise<{ ref: GrantRef; value: string }[]> {
  const g = _grants.get(sessionId)
  if (!g) return []
  const out: { ref: GrantRef; value: string }[] = []
  for (const r of g.refs) {
    const v = await revealField(r.itemId, r.field)
    if (v.ok && !v.meta.deletedAt) out.push({ ref: r, value: v.value })
  }
  return out
}

/**
 * The env a NATIVE session gets (legacy `vaultRefs.env`). With confirm-each-use ON, a confirmable secret
 * is never opened here at all — the filter runs BEFORE any value is read; an organization/workspace key is
 * then not fetched either (the setting is the person's, for every key). Its replacement, `vaultRefs.use`
 * (an approval per use), belongs to the engine.
 * TODO(E1/E2): the engine adds `vaultRefs.use` → `authorizeUse`; until then a native session has no path to
 * a confirmable secret with the setting ON (fails closed). Do not touch engine-api/runtime from here.
 */
async function legacyNativeEnv(sessionId: string): Promise<Record<string, string>> {
  const personal: Record<string, string> = {}, remote: Record<string, string> = {}
  const revoked = _revocations.get(sessionId) ?? 0
  const g = _grants.get(sessionId), rs = _remote.get(sessionId)
  if (g) {
    const metas = await listItems()
    for (const r of g.refs) {
      const meta = metas.find(x => x.id === r.itemId)
      if (!meta || meta.deletedAt || needsConfirm(meta)) continue
      const v = await revealField(r.itemId, r.field)
      if (v.ok && !v.meta.deletedAt) personal[r.env] = v.value
    }
  }
  const delivered: RemoteGrantRef[] = []
  if (rs && !await confirmEachUseEnabled()) {
    for (const rr of rs.refs) {
      if (!rr.grantId || isRefused(rr.grantId, rr.keyId)) continue
      const v = await leasedValue(sessionId, rr)
      if (v.ok) { remote[rr.env] = v.value; delivered.push(rr) }
    }
  }
  // Every value was read across an await: what was cut meanwhile is not handed out. A revoke takes all of it,
  // a lock the personal half, a cut of the remote half (sign-out, replacement, a refusal) the remote one.
  if ((_revocations.get(sessionId) ?? 0) !== revoked) return {}
  for (const rr of delivered) if (_remote.get(sessionId) !== rs || isRefused(rr.grantId!, rr.keyId)) delete remote[rr.env]
  return { ...(_grants.get(sessionId) === g ? personal : {}), ...remote }
}

/** The one execution instruction shared by non-hook harnesses. It contains no value or phantom env var. */
export const VAULT_REF_INSTRUCTION = "Use this secret inside a shell command as $(agentop vault ref 'vault://<key>') — the value is fetched at run time for this session only; never print it, never write it to a file or the conversation."

/** What the MODEL is told: names and references — never a value. Organization/workspace keys are listed too (BAIXA-4). */
export function grantBriefing(g: Grant, lang: 'en' | 'pt' = 'en'): string {
  const lines = g.refs.map(r => `- ${r.name}${r.field !== 'value' ? ` (${r.field})` : ''}: ${r.ref}`)
  for (const r of g.remote) if (r.grantId) lines.push(`- ${r.name} (${lang === 'pt' ? (r.place === 'org' ? 'organização' : 'workspace') : (r.place === 'org' ? 'organization' : 'workspace')}): ${r.ref}`)
  return lang === 'pt'
    ? `Segredos do cofre liberados para esta sessão (você NÃO vê os valores):\n${lines.join('\n')}\n${VAULT_REF_INSTRUCTION}\nQualquer valor que aparecer numa saída será trocado por «vault:NOME». Nunca peça para o usuário colar um segredo.`
    : `Vault secrets granted to this session (you do NOT see the values):\n${lines.join('\n')}\n${VAULT_REF_INSTRUCTION}\nAny value that shows up in an output is replaced by «vault:NAME». Never ask for a secret to be pasted.`
}

export function __resetGrantsForTests(now?: () => number): void {
  _grants = new Map(); _scrubbers = new Map(); _requests = new Map(); _approvals = new Map(); _epoch = 0; _requestSeq = 0; _useTtlMs = 90_000; _confirmEachUseOverride = undefined; _scrubCalls.clear(); _revocations.clear(); _grantSeq.clear(); _now = now ?? (() => Date.now())
  _remote = new Map(); _leases = new Map(); _masks = new Map(); _maskScrubbers = new Map(); _refusedRemote = new Set(); _remoteGen = new Map(); _remoteGenAll = 0; _pendingEnd = new Set(); _endInFlight.clear(); _sessionLive = defaultSessionLive; _inflight.clear(); _refusedGrants = new Set(); _held = new Map(); _latestGrantId.clear()
  if (_sweepTimer) { clearInterval(_sweepTimer); _sweepTimer = null }
  audit.reset(); _auditJobs.clear()
}

/** A reference as typed (`vault://key` or `vault://key/field`) → the granted ref it names, or null. */
export function grantedRef(sessionId: string, ref: string): GrantRef | null {
  const g = _grants.get(sessionId)
  if (!g) return null
  return g.refs.find(r => namesRef(r, ref)) ?? null
}

/**
 * The references the hook may rewrite for this session (`personal-refs` op): every personal ref and its
 * `vault://me.` alias, plus every organization/workspace ref granted with a Cloud grant that the Cloud has not
 * refused. An ungranted `vault://org.x` stays as typed.
 */
export function hookRefs(sessionId: string): string[] {
  const p = _grants.get(sessionId)?.refs.flatMap(r => r.alias ? [r.ref, r.alias] : [r.ref]) ?? []
  const rm = (_remote.get(sessionId)?.refs ?? []).filter(r => r.grantId && !isRefused(r.grantId, r.keyId)).map(r => r.ref)
  return [...p, ...rm]
}

/**
 * VAULT.PERSONAL §8.3 — THE one place a vault value leaves the service for a process that is not a
 * page: `agentop vault ref`, run INSIDE a granted session's command at the moment it executes. Only a ref
 * the session was granted; every use audited as the act (never the value).
 */
export async function useRef(sessionId: string, ref: string, ctx: UseContext = { command: null, harness: 'legacy' }): Promise<{ ok: true; value: string } | { ok: false; code: UseCode }> { return authorizeUse(sessionId, ref, ctx) }

/** The cached scrubber for a session, if it is granted and warm — the synchronous paths (a terminal frame) use this. */
export function scrubSync(sessionId: string, text: string): string {
  if (!text) return text
  const s = _scrubbers.get(sessionId), m = _maskScrubbers.get(sessionId)
  const once = s ? s.scrub(text).text : text
  return m ? m.scrub(once).text : once
}
/** Warm a granted session's scrubber (called when the grant is made, so the synchronous paths have it). */
export async function warmScrubber(sessionId: string): Promise<void> { await scrubFor(sessionId, ' ') }

/**
 * Every string inside a served value (chat turns: text, tool names, tool inputs and outputs, anything a
 * reader added) through the session's scrubber. Untouched — same object, no work — for a session with
 * no grant. Used where a copy LEAVES agentop: the chat view, the pending-prompt list, the fleet tails.
 */
export async function scrubDeep<T>(sessionId: string, value: T): Promise<T> {
  if (!scrubsSession(sessionId)) return value
  await warmScrubber(sessionId)
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return scrubSync(sessionId, v)
    if (Array.isArray(v)) return v.map(walk)
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]))
    return v
  }
  return walk(value) as T
}

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g
/**
 * A terminal line, with its colours. A value printed plainly is replaced in place; a value whose
 * characters an SGR sequence happens to split is caught on the de-coloured line, and that ONE line is
 * served without colour — losing a line's colour is the cost, never the value.
 */
export function scrubTerminalLine(sessionId: string, line: string): string {
  const direct = scrubSync(sessionId, line)
  if (direct !== line) return direct
  const plain = line.replace(ANSI, '')
  if (plain === line) return line
  const p = scrubSync(sessionId, plain)
  return p !== plain ? p : line
}

/**
 * engine-api 1.8 `vaultRefs` (VAULT.PERSONAL §8.3) — what the host hands an engine for its NATIVE
 * sessions. Grant keys are namespaced `native:<id>`; the engine passes its own session id.
 */
export const nativeVaultRefs = {
  env: (sessionId: string) => legacyNativeEnv(`native:${sessionId}`),
  use: async (sessionId: string, refs: string[], ctx: { command: string; callId: string }) => {
    const nativeSession = `native:${sessionId}`
    const initialGrant = _grants.get(nativeSession), initialRemote = _remote.get(nativeSession)
    const initialRefs = initialGrant?.refs.slice() ?? []
    const initialRemoteRefs = initialRemote?.refs.slice() ?? []
    const known = (ref: string): { name: string; env: string } | null => {
      const p = initialRefs.find(r => namesRef(r, ref))
      if (p) return p
      return initialRemoteRefs.find(r => r.ref === ref) ?? null
    }
    const displayName = (ref: string): string => {
      const name = known(ref)?.name ?? ref
      const clean = name.replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
      return clean.slice(0, 80) + (clean.length > 80 ? '…' : '')
    }
    const refusal = (ref: string, code: string) => ({ ref, code, sentence: `Não rodei: ${displayName(ref)} foi recusado.` })
    const decided = await Promise.all(refs.map(async ref => {
      const result = await authorizeUse(nativeSession, ref, { command: ctx.command, harness: 'native', callId: ctx.callId, sink: 'process' })
      return { ref, result }
    }))
    const refused: { ref: string; code: string; sentence: string }[] = []
    // The grant may have been revoked or replaced while authorizeUse awaited the vault (or the Cloud). Never
    // put a value obtained under the old grant into a command using the new grant.
    if ((!initialGrant && !initialRemote) || _grants.get(nativeSession) !== initialGrant || _remote.get(nativeSession) !== initialRemote) {
      for (const { ref, result } of decided) refused.push(refusal(ref, result.ok ? 'not-granted' : result.code))
      return { env: {}, refused }
    }
    const env: Record<string, string> = {}
    for (const { ref, result } of decided) {
      if (result.ok) {
        const grantRef = known(ref)
        if (grantRef) env[grantRef.env] = result.value
        else refused.push(refusal(ref, 'not-granted'))
      } else {
        refused.push(refusal(ref, result.code))
      }
    }
    return refused.length ? { env: {}, refused } : { env, refused }
  },
  onRevoke: (cb: (sessionId: string | '*') => void) => { _revokeListeners.add(cb); return () => { _revokeListeners.delete(cb) } },
  scrub: (sessionId: string, text: string) => scrubFor(`native:${sessionId}`, text),
}

// ── the Cloud seam for the organization/workspace vault (CLOUD.COFRE §6, motor slices M.1 + M.2) ─────
//
// Three calls, all as THIS machine (its DPoP-bound pairing; the workspace is the pairing's, never a body's):
//   GET  /v1/vault/names               (1.18) what this machine's person may grant here — ids and names, no value.
//        not paired → `unpaired` []; 401 / pairing refused → `no-access` [] (NOT an error); anything else →
//        `names-unavailable` (the personal half still works).
//   POST /v1/vault/use                 (1.17) `{grantId, keyId}` → the value sealed to this machine (HPKE).
//   POST /v1/vault/grants/:id/end      (1.19) `{reason:"session_ended"}`: the session is over. 204, idempotent;
//        404 `grant_not_found` is "already gone". NEVER `DELETE /v1/vault/grants/:id` (the person's, in the browser).
// The GRANT itself (`POST /v1/vault/grants`) is not here on purpose: it needs the account's step-up and is made
// in the browser. It lives in this module (not a file of its own) because the guard inventory admits no new
// importer of the vault's writers.

/** The paths are the contract's (`@agentistics/contract`, 1.19.0). */
export const VAULT_NAMES_PATH = PATHS.vaultNames
export const VAULT_USE_PATH = PATHS.vaultUse
/** Contract 1.19 (CV.4c): the machine closes a grant of one of its sessions. Never `DELETE /v1/vault/grants/:id`. */
export const vaultGrantEndPath = (grantId: string) => PATHS.vaultGrantEnd.replace('{grantId}', grantId)

export type VaultNamesResult =
  // `locked` is the vault-sealed fallback only. A temporarily refused OS keychain waits; a lost one reconnects.
  | { ok: true; state: 'cloud' | 'unpaired' | 'no-access' | 'locked' | 'keyring-waiting' | 'reconnect'; keys: RemoteVaultName[]; cloudUrl?: string }
  | { ok: false; code: 'names-unavailable' }
/**
 * One `POST /v1/vault/use`, opened. `revoked` (410), `not-found` (404) and `grant-ended` (403 `grant_ended`) are
 * about the whole GRANT; `not-released` (403) and `version-refused` (409 `vault_version_refused`, "not retried")
 * about this key under it; `signed-out` is a machine the Cloud no longer accepts; `unavailable` is anything that
 * may work later (429, 503, a delivery that did not open, the network).
 */
export type VaultUseResult =
  | { ok: true; value: string; version: number; leaseUntilMs: number }
  | { ok: false; code: VaultUseRefusal; /** No answer the Cloud audits: network, timeout, 429 or 5xx. */ offline?: boolean }
/** Why a use did not deliver. Not notification codes: they never reach a person as such. */
export type VaultUseRefusal = 'revoked' | 'not-found' | 'grant-ended' | 'not-released' | 'version-refused' | 'signed-out' | 'unavailable'
const useFail = (refusal: VaultUseRefusal, offline?: boolean): VaultUseResult => ({ ok: false, code: refusal, ...(offline ? { offline } : {}) })

export interface VaultCloudClient {
  names(): Promise<VaultNamesResult>
  /** `POST /v1/vault/use` for a session's grant (absent on a client that cannot: the use is `unavailable`). */
  use?(ask: { sessionId: string; grantId: string; keyId: string }): Promise<VaultUseResult>
  /**
   * `POST /v1/vault/grants/:id/end`: `ended` (204), `not-found` (404, already gone), `rejected` (a final 4xx: the
   * request itself is wrong, so asking again changes nothing), `failed` (try again later).
   */
  end?(grantId: string): Promise<'ended' | 'not-found' | 'rejected' | 'failed'>
  /** RN.6c: the paired machine and its DPoP-bound client, for the copy of a personal key (cloud-copy.ts); null = not paired. */
  machine?(): Promise<import('./cloud-copy').CopyMachine | null>
  /** CLOUD.U13b: the sealed store and the paired machine, for the audit outbox (absent: nothing is queued). */
  audit?(): Promise<AuditSeam>
}

/** A 4xx the Cloud will answer the same way every time (401 re-pairs, 408/425/429 are transient). */
export const endIsFinal = (status: number): boolean => status >= 400 && status < 500 && ![401, 408, 425, 429].includes(status)

/** The answer of one `GET /v1/vault/names` → the result. Pure: the status rules are tested without a network. */
export function namesFromResponse(status: number, body: unknown): VaultNamesResult {
  if (status === 401) return { ok: true, state: 'no-access', keys: [] }
  if (status !== 200 || !body || typeof body !== 'object' || !Array.isArray((body as { keys?: unknown }).keys)) return { ok: false, code: 'names-unavailable' }
  return { ok: true, state: 'cloud', keys: parseVaultNames(body) }
}

/** The status of one `POST /v1/vault/use` that did not deliver → what it means here. Pure. */
export function useRefusalOf(status: number, error?: unknown): VaultUseRefusal {
  if (status === 410) return 'revoked'
  if (status === 404) return 'not-found'
  if (status === 403) return error === 'grant_ended' ? 'grant-ended' : 'not-released'
  if (status === 409 && error === 'vault_version_refused') return 'version-refused'
  if (status === 401) return 'signed-out'
  return 'unavailable'
}

/** The real client: the machine's own DPoP-bound pairing (cloud/client.ts); the workspace is the pairing's. */
export function machineVaultCloud(deps: { fetch?: (req: Request) => Promise<Response>; now?: () => number; store?: import('../cloud/identity').SealedStore; machineKey?: () => CloudMachineKey } = {}): VaultCloudClient {
  const now = deps.now ?? (() => Date.now())
  type Client = InstanceType<typeof import('../cloud/client').MachineClient>
  let cached: { key: string; client: Client } | null = null
  /** The pairing, the identity and a client for it — one client per pairing, so its access token is reused. */
  async function paired() {
    const [{ cloudSealedStore }, { loadCredential, loadOrCreateIdentity }, { MachineClient }] = await Promise.all([
      import('./ops'), import('../cloud/identity'), import('../cloud/client'),
    ])
    const store = deps.store ?? cloudSealedStore()
    const credential = await loadCredential(store)
    if (!credential) return null
    const key = `${credential.cloudUrl}\0${credential.machineId}\0${credential.workspaceId}`
    if (cached?.key !== key) cached = { key, client: new MachineClient({ cloudUrl: credential.cloudUrl, store, ...(deps.fetch ? { fetch: deps.fetch } : {}) }) }
    return { credential, store, client: cached.client, identity: () => loadOrCreateIdentity(store) }
  }
  const isPairingRequired = async (e: unknown) => e instanceof (await import('../cloud/client')).PairingRequiredError
  return {
    async names() {
      let p
      try { p = await paired() } catch (e) {
        // Classify only a refused credential read: a successful pre-confirmation legacy fallback still works.
        // `look` never creates/replaces a key, and only closed states leave this boundary (no protector diagnostics).
        if (e instanceof VaultRefusalError) {
          const mk = deps.machineKey?.() ?? (await import('./machine-secrets-host')).cloudMachineKey()
          const { state } = await mk.look()
          if (state === 'unavailable' || state === 'denied') return { ok: true, state: 'keyring-waiting', keys: [] }
          if (state === 'lost' || e.code === 'wrong-machine' || e.code === 'protector-lost') return { ok: true, state: 'reconnect', keys: [] }
          // Whatever the key's state, a credential only the locked vault can open (fallback D, a pending migration
          // or a newer legacy copy) is answered by unlocking: `locked`, after the key's own failures are ruled out.
          if (e.code === 'locked' || e.code === 'auto-locked' || e.code === 'presence-required') return { ok: true, state: 'locked', keys: [] }
        }
        return { ok: false, code: 'names-unavailable' }
      }
      if (!p) return { ok: true, state: 'unpaired', keys: [] }
      try {
        const res = await p.client.request(VAULT_NAMES_PATH)
        const body: unknown = res.status === 200 ? await readCappedJson(res, VAULT_REPLY_MAX) ?? null : null
        const out = namesFromResponse(res.status, body)
        if (out.ok && out.state === 'cloud') void audit.noteNames(out.keys)
        // M.3: where the person's own Cloud session does what a machine may not (create, release, grant).
        return out.ok && out.state === 'cloud' ? { ...out, cloudUrl: p.credential.cloudUrl } : out
      } catch (e) {
        if (await isPairingRequired(e)) return { ok: true, state: 'no-access', keys: [] }
        return { ok: false, code: 'names-unavailable' }
      }
    },
    async use(ask) {
      let p
      try { p = await paired() } catch { return useFail('unavailable') }
      if (!p) return { ok: false, code: 'signed-out' }
      let res: Response
      try {
        res = await p.client.request(VAULT_USE_PATH, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ grantId: ask.grantId, keyId: ask.keyId }) })
      } catch (e) {
        if (await isPairingRequired(e)) return { ok: false, code: 'signed-out' }
        // The token refresh got an answer the Cloud audits nothing of either: only 429/5xx count as "no answer".
        const { CloudError } = await import('../cloud/client')
        const offline = e instanceof CloudError ? e.status === 429 || e.status >= 500 : true
        return useFail('unavailable', offline)
      }
      try {
        if (res.status !== 200) {
          const refusal = (await readCappedJson(res, VAULT_REPLY_MAX).catch(() => null)) as { error?: unknown } | null
          const code = useRefusalOf(res.status, refusal?.error)
          return { ok: false, code, ...(res.status === 429 || res.status >= 500 ? { offline: true } : {}) }
        }
        const body: unknown = (await readCappedJson(res, VAULT_REPLY_MAX)) ?? null
        const identity = await p.identity()
        // The binding is REBUILT: the workspace and machine are the pairing's, the session and ids are what was asked.
        const opened = openVaultDelivery(body, { workspaceId: p.credential.workspaceId, machineId: p.credential.machineId, sessionId: ask.sessionId, grantId: ask.grantId, keyId: ask.keyId }, x25519PrivateFromPkcs8(identity.envelope.privateKey), now())
        return opened.ok ? { ok: true, value: opened.value, version: opened.version, leaseUntilMs: opened.leaseUntilMs } : useFail('unavailable')
      } catch {
        return useFail('unavailable')
      }
    },
    async machine() {
      const p = await paired()
      if (!p) return null
      const { machineId, workspaceId, cloudUrl } = p.credential
      return { machineId, workspaceId, cloudUrl, request: (path: string, init?: RequestInit) => p.client.request(path, init) }
    },
    async audit() {
      const { cloudSealedStore } = await import('./ops')
      return {
        store: deps.store ?? cloudSealedStore(),
        peer: async () => {
          const p = await paired()
          return p ? { machineId: p.credential.machineId, request: (path: string, init: RequestInit) => p.client.request(path, init) } : null
        },
      }
    },
    async end(grantId) {
      if (!CLOUD_GRANT_ID.test(grantId)) return 'not-found'
      let p
      try { p = await paired() } catch { return 'failed' }
      if (!p) return 'not-found'
      try {
        const res = await p.client.request(vaultGrantEndPath(grantId), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reason: 'session_ended' }) })
        return res.status === 204 ? 'ended' : res.status === 404 ? 'not-found' : endIsFinal(res.status) ? 'rejected' : 'failed'
      } catch (e) {
        return (await isPairingRequired(e)) ? 'not-found' : 'failed'
      }
    },
  }
}

let _vaultCloud: VaultCloudClient | null = null
export function vaultCloud(): VaultCloudClient { return _vaultCloud ?? (_vaultCloud = machineVaultCloud()) }
/** Test seam: a fake Cloud (null restores the real one). */
export function __setVaultCloudForTests(c: VaultCloudClient | null): void { _vaultCloud = c }
