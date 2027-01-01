/**
 * vault/cloud-copy.ts — "Copy to my workspace" (RN.6c, contract 1.35): one key of the PERSONAL vault, opened here,
 * sealed (HPKE) to a key the Cloud made for this one request, and written there only after the person confirms in
 * the browser. A copy: nothing here edits, moves or deletes the original, and its note never travels.
 *
 * The one caller is `POST /api/vault/personal/cloud-copy` (personal-http.ts), which has already checked who is
 * asking and raised the person's gesture. No socket op, CLI verb or MCP tool reaches this module.
 * The value arrives as bytes (personal.ts `revealFieldBytes`, which says where a string is unavoidable) and that
 * buffer is zeroed on every way out.
 */
import { randomUUID, type KeyObject } from 'node:crypto'
import { PATHS, VAULT_COPY } from '@agentistics/contract'
// By file, not through the package's index: the index carries the vault's writers, and this module writes nothing.
import { hpkeSeal } from '../../../vault/src/hpke'
import { KIND_FIELDS, type PersonalKind } from '../../../vault/src/personal'
import { readCappedJson } from '../cloud/capped-body'
import { normalizeCloudUrl } from '../cloud/url'
import { INTENT_UUID } from '../cloud/run-intent'

const REPLY_MAX = 16 * 1024

export type CopyKind = (typeof VAULT_COPY.kinds)[number]
export type CopyProvider = (typeof VAULT_COPY.providers)[number]
export const isCopyProvider = (v: unknown): v is CopyProvider => typeof v === 'string' && (VAULT_COPY.providers as readonly string[]).includes(v)

/** The one field that travels: a login's password (its user name stays here), otherwise the only field there is. */
export const copyField = (kind: PersonalKind): string => (KIND_FIELDS[kind].includes('password') ? 'password' : 'value')

/** What is asked: an API key given a provider goes as a model key; every other kind goes as itself, with none. */
export function copyKind(kind: PersonalKind, provider: CopyProvider | undefined): { kind: CopyKind; provider?: CopyProvider } | null {
  if (provider === undefined) return { kind }
  return kind === 'api-key' ? { kind: 'model-api', provider } : null
}

export interface CopyBinding { intentId: string; workspaceId: string; machineId: string; name: string; kind: string; provider?: string }

/** Field ORDER is the wire contract (`VAULT_COPY.aadFields`); a missing provider is the empty string. */
export const copyAad = (b: CopyBinding): Buffer => Buffer.from(JSON.stringify([b.intentId, b.workspaceId, b.machineId, b.name, b.kind, b.provider ?? '']))

/** `ephemeral` is for the TEST VECTOR only. */
export const sealCopy = (publicKey: string, b: CopyBinding, value: Uint8Array, ephemeral?: KeyObject) =>
  hpkeSeal(publicKey, Buffer.from(VAULT_COPY.hpke.info), copyAad(b), value, ephemeral)

const TEXT = {
  invalid_body: ['The Cloud refused the request. Update the app and try again.', 'A Cloud recusou o pedido. Atualize o app e tente de novo.'],
  invalid_name: ['The Cloud does not accept this name: remove odd characters and spaces at the ends, then try again.', 'A Cloud não aceita esse nome: tire caracteres estranhos e espaços nas pontas e tente de novo.'],
  reserved_name: ['Names starting with "org.", "ws." or "me." are reserved. Rename the secret and try again.', 'Nomes que começam com "org.", "ws." ou "me." são reservados. Renomeie o segredo e tente de novo.'],
  invalid_kind: ['The Cloud does not accept this type of secret.', 'A Cloud não aceita esse tipo de segredo.'],
  invalid_provider: ['The Cloud does not accept this provider for this key.', 'A Cloud não aceita esse provedor para essa chave.'],
  cloud_runner: ['A Cloud execution cannot copy keys.', 'Uma execução da Nuvem não pode copiar chaves.'],
  forbidden: ['Your account may not create keys in that workspace.', 'Sua conta não pode criar chaves nesse workspace.'],
  personal_workspace_required: ['This computer is connected to a team workspace. Connect it to your own personal workspace to copy keys.', 'Este computador está conectado a um workspace de equipe. Conecte-o ao seu workspace pessoal para copiar chaves.'],
  own_personal_workspace_required: ['This computer is connected to another person\'s personal workspace. Connect it to your own.', 'Este computador está conectado ao workspace pessoal de outra pessoa. Conecte-o ao seu.'],
  name_taken: ['That name is already used in your workspace. Rename the secret and try again.', 'Esse nome já está em uso no seu workspace. Renomeie o segredo e tente de novo.'],
  intent_exists: ['That request already exists. Try again.', 'Esse pedido já existe. Tente de novo.'],
  already_sent: ['The value of this request was already sent or the request ended. Start a new copy.', 'O valor deste pedido já foi enviado ou o pedido terminou. Comece uma nova cópia.'],
  unknown_intent: ['The Cloud no longer has this request. Start a new copy.', 'A Cloud não tem mais esse pedido. Comece uma nova cópia.'],
  expired: ['The request expired. Start a new copy.', 'O pedido venceu. Comece uma nova cópia.'],
  rate: ['Too many requests in a row. Wait a few minutes.', 'Muitos pedidos seguidos. Espere alguns minutos.'],
  vault_unavailable: ['The Cloud vault is unavailable right now. Try again later.', 'O cofre da Cloud está indisponível agora. Tente mais tarde.'],
  access_lost: ['Your account no longer accepts this computer. Check it in Settings before trying again.', 'Sua conta não aceita mais este computador. Confira em Configurações antes de tentar de novo.'],
  unpaired: ['This computer is not connected to your account.', 'Este computador não está conectado à sua conta.'],
  empty_value: ['This secret has no value to copy.', 'Este segredo não tem valor para copiar.'],
  too_large: ['This value is too large to copy (the limit is 64 KB).', 'Este valor é grande demais para copiar (o limite é 64 KB).'],
  unreadable: ['That secret could not be opened on this machine.', 'Esse segredo não pôde ser aberto nesta máquina.'],
  wrong_destination: ['The Cloud answered for a different computer or workspace. Nothing was sent.', 'A Cloud respondeu para outro computador ou workspace. Nada foi enviado.'],
  unreachable: ['Could not reach the Cloud. Check the internet connection and try again.', 'Não foi possível falar com a Cloud. Verifique a internet e tente de novo.'],
  failed: ['The Cloud could not do it now. Try again.', 'A Cloud não conseguiu agora. Tente de novo.'],
  bad_deadline: ['The Cloud answered with an impossible deadline. Check this computer\'s clock and start a new copy.', 'A Cloud respondeu com um prazo impossível. Confira o relógio deste computador e comece uma nova cópia.'],
} as const
export type CopyCode = keyof typeof TEXT
export const copySentence = (code: CopyCode, lang: 'en' | 'pt'): string => TEXT[code][lang === 'pt' ? 1 : 0]

/** The paired machine: `request` is its DPoP-bound client. */
export interface CopyMachine { machineId: string; workspaceId: string; cloudUrl: string; request(path: string, init?: RequestInit): Promise<Response> }

type Fail = { ok: false; code: CopyCode }
const fail = (code: CopyCode): Fail => ({ ok: false, code })

/** The error codes the Cloud names that this module passes on, per status. */
const NAMED: Record<number, readonly CopyCode[]> = {
  400: ['invalid_body', 'invalid_name', 'reserved_name', 'invalid_kind', 'invalid_provider'],
  403: ['cloud_runner', 'forbidden'],
  409: ['personal_workspace_required', 'own_personal_workspace_required', 'name_taken', 'intent_exists', 'already_sent'],
}
const BY_STATUS: Record<number, CopyCode> = { 400: 'invalid_body', 401: 'access_lost', 403: 'forbidden', 404: 'unknown_intent', 410: 'expired', 413: 'too_large', 429: 'rate', 503: 'vault_unavailable' }

async function refusal(res: Response): Promise<Fail> {
  const body = (await readCappedJson(res, REPLY_MAX).catch(() => null)) as { error?: unknown } | null
  return fail(NAMED[res.status]?.find(c => c === body?.error) ?? BY_STATUS[res.status] ?? 'failed')
}

/** One request, once. A 401 after the client's own refresh is lost access: nothing here asks again. */
async function call(m: CopyMachine, path: string, init?: RequestInit): Promise<Response | Fail> {
  try {
    return await m.request(path, init)
  } catch (e) {
    const name = e instanceof Error ? e.name : ''
    if (name === 'PairingRequiredError') return fail('access_lost')
    // Never the transport's own text: it can quote the request.
    return fail(name === 'CloudError' && (e as { status?: number }).status === 429 ? 'rate' : 'unreachable')
  }
}
const isFail = (r: Response | Fail): r is Fail => !(r instanceof Response)

const json = (method: 'POST' | 'PUT', body: unknown): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const intentPath = (template: string, intentId: string) => template.replace('{intentId}', intentId)

/** The two clocks may disagree by this much. */
const CLOCK_SKEW_MS = 60_000
/** A deadline as the contract gives it: a date, no further ahead than the request's own 10 minutes. */
const deadline = (exp: unknown, now: number): number => {
  const at = typeof exp === 'string' ? Date.parse(exp) : NaN
  return Number.isFinite(at) && at <= now + VAULT_COPY.ttlS * 1000 + CLOCK_SKEW_MS ? at : NaN
}

/**
 * (1.36) Is the paired workspace the person's own personal one? `undefined`: the Cloud did not say, or could not
 * be asked. It means "does not know", never false: the copy stays offered and the Cloud answers.
 */
export async function personalOwn(m: CopyMachine): Promise<boolean | undefined> {
  const res = await call(m, PATHS.machine)
  if (isFail(res)) return undefined
  if (res.status !== 200) { await res.body?.cancel().catch(() => {}); return undefined }
  const body = (await readCappedJson(res, REPLY_MAX).catch(() => null)) as { personalOwn?: unknown } | null
  return typeof body?.personalOwn === 'boolean' ? body.personalOwn : undefined
}

const REFUSAL_EVERY_MS = 60_000
/** Refusal lines in any one minute, all callers together. Every line holds one entry, so it bounds the Map too. */
export const REFUSAL_LINES_PER_MIN = 30
const refusedAt = new Map<string, number>()
/**
 * One refusal line in the audit per code, caller and intent per minute, and never more than `REFUSAL_LINES_PER_MIN`
 * in all: a caller in a loop must not fill the log, whatever it puts in the parts it controls.
 */
export function refusalIsNew(code: string, caller: string, intent: string, now: number = Date.now()): boolean {
  for (const [key, at] of refusedAt) if (now - at >= REFUSAL_EVERY_MS) refusedAt.delete(key)
  const key = `${code}\0${caller}\0${intent}`
  if (refusedAt.has(key) || refusedAt.size >= REFUSAL_LINES_PER_MIN) return false
  refusedAt.set(key, now)
  return true
}
export const __resetCopyRefusalsForTests = (): void => { refusedAt.clear() }

export type CopyStarted = { ok: true; intentId: string; exp: string; link: string } | Fail

/**
 * `readValue` gives the value in a buffer of its own; this function zeroes it whatever happens next.
 * The disclosure sentence was shown by the screen before this was asked.
 */
export async function sendCopy(
  input: { name: string; kind: CopyKind; provider?: CopyProvider },
  ports: {
    machine: CopyMachine; readValue: () => Promise<Buffer | null>; uuid?: () => string; now?: () => number
    /** Called as the sealed value leaves: from here on it may have arrived, whatever is answered. */
    onSend?: (intentId: string) => void
  },
): Promise<CopyStarted> {
  const m = ports.machine
  const cloud = normalizeCloudUrl(m.cloudUrl)
  if (!cloud) return fail('unpaired')
  const value = await ports.readValue()
  if (!value) return fail('unreadable')
  try {
    if (value.length === 0) return fail('empty_value')
    if (value.length > VAULT_COPY.maxValueBytes) return fail('too_large')
    const intentId = (ports.uuid ?? randomUUID)()
    const asked = { name: input.name, kind: input.kind, ...(input.kind === 'model-api' && input.provider ? { provider: input.provider } : {}) }
    const created = await call(m, PATHS.vaultCopy, json('POST', { intentId, ...asked }))
    if (isFail(created)) return created
    if (created.status !== 201) return await refusal(created)
    const answer = (await readCappedJson(created, REPLY_MAX).catch(() => null)) as Record<string, unknown> | null
    const { workspaceId, machineId, publicKey, exp } = answer ?? {}
    if (answer?.intentId !== intentId || typeof publicKey !== 'string' || typeof exp !== 'string' || typeof workspaceId !== 'string' || typeof machineId !== 'string') return fail('failed')
    if (workspaceId !== m.workspaceId || machineId !== m.machineId) return fail('wrong_destination')
    const now = (ports.now ?? Date.now)()
    if (!(deadline(exp, now) > now)) return fail('bad_deadline')
    // Bound to what the Cloud ANSWERED, never to what was asked.
    let sealed: { enc: string; ct: string }
    try { sealed = sealCopy(publicKey, { intentId: answer.intentId, workspaceId, machineId, ...asked }, value) } catch { return fail('failed') }
    ports.onSend?.(intentId)
    const sent = await call(m, intentPath(PATHS.vaultCopyValue, intentId), json('PUT', sealed))
    if (isFail(sent)) return sent
    if (sent.status !== 200) return await refusal(sent)
    await sent.body?.cancel().catch(() => {})
    // The link carries the id and nothing else.
    return { ok: true, intentId, exp, link: `${cloud}${VAULT_COPY.confirmPath}#i=${intentId}` }
  } finally {
    value.fill(0)
  }
}

export const COPY_STATES = ['waiting_value', 'waiting_person', 'copied', 'canceled', 'refused', 'expired'] as const
export type CopyStateName = (typeof COPY_STATES)[number]
export type CopyState = { ok: true; state: CopyStateName; exp: string; ref?: string } | Fail

export async function copyState(intentId: string, m: CopyMachine, now: () => number = Date.now): Promise<CopyState> {
  if (!INTENT_UUID.test(intentId)) return fail('unknown_intent')
  const res = await call(m, intentPath(PATHS.vaultCopyIntent, intentId))
  if (isFail(res)) return res
  if (res.status !== 200) return await refusal(res)
  const body = (await readCappedJson(res, REPLY_MAX).catch(() => null)) as Record<string, unknown> | null
  const state = COPY_STATES.find(s => s === body?.state)
  if (!state || typeof body?.exp !== 'string') return fail('failed')
  // An ended request may be read after its deadline; one still waiting for the person may not.
  const at = deadline(body.exp, now())
  if (!Number.isFinite(at) || (state.startsWith('waiting') && !(at > now() - CLOCK_SKEW_MS))) return fail('bad_deadline')
  return { ok: true, state, exp: body.exp, ...(typeof body.ref === 'string' && body.ref.startsWith('vault://') ? { ref: body.ref } : {}) }
}
