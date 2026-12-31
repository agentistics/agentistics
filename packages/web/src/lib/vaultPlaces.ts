/**
 * COFRE.M3 (docs/plans/2026-12-07-cofre-org-workspaces.md §2, §5, §6, §14) — the ORGANIZATION and WORKSPACE places
 * of the vault, beside the personal one, on the SAME `/vault` page. This module is the page's one door onto them
 * and holds their pure rules (the place filter, what a row may offer and why not, the grant with its B7 carry).
 *
 * Two sources, one shape (`VaultPlacesSource`):
 *   - `machineSource()` — the local app signed in to the Cloud. A machine credential opens only
 *     `GET /v1/vault/names` (the person token of contract 07 excludes `/v1/org/vault/**`), so the list is names and
 *     every write answers `in_cloud` with the Cloud's own address: the person's browser session and its step-up do it.
 *   - `cloudSource()` — the same screen served by the Cloud (CV.6), on the person's own session: the browser routes
 *     of §9, the role read from the Cloud's answers (`GET /v1/org` permissions, the workspace's `can`, each key's
 *     `canChange`, each "Change now" line's `canDismiss`). NOTHING here guesses a role: an answer the Cloud did not
 *     give is `null`, and `null` offers nothing.
 *
 * No value ever comes back from either: a value goes TO the Cloud on create/change and is never read again.
 */
import { vaultGet, vaultPost, type Reply } from './vaultApi'
import { grantSession, listGrantRecords, type GrantAnswer } from './vaultPersonal'
import { pt_ } from './personalText'

export type RemotePlace = 'org' | 'ws'
export type Place = 'personal' | RemotePlace
export type PlaceFilter = 'all' | Place
export const PLACE_FILTERS: readonly PlaceFilter[] = ['all', 'personal', 'ws', 'org']
/** §14: org and workspace keys use the five basic kinds plus "Model API"; the person's own types are personal only. */
export const REMOTE_KINDS = ['api-key', 'password', 'login', 'env', 'note', 'model-api'] as const
export type RemoteKind = (typeof REMOTE_KINDS)[number]
/** Whose key a `model-api` one is: the closed set of the contract's `x-agentistics-runner-vault.providers` (1.32). */
export const MODEL_PROVIDERS = ['anthropic', 'gemini', 'openai', 'moonshot', 'groq', 'mistral', 'xai'] as const
export type ModelProvider = (typeof MODEL_PROVIDERS)[number]
/** Brand names, the same in every language. */
// @harness-label-intentional these are model VENDORS / families, not assistants (there is no catalog entry to read)
export const MODEL_PROVIDER_LABEL: Record<ModelProvider, string> = { anthropic: 'Anthropic', gemini: 'Gemini', openai: 'OpenAI', moonshot: 'Moonshot', groq: 'Groq', mistral: 'Mistral', xai: 'xAI' }

export type Via = { type: 'key' } | { type: 'group'; groupId: string; name: string }
export interface RemoteKey {
  id: string; place: RemotePlace; name: string; ref: string; kind: string
  /** The Cloud's version of the value (compare-and-set on change); null when the source does not say. */
  version: number | null
  groupId: string | null
  /** For an organization key seen from a workspace: why it is there (the key itself, or a group). */
  via: Via[]
  expiresAt: string | null
  /** The Cloud's own answer for a WORKSPACE key (creator or workspace Admin); null = not stated. */
  canChange: boolean | null
  /**
   * A `model-api` key's provider. `null` = the Cloud listed the key WITHOUT one (a legacy key); absent = the source
   * does not state it (the machine's names, an organization key seen only through a release), so nothing is claimed.
   */
  provider?: string | null
}
/** A legacy model key the Cloud says has no provider: the row asks for it. */
export const needsProvider = (k: RemoteKey): boolean => k.kind === 'model-api' && k.provider === null
/** What the person may do, as the Cloud said it. `null` = the source did not answer: nothing is offered. */
export interface PlacesCan { wsCreate: boolean | null; use: boolean | null; orgManage: boolean | null; orgRelease: boolean | null }
export interface RotateItem {
  id: string; keyId: string; place: RemotePlace; name: string; ref: string; version: number; deleted: boolean; openedAt: string
  deliveredTo: { userId: string; machineName: string | null; reason: string; at: string }[]
  canDismiss: boolean
}
export interface OrgFacts {
  groups: { id: string; name: string }[]
  releases: { id: string; subject: { type: 'key' | 'group'; id: string }; workspaceId: string; expiresAt: string | null }[]
  workspaces: { id: string; name: string; people: number }[]
}
export interface PlacesView {
  /** `none` = no Cloud login (or a personal organization): the page is exactly as before. */
  state: 'none' | 'ready' | 'unavailable' | 'locked'
  source: 'cloud' | 'machine'
  keys: RemoteKey[]
  can: PlacesCan
  org: OrgFacts | null
  /** "Trocar agora" lines; null when the source cannot read them (the machine). */
  rotate: RotateItem[] | null
  people: Record<string, string | null>
  cloudUrl: string | null
  sentence: string | null
}
const NO_CAN: PlacesCan = { wsCreate: null, use: null, orgManage: null, orgRelease: null }
export const NO_PLACES: PlacesView = { state: 'none', source: 'machine', keys: [], can: NO_CAN, org: null, rotate: null, people: {}, cloudUrl: null, sentence: null }

export type PlaceFail = { ok: false; code: 'stepup_required' | 'in_cloud' | 'forbidden' | 'conflict' | 'provider_mismatch' | 'failed'; confirmUrl: string | null }
export type PlaceAct<T = Record<string, never>> = ({ ok: true } & T) | PlaceFail

export interface VaultPlacesSource {
  kind: 'cloud' | 'machine'
  load(): Promise<PlacesView>
  /** `provider` is required by the Cloud for a `model-api` key and sent for no other kind. */
  createKey(place: RemotePlace, input: { name: string; kind: RemoteKind; value: string; groupId?: string | null; provider?: ModelProvider }): Promise<PlaceAct>
  /** The Cloud changes a provider only together with the value: there is no provider-only write. */
  changeValue(key: RemoteKey, value: string, provider?: ModelProvider): Promise<PlaceAct>
  deleteKey(key: RemoteKey): Promise<PlaceAct>
  release(input: { subject: { type: 'key' | 'group'; id: string }; workspaceIds: string[]; expiresAt: string | null }): Promise<PlaceAct>
  unrelease(releaseId: string): Promise<PlaceAct>
  dismissRotate(id: string, reason: string): Promise<PlaceAct>
  /** §2/§9: organization groups (Owners only, step-up). Deleting one asks first and opens "Change now" items. */
  createGroup(name: string): Promise<PlaceAct>
  renameGroup(id: string, name: string): Promise<PlaceAct>
  deleteGroup(id: string): Promise<PlaceAct>
  /** §6: the grant is CREATED in the Cloud, under the account's step-up, for this machine and this local session. */
  createGrant(input: { sessionId: string; keyIds: string[] }): Promise<PlaceAct<{ grantId: string }>>
  /** The account's step-up, when this source can raise it (the Cloud's own page). */
  stepUp?: () => Promise<boolean>
}

// ── pure rules ──────────────────────────────────────────────────────────────────────────────

/** Does a row of this place pass the place filter? */
export const inPlace = (filter: PlaceFilter, place: Place): boolean => filter === 'all' || filter === place

/** The remote keys a filter + search keep, in a stable order (place, then name). */
export function filterRemote(keys: readonly RemoteKey[], filter: { place: PlaceFilter; q: string; kind: string }): RemoteKey[] {
  const needle = filter.q.trim().toLowerCase()
  return keys
    .filter(k => inPlace(filter.place, k.place))
    .filter(k => filter.kind === 'all' || k.kind === filter.kind)
    .filter(k => !needle || `${k.name} ${k.ref} ${k.kind}`.toLowerCase().includes(needle))
    .sort((a, b) => (a.place === b.place ? a.name.localeCompare(b.name) : a.place === 'ws' ? -1 : 1))
}

/**
 * The remote rows the list draws. The personal Tipo and Grupo filters narrow the PERSONAL secrets: an organization or
 * workspace key has neither (its kind is not the personal list's, its groups are the organization's), so — like the
 * system secrets — the remote rows leave the list while one of them is on. With the place set to Org/WS those two
 * controls are not drawn at all, so they never narrow there. The trash and the Personal place hide them too.
 */
export function remoteRowsShown(keys: readonly RemoteKey[], f: { place: PlaceFilter; q: string; trash: boolean; kind: string; groupId: string }): RemoteKey[] {
  const remotePlace = f.place === 'ws' || f.place === 'org'
  const personalNarrowed = !remotePlace && (f.kind !== 'all' || f.groupId !== 'all')
  if (f.place === 'personal' || f.trash || personalNarrowed) return []
  return filterRemote(keys, { place: f.place, q: f.q, kind: 'all' })
}

export type RemoteAction = 'change' | 'delete' | 'release'
/** Why an action is not offered on a row — a reason the screen says, never a silent absence. */
export type RemoteWhyNot = 'role' | 'owner-only' | 'not-yours' | 'in-cloud'
export interface RemoteOffer { action: RemoteAction; enabled: boolean; why: RemoteWhyNot | null }

/**
 * §2, the role × action table, READ from the Cloud's answers: a workspace key's change/delete is its `canChange`;
 * an organization key's change/delete is `vault.org.manage` and its release is `vault.org.release` (Owners only).
 * On the machine source nothing is stated, so every write is "in the Cloud". View, copy, versions, trash and import
 * are NEVER offered for these rows (v1: always use only) — they are absent from this list by construction.
 */
export function remoteOffers(key: RemoteKey, can: PlacesCan, source: 'cloud' | 'machine'): RemoteOffer[] {
  const offer = (action: RemoteAction, allowed: boolean | null, refusal: RemoteWhyNot): RemoteOffer =>
    source === 'machine' || allowed === null ? { action, enabled: false, why: 'in-cloud' } : { action, enabled: allowed, why: allowed ? null : refusal }
  if (key.place === 'ws') return [offer('change', key.canChange, 'not-yours'), offer('delete', key.canChange, 'not-yours')]
  return [offer('change', can.orgManage, 'owner-only'), offer('delete', can.orgManage, 'owner-only'), offer('release', can.orgRelease, 'owner-only')]
}

/** May the person create a key in this place? Same rule: only what the Cloud said. */
export function mayCreate(place: RemotePlace, can: PlacesCan, source: 'cloud' | 'machine'): RemoteOffer {
  const allowed = place === 'ws' ? can.wsCreate : can.orgManage
  if (source === 'machine' || allowed === null) return { action: 'change', enabled: false, why: 'in-cloud' }
  return { action: 'change', enabled: allowed, why: allowed ? null : place === 'org' ? 'owner-only' : 'role' }
}

/** The workspaces a key or a group is ALREADY released to (directly). */
export const releasedTo = (org: OrgFacts | null, subjectId: string, type: 'key' | 'group' = 'key'): string[] =>
  (org?.releases ?? []).filter(r => r.subject.type === type && r.subject.id === subjectId).map(r => r.workspaceId)

export type GroupAction = 'create' | 'rename' | 'delete' | 'release'
/**
 * §2 table, organization groups: create/rename/delete are `vault.org.manage` and release is `vault.org.release`
 * (Owners only, both). Read from the Cloud's answer like every other row; on the machine, or unanswered, "in the Cloud".
 */
export function groupOffer(action: GroupAction, can: PlacesCan, source: 'cloud' | 'machine'): RemoteOffer {
  const allowed = action === 'release' ? can.orgRelease : can.orgManage
  const as: RemoteAction = action === 'release' ? 'release' : action === 'delete' ? 'delete' : 'change'
  if (source === 'machine' || allowed === null) return { action: as, enabled: false, why: 'in-cloud' }
  return { action: as, enabled: allowed, why: allowed ? null : 'owner-only' }
}
/** How many organization keys a group holds (as the list shows them). */
export const keysInGroup = (keys: readonly RemoteKey[], groupId: string): number => keys.filter(k => k.place === 'org' && k.groupId === groupId).length

/** A Cloud failure → the page's one shape. 403 `stepup_required` (browser) and 401 `stepup_required` (person token) alike. */
export function placeFailOf(status: number, error: unknown, confirmUrl: string | null): PlaceFail {
  if (error === 'stepup_required') return { ok: false, code: 'stepup_required', confirmUrl }
  if (error === 'provider_mismatch') return { ok: false, code: 'provider_mismatch', confirmUrl: null }
  if (status === 403) return { ok: false, code: 'forbidden', confirmUrl: null }
  if (status === 409) return { ok: false, code: 'conflict', confirmUrl: null }
  return { ok: false, code: 'failed', confirmUrl: null }
}

// ── the sources ─────────────────────────────────────────────────────────────────────────────

/** Where the person's own Cloud session does it (the vault screen of the Cloud). */
export const cloudVaultUrl = (cloudUrl: string | null): string | null => (cloudUrl ? `${cloudUrl.replace(/\/+$/, '')}/app/vault` : null)

type PlacesWire = { state?: string; keys?: { id: string; place: RemotePlace; name: string; ref: string; kind: string }[]; cloudUrl?: string; sentence?: string }
/** The local app: names from the machine's Cloud login; every write is the Cloud's. */
export function machineSource(get: (path: string) => Promise<Reply<PlacesWire>> = p => vaultGet<PlacesWire>(p)): VaultPlacesSource {
  let url: string | null = null
  const inCloud = async (): Promise<PlaceFail> => ({ ok: false, code: 'in_cloud', confirmUrl: cloudVaultUrl(url) })
  return {
    kind: 'machine',
    async load() {
      const r = await get('/api/vault/personal/places')
      if (!r.ok) return { ...NO_PLACES, state: 'unavailable', sentence: r.sentence || null }
      url = typeof r.cloudUrl === 'string' ? r.cloudUrl : null
      if (r.state === 'unpaired' || r.state === 'no-access') return NO_PLACES
      // The Cloud login is sealed by the personal vault: locked, the server read nothing and asked the Cloud nothing.
      if (r.state === 'locked') return { ...NO_PLACES, state: 'locked' }
      if (r.state !== 'cloud') return { ...NO_PLACES, state: 'unavailable', sentence: r.sentence ?? null }
      const keys = (r.keys ?? []).map((k): RemoteKey => ({ id: k.id, place: k.place, name: k.name, ref: k.ref, kind: k.kind, version: null, groupId: null, via: [], expiresAt: null, canChange: null }))
      return { ...NO_PLACES, state: 'ready', source: 'machine', keys, cloudUrl: url }
    },
    createKey: inCloud, changeValue: inCloud, deleteKey: inCloud, release: inCloud, unrelease: inCloud, dismissRotate: inCloud,
    createGroup: inCloud, renameGroup: inCloud, deleteGroup: inCloud,
    createGrant: inCloud,
  }
}

/** The Cloud's own page (CV.6): the browser routes of §9 on the person's session. */
export function cloudSource(opts: { base?: string; machineId: string; fetch?: typeof fetch; stepUp?: () => Promise<boolean> }): VaultPlacesSource {
  const base = (opts.base ?? '').replace(/\/+$/, '')
  const f = opts.fetch ?? ((input, init) => fetch(input, init))
  const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; json: Record<string, any> | null }> => {
    try {
      const res = await f(`${base}${path}`, { method, credentials: 'include', ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) })
      const json = res.status === 204 ? null : await res.json().catch(() => null)
      return { status: res.status, json }
    } catch { return { status: 0, json: null } }
  }
  const act = async <T,>(method: string, path: string, body: unknown, pick: (j: Record<string, any> | null) => T | null): Promise<PlaceAct<T>> => {
    const r = await call(method, path, body)
    if (r.status >= 200 && r.status < 300) {
      const v = pick(r.json)
      return v === null ? { ok: false, code: 'failed', confirmUrl: null } : { ok: true, ...v } as PlaceAct<T>
    }
    return placeFailOf(r.status, r.json?.error, `${base}/app/vault`)
  }
  const done = (method: string, path: string, body?: unknown) => act(method, path, body, () => ({}) as Record<string, never>)
  return {
    kind: 'cloud',
    stepUp: opts.stepUp,
    async load() {
      const [ws, org, orgVault, rotate] = await Promise.all([
        call('GET', '/v1/workspace/vault'), call('GET', '/v1/org'), call('GET', '/v1/org/vault'), call('GET', '/v1/vault/rotate'),
      ])
      // §2 "Solo": a personal organization has the personal vault only — the page is as before.
      if (ws.status === 409 || org.json?.kind === 'personal') return { ...NO_PLACES, source: 'cloud' }
      if (ws.status !== 200 && ws.status !== 404) return { ...NO_PLACES, source: 'cloud', state: 'unavailable' }
      const w = ws.status === 200 ? ws.json ?? {} : {}
      const perms: string[] | null = org.status === 200 && Array.isArray(org.json?.permissions) ? org.json!.permissions : null
      const released = new Map<string, { via: Via[]; expiresAt: string | null }>()
      const keys: RemoteKey[] = []
      for (const k of (w.keys ?? []) as any[]) keys.push({ id: k.id, place: 'ws', name: k.name, ref: k.ref, kind: k.kind, version: k.version ?? null, groupId: null, via: [], expiresAt: null, canChange: typeof k.canChange === 'boolean' ? k.canChange : null, provider: k.provider ?? null })
      for (const k of (w.released ?? []) as any[]) {
        released.set(k.id, { via: Array.isArray(k.via) ? k.via : [], expiresAt: k.expiresAt ?? null })
        keys.push({ id: k.id, place: 'org', name: k.name, ref: k.ref, kind: k.kind, version: k.version ?? null, groupId: null, via: Array.isArray(k.via) ? k.via : [], expiresAt: k.expiresAt ?? null, canChange: null })
      }
      const ov = orgVault.status === 200 ? orgVault.json : null
      for (const k of (ov?.keys ?? []) as any[]) {
        const i = keys.findIndex(x => x.id === k.id)
        const row: RemoteKey = { id: k.id, place: 'org', name: k.name, ref: k.ref, kind: k.kind, version: k.version ?? null, groupId: k.groupId ?? null, via: released.get(k.id)?.via ?? [], expiresAt: released.get(k.id)?.expiresAt ?? null, canChange: null, provider: k.provider ?? null }
        if (i >= 0) keys[i] = row; else keys.push(row)
      }
      const rotateItems: RotateItem[] | null = rotate.status === 200 && Array.isArray(rotate.json?.items) ? rotate.json!.items.map((x: any) => ({
        id: x.id, keyId: x.keyId, place: x.place, name: x.name, ref: x.ref, version: x.version, deleted: x.deleted === true, openedAt: x.openedAt,
        deliveredTo: (x.deliveredTo ?? []).map((d: any) => ({ userId: d.userId, machineName: d.machineName ?? null, reason: d.reason, at: d.at })),
        canDismiss: x.canDismiss === true,
      })) : null
      return {
        state: 'ready', source: 'cloud', keys,
        can: {
          wsCreate: typeof w.can?.create === 'boolean' ? w.can.create : null,
          use: typeof w.can?.use === 'boolean' ? w.can.use : null,
          orgManage: perms ? perms.includes('vault.org.manage') : null,
          orgRelease: perms ? perms.includes('vault.org.release') : null,
        },
        org: ov ? { groups: ov.groups ?? [], releases: ov.releases ?? [], workspaces: ov.workspaces ?? [] } : null,
        rotate: rotateItems,
        people: { ...(w.people ?? {}), ...(ov?.people ?? {}), ...(rotate.json?.people ?? {}) },
        cloudUrl: base || null, sentence: null,
      }
    },
    createKey: (place, input) => done('POST', place === 'ws' ? '/v1/workspace/vault/keys' : '/v1/org/vault/keys',
      { name: input.name, kind: input.kind, value: input.value, ...(input.kind === 'model-api' && input.provider ? { provider: input.provider } : {}), ...(place === 'org' && input.groupId ? { groupId: input.groupId } : {}) }),
    changeValue: (key, value, provider) => done('PUT', `${key.place === 'ws' ? '/v1/workspace/vault/keys' : '/v1/org/vault/keys'}/${encodeURIComponent(key.id)}`,
      { value, expectedVersion: key.version, ...(key.kind === 'model-api' && provider ? { provider } : {}) }),
    deleteKey: key => done('DELETE', `${key.place === 'ws' ? '/v1/workspace/vault/keys' : '/v1/org/vault/keys'}/${encodeURIComponent(key.id)}`),
    async release(input) {
      // §5: one release per workspace; saving sends only what the person touched.
      for (const workspaceId of input.workspaceIds) {
        const r = await done('POST', '/v1/org/vault/releases', { subject: input.subject, workspaceId, expiresAt: input.expiresAt })
        if (!r.ok) return r
      }
      return { ok: true } as PlaceAct
    },
    unrelease: id => done('DELETE', `/v1/org/vault/releases/${encodeURIComponent(id)}`),
    dismissRotate: (id, reason) => done('POST', `/v1/vault/rotate/${encodeURIComponent(id)}/dismiss`, { reason }),
    createGroup: name => done('POST', '/v1/org/vault/groups', { name }),
    renameGroup: (id, name) => done('PATCH', `/v1/org/vault/groups/${encodeURIComponent(id)}`, { name }),
    deleteGroup: id => done('DELETE', `/v1/org/vault/groups/${encodeURIComponent(id)}`),
    createGrant: input => act('POST', '/v1/vault/grants', { sessionId: input.sessionId, machineId: opts.machineId, keyIds: input.keyIds },
      j => (typeof j?.grant?.id === 'string' ? { grantId: j.grant.id as string } : null)),
  }
}

/** A Cloud write, with the account's step-up raised once when the source can raise it. */
export async function withAccountStepUp<T>(source: VaultPlacesSource, run: () => Promise<PlaceAct<T>>): Promise<PlaceAct<T>> {
  const first = await run()
  if (first.ok || first.code !== 'stepup_required' || !source.stepUp) return first
  return (await source.stepUp()) ? run() : first
}

// ── the one source the app uses ─────────────────────────────────────────────────────────────

let _source: VaultPlacesSource | null = null
/** The Cloud's page (CV.6) installs its own source; the local app keeps the machine's. */
export function setVaultPlacesSource(s: VaultPlacesSource | null): void { _source = s }
export const vaultPlacesSource = (): VaultPlacesSource => _source ?? machineSource()

// ── the grant (§6), with B7 ─────────────────────────────────────────────────────────────────

export interface RemotePick { id: string; name: string; place: RemotePlace; ref: string }
/** The remote half a session already holds (from the local grant record). */
export interface HeldRemote { grantId: string; keyIds: string[] }
export type PersonalGrant = (remoteKeyIds: string[], remoteGrantId?: string) => Promise<Reply<GrantAnswer>>

/** The session's remote half as the local record shows it — ONE Cloud grant, or nothing. */
export async function heldRemoteOf(sessionId: string, list = listGrantRecords): Promise<HeldRemote | null> {
  const r = await list()
  if (!r.ok) return null
  const rec = r.grants.find(g => g.sessionId === sessionId)
  const remote = rec?.remote ?? []
  const id = remote[0]?.grantId ?? null
  if (!id || !remote.every(x => x.grantId === id)) return null
  return { grantId: id, keyIds: remote.map(x => x.keyId) }
}

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().join('\0') === [...b].sort().join('\0')

/**
 * Grant the session what the person chose. The remote half is created in the Cloud for THIS local `sessionId`
 * (the id the local route binds — BAIXA-4), then recorded locally with its `grantId`. B7: a grant that picks no
 * remote key RE-SENDS the remote keys the session already holds, with the SAME `grantId` — a personal-only grant
 * never ends the remote one (the route also carries it, for callers that do not). Picking the very same remote
 * keys again reuses the held grant (no second Cloud grant, no second step-up).
 */
/**
 * A failed Cloud grant, said in words for the composer. `in_cloud` (the machine cannot create it) names Agentistics
 * Cloud and says nothing was granted — the generic "not granted" line left the person no idea where to do it.
 */
export function grantFailSentence(code: PlaceFail['code'], lang: 'en' | 'pt'): string {
  return pt_(code === 'in_cloud' ? 'grantInCloud' : code === 'stepup_required' ? 'remoteStepUp' : code === 'forbidden' ? 'remoteRoleNo' : 'remoteFailed', lang)
}

export async function grantWithPlaces(args: {
  sessionId: string; remote: readonly RemotePick[]; source: VaultPlacesSource; personal: PersonalGrant
  held?: (sessionId: string) => Promise<HeldRemote | null>
  lang?: 'en' | 'pt'
}): Promise<Reply<GrantAnswer> | (PlaceFail & { sentence: string; status: number })> {
  const held = await (args.held ?? heldRemoteOf)(args.sessionId)
  const wanted = args.remote.map(r => r.id)
  if (wanted.length === 0) return held ? args.personal(held.keyIds, held.grantId) : args.personal([])
  if (held && sameSet(held.keyIds, wanted)) return args.personal(wanted, held.grantId)
  const made = await withAccountStepUp(args.source, () => args.source.createGrant({ sessionId: args.sessionId, keyIds: wanted }))
  if (!made.ok) return { ...made, sentence: grantFailSentence(made.code, args.lang ?? 'en'), status: made.code === 'in_cloud' ? 409 : 403 }
  return args.personal(wanted, made.grantId)
}

/** The local grant route, bound to one session (the same id the Cloud grant was made for). */
export const personalGrantFor = (sessionId: string, itemIds: string[], groupIds: string[], code?: string, gestureToken?: string): PersonalGrant =>
  (remoteKeyIds, remoteGrantId) => grantSession(sessionId, itemIds, groupIds, code, gestureToken, remoteKeyIds, remoteGrantId)

// ── an agent's ask (the vault MCP tool) ─────────────────────────────────────────────────────

export interface GrantAsk { id: string; sessionId: string; refs: string[]; reason: string; at: number }
export const listGrantAsks = () => vaultGet<{ requests: GrantAsk[] }>('/api/vault/personal/grant-requests')
export const settleGrantAsk = (id: string) => vaultPost<{ settled: boolean }>('/api/vault/personal/grant-requests/settle', { id })
/** The place a reference names (§4): `org.` / `ws.` prefixes; anything else (including `me.`) is personal. */
export function placeOfRef(ref: string): Place {
  const key = ref.replace(/^vault:\/\//, '').toLowerCase()
  return key.startsWith('org.') ? 'org' : key.startsWith('ws.') ? 'ws' : 'personal'
}
