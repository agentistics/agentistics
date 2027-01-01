/**
 * vault/personal-http.ts — `/api/vault/personal*` (VAULT.PERSONAL P1). Called by http.ts, and answers
 * ONLY through the `reply` it is handed — the module's one JSON exit, which runs the page filter — so a
 * route here cannot bypass it. Every route goes through the gate first (gate.ts §3 rows); the store
 * (personal.ts) holds no rule. Exactly ONE route returns a value: `reveal`. The lint in
 * `personal.test.ts` seals a marker and drives every route to prove it.
 */
import { readJsonLimited } from '../limits'
import { GROUP_ID, ITEM_ID, KIND_FIELDS, PERSONAL_KINDS, RESERVED_NAME_SENTENCE, TYPE_ID, isUseOnly, originMatchesRp, needsConfirm, validGroupName, validateInput, type PersonalKind } from '@agentistics/vault'
import * as gate from './gate'
import * as store from './personal'
import * as mobile from './mobile'
import * as phone from './phone'
import * as grants from './grants'
import * as grantRequests from './grant-requests'
import { vaultAudit, vaultLang } from './service'
import { informationalSecure } from './request-origin'
import { cloudLaunched } from '../cloud/launch'
import { proxyCallerRefusal } from '../cloud/proxy'
import type { CallerVerdict } from '../browser/browser-caller'
import { INTENT_UUID } from '../cloud/run-intent'
import { copyField, copyKind, copySentence, copyState, isCopyProvider, personalOwn, refusalIsNew, sendCopy, type CopyCode, type CopyMachine } from './cloud-copy'

type Reply = (r: { ok: boolean } & Record<string, unknown>, extra?: Record<string, unknown>) => Response
const PROVE_PER_REQUEST = 3

export interface PersonalHttpCtx { req: Request; path: string; url: URL; session: string; grant: string | null; loopback: boolean; reply: Reply; /** Review H2: the single-use proof from this page's own unlock reply. */ fresh?: string | null; /** Who the SOCKET says is calling (cloud/proxy.ts `socketCaller`); absent = unidentified. */ caller?: () => CallerVerdict | Promise<CallerVerdict> }

/** Large enough for a 64 KiB value or a `.env` file; still bounded and read as a stream. */
const BODY_LIMIT = 256 * 1024
/** Most secrets one batch delete may name. */
const BATCH_LIMIT = 200

/**
 * The binding a phone's gesture token carries for a batch: a short digest of the sorted ids (a token's target is
 * capped at 200 characters). FNV-1a/64 — not a secret, only a name; the token is single-use and session-bound.
 * The web page computes the same string (`batchBinding` in lib/vaultPersonal.ts; both tests pin one vector).
 */
export function batchBinding(ids: readonly string[]): string {
  let h = 0xcbf29ce484222325n
  for (const ch of [...ids].sort().join(',')) { h ^= BigInt(ch.charCodeAt(0)); h = (h * 0x100000001b3n) & 0xffffffffffffffffn }
  return `batch:${ids.length}:${h.toString(16).padStart(16, '0')}`
}

const pt = () => vaultLang() === 'pt'
const fail = (code: string, en: string, ptText: string) => ({ ok: false as const, code, sentence: pt() ? ptText : en })
const bad = () => fail('bad-request', 'Bad request.', 'Requisição inválida.')
/** CLOUD.COFRE §4: a personal name may not take `org.`, `ws.` or `me.` (the store refuses it too). */
const reservedName = () => ({ ...fail('reserved-name', RESERVED_NAME_SENTENCE.en, RESERVED_NAME_SENTENCE.pt), field: 'name' })
function storeFail(r: store.StoreFail) {
  switch (r.code) {
    case 'version-conflict': return { ...fail('version-conflict', 'This secret was changed somewhere else since you opened it. Reload and try again.', 'Este segredo foi alterado em outro lugar desde que você o abriu. Recarregue e tente de novo.'), version: r.version }
    case 'not-found': return fail('not-found', 'That secret no longer exists.', 'Esse segredo não existe mais.')
    case 'reserved-name': return reservedName()
    case 'no-import': return fail('no-import', 'That import expired (10 minutes) or belongs to another window. Choose the file again.', 'Essa importação expirou (10 minutos) ou é de outra janela. Escolha o arquivo de novo.')
    case 'import-format':
      return r.reason === 'json-nested'
        ? fail('import-format', 'This JSON has objects or lists inside it. The import takes one flat object — {"NAME": "value", …} — so flatten it (one level, text values) and try again.', 'Este JSON tem objetos ou listas dentro. A importação aceita um objeto simples — {"NOME": "valor", …} — então deixe-o em um nível só, com valores de texto, e tente de novo.')
        : r.reason === 'json-not-object'
          ? fail('import-format', 'This JSON is not an object. Use {"NAME": "value", …}.', 'Este JSON não é um objeto. Use {"NOME": "valor", …}.')
          : fail('import-format', 'That file looks like JSON but cannot be read. Check for a missing quote or comma.', 'Esse arquivo parece JSON, mas não dá para ler. Confira se falta uma aspa ou vírgula.')
    default: return fail('record-unreadable', 'That secret could not be opened on this machine.', 'Esse segredo não pôde ser aberto nesta máquina.')
  }
}
/** A remote grant entry as a reply carries it: names, ids and the variable — never a value. */
const remoteView = (rs: readonly grants.RemoteGrantRef[]) => rs.map(r => ({ ref: r.ref, env: r.env, name: r.name, place: r.place, keyId: r.keyId, grantId: r.grantId }))
const invalid = (field: string) => fail('invalid', `Check the field "${field}".`, `Confira o campo "${field}".`)

export async function handlePersonalHttp(c: PersonalHttpCtx): Promise<Response | null> {
  const { req, path, session, grant, loopback, reply } = c
  const fresh = c.fresh ?? null
  if (!path.startsWith('/api/vault/personal')) return null
  const body = async (): Promise<Record<string, unknown>> => {
    const r = await readJsonLimited<Record<string, unknown>>(req, BODY_LIMIT)
    return r.ok && r.value && typeof r.value === 'object' ? r.value : {}
  }
  const codeOf = (b: Record<string, unknown>) => (typeof b.code === 'string' && b.code.length <= 16 ? b.code : undefined)
  const ver = (x: unknown) => (typeof x === 'number' && Number.isInteger(x) && x > 0 ? x : null)
  const tokenOf = (b: Record<string, unknown>) => (typeof b.gestureToken === 'string' && b.gestureToken.length <= 64 ? b.gestureToken : undefined)
  /** `binding` names the target a phone's gesture token was minted for (§7): a token for A never acts on B. */
  const step = (action: gate.VaultAction, b: Record<string, unknown>, binding = '') =>
    gate.requireVaultStepUp(action, { grant, session, loopback, fresh, code: codeOf(b), gestureToken: tokenOf(b), binding })
  const withGrant = (g: gate.GateResult) => (g.ok && g.grant ? { grant: g.grant } : {})

  // RN.6c "copy to my workspace" (cloud-copy.ts). The person, on this computer, and nobody else: not a session,
  // not an agent's tool, not a page open elsewhere. No socket op or MCP tool reaches it.
  if (path === '/api/vault/personal/cloud-copy' && cloudLaunched()) {
    const lang = vaultLang() === 'pt' ? 'pt' : 'en'
    let verdict: CallerVerdict | null = null
    try { verdict = (await c.caller?.()) ?? null } catch { /* fail closed below */ }
    // Never by pid: a loop of new processes is still one caller. A session's id is read from its environment, which
    // it can set to anything: it counts only when it names a session this server knows is running.
    const claimed = verdict?.kind === 'session' ? verdict.managedId : null
    const known = claimed !== null && await grants.sessionKnownRunning(claimed)
    const who = !verdict ? 'none' : verdict.kind === 'session' ? (known ? `session:${claimed}` : 'session:unverified') : verdict.kind === 'unknown' ? `unknown:${verdict.reason}` : `person:${verdict.via}`
    // The local audit keeps refusals and cancels too: ids and fixed codes, never a name or a value.
    const refusedCopy = (code: string, name?: string) => {
      if (refusalIsNew(code, who, name ?? '')) vaultAudit({ type: 'vault.personal-cloud-copy-refused', purpose: code, ...(name ? { name } : {}) })
    }
    const copyFail = (code: CopyCode, name?: string) => { refusedCopy(code, name); return reply({ ok: false, code, sentence: copySentence(code, lang) }) }
    const refused = proxyCallerRefusal(verdict, lang)
    if (refused || !loopback) {
      await req.body?.cancel().catch(() => {})
      refusedCopy(refused?.code ?? 'local-only')
      return reply(refused ? { ok: false, code: refused.code, sentence: refused.sentence } : fail('local-only', 'This can only be done on this computer itself.', 'Isto só pode ser feito no próprio computador.'))
    }
    // Locked (the fallback that seals the credential in the vault) reads as not connected: unlocking comes first.
    const machine = async (): Promise<CopyMachine | null> => grants.vaultCloud().machine?.().catch(() => null) ?? null
    if (req.method === 'GET') {
      const intentId = c.url.searchParams.get('id')
      const m = await machine()
      // `personalOwn: false` is the only answer that withdraws the offer (absent = the Cloud does not say).
      if (intentId === null) return reply({ ok: true, available: m !== null && (await personalOwn(m)) !== false })
      // Only a well-formed id is ever written to the audit.
      const name = INTENT_UUID.test(intentId) ? intentId : undefined
      if (!m) return copyFail('unpaired', name)
      const r = await copyState(intentId, m)
      if (!r.ok) return copyFail(r.code, name)
      if (r.state === 'canceled') vaultAudit({ type: 'vault.personal-cloud-copy-canceled', name })
      else if (r.state === 'refused' || r.state === 'expired') refusedCopy(r.state, name)
      return reply(r)
    }
    if (req.method !== 'POST') return null
    const b = await body()
    const id = typeof b.id === 'string' ? b.id : ''
    if (!ITEM_ID.test(id) || (b.provider !== undefined && !isCopyProvider(b.provider))) return reply(bad())
    const meta = await store.latestMeta(id)
    if (!meta || meta.deletedAt) return reply(storeFail({ ok: false, code: 'not-found' }))
    const asked = copyKind(meta.kind, isCopyProvider(b.provider) ? b.provider : undefined)
    if (!asked) return copyFail('invalid_provider', id)
    const m = await machine()
    if (!m) return copyFail('unpaired', id)
    // The value leaves this computer: the copy's OWN proof (gate.requirePersonalCopy), for every secret. A "use only"
    // one goes too (leader, 2027-01-01): the person's own act, into a vault whose keys are used and never read back.
    // Its limit (Cloud rn6c-copy-intent.md §5.1): any member with `vault.use` in that workspace, not only who copied
    // the key, can grant it to a computer of their own and open it there.
    const g = await gate.requirePersonalCopy({ session, loopback })
    if (!g.ok) { refusedCopy(g.code, id); return reply(g) }
    const r = await sendCopy({ name: meta.name, ...asked }, {
      machine: m,
      readValue: () => store.revealFieldBytes(id, copyField(meta.kind), meta.version),
      onSend: intentId => vaultAudit({ type: 'vault.personal-cloud-copy-sent', name: `${id}:${intentId}` }),
    })
    if (!r.ok) return copyFail(r.code, id)
    vaultAudit({ type: 'vault.personal-cloud-copy', name: id })
    return reply(r)
  }
  // ── list: metadata only ──
  if (path === '/api/vault/personal' && req.method === 'GET') {
    const g = await step('personal-list', {})
    if (!g.ok) return reply(g)
    return reply({ ok: true, items: await store.listItems(), groups: await store.listGroups(), kinds: KIND_FIELDS, ...withGrant(g) })
  }
  if (path === '/api/vault/personal/versions' && req.method === 'GET') {
    const id = c.url.searchParams.get('id') ?? ''
    const g = await step('personal-list', {})
    if (!g.ok) return reply(g)
    const r = await store.listVersions(id)
    return reply(Array.isArray(r) ? { ok: true, versions: r } : storeFail(r))
  }
  if (path === '/api/vault/personal/mobile' && req.method === 'GET') {
    const g = await step('personal-list', {})
    if (!g.ok) return reply(g)
    return reply({ ok: true, ...(await mobile.mobileView()), loopback, secure: informationalSecure(req, c.url), ...withGrant(g) })
  }
  if (path === '/api/vault/personal/grants' && req.method === 'GET') {
    const g = await step('personal-list', {})
    if (!g.ok) return reply(g)
    return reply({ ok: true, grants: grants.listGrants().map(x => ({ sessionId: x.sessionId, createdAt: x.createdAt, refs: x.refs.map(r => ({ ref: r.ref, env: r.env, name: r.name, field: r.field })), remote: remoteView(x.remote) })), ...withGrant(g) })
  }
  // CLOUD.COFRE §6: the remote half of the grant picker — what `GET /v1/vault/names` offers for this machine's
  // workspace. Names and ids only. Not paired → `unpaired` and nothing; a 401 → `no-access` and nothing.
  if (path === '/api/vault/personal/remote-names' && req.method === 'GET') {
    const r = await grants.vaultCloud().names()
    return reply(r.ok
      ? { ok: true, state: r.state, keys: r.keys.map(k => ({ id: k.id, place: k.place, name: k.name, ref: k.ref, kind: k.kind })) }
      : { ok: true, state: 'unavailable', keys: [], sentence: pt() ? 'Não foi possível ler as chaves da organização agora. As suas continuam disponíveis.' : 'The organization keys could not be read right now. Your own are still available.' })
  }
  // COFRE.M3 (r3, §14): the organization and workspace places. The keys themselves are protected by the Cloud account
  // and its KMS. The OS-protected connection opens even with the personal vault locked; only the vault-sealed
  // fallback answers `locked`. Both name routes read names, ids and kinds, never values, so neither needs a
  // personal `step()`. Keychain waiting/reconnection states are information, not a pairing gesture.
  // `unpaired` = no Cloud login: the page stays exactly as today.
  if (path === '/api/vault/personal/places' && req.method === 'GET') {
    const r = await grants.vaultCloud().names()
    return reply(r.ok
      ? { ok: true, state: r.state, keys: r.keys.map(k => ({ id: k.id, place: k.place, name: k.name, ref: k.ref, kind: k.kind })), ...(r.cloudUrl ? { cloudUrl: r.cloudUrl } : {}) }
      : { ok: true, state: 'unavailable', keys: [], sentence: pt() ? 'Não foi possível ler as chaves da organização agora. As suas continuam disponíveis.' : 'The organization keys could not be read right now. Your own are still available.' })
  }
  // An agent's ask for references (the vault MCP tool) — what the card lists. References as typed, never a value.
  if (path === '/api/vault/personal/grant-requests' && req.method === 'GET') {
    return reply({ ok: true, requests: grantRequests.pendingGrantRequests() })
  }
  if (path === '/api/vault/personal/use-requests' && req.method === 'GET') {
    const g = await step('personal-list', {})
    if (!g.ok) return reply(g)
    return reply({ ok: true, requests: grants.pendingUseRequests().map(r => ({ ...r, waiters: undefined })) })
  }
  if (req.method !== 'POST') return null
  const b = await body()

  // COFRE.M3: an agent asks (MCP). Only a VERIFIED session may ask, and only for itself: the id is the session's
  // own proven managed id, the same id a grant binds (BAIXA-4). Asking grants nothing.
  if (path === '/api/vault/personal/grant-requests') {
    const { verifySessionIdentity } = await import('../sessions/session-identity')
    const sid = await verifySessionIdentity(b.sessionId, b.sessionToken)
    if (!sid) return reply(fail('unverified-session', 'Only a session agentistics started can ask for vault references.', 'Só uma sessão iniciada pelo agentistics pode pedir referências do cofre.'))
    const r = grantRequests.requestGrant(sid, Array.isArray(b.refs) ? b.refs : [], b.reason)
    if (!r.ok) return reply(invalid('refs'))
    return reply({ ok: true, request: r.request })
  }
  if (path === '/api/vault/personal/grant-requests/settle') {
    // Answering the card only REDUCES what is pending: an authenticated session is enough.
    return reply({ ok: true, settled: grantRequests.settleGrantRequest(typeof b.id === 'string' ? b.id : '') })
  }

  // One request, one reference, one human gesture. Approval never accepts an authenticator code.
  // The card's Approve click: the computer's gesture is raised here and answered with a proof bound to THIS request.
  const useProve = path.match(/^\/api\/vault\/personal\/use\/([^/]+)\/prove$/)
  if (useProve) {
    if (!grants.pendingUseRequests().some(x => x.id === useProve[1])) return reply(fail('not-found', 'That use request no longer exists.', 'Esse pedido de uso não existe mais.'))
    // At most 3 Hello prompts per request: a looping caller must not wear the person down into approving.
    if (!grants.noteProveAttempt(useProve[1]!, PROVE_PER_REQUEST)) return reply(fail('prove-limit', 'Too many confirmation prompts for this request. Deny it or wait for it to expire.', 'Pedidos de confirmação demais para este uso. Negue-o ou espere expirar.'))
    const p = await gate.proveUseApproval({ session, loopback, id: useProve[1]! })
    return reply(p)
  }
  const useDecision = path.match(/^\/api\/vault\/personal\/use\/([^/]+)\/(approve|deny)$/)
  if (useDecision) {
    // Approving is the one act that opens a value: it needs the presence gesture. DENYING only closes
    // (spec §3.5) — an authenticated session is enough, so the owner can always say no without the device.
    if (useDecision[2] === 'approve') {
      // Its own gate (spec §3.3): a presence proof born from the card, or a phone's single-use token — never a code or a read grant.
      const g = await gate.requireUseApproval({ session, loopback, id: useDecision[1]!, fresh, gestureToken: tokenOf(b) })
      if (!g.ok) return reply(g)
    } else {
      const g = await step('personal-list', b)
      if (!g.ok) return reply(g)
    }
    const r = grants.decideUse(useDecision[1]!, useDecision[2] === 'approve')
    return reply(r.ok ? { ok: true } : fail(r.code, r.code === 'not-found' ? 'That use request no longer exists.' : 'That use request is no longer pending.', r.code === 'not-found' ? 'Esse pedido de uso não existe mais.' : 'Esse pedido de uso não está mais pendente.'))
  }

  if (path === '/api/vault/personal') {
    const v = validateInput(b.item, { requireFields: true })
    if (!v.ok) return reply(invalid(v.field))
    // Refused BEFORE any gesture is asked: a name that can never be stored must not cost a Hello.
    if (store.refusesName(v.value.name)) return reply(reservedName())
    const g = await step('personal-create', b)
    if (!g.ok) return reply(g)
    // Review M2: a secret born with "Sempre confirmar" OFF is the same act as turning it off later — it
    // costs the gesture once (personalText's "Turning it off needs Hello once"), never nothing.
    if (v.value.confirmEach === false) {
      const e = await step('personal-edit', b, 'new')
      if (!e.ok) return reply(e)
    }
    const r = await store.createItem(v.value)
    vaultAudit({ type: 'vault.personal-create', name: r.meta.id })
    return reply({ ok: true, meta: r.meta, ...withGrant(g) })
  }
  if (path === '/api/vault/personal/edit') {
    const id = typeof b.id === 'string' ? b.id : '', ev = ver(b.expectedVersion)
    const v = validateInput(b.item, { requireFields: false })
    if (!ITEM_ID.test(id) || !ev) return reply(bad())
    if (!v.ok) return reply(invalid(v.field))
    const g = await step('personal-edit', b, id)
    if (!g.ok) return reply(g)
    const r = await store.editItem(id, ev, v.value)
    if (!r.ok) return reply(storeFail(r))
    vaultAudit({ type: 'vault.personal-edit', name: id })
    return reply({ ok: true, meta: r.meta, ...withGrant(g) })
  }
  if (path === '/api/vault/personal/reveal') {
    // THE value route. The gesture every time (gate.requirePersonalReveal); the act is audited, never the value.
    const id = typeof b.id === 'string' ? b.id : '', field = typeof b.field === 'string' ? b.field : ''
    const version = b.version === undefined ? undefined : ver(b.version)
    if (!ITEM_ID.test(id) || !field || version === null) return reply(bad())
    const meta = await store.latestMeta(id)
    // "Só uso" (VAULT.UX-R2 item 11): sealed write-only — refused BEFORE any gesture is asked, for every
    // version (the newest record decides; sealing is irreversible), and audited as the refused attempt.
    if (meta && isUseOnly(meta)) {
      vaultAudit({ type: 'vault.personal-reveal-refused', name: id })
      return reply(fail('use-only',
        'This secret is "use only": sessions and providers can use it, but nobody can see or copy the value — not even you. To change it, use "Replace value".',
        'Este segredo é "só uso": sessões e provedores podem usá-lo, mas ninguém pode ver ou copiar o valor — nem você. Para trocá-lo, use "Substituir valor".'))
    }
    const g = await gate.requirePersonalReveal({ grant, session, loopback, fresh, code: codeOf(b), gestureToken: tokenOf(b), binding: `${id}:${field}` }, { confirm: meta ? needsConfirm(meta) : true })
    if (!g.ok) return reply(g)
    const r = await store.revealField(id, field, version)
    if (!r.ok) return reply(storeFail(r))
    vaultAudit({ type: 'vault.personal-reveal', name: id })
    return reply({ ok: true, value: r.value, field, version: r.meta.version })
  }
  for (const [route, action, run, audit] of [
    ['/api/vault/personal/trash', 'personal-trash', store.trashItem, 'vault.personal-trash'],
    ['/api/vault/personal/restore', 'personal-restore', store.restoreItem, 'vault.personal-restore'],
  ] as const) {
    if (path !== route) continue
    const id = typeof b.id === 'string' ? b.id : '', ev = ver(b.expectedVersion)
    if (!ITEM_ID.test(id) || !ev) return reply(bad())
    const g = await step(action, b, id)
    if (!g.ok) return reply(g)
    const r = await run(id, ev)
    if (!r.ok) return reply(storeFail(r))
    vaultAudit({ type: audit, name: id })
    return reply({ ok: true, meta: r.meta, ...withGrant(g) })
  }
  if (path === '/api/vault/personal/trash-batch') {
    // Deleting N secrets is ONE act: the proof 'personal-trash' asks is asked ONCE for the whole batch (a phone's
    // token is bound to the batch's digest), then each item is trashed on its own and reported on its own — one
    // stale version never aborts the rest.
    const raw = Array.isArray(b.items) ? b.items : []
    const items: { id: string; ev: number }[] = []
    for (const x of raw) {
      const o = x && typeof x === 'object' ? x as Record<string, unknown> : {}
      const id = typeof o.id === 'string' ? o.id : '', ev = ver(o.expectedVersion)
      if (!ITEM_ID.test(id) || !ev) return reply(bad())
      items.push({ id, ev })
    }
    if (items.length === 0 || items.length > BATCH_LIMIT || new Set(items.map(i => i.id)).size !== items.length) return reply(bad())
    const g = await step('personal-trash', b, batchBinding(items.map(i => i.id)))
    if (!g.ok) return reply(g)
    const results: Record<string, unknown>[] = []
    for (const it of items) {
      const r = await store.trashItem(it.id, it.ev)
      if (!r.ok) { const f = storeFail(r); results.push({ id: it.id, ok: false, code: f.code, sentence: f.sentence }); continue }
      vaultAudit({ type: 'vault.personal-trash', name: it.id })
      results.push({ id: it.id, ok: true, meta: r.meta })
    }
    return reply({ ok: true, results, ...withGrant(g) })
  }
  if (path === '/api/vault/personal/restore-version') {
    const id = typeof b.id === 'string' ? b.id : '', ev = ver(b.expectedVersion), v = ver(b.version)
    if (!ITEM_ID.test(id) || !ev || !v) return reply(bad())
    const g = await step('personal-restore-version', b, id)
    if (!g.ok) return reply(g)
    const r = await store.restoreVersion(id, v, ev)
    if (!r.ok) return reply(storeFail(r))
    vaultAudit({ type: 'vault.personal-restore-version', name: id })
    return reply({ ok: true, meta: r.meta })
  }
  if (path === '/api/vault/personal/purge') {
    const id = typeof b.id === 'string' ? b.id : ''
    if (!ITEM_ID.test(id)) return reply(bad())
    const g = await step('personal-purge', b, id)
    if (!g.ok) return reply(g)
    const r = await store.purgeItem(id)
    if (!r.ok) return reply(storeFail(r))
    vaultAudit({ type: 'vault.personal-purge', name: id })
    return reply({ ok: true })
  }
  if (path === '/api/vault/personal/move') {
    // Moving into / out of a group changes metadata only; the value is untouched.
    const id = typeof b.id === 'string' ? b.id : '', ev = ver(b.expectedVersion)
    const groupId = b.groupId === null ? null : typeof b.groupId === 'string' && GROUP_ID.test(b.groupId) ? b.groupId : undefined
    if (!ITEM_ID.test(id) || !ev || groupId === undefined) return reply(bad())
    const g = await step('personal-group-write', b)
    if (!g.ok) return reply(g)
    const r = await store.moveItem(id, ev, groupId)
    if (!r.ok) return reply(storeFail(r))
    vaultAudit({ type: 'vault.personal-group', name: id })
    return reply({ ok: true, meta: r.meta, ...withGrant(g) })
  }
  if (path === '/api/vault/personal/groups') {
    const name = validGroupName(b.name)
    if (!name) return reply(invalid('name'))
    const g = await step('personal-group-write', b)
    if (!g.ok) return reply(g)
    const r = await store.createGroup(name)
    vaultAudit({ type: 'vault.personal-group', name: r.group.id })
    return reply({ ok: true, group: r.group, ...withGrant(g) })
  }
  if (path === '/api/vault/personal/groups/rename') {
    const id = typeof b.id === 'string' ? b.id : '', ev = ver(b.expectedVersion), name = validGroupName(b.name)
    if (!GROUP_ID.test(id) || !ev) return reply(bad())
    if (!name) return reply(invalid('name'))
    const g = await step('personal-group-write', b)
    if (!g.ok) return reply(g)
    const r = await store.renameGroup(id, ev, name)
    if (!r.ok) return reply(storeFail(r))
    vaultAudit({ type: 'vault.personal-group', name: id })
    return reply({ ok: true, group: r.group, ...withGrant(g) })
  }
  if (path === '/api/vault/personal/groups/delete') {
    const id = typeof b.id === 'string' ? b.id : ''
    if (!GROUP_ID.test(id)) return reply(bad())
    const g = await step('personal-group-delete', b, id)
    if (!g.ok) return reply(g)
    const r = await store.deleteGroup(id)
    if (!r.ok) return reply(storeFail(r))
    vaultAudit({ type: 'vault.personal-group', name: id })
    return reply({ ok: true, moved: r.moved, ...withGrant(g) })
  }
  if (path === '/api/vault/personal/import/preview') {
    const text = typeof b.text === 'string' && b.text.length <= BODY_LIMIT ? b.text : null
    if (text === null) return reply(bad())
    const g = await step('personal-import-env', b)
    if (!g.ok) return reply(g)
    const r = await store.importPreview(text, session)
    b.text = ''
    if (!r.ok) return reply(storeFail(r))
    return reply({ ok: true, token: r.token, keys: r.keys, skipped: r.skipped, ...withGrant(g) })
  }
  if (path === '/api/vault/personal/import/commit') {
    const token = typeof b.token === 'string' ? b.token : ''
    const groupId = typeof b.groupId === 'string' && GROUP_ID.test(b.groupId) ? b.groupId : null
    const tags = Array.isArray(b.tags) ? b.tags.filter((t): t is string => typeof t === 'string').slice(0, 20) : []
    const choices = Array.isArray(b.choices) ? b.choices.flatMap(x => {
      const o = x as Record<string, unknown>
      if (typeof o.key !== 'string' || !['import', 'skip', 'replace', 'rename'].includes(String(o.action))) return []
      const name = typeof o.name === 'string' ? o.name.trim().slice(0, 120) : undefined
      const kind = typeof o.kind === 'string' && (PERSONAL_KINDS as readonly string[]).includes(o.kind) ? o.kind as PersonalKind : undefined
      const typeId = typeof o.typeId === 'string' && TYPE_ID.test(o.typeId) ? o.typeId : undefined
      return [{ key: o.key, action: o.action as 'import' | 'skip' | 'replace' | 'rename', ...(name ? { name } : {}), ...(kind ? { kind } : {}), ...(typeId && kind ? { typeId } : {}) }]
    }) : []
    if (!token) return reply(bad())
    const g = await step('personal-import-env', b)
    if (!g.ok) return reply(g)
    // Review M1: "replace" overwrites a stored secret's value — an edit, so it costs the edit's gesture
    // (once for the whole import). Importing new names and skipping still ask nothing more.
    if (choices.some(x => x.action === 'replace')) {
      const e = await step('personal-edit', b, 'import')
      if (!e.ok) return reply(e)
    }
    const r = await store.importCommit(token, session, choices, groupId, tags)
    if (!r.ok) return reply(storeFail(r))
    vaultAudit({ type: 'vault.personal-import' })
    return reply({ ok: true, created: r.created, replaced: r.replaced, skipped: r.skipped, ...(r.reserved.length ? { reserved: r.reserved, sentence: pt() ? RESERVED_NAME_SENTENCE.pt : RESERVED_NAME_SENTENCE.en } : {}), ...withGrant(g) })
  }

  // ── §8 grants: which secrets a session's agent may USE (never see) ──
  if (path === '/api/vault/personal/grants') {
    const sid = typeof b.sessionId === 'string' && /^[A-Za-z0-9_:-]{1,80}$/.test(b.sessionId) ? b.sessionId : ''
    const ids = Array.isArray(b.itemIds) ? b.itemIds.filter((x): x is string => typeof x === 'string' && ITEM_ID.test(x)).slice(0, 100) : []
    const gids = Array.isArray(b.groupIds) ? b.groupIds.filter((x): x is string => typeof x === 'string' && GROUP_ID.test(x)).slice(0, 50) : []
    // CLOUD.COFRE §6: organization/workspace keys by Cloud id (`vk_…`), checked against `GET /v1/vault/names`.
    const rids = Array.isArray(b.remoteKeyIds) ? b.remoteKeyIds.filter((x): x is string => typeof x === 'string' && /^vk_[A-Za-z0-9_-]{1,64}$/.test(x)).slice(0, 100) : []
    // M.2 (§6): the remote half is the grant the person made IN THE CLOUD, under the account's step-up
    // (`POST /v1/vault/grants`); this route only records its id. No id → nothing remote is granted.
    const cloudGrantId = typeof b.remoteGrantId === 'string' && grants.CLOUD_GRANT_ID.test(b.remoteGrantId) ? b.remoteGrantId : null
    if (!sid || (ids.length === 0 && gids.length === 0 && rids.length === 0)) return reply(bad())
    if (rids.length > 0 && !cloudGrantId) return reply(fail('remote-grant-required', 'Organization and workspace keys are granted in Agentistics Cloud, with your account confirmation. Nothing was granted.', 'Chaves da organização e do workspace são liberadas na Agentistics Cloud, com a confirmação da sua conta. Nada foi liberado.'))
    // Per secret: any chosen secret with "Sempre confirmar" ON (the default) asks Hello/biometrics. A remote key
    // asks nothing more here: the Cloud's step-up made its grant, and a grant id opens only what the Cloud
    // bound to this machine and this session.
    const chosen = ids.length > 0 || gids.length > 0
      ? (await store.listItems()).filter(m => !m.deletedAt && (ids.includes(m.id) || (m.groupId !== null && gids.includes(m.groupId))))
      : []
    // COFRE.M3 (r3): a grant of organization/workspace keys ONLY is not the personal vault's — the Cloud grant took the
    // account's step-up and opens only what it bound to this machine and session — so a locked personal vault does not
    // stop it. Anything personal in the request still goes through the personal gate.
    const remoteOnly = ids.length === 0 && gids.length === 0 && rids.length > 0
    const g: gate.GateResult = remoteOnly ? { ok: true } : await step(chosen.some(needsConfirm) ? 'personal-grant' : 'personal-grant-open', b, sid)
    if (!g.ok) return reply(g)
    // B7 (M.3): a grant that names no remote key keeps the organization/workspace keys this session already holds
    // (same keys, same Cloud grant id). Taking them away is `grants/revoke`, never a side effect of a personal grant.
    const carry = rids.length === 0 && cloudGrantId === null ? grants.heldRemoteHalf(sid) : null
    const r = carry
      ? await grants.grantSession(sid, ids, gids, carry.keyIds, carry.grantId, carry.refs)
      : await grants.grantSession(sid, ids, gids, rids, cloudGrantId)
    if (!r.ok) {
      if (r.code === 'remote-grant-required') return reply(fail('remote-grant-required', 'Organization and workspace keys are granted in Agentistics Cloud, with your account confirmation. Nothing was granted.', 'Chaves da organização e do workspace são liberadas na Agentistics Cloud, com a confirmação da sua conta. Nada foi liberado.'))
      if (r.code === 'grant-superseded') return reply(fail('grant-superseded', 'A newer grant for this session was started meanwhile; that one counts. Nothing was changed by this one.', 'Uma liberação mais nova para esta sessão começou enquanto isso; vale a mais nova. Esta não mudou nada.'))
      if (r.code === 'grant-env-clash') return reply({ ...fail('grant-env-clash', `"${r.names[0]}" and "${r.names[1]}" would both become ${r.env} in the session. Grant one of them.`, `"${r.names[0]}" e "${r.names[1]}" virariam a mesma variável ${r.env} na sessão. Libere só uma delas.`), env: r.env, names: r.names })
      if (r.code === 'grant-interrupted') return reply(fail('grant-interrupted', 'The vault was locked or this session\'s access was revoked while the grant was being made. Nothing was granted.', 'O cofre foi trancado ou o acesso desta sessão foi revogado enquanto a liberação era feita. Nada foi liberado.'))
      if (r.code === 'remote-locked') return reply({ ...fail('locked', 'Unlock your vault first: the Agentistics Cloud login on this computer is kept in it. Nothing was granted.', 'Destrave o seu cofre primeiro: o login da Agentistics Cloud neste computador fica guardado nele. Nada foi liberado.'), action: 'unlock' })
      if (r.code === 'remote-unavailable') return reply(fail('remote-unavailable', 'The organization keys could not be read right now. Nothing was granted; try again.', 'Não foi possível ler as chaves da organização agora. Nada foi liberado; tente de novo.'))
      return reply(fail(r.code === 'grant-empty' ? 'grant-empty' : 'not-found', 'Nothing to grant: the chosen secrets no longer exist.', 'Nada a liberar: os segredos escolhidos não existem mais.'))
    }
    for (const id of new Set(r.grant.refs.map(x => x.itemId))) vaultAudit({ type: 'vault.personal-grant', name: id })
    for (const k of r.grant.remote) vaultAudit({ type: 'vault.remote-grant', name: k.keyId, purpose: k.place })
    return reply({ ok: true, refs: r.grant.refs.map(x => ({ ref: x.ref, env: x.env, name: x.name, field: x.field })), remote: remoteView(r.grant.remote), briefing: grants.grantBriefing(r.grant, pt() ? 'pt' : 'en'), ...withGrant(g) })
  }
  if (path === '/api/vault/personal/grants/revoke') {
    const sid = typeof b.sessionId === 'string' ? b.sessionId : ''
    // Revoking only REDUCES exposure: the read grant (code once) is enough.
    const g = await step('personal-list', b)
    if (!g.ok) return reply(g)
    return reply({ ok: true, revoked: grants.revokeGrant(sid), ...withGrant(g) })
  }

  // ── backup: erase the vault's older bundles from the GitHub backup (code + gesture, fresh) ──
  if (path === '/api/vault/personal/backup/wipe-history') {
    const g = await step('personal-backup-wipe', b)
    if (!g.ok) return reply(g)
    const { wipeBundleHistoryNow } = await import('../backup/vault-bundle-github')
    const r = await wipeBundleHistoryNow(() => {})
    if (!r.ok) {
      return reply(r.reason === 'not-configured'
        ? fail('not-configured', 'This machine has no GitHub backup set up, so there is no history to erase.', 'Esta máquina não tem backup no GitHub configurado, então não há histórico para apagar.')
        : fail('wipe-failed', 'GitHub could not be reached to erase the history; nothing was deleted. Try again later.', 'Não deu para falar com o GitHub para apagar o histórico; nada foi apagado. Tente de novo mais tarde.'))
    }
    vaultAudit({ type: 'vault.bundle-wiped' })
    return reply({ ok: true, deleted: r.deleted, failed: r.failed })
  }

  // ── §7 the phone: passkeys and the opt-in code window ──
  const origin = req.headers.get('origin') ?? ''
  const rpId = c.url.hostname
  const secure = originMatchesRp(origin, rpId)
  const notSecure = () => fail('insecure-context',
    'Biometrics on this device need a secure address (https). Open Agentistics by its https address — for example with the HTTPS certificate of your Tailscale network — and try again.',
    'A digital neste aparelho precisa de um endereço seguro (https). Abra o Agentistics pelo endereço https — por exemplo com o certificado HTTPS da sua rede Tailscale — e tente de novo.')
  const desktopOnly = () => fail('desktop-only', 'Do this on the computer itself.', 'Faça isto no próprio computador.')
  if (path === '/api/vault/personal/mobile/register/begin') {
    if (!secure) return reply(notSecure())
    // VAULT.PERSONAL §10: an escalation in TWO halves on TWO devices — the phone asked with the code
    // (/api/vault/phone/enrol/request) and the computer approved it with Windows Hello. Without that
    // approval, bound to this session, there is nothing to register.
    const requestId = typeof b.requestId === 'string' ? b.requestId : ''
    const label = phone.approvalLabel(session, requestId, 'passkey')
    if (!label) return reply(fail('not-approved', 'The computer has not approved this phone yet (or the approval expired). Ask again and approve it on the computer.', 'O computador ainda não aprovou este celular (ou a aprovação expirou). Peça de novo e aprove no computador.'))
    const excludeCredentials = (await mobile.mobileView()).passkeys.filter(p => p.rpId === rpId)
      .map(p => ({ type: 'public-key' as const, id: p.id }))
    return reply({ ok: true, options: { ...mobile.beginRegistration(session, rpId, origin, label), excludeCredentials, extensions: { prf: {} } } })
  }
  if (path === '/api/vault/personal/mobile/register/finish') {
    const requestId = typeof b.requestId === 'string' ? b.requestId : ''
    if (!phone.approvalLabel(session, requestId, 'passkey')) return reply(fail('not-approved', 'The approval for this phone expired. Ask again.', 'A aprovação deste celular expirou. Peça de novo.'))
    const r = await mobile.finishRegistration(session, b)
    if (!r.ok) return reply(passkeyFail(r.code))
    vaultAudit({ type: 'vault.personal-passkey-add' })
    // The next step asks the passkey for its PRF output, which becomes this phone's way to OPEN the vault.
    return reply({ ok: true, id: r.id, prf: phone.passkeyRegistered(session, requestId, r.id, rpId, origin) })
  }
  if (path === '/api/vault/personal/mobile/assert/begin') {
    if (!secure) return reply(notSecure())
    const action = typeof b.action === 'string' ? b.action : ''
    const target = typeof b.target === 'string' ? b.target.slice(0, 200) : ''
    if (!/^(?:personal-(?:reveal|edit|trash|restore|restore-version|purge|group-delete|grant)|use-approve|extend-open)$/.test(action)) return reply(bad())
    // COFRE.DESBLOQUEIO: asking for an assertion is asking for the PROOF itself — the passkey's signature
    // (the phone's biometrics) is what mints the single-use token, bound to this action and target. It
    // used to cost the code first; with the code gone it needs only an open vault (not frozen, not in
    // recovery) and a registered passkey, exactly like keep-open always did.
    const g = await gate.prepareExtendOpenGesture()
    if (!g.ok) return reply(g)
    const r = await mobile.beginAssertion(session, `${action}:${target}`, rpId, origin)
    if (!r.ok) return reply(fail('no-passkey', 'This device has no passkey registered for the vault yet.', 'Este aparelho ainda não tem uma passkey registrada para o cofre.'))
    return reply({ ok: true, challengeId: r.challengeId, challenge: r.challenge, allowCredentials: r.allowCredentials, rpId: r.rpId, ...withGrant(g) })
  }
  if (path === '/api/vault/personal/mobile/assert/finish') {
    const r = await mobile.finishAssertion(session, b)
    if (!r.ok) return reply(passkeyFail(r.code))
    return reply({ ok: true, gestureToken: r.gestureToken })
  }
  if (path === '/api/vault/personal/mobile/passkeys/remove') {
    if (!loopback) return reply(desktopOnly())
    const id = typeof b.id === 'string' ? b.id : ''
    const g = await step('mobile-passkey-remove', b)
    if (!g.ok) return reply(g)
    if (!(await mobile.removePasskey(id))) return reply(fail('not-found', 'That passkey is not registered.', 'Essa passkey não está registrada.'))
    vaultAudit({ type: 'vault.personal-passkey-remove' })
    return reply({ ok: true })
  }
  if (path === '/api/vault/personal/mobile/code-reveal') {
    if (!loopback) return reply(desktopOnly())
    if (typeof b.enabled !== 'boolean') return reply(bad())
    // COFRE.DESBLOQUEIO (2026-11-07): there is no code any more, so "the code alone" can only be turned OFF
    // (which still clears any device key left behind by an older version).
    if (b.enabled) return reply(fail('code-retired', 'There is no authenticator code any more; a phone confirms with its biometrics (passkey).', 'Não existe mais código de autenticador; o celular confirma com a digital (passkey).'))
    const g = await step('mobile-code-reveal', b)
    if (!g.ok) return reply(g)
    await mobile.setCodeReveal(b.enabled)
    vaultAudit({ type: 'vault.personal-code-reveal' })
    return reply({ ok: true, codeReveal: b.enabled })
  }
  return null
}

/** A passkey check that failed, in words — the code names WHICH check, for the log and the tests. */
function passkeyFail(code: string) {
  if (code === 'no-challenge') return fail('passkey-expired', 'That confirmation expired (60 seconds) or was already used. Try again.', 'Essa confirmação expirou (60 segundos) ou já foi usada. Tente de novo.')
  if (code === 'counter') return fail('passkey-clone', 'This passkey answered with an old counter, which is what a copied passkey does. It was refused.', 'Esta passkey respondeu com um contador antigo, que é o que uma passkey copiada faz. Ela foi recusada.')
  if (code === 'no-verification') return fail('passkey-no-uv', 'The phone did not confirm it was you (fingerprint, face or PIN). Try again.', 'O celular não confirmou que é você (digital, rosto ou PIN). Tente de novo.')
  return { ...fail('passkey-refused', 'The phone\'s confirmation could not be verified. Nothing was opened.', 'A confirmação do celular não pôde ser verificada. Nada foi aberto.'), check: code }
}

/** For the page: the kinds and their fields (no values, no secrets). */
export const PERSONAL_KIND_LIST: readonly PersonalKind[] = Object.keys(KIND_FIELDS) as PersonalKind[]
