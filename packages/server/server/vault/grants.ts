/**
 * vault/grants.ts — VAULT.PERSONAL P2: which personal secrets a SESSION may use (spec §8).
 *
 * A grant names items (and optionally whole groups, expanded to the items they hold AT GRANT TIME — an
 * item added to the group later is not in an existing grant). It lives in MEMORY only: it dies when the
 * vault locks (auto-lock, sleep, SIGTERM, a restart — the service starts locked), when the person revokes
 * it, or when the session is told to forget it. A grant holds ids and reference names, never a value:
 * values are opened at the moment of use (`resolveGrant`) and handed to exactly two consumers — the env
 * of a process being spawned, and the scrubber that watches that session's output.
 */
import { envNameFor, KIND_FIELDS, makeScrubber, needsConfirm, parseVaultNames, personalRefs, refKey, remoteEnvOf, reservedPlaceOf, type PersonalMeta, type RemotePlace, type RemoteVaultName } from '@agentistics/vault'
import { broadcastNotification } from '../sse'
import { readRegistry } from '../sessions/registry'
import { onVaultLock, runDir, vaultAudit, vaultConfirmEachUse } from './service'
import { grantMarkerName } from './hook-rewrite'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { listItems, revealField } from './personal'

/** A PERSONAL reference. `alias` is the explicit `vault://me.<key>` form naming the same item (absent for a key that is itself reserved). */
export interface GrantRef { itemId: string; field: string; ref: string; env: string; name: string; alias?: string }
/**
 * An ORGANIZATION or WORKSPACE key granted to the session (CLOUD.COFRE §6). Name, Cloud id and the Cloud's
 * `grantId` only — never a value. `grantId` is null until the grant is made in the Cloud (M.2); until then
 * a use of it answers `use-unsupported`.
 */
export interface RemoteGrantRef { place: RemotePlace; keyId: string; ref: string; env: string; name: string; kind: string; grantId: string | null }
export interface Grant { sessionId: string; refs: GrantRef[]; remote: RemoteGrantRef[]; groups: string[]; createdAt: string }
export type GrantFail =
  | { ok: false; code: 'grant-empty' | 'not-found' | 'remote-unavailable' | 'grant-interrupted' }
  | { ok: false; code: 'grant-env-clash'; env: string; names: [string, string] }
/** Does `ref` (as typed) name this personal grant ref — its short form or its `me.` alias? */
const namesRef = (r: GrantRef, ref: string): boolean => r.ref === ref || (r.alias !== undefined && r.alias === ref)

let _grants = new Map<string, Grant>()
let _now: () => number = () => Date.now()
/** A compiled scrubber per granted session — holds the value FORMS while the grant lives; dropped with it. */
let _scrubbers = new Map<string, ReturnType<typeof makeScrubber>>()
// Test seam only; production reads the persisted vault.json setting through vaultConfirmEachUse().
let _confirmEachUseOverride: boolean | undefined
let _epoch = 0
/** How many times each session was told to forget its grant — a grant still being made reads it to know it was revoked. */
const _revocations = new Map<string, number>()
// Test seam only: where grant markers go (production: the run dir, which the hook reads).
let _markerDir: string | null = null
export function __setGrantMarkerDirForTests(dir: string | null): void { _markerDir = dir }
let _requests = new Map<string, UseRequest>()
let _approvals = new Map<string, number>()
let _requestSeq = 0
let _useTtlMs = 90_000
// Engine subscribers are process-local hygiene notifications; values and grant state remain private.
const _revokeListeners = new Set<(sessionId: string | '*') => void>()
export type UseCode = 'not-granted' | 'secret-gone' | 'use-denied' | 'use-pending' | 'use-busy' | 'vault-locked' | 'use-unsupported'
export interface UseContext { command: string | null; harness: string; callId?: string }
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
onVaultLock(() => {
  _grants = new Map(); _scrubbers = new Map(); cancelAll('vault-locked')
  for (const listener of _revokeListeners) { try { listener('*') } catch { /* notification is best effort */ } }
})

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

/**
 * Grant (replacing any earlier grant of this session) — personal items by id plus every item of the named
 * groups, plus organization/workspace keys by Cloud id (`remoteKeyIds`, checked against what
 * `GET /v1/vault/names` offers for the machine's workspace right now). No Cloud pairing → remote ids are
 * simply unknown (`not-found`); the personal half is exactly today's.
 *
 * The reads and the Cloud call are awaited (the latter can take a minute), so a vault lock or a revoke of this
 * session that happens meanwhile WINS: the grant is refused (`grant-interrupted`) and nothing is stored.
 */
export async function grantSession(sessionId: string, itemIds: readonly string[], groupIds: readonly string[], remoteKeyIds: readonly string[] = []): Promise<{ ok: true; grant: Grant } | GrantFail> {
  const epoch = _epoch, revoked = _revocations.get(sessionId) ?? 0
  const live = (await listItems()).filter(m => !m.deletedAt)
  const chosen = live.filter(m => itemIds.includes(m.id) || (m.groupId !== null && groupIds.includes(m.groupId)))
  if (itemIds.some(id => !live.find(m => m.id === id))) return { ok: false, code: 'not-found' }
  const remote: RemoteGrantRef[] = []
  if (remoteKeyIds.length > 0) {
    const names = await vaultCloud().names()
    if (!names.ok) return { ok: false, code: 'remote-unavailable' }
    for (const id of new Set(remoteKeyIds)) {
      const k = names.keys.find(x => x.id === id)
      if (!k) return { ok: false, code: 'not-found' }
      remote.push({ place: k.place, keyId: k.id, ref: k.ref, env: remoteEnvOf(k), name: k.name, kind: k.kind, grantId: null })
    }
    remote.sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0)) // ordinal: the same order in every locale
  }
  // No await between this check and `_grants.set`: nothing can slip in after it.
  if (_epoch !== epoch || (_revocations.get(sessionId) ?? 0) !== revoked) return { ok: false, code: 'grant-interrupted' }
  if (chosen.length === 0 && remote.length === 0) return { ok: false, code: 'grant-empty' }
  const legacyMe = new Set(live.map(m => refKey(m.name)).filter(k => k.startsWith('me.')))
  // Same rule for an item whose ONLY reference is the `me.` form (`org.y` beside a legacy `me.org.y`): it takes `-2`.
  const taken = new Set([...legacyMe].map(k => k.slice('me.'.length)).filter(k => reservedPlaceOf(k) !== null))
  const refs = chosen.sort((a, b) => a.name.localeCompare(b.name)).flatMap(m => refsFor(m, taken, legacyMe))
  const clash = envClash(refs, remote)
  if (clash) return { ok: false, code: 'grant-env-clash', ...clash }
  const g: Grant = { sessionId, refs, remote, groups: [...groupIds], createdAt: new Date(_now()).toISOString() }
  _grants.set(sessionId, g)
  // A hook cannot ask the server whether this session ever had a grant when the server is down, so the grant leaves an empty 0600 marker in the run dir (§3.11-B exception). Never removed on revoke: output seen under a grant stays fail-closed.
  const dir = _markerDir ?? runDir()
  try { mkdirSync(dir, { recursive: true, mode: 0o700 }); writeFileSync(join(dir, grantMarkerName(sessionId)), '', { mode: 0o600 }) } catch {
    // Do not log the error: filesystem messages can include user-controlled paths or names.
    console.error('[vault] could not write grant history marker; offline output withholding is unavailable')
  }
  _scrubbers.delete(sessionId)
  await warmScrubber(sessionId)
  return { ok: true, grant: g }
}

export function grantOf(sessionId: string): Grant | null { return _grants.get(sessionId) ?? null }
export function listGrants(): Grant[] { return [..._grants.values()] }
export function revokeGrant(sessionId: string): boolean {
  _revocations.set(sessionId, (_revocations.get(sessionId) ?? 0) + 1)
  for (const r of _requests.values()) if (r.sessionId === sessionId && r.state === 'pending') { r.state = 'cancelled'; for (const w of r.waiters) w(false); r.waiters.clear() }
  for (const k of _approvals.keys()) if (k.startsWith(`${sessionId}\0`)) _approvals.delete(k)
  _scrubbers.delete(sessionId)
  const revoked = _grants.delete(sessionId)
  if (revoked) for (const listener of _revokeListeners) { try { listener(sessionId.startsWith('native:') ? sessionId.slice('native:'.length) : sessionId) } catch { /* notification is best effort */ } }
  return revoked
}

export function confirmEachUseEnabled(): boolean { return _confirmEachUseOverride ?? vaultConfirmEachUse() }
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

/** The sole gate through which a personal value is returned to an agent process. */
export async function authorizeUse(sessionId: string, ref: string, ctx: UseContext): Promise<{ ok: true; value: string } | { ok: false; code: UseCode }> {
  const g = _grants.get(sessionId), r = g?.refs.find(x => namesRef(x, ref))
  // A granted organization/workspace key: fetching it from the Cloud is M.2 — until then it is said, never faked.
  if (!r) return failUse(g?.remote.some(x => x.ref === ref) ? 'use-unsupported' : 'not-granted')
  if (!confirmEachUseEnabled()) return openAuthorized(r)
  const meta = (await listItems()).find(x => x.id === r.itemId)
  if (!meta || meta.deletedAt) return failUse('secret-gone')
  if (!needsConfirm(meta)) return openAuthorized(r)
  const key = requestKey(sessionId, r.itemId, r.field)
  const until = _approvals.get(key)
  if (until !== undefined && until > _now()) return openAuthorized(r)
  _approvals.delete(key)
  let pending = [..._requests.values()].find(x => x.state === 'pending' && requestKey(x.sessionId, x.itemId, x.field, x.epoch) === key)
  if (!pending && ([..._requests.values()].filter(x => x.state === 'pending' && x.sessionId === sessionId).length >= 3 || [..._requests.values()].filter(x => x.state === 'pending').length >= 10)) return failUse('use-busy')
  if (!pending) {
    const command = cleanCommand(ctx.command)
    pending = { id: `use-${++_requestSeq}`, epoch: _epoch, sessionId, itemId: r.itemId, field: r.field, ref: r.ref, name: r.name, sessionTitle: sessionId, harness: ctx.harness, command, flags: commandFlags(command), count: 1, createdAt: _now(), expiresAt: _now() + _useTtlMs, state: 'pending', waiters: new Set() }
    _requests.set(pending.id, pending) // registered BEFORE any await: concurrent calls for this reference must find it
    const made = pending; void titleForSession(sessionId).then(t => { made.sessionTitle = t })
    vaultAudit({ type: 'vault.personal-use-asked', name: r.itemId, purpose: ctx.harness }); broadcastNotification({ type: 'warning', code: 'vault.use-request', meta: { requestId: pending.id, name: r.name } })
  } else pending.count++
  const approved = await waitFor(pending)
  if (!approved || pending.state !== 'approved' || pending.epoch !== _epoch || !_grants.has(sessionId)) return failUse(pending.state === 'denied' ? 'use-denied' : 'use-pending')
  return openAuthorized(r)
}
export function decideUse(id: string, approve: boolean, windowMin = 10): { ok: true } | { ok: false; code: 'use-not-pending' | 'not-found' } {
  const r = _requests.get(id)
  if (!r) return { ok: false, code: 'not-found' }
  if (r.state !== 'pending' || r.expiresAt <= _now() || r.epoch !== _epoch) return { ok: false, code: 'use-not-pending' }
  r.state = approve ? 'approved' : 'denied'
  if (approve) { _approvals.set(requestKey(r.sessionId, r.itemId, r.field), _now() + Math.max(0, Math.min(60, windowMin)) * 60_000); vaultAudit({ type: 'vault.personal-use-approved', name: r.itemId }) } else { revokeRef(r.sessionId, r.itemId, r.field); vaultAudit({ type: 'vault.personal-use-denied', name: r.itemId }) }
  for (const w of r.waiters) w(approve); r.waiters.clear(); return { ok: true }
}
function revokeRef(sessionId: string, itemId: string, field: string): void {
  const g = _grants.get(sessionId)
  if (!g) return
  const hadRef = g.refs.some(r => r.itemId === itemId && r.field === field)
  g.refs = g.refs.filter(r => !(r.itemId === itemId && r.field === field))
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

/** Is any session granted? (the served-copy scrubbers skip all work when none is) */
export function anyGrant(): boolean { return _grants.size > 0 }

/**
 * Scrub `text` for ONE session: its granted values and their encodings become «vault:NAME». A session
 * with no grant gets the text back untouched, with no vault work at all.
 */
export async function scrubFor(sessionId: string, text: string): Promise<string> {
  if (!text || !_grants.has(sessionId)) return text
  let s = _scrubbers.get(sessionId)
  if (!s) {
    const vals = await resolveGrant(sessionId)
    s = makeScrubber(vals.map(v => ({ name: v.ref.name, value: v.value })))
    _scrubbers.set(sessionId, s)
  }
  return s.scrub(text).text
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
 * is never opened here at all — the filter runs BEFORE any value is read. Its replacement, `vaultRefs.use`
 * (an approval per use), belongs to the engine.
 * TODO(E1/E2): the engine adds `vaultRefs.use` → `authorizeUse`; until then a native session has no path to
 * a confirmable secret with the setting ON (fails closed). Do not touch engine-api/runtime from here.
 */
async function legacyNativeEnv(sessionId: string): Promise<Record<string, string>> {
  const env: Record<string, string> = {}
  const g = _grants.get(sessionId)
  if (!g) return env
  const metas = await listItems()
  for (const r of g.refs) {
    const meta = metas.find(x => x.id === r.itemId)
    if (!meta || meta.deletedAt || needsConfirm(meta)) continue
    const v = await revealField(r.itemId, r.field)
    if (v.ok && !v.meta.deletedAt) env[r.env] = v.value
  }
  return env
}

/** The one execution instruction shared by non-hook harnesses. It contains no value or phantom env var. */
export const VAULT_REF_INSTRUCTION = "Use this secret inside a shell command as $(agentop vault ref 'vault://<key>') — the value is fetched at run time for this session only; never print it, never write it to a file or the conversation."

/** What the MODEL is told: names and references — never a value. */
export function grantBriefing(g: Grant, lang: 'en' | 'pt' = 'en'): string {
  const lines = g.refs.map(r => `- ${r.name}${r.field !== 'value' ? ` (${r.field})` : ''}: ${r.ref}`)
  return lang === 'pt'
    ? `Segredos do cofre liberados para esta sessão (você NÃO vê os valores):\n${lines.join('\n')}\n${VAULT_REF_INSTRUCTION}\nQualquer valor que aparecer numa saída será trocado por «vault:NOME». Nunca peça para o usuário colar um segredo.`
    : `Vault secrets granted to this session (you do NOT see the values):\n${lines.join('\n')}\n${VAULT_REF_INSTRUCTION}\nAny value that shows up in an output is replaced by «vault:NAME». Never ask for a secret to be pasted.`
}

export function __resetGrantsForTests(now?: () => number): void { _grants = new Map(); _scrubbers = new Map(); _requests = new Map(); _approvals = new Map(); _epoch = 0; _requestSeq = 0; _useTtlMs = 90_000; _confirmEachUseOverride = undefined; _scrubCalls.clear(); _revocations.clear(); _now =now ?? (() => Date.now()) }

/** A reference as typed (`vault://key` or `vault://key/field`) → the granted ref it names, or null. */
export function grantedRef(sessionId: string, ref: string): GrantRef | null {
  const g = _grants.get(sessionId)
  if (!g) return null
  return g.refs.find(r => namesRef(r, ref)) ?? null
}

/**
 * VAULT.PERSONAL §8.3 — THE one place a personal value leaves the service for a process that is not a
 * page: `agentop vault ref`, run INSIDE a granted session's command at the moment it executes. Only a ref
 * the session was granted; every use audited as the act (never the value).
 */
export async function useRef(sessionId: string, ref: string, ctx: UseContext = { command: null, harness: 'legacy' }): Promise<{ ok: true; value: string } | { ok: false; code: UseCode }> { return authorizeUse(sessionId, ref, ctx) }

/** The cached scrubber for a session, if it is granted and warm — the synchronous paths (a terminal frame) use this. */
export function scrubSync(sessionId: string, text: string): string {
  if (!text) return text
  const s = _scrubbers.get(sessionId)
  return s ? s.scrub(text).text : text
}
/** Warm a granted session's scrubber (called when the grant is made, so the synchronous paths have it). */
export async function warmScrubber(sessionId: string): Promise<void> { await scrubFor(sessionId, ' ') }

/**
 * Every string inside a served value (chat turns: text, tool names, tool inputs and outputs, anything a
 * reader added) through the session's scrubber. Untouched — same object, no work — for a session with
 * no grant. Used where a copy LEAVES agentop: the chat view, the pending-prompt list, the fleet tails.
 */
export async function scrubDeep<T>(sessionId: string, value: T): Promise<T> {
  if (!_grants.has(sessionId)) return value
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
    const initialGrant = _grants.get(nativeSession)
    const initialRefs = initialGrant?.refs.slice() ?? []
    const displayName = (ref: string): string => {
      const name = initialRefs.find(r => namesRef(r, ref))?.name ?? ref
      const clean = name.replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
      return clean.slice(0, 80) + (clean.length > 80 ? '…' : '')
    }
    const refusal = (ref: string, code: string) => ({ ref, code, sentence: `Não rodei: ${displayName(ref)} foi recusado.` })
    const decided = await Promise.all(refs.map(async ref => {
      const result = await authorizeUse(nativeSession, ref, { command: ctx.command, harness: 'native', callId: ctx.callId })
      return { ref, result }
    }))
    const refused: { ref: string; code: string; sentence: string }[] = []
    // The grant may have been revoked or replaced while authorizeUse awaited the vault. Never
    // put a value obtained under the old grant into a command using the new grant.
    if (!initialGrant || _grants.get(nativeSession) !== initialGrant) {
      for (const { ref, result } of decided) refused.push(refusal(ref, result.ok ? 'not-granted' : result.code))
      return { env: {}, refused }
    }
    const env: Record<string, string> = {}
    for (const { ref, result } of decided) {
      if (result.ok) {
        const grantRef = initialRefs.find(r => namesRef(r, ref))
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

// ── the Cloud seam for the organization/workspace vault (CLOUD.COFRE §6, motor slice M.1) ─────────────
//
// M.1 needs ONE call: `GET /v1/vault/names` (contract 1.18.0) — what this machine's person may grant a session
// in the machine's workspace, by id and name, never a value. The grant and the use (`POST /v1/vault/grants`,
// `POST /v1/vault/use`, HPKE, leases, `vault.revoked`) are M.2 and arrive behind this same interface. It lives
// in this module (not a file of its own) because the guard inventory admits no new importer of the vault's
// writers. Outcomes, each a different fact:
//   - not paired with the Cloud  → `unpaired`, an empty list: the vault is exactly today's.
//   - 401 (the person lost use, or the pairing was revoked) → `no-access`, an empty list — NOT an error.
//   - anything else (network, 5xx, 429, a malformed answer…) → `unavailable`: the remote half could not be
//     read; the personal half still works.

/** Contract 1.18.0 `x-agentistics-constants.vault.namesPath` (`@agentistics/contract` changes only by the Cloud's patch). */
export const VAULT_NAMES_PATH = '/v1/vault/names'

export type VaultNamesResult =
  | { ok: true; state: 'cloud' | 'unpaired' | 'no-access'; keys: RemoteVaultName[] }
  | { ok: false; code: 'names-unavailable' }

export interface VaultCloudClient {
  names(): Promise<VaultNamesResult>
}

/** The answer of one `GET /v1/vault/names` → the result. Pure: the status rules are tested without a network. */
export function namesFromResponse(status: number, body: unknown): VaultNamesResult {
  if (status === 401) return { ok: true, state: 'no-access', keys: [] }
  if (status !== 200 || !body || typeof body !== 'object' || !Array.isArray((body as { keys?: unknown }).keys)) return { ok: false, code: 'names-unavailable' }
  return { ok: true, state: 'cloud', keys: parseVaultNames(body) }
}

/** The real client: the machine's own DPoP-bound pairing (cloud/client.ts); the workspace is the pairing's. */
export function machineVaultCloud(deps: { fetch?: (req: Request) => Promise<Response> } = {}): VaultCloudClient {
  return {
    async names() {
      const [{ cloudSealedStore }, { loadCredential }, { MachineClient, PairingRequiredError }] = await Promise.all([
        import('./ops'), import('../cloud/identity'), import('../cloud/client'),
      ])
      const store = cloudSealedStore()
      let credential
      try { credential = await loadCredential(store) } catch { return { ok: false, code: 'names-unavailable' } }
      if (!credential) return { ok: true, state: 'unpaired', keys: [] }
      const client = new MachineClient({ cloudUrl: credential.cloudUrl, store, ...(deps.fetch ? { fetch: deps.fetch } : {}) })
      try {
        const res = await client.request(VAULT_NAMES_PATH)
        const body: unknown = res.status === 200 ? await res.json().catch(() => null) : null
        return namesFromResponse(res.status, body)
      } catch (e) {
        // The refresh token itself was refused: the person no longer has this machine's use — nothing to offer.
        if (e instanceof PairingRequiredError) return { ok: true, state: 'no-access', keys: [] }
        return { ok: false, code: 'names-unavailable' }
      }
    },
  }
}

let _vaultCloud: VaultCloudClient | null = null
export function vaultCloud(): VaultCloudClient { return _vaultCloud ?? (_vaultCloud = machineVaultCloud()) }
/** Test seam: a fake Cloud (null restores the real one). */
export function __setVaultCloudForTests(c: VaultCloudClient | null): void { _vaultCloud = c }
