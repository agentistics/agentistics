/**
 * cloudRunner — the model and the HTTP client of the cloud runner screens (RN.12; design
 * `agentistics-cloud/docs/plans/2026-12-23-runner-nuvem.md` §1.4, §2.2, §3, §4.2, §6).
 *
 * Every screen is behind `cloudLaunched()` (`cloudLaunch.ts`); nothing here runs while the flag is off.
 *
 * Routes used (all through the local app's `/api/cloud/proxy`, the Cloud web maps the same paths):
 * `GET /v1/me/runners` (RN.5: the synthetic "Nuvem" entry), `/v1/runner/sessions[...]` and
 * `/v1/runner/usage` (RN.2), `GET /v1/runner/vault-keys` (contract 1.30/1.32). What the design names but no route serves
 * yet (repositories, take-out, run history, lost background processes) is an OPTIONAL field or a
 * result `not_available`: never a guessed path.
 */

export const CLOUD_PROXY = '/api/cloud/proxy'
export const CLOUD_MACHINE_ID = 'nuvem'

/** §2.3: Claude and Gemini run in the Cloud; Codex stays on the person's machines (shown struck); Copilot is hidden (RN.13). */
// @harness-adapters-only: a product decision about which adapters the Cloud runs, not the registry; a new harness stays out until decided.
export const CLOUD_HARNESSES = ['claude', 'gemini'] as const
export const CLOUD_HARNESS_STRUCK = ['codex'] as const

export const CLOUD_FIELDS = ['repo', 'branch', 'model'] as const
export type CloudField = (typeof CLOUD_FIELDS)[number]
export const isCloudField = (v: unknown): v is CloudField => (CLOUD_FIELDS as readonly unknown[]).includes(v)

/**
 * The Cloud's rule for the three words of a new session (RN.2: what the confirmation shows is, character by character, what runs).
 * A repository or a model id is printable ASCII with no space; a branch keeps its accents and takes nothing unseen: no control,
 * format (bidi, zero width), space, default-ignorable or blank braille. The same two expressions as the Cloud's own.
 */
const PLAIN = /^[\x21-\x7e]{1,512}$/
const SEEN = /^[^\p{C}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]{1,512}$/u

/** A repository URL with a non-ASCII host, the host in punycode. Anything unseen is left in, to be refused: the URL parser would drop it in silence. */
function punycodeRepo(repo: string): string {
  const url = /^((?:https?|ssh):\/\/(?:[^/@]*@)?|git@)([^/:@]+)(.*)$/.exec(repo)
  if (!url || PLAIN.test(url[2]!) || !SEEN.test(url[2]!)) return repo
  try { return `${url[1]}${new URL(`http://${url[2]}`).hostname}${url[3]}` } catch { return repo }
}

export interface CloudWords { repo: string | null; branch: string | null; model: string | null }
/** Checked before anything is sent. A branch is never repaired; `null` stays `null` (not asked for). */
export function cleanCloudFields(words: CloudWords): { ok: true; value: CloudWords } | { ok: false; field: CloudField } {
  const value = { ...words, repo: words.repo === null ? null : punycodeRepo(words.repo) }
  const bad = CLOUD_FIELDS.find(f => value[f] !== null && !(f === 'branch' ? SEEN : PLAIN).test(value[f]!))
  return bad ? { ok: false, field: bad } : { ok: true, value }
}

export interface CloudNuvem {
  slotsTotal: number
  slotsUsed: number
  pool: number
  poolUsed: number
  perPerson: number
  mine: number
  queued: number
  accepting: boolean
}
/** `limitReason` says why the limit is 0 (RN.2): the plan has no Cloud, or the first payment is not confirmed. */
export interface CloudUsage { used: number; limit: number; perPerson: number; mine: number; accepting: boolean; limitReason: 'plan' | 'unpaid' | null }

export type CloudSessionState = 'queued' | 'active' | 'suspended' | 'canceled' | 'failed' | 'deleted'
export interface CloudHistoryEvent { at: string; kind: 'checkpoint' | 'lost' | 'resumed'; memGiB?: number }
export interface CloudSession {
  id: string
  state: CloudSessionState
  kind: 'new' | 'resume'
  harness: string
  repo: string | null
  branch: string | null
  model: string | null
  position: number | null
  portable: boolean
  reason: string | null
  createdAt: string
  updatedAt: string
  /** Not served yet (RN.8): the row falls back to the repository. */
  title?: string
  /** Not served yet (RN.9): run history, lost background processes, last checkpoint. */
  history?: CloudHistoryEvent[]
  lostProcesses?: { command: string; note?: string }[]
  checkpoint?: { at: string; bytes: number }
  /** RN.9: a suspended session whose last request the next resume types again. */
  redoPending?: boolean
  /** RN.9: what became of the request of a lost turn; `redone: false` = nobody will type it. Absent while it waits, and gone again once a newer turn passes it. */
  discarded?: { redone: boolean }
}
export interface CloudData {
  nuvem: CloudNuvem | null
  usage: CloudUsage | null
  sessions: CloudSession[]
  /** The list could not be read: never shown as "no sessions". */
  listFailed?: boolean
  /** The person's own computers from the directory; approval is re-checked by the Cloud when it re-seals. */
  machines?: CloudMachineTarget[]
}

/** `error` is a failed read (it has its own words and a retry); `unknown` is "not read yet". */
export type CloudState = 'ok' | 'noplan' | 'nopay' | 'paused' | 'full' | 'cap' | 'betafull' | 'error' | 'unknown'

/**
 * What the Cloud can take from this person right now. Order: what forbids the Cloud before what only
 * queues it. The plan and the payment are what the server SAYS (`limitReason`), never guessed from a
 * zero or from a missing Nuvem: a read that failed is `error`. `betafull` is derived: a queued session
 * while the plan has a free slot can only be the global ceiling of §6.2.
 */
export function cloudState(data: CloudData): CloudState {
  const { usage, nuvem, sessions } = data
  if (!usage) return 'error'
  if (usage.limitReason === 'plan') return 'noplan'
  if (usage.limitReason === 'unpaid') return 'nopay'
  if (!usage.accepting || nuvem?.accepting === false) return 'paused'
  if (!nuvem) return 'error'
  if (nuvem.poolUsed >= nuvem.pool) return 'full'
  if (nuvem.mine >= nuvem.perPerson) return 'cap'
  if (sessions.some(s => s.state === 'queued')) return 'betafull'
  return 'ok'
}

/** A Go plan that still has Cloud sessions is a downgrade: they stay, run until suspension and can be taken out. */
export const isDowngrade = (data: CloudData): boolean =>
  cloudState(data) === 'noplan' && data.sessions.some(s => s.state === 'active' || s.state === 'suspended')

/** May a new session or a resume start now? A full Cloud still lets you ask (it queues). */
export const canStart = (state: CloudState): boolean => state === 'ok' || state === 'full' || state === 'cap' || state === 'betafull'

export const freeSlots = (nuvem: CloudNuvem | null): number =>
  nuvem ? Math.max(0, Math.min(nuvem.pool - nuvem.poolUsed, nuvem.perPerson - nuvem.mine)) : 0

export const visibleSessions = (sessions: CloudSession[]): CloudSession[] => sessions.filter(s => s.state !== 'deleted')

export type SessionLook = 'running' | 'queued' | 'resuming' | 'suspended' | 'failed2x' | 'expired' | 'failed' | 'canceled'
/** §1.4-6: two losses in a row leave the session suspended with the reason of the loss. */
const LOSS_REASONS: ReadonlySet<string | null> = new Set(['lease_expired', 'container_exited', 'oom'])
export function sessionLook(s: CloudSession): SessionLook {
  if (s.state === 'active') return 'running'
  if (s.state === 'queued') return s.kind === 'resume' ? 'resuming' : 'queued'
  if (s.state === 'suspended') return LOSS_REASONS.has(s.reason) ? 'failed2x' : 'suspended'
  if (s.reason === 'queue_timeout') return 'expired'
  return s.state === 'failed' ? 'failed' : 'canceled'
}

export const lostBackground = (s: CloudSession): boolean => (s.lostProcesses?.length ?? 0) > 0

/** §4.2: only Claude Code is verified for moving out of the Cloud; a Gemini session resumes only in the Cloud. */
export const canTakeOut = (s: CloudSession): boolean => s.harness === 'claude'

/** Why "Take to…" cannot move this session now; null when it can. A resume waiting in the queue is still a saved session. */
export type LeftOut = 'running' | 'not_verified' | null
export const leftOut = (s: CloudSession): LeftOut => (!canTakeOut(s) ? 'not_verified' : s.state === 'active' ? 'running' : null)
/** What "Take all…" looks at: everything that has something to take, running ones included (the dialog says why they stay). */
export const takeCandidates = (sessions: CloudSession[]): CloudSession[] =>
  sessions.filter(s => s.state === 'active' || s.state === 'suspended' || (s.state === 'queued' && s.kind === 'resume'))

export interface VaultName { id: string; place: 'org' | 'ws'; name: string; ref: string; kind: string; /** The model provider of a `model-api` key (contract 1.32). */ provider?: string }

/** Which provider a harness spends its key on; the Cloud derives the same from the harness and refuses another one. */
export const HARNESS_KEY_PROVIDER: Readonly<Record<string, string>> = { claude: 'anthropic', gemini: 'gemini' }
/** What a session of `harness` is offered: model keys of another provider (or of an unknown one) are left out. */
export const keysForHarness = (keys: VaultName[], harness: string): VaultName[] => keys.filter(k => !isModelKey(k) || k.provider === HARNESS_KEY_PROVIDER[harness])
export const isModelKey = (k: VaultName): boolean => k.kind === 'model-api'
/** §2.2: a generic key reaches ONE named process or MCP, so it cannot be granted without the name. */
export function grantProblem(keys: VaultName[], chosen: string[], target: string): 'no_model_key' | 'no_target' | null {
  const picked = keys.filter(k => chosen.includes(k.id))
  if (!picked.some(isModelKey)) return 'no_model_key'
  if (picked.some(k => !isModelKey(k)) && !target.trim()) return 'no_target'
  return null
}

export interface CloudRepo { fullName: string; defaultBranch: string }
export interface CloudMachineTarget { id: string; name: string; os?: string; thisMachine?: boolean; approved: boolean; lastSeen?: string }

export type CloudResult<T = undefined> =
  | { ok: true; value: T }
  | { ok: false; error: 'paused' | 'no_plan' | 'payment_pending' | 'invalid' | 'wrong_state' | 'stepup_required' | 'not_available' | 'failed'; /** The word the Cloud refused (`invalid_body`). */ field?: CloudField }

/** `keyTarget` has no field in `POST /v1/runner/sessions` yet (it travels with the grant, RN.6): the screen hands it here. */
export interface NewCloudSession { harness: string; repo: string | null; branch: string | null; model: string | null; keyIds: string[]; keyTarget: string | null }

/** The words for a Vault list that could not be read: a route the Cloud does not serve is not a broken read. */
export const keysProblemKey = (error: string): 'keysNotHere' | 'keysFailed' => (error === 'not_available' ? 'keysNotHere' : 'keysFailed')

/** What the browser confirmation is asked for: everything of a new session but the keys, which are picked there. */
export type CloudConfirmation = { ok: true; link: string } | { ok: false; sentence: string | null; field?: CloudField }

export interface CloudRunnerClient {
  /** With Vault keys the session is born in the browser, with the person's own step-up there (never by this computer's POST). */
  confirmInBrowser(input: NewCloudSession): Promise<CloudConfirmation>
  load(): Promise<CloudData | null>
  listKeys(): Promise<CloudResult<VaultName[]>>
  /** RN.7: no route yet. */
  listRepos(): Promise<CloudResult<CloudRepo[]>>
  create(input: NewCloudSession): Promise<CloudResult<CloudSession>>
  resume(id: string): Promise<CloudResult>
  cancel(id: string): Promise<CloudResult>
  suspend(id: string): Promise<CloudResult>
  remove(id: string): Promise<CloudResult>
  /** RN.9: no route yet. */
  takeOut(sessionIds: string[], machineId: string): Promise<CloudResult>
  /** RN.9: `POST /v1/runner/checkpoints/key` (design §4.2); not served yet, so the answer is `not_available`. */
  sendToCloud(sessionId: string, keyId: string | null): Promise<CloudResult>
}

const ERRORS = ['paused', 'no_plan', 'payment_pending', 'invalid', 'wrong_state', 'stepup_required'] as const

export function httpCloudRunner(fetcher: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> = (i, o) => fetch(i, o), base = CLOUD_PROXY): CloudRunnerClient {
  const call = async <T,>(method: string, path: string, body?: unknown): Promise<CloudResult<T>> => {
    try {
      const res = await fetcher(`${base}${path}`, {
        method,
        headers: { 'X-Agentistics-Request': '1', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      const json = await res.json().catch(() => null) as { error?: string; field?: unknown } | null
      if (res.ok) return { ok: true, value: json as T }
      const error = (ERRORS as readonly string[]).includes(json?.error ?? '') ? json!.error as (typeof ERRORS)[number]
        : res.status === 404 ? 'not_available' : 'failed'
      return { ok: false, error, ...(json?.error === 'invalid_body' && isCloudField(json.field) ? { field: json.field } : {}) }
    } catch { return { ok: false, error: 'failed' } }
  }
  const act = async (method: string, path: string): Promise<CloudResult> => {
    const r = await call(method, path)
    return r.ok ? { ok: true, value: undefined } : r
  }
  const none = async <T,>(): Promise<CloudResult<T>> => ({ ok: false, error: 'not_available' })
  return {
    async load() {
      const [runners, usage, list] = await Promise.all([
        call<{ runners: Array<{ machineId: string; name: string; os?: string; remoteAccess?: boolean; capacity: { slotsTotal: number; slotsUsed: number } | null; cloud?: Omit<CloudNuvem, 'slotsTotal' | 'slotsUsed'> }> }>('GET', '/v1/me/runners'),
        call<CloudUsage>('GET', '/v1/runner/usage'),
        call<{ sessions: CloudSession[] }>('GET', '/v1/runner/sessions'),
      ])
      if (!usage.ok && !list.ok) return null
      const entry = runners.ok ? runners.value?.runners?.find(r => r.cloud) : undefined
      return {
        usage: usage.ok ? usage.value : null,
        nuvem: entry?.cloud
          ? { ...entry.cloud, slotsTotal: entry.capacity?.slotsTotal ?? entry.cloud.perPerson, slotsUsed: entry.capacity?.slotsUsed ?? entry.cloud.mine }
          : null,
        // Position, reason and portability come in the list itself: one read, never one per session.
        sessions: list.ok ? visibleSessions(list.value.sessions ?? []) : [],
        ...(list.ok ? {} : { listFailed: true }),
        machines: runners.ok
          ? (runners.value.runners ?? []).filter(r => !r.cloud).map(r => ({ id: r.machineId, name: r.name, os: r.os, approved: r.remoteAccess !== false }))
          : [],
      }
    },
    async listKeys() {
      const r = await call<{ keys: { id: string; name: string; scope: 'org' | 'ws'; kind: string; provider?: string }[] }>('GET', '/v1/runner/vault-keys')
      return r.ok ? { ok: true, value: (r.value?.keys ?? []).map(k => ({ id: k.id, place: k.scope, name: k.name, ref: `vault://${k.scope}.${k.name}`, kind: k.kind, ...(k.provider ? { provider: k.provider } : {}) })) } : r
    },
    listRepos: () => none<CloudRepo[]>(),
    // Without keys only: the body is closed, `keyIds` and nothing about the provider. Keys need the person's step-up, which a
    // machine's person token never has (the Cloud answers `stepup_required`): the screen goes through `confirmInBrowser`.
    create: input => call<CloudSession>('POST', '/v1/runner/sessions', {
      harness: input.harness,
      ...(input.repo ? { repo: input.repo } : {}),
      ...(input.branch ? { branch: input.branch } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.keyIds.length ? { keyIds: input.keyIds } : {}),
    }),
    async confirmInBrowser(input) {
      try {
        const res = await fetcher('/api/cloud/run-intents', {
          method: 'POST', headers: { 'X-Agentistics-Request': '1', 'Content-Type': 'application/json' },
          body: JSON.stringify({
            target: 'cloud', harness: input.harness,
            ...(input.repo ? { repo: input.repo } : {}), ...(input.branch ? { branch: input.branch } : {}), ...(input.model ? { model: input.model } : {}),
          }),
        })
        const json = await res.json().catch(() => null) as { ok?: boolean; link?: string; sentence?: string; field?: unknown } | null
        if (res.ok && json?.ok && json.link) return { ok: true, link: json.link }
        return { ok: false, sentence: json?.sentence ?? null, ...(isCloudField(json?.field) ? { field: json.field } : {}) }
      } catch { return { ok: false, sentence: null } }
    },
    resume: id => act('POST', `/v1/runner/sessions/${encodeURIComponent(id)}/resume`),
    cancel: id => act('POST', `/v1/runner/sessions/${encodeURIComponent(id)}/cancel`),
    suspend: id => act('POST', `/v1/runner/sessions/${encodeURIComponent(id)}/suspend`),
    remove: id => act('DELETE', `/v1/runner/sessions/${encodeURIComponent(id)}`),
    takeOut: () => none<undefined>(),
    sendToCloud: () => none<undefined>(),
  }
}
