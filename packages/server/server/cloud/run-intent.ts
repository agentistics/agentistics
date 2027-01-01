/** Local initiator. Only the encrypted body crosses the machine-authenticated Cloud door. */
import { createCipheriv, randomBytes, randomUUID } from 'node:crypto'
import { HARNESS_ORDER, type HarnessId } from '@agentistics/core'
import { RUN_INTENT_REPO } from '@agentistics/contract'
import { clampMode, MODE_LADDER, type LadderMode } from './tunnel/remote-open'
import { normalizeCloudUrl } from './url'
import { SAFE_URL } from './browser-url'

export const INTENT_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const IDENT = /^[A-Za-z0-9_.:-]{1,128}$/
export interface RunIntentBody { intentId: string; machineId: string; harness: string; mode?: LadderMode; pc: string }
export interface RunMachine { id: string; name: string; thisMachine?: boolean }
export type MachineResolution = { kind: 'one'; machine: RunMachine } | { kind: 'none' | 'ambiguous'; machines: RunMachine[] }

export function resolveRunMachine(machines: readonly RunMachine[], name: string): MachineResolution {
  const others = machines.filter(m => !m.thisMachine && IDENT.test(m.id))
  const exact = others.filter(m => m.name === name || m.id === name)
  const found = exact.length ? exact : name ? others.filter(m => m.name.startsWith(name) || m.id.startsWith(name)) : []
  return found.length === 1 ? { kind: 'one', machine: found[0]! } : { kind: found.length ? 'ambiguous' : 'none', machines: found }
}

export function validRunIntentBody(raw: unknown): raw is RunIntentBody {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const b = raw as Record<string, unknown>
  return Object.keys(b).every(k => ['intentId', 'machineId', 'harness', 'mode', 'pc'].includes(k))
    && typeof b.intentId === 'string' && INTENT_UUID.test(b.intentId)
    && typeof b.machineId === 'string' && IDENT.test(b.machineId)
    && typeof b.harness === 'string' && (HARNESS_ORDER as readonly string[]).includes(b.harness)
    && (b.mode === undefined || (MODE_LADDER as readonly unknown[]).includes(b.mode))
    && typeof b.pc === 'string' && /^[A-Za-z0-9_-]{39,1024}$/.test(b.pc)
}

/**
 * The Cloud form (`target: cloud`, contract 1.27): no `machineId`, and no `grantIds` from here — a grant of the runner is born in the
 * browser, of the person's own hand and step-up, whatever a machine sends.
 */
export interface CloudRunIntentBody { intentId: string; target: 'cloud'; harness: string; mode?: LadderMode; pc: string; repo?: string; branch?: string; model?: string; /** (1.34) The intent of a session sent from this computer: its checkpoint follows. */ import?: true }
/**
 * The assistants the Cloud accepts in this form. This is the Cloud's contract (the `harness` enum of the
 * `target: cloud` form in `openapi/machine-v1.yaml`), not our registry; the test holds the two equal.
 * A Record, so a new harness has to be answered here; the order is the registry's.
 */
const CLOUD_ACCEPTS: Record<HarnessId, boolean> = {
  claude: true, codex: false, gemini: true, copilot: true, antigravity: false, kimi: false, opencode: false, hermes: false,
}
export const CLOUD_INTENT_HARNESSES: readonly string[] = HARNESS_ORDER.filter(h => CLOUD_ACCEPTS[h])
/** What stands for a machine id in the AAD of a Cloud intent's `pc` (the Cloud's `CLOUD_MACHINE_ID`). */
export const CLOUD_INTENT_MACHINE = 'cloud'
const CLOUD_TEXT = /^[^\u0000-\u001f]{1,512}$/

export function validCloudRunIntentBody(raw: unknown): raw is CloudRunIntentBody {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const b = raw as Record<string, unknown>
  const text = (v: unknown) => v === undefined || (typeof v === 'string' && CLOUD_TEXT.test(v))
  return Object.keys(b).every(k => ['intentId', 'target', 'harness', 'mode', 'pc', 'repo', 'branch', 'model', 'import'].includes(k))
    && (b.import === undefined || (b.import === true && b.harness === 'claude' && typeof b.repo === 'string'))
    && b.target === 'cloud' && typeof b.intentId === 'string' && INTENT_UUID.test(b.intentId)
    && typeof b.harness === 'string' && CLOUD_INTENT_HARNESSES.includes(b.harness)
    && (b.mode === undefined || (MODE_LADDER as readonly unknown[]).includes(b.mode))
    && typeof b.pc === 'string' && /^[A-Za-z0-9_-]{39,1024}$/.test(b.pc)
    && (b.repo === undefined || (typeof b.repo === 'string' && RUN_INTENT_REPO.test(b.repo))) && text(b.branch) && text(b.model)
}

/** Wire encoding: base64url(12-byte nonce || ciphertext || 16-byte GCM tag). */
function encryptRunProject(intentId: string, machineId: string, harness: string, projectId: string, key: Buffer, iv: Buffer): string {
  if (projectId.length > 128) throw new Error('project_too_long')
  if ([intentId, machineId, harness, projectId].some(field => field.includes('\0'))
    || !INTENT_UUID.test(intentId) || !IDENT.test(machineId) || !IDENT.test(projectId)
    || !(HARNESS_ORDER as readonly string[]).includes(harness) || key.length !== 32 || iv.length !== 12) throw new Error('invalid_intent')
  if (Math.ceil((Buffer.byteLength(projectId, 'utf8') + 28) * 4 / 3) > 1024) throw new Error('project_too_long')
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(`${intentId}\0${machineId}\0${harness}`, 'utf8'))
  return Buffer.concat([iv, cipher.update(projectId, 'utf8'), cipher.final(), cipher.getAuthTag()]).toString('base64url')
}

/** Fixed entropy is available only to test vectors; production always generates it below. */
export function encryptRunProjectForTest(intentId: string, machineId: string, harness: string, projectId: string, key: Buffer, iv: Buffer): string {
  if (process.env.NODE_ENV !== 'test') throw new Error('test_only')
  return encryptRunProject(intentId, machineId, harness, projectId, key, iv)
}

export function makeRunIntent(cloudUrl: string, machineId: string, harness: string, projectId: string, mode?: LadderMode) {
  const base = normalizeCloudUrl(cloudUrl)
  if (!base || [cloudUrl, machineId, harness, projectId, mode ?? 'ask'].some(field => field.includes('\0'))) throw new Error('invalid_intent')
  const intentId = randomUUID()
  const key = randomBytes(32)
  const iv = randomBytes(12)
  const pc = encryptRunProject(intentId, machineId, harness, projectId, key, iv)
  // The account directory does not advertise runner permission ceilings yet.
  const body: RunIntentBody = { intentId, machineId, harness, mode: clampMode(mode, 'ask').mode, pc }
  if (!validRunIntentBody(body)) throw new Error('invalid_intent')
  return { body, link: intentLink(base, intentId, key) }
}

/** `/app/rodar#i=…&k=…`; the key leaves this process only inside the fragment. */
function intentLink(base: string, intentId: string, key: Buffer): string {
  const link = new URL('/app/rodar', base)
  link.hash = new URLSearchParams({ i: intentId, k: key.toString('base64url') }).toString()
  key.fill(0)
  if (!isRunIntentLink(link.href)) throw new Error('invalid_intent')
  return link.toString()
}

export interface CloudRunInput { harness: string; mode?: LadderMode; repo?: string; branch?: string; model?: string; import?: true }

/** The intent the browser confirms for a Nuvem run that asks for Vault keys. `pc` names the repository (or just the Cloud). */
export function makeCloudRunIntent(cloudUrl: string, input: CloudRunInput) {
  const base = normalizeCloudUrl(cloudUrl)
  if (!base || cloudUrl.includes('\0')) throw new Error('invalid_intent')
  const intentId = randomUUID()
  const key = randomBytes(32)
  const subject = (input.repo ?? '').replace(/[^A-Za-z0-9_.:-]/g, '-').slice(0, 128) || CLOUD_INTENT_MACHINE
  const pc = encryptRunProject(intentId, CLOUD_INTENT_MACHINE, input.harness, subject, key, randomBytes(12))
  // The Cloud's ceiling is Accept edits; Bypass is never asked for.
  const mode: LadderMode = input.mode === 'bypass' ? 'accept-edits' : input.mode ?? 'ask'
  const body: CloudRunIntentBody = {
    intentId, target: 'cloud', harness: input.harness, mode, pc,
    ...(input.repo ? { repo: input.repo } : {}), ...(input.branch ? { branch: input.branch } : {}), ...(input.model ? { model: input.model } : {}), ...(input.import ? { import: true as const } : {}),
  }
  if (!validCloudRunIntentBody(body)) throw new Error('invalid_intent')
  return { body, link: intentLink(base, intentId, key) }
}

export function isRunIntentLink(raw: string): boolean {
  try {
    const url = new URL(raw)
    const fragment = url.hash.slice(1)
    const params = new URLSearchParams(fragment)
    return SAFE_URL.test(raw.split('#')[0]!) && /^[a-z0-9.-]+$/.test(url.hostname)
      && (!url.port || /^[0-9]+$/.test(url.port)) && raw === url.href
      && normalizeCloudUrl(url.origin) !== null && !url.username && !url.password && !url.search
      && url.pathname === '/app/rodar' && fragment.length <= 96 && params.toString() === fragment
      && [...params.keys()].length === 2 && INTENT_UUID.test(params.get('i') ?? '')
      && /^[A-Za-z0-9_-]{43}$/.test(params.get('k') ?? '')
  } catch { return false }
}

export const RUN_INTENT_TEXT = {
  pt: {
    hint: 'Abra este link num navegador já aprovado, nos próximos 10 minutos; nada foi iniciado aqui.',
    unlinked: 'Conecte este computador à Cloud e ative as sessões remotas para rodar em outro computador.',
    none: 'Nenhum computador corresponde a esse nome.', ambiguous: 'Mais de um computador corresponde a esse nome:',
    failed: 'Não foi possível criar o pedido na Cloud. Tente novamente.',
    invalid_body: 'A Cloud recusou os dados do pedido. Atualize o app e tente novamente.',
    invalid_repo: 'Este repositório não pode ser enviado: a Nuvem só o aceita como dono/nome, como acme/app.',
    unknown_machine: 'Esse computador não está mais disponível na sua conta.',
    intent_exists: 'Esse pedido já existe. Crie um novo pedido.',
    confirm_in_progress: 'A confirmação deste pedido ainda está em andamento e a sessão pode estar sendo aberta. Confira as sessões na Nuvem em um minuto.',
    used: 'Esta confirmação já foi usada; comece de novo.',
    too_many_intents: 'Há muitos pedidos pendentes. Aguarde e tente novamente.',
    project_too_long: 'O caminho do projeto é longo demais para este pedido.',
    confirm: 'Para usar chaves do cofre, confirme no navegador',
    cloud_unavailable: 'A Nuvem não está disponível para esta conta agora.',
  },
  en: {
    hint: 'Open this link in an already approved browser within the next 10 minutes; nothing was started here.',
    unlinked: 'Connect this computer to Cloud and enable remote sessions to run on another computer.',
    none: 'No computer matches that name.', ambiguous: 'More than one computer matches that name:',
    failed: 'Could not create the request in Cloud. Try again.',
    invalid_body: 'Cloud refused the request data. Update the app and try again.',
    invalid_repo: 'This repository cannot be sent: the Cloud takes it only as owner/name, like acme/app.',
    unknown_machine: 'That computer is no longer available in your account.',
    intent_exists: 'That request already exists. Create a new request.',
    confirm_in_progress: 'The confirmation of this request is still in progress and the session may be opening. Check your Cloud sessions in a minute.',
    used: 'This confirmation was already used; start again.',
    too_many_intents: 'Too many requests are pending. Wait and try again.',
    project_too_long: 'The project path is too long for this request.',
    confirm: 'To use Vault keys, confirm in the browser',
    cloud_unavailable: 'The Cloud runner is not available for this account right now.',
  },
} as const

export const RUN_INTENT_HTTP_CODES = { 400: 'invalid_body', 404: 'unknown_machine', 409: 'intent_exists', 410: 'used', 429: 'too_many_intents' } as const
const RUN_INTENT_CODES = [...Object.values(RUN_INTENT_HTTP_CODES), 'confirm_in_progress'] as const
const CLOUD_FIELDS = ['repo', 'branch', 'model'] as const

/** What a refused create means. Only words from the closed lists leave here: the Cloud's body is never echoed. */
export function runIntentRefusal(status: number, body: Record<string, unknown>): { code: string; field?: (typeof CLOUD_FIELDS)[number] } {
  if (status === 409 && body.error === 'confirm_in_progress') return { code: 'confirm_in_progress' }
  const field = status === 400 && body.error === 'invalid_body' ? CLOUD_FIELDS.find(f => f === body.field) : undefined
  return { code: RUN_INTENT_HTTP_CODES[status as keyof typeof RUN_INTENT_HTTP_CODES] ?? 'intent_refused', ...(field ? { field } : {}) }
}

export interface RunIntentPorts {
  enabled: () => Promise<boolean>
  ask: (header: { op: string } & Record<string, unknown>) => Promise<Record<string, unknown> | null>
  /** Terminal disclosure immediately before sending the encrypted intent. */
  beforeSend?: (machine: RunMachine, mode: LadderMode) => void
}

/** No spawn port exists. Failure at any step ends the request here. */
export async function initiateRunIntent(input: { machine: string; harness: string; projectId: string; mode?: LadderMode }, ports: RunIntentPorts) {
  if (!(await ports.enabled())) return { ok: false as const, code: 'unlinked' as const }
  if (input.projectId.length > 128) return { ok: false as const, code: 'project_too_long' as const }
  const status = await ports.ask({ op: 'cloud-status' })
  if (!status?.ok || status.connected !== true || typeof status.cloudUrl !== 'string') return { ok: false as const, code: 'unlinked' as const }
  const cloudUrl = normalizeCloudUrl(status.cloudUrl)
  if (!cloudUrl) return { ok: false as const, code: 'unlinked' as const }
  const account = await ports.ask({ op: 'cloud-account' })
  const list = (account?.computers as { computers?: unknown } | undefined)?.computers
  if (!account?.ok || !Array.isArray(list)) return { ok: false as const, code: 'failed' as const }
  const own = (status.machine as { id?: string } | undefined)?.id
  const machines: RunMachine[] = list.filter(m => m && typeof m.id === 'string' && typeof m.name === 'string')
    .map(m => ({ id: m.id, name: m.name, thisMachine: m.thisMachine === true || m.id === own }))
  const target = resolveRunMachine(machines, input.machine)
  if (target.kind !== 'one') return { ok: false as const, code: target.kind, machines: target.machines }
  const intent = makeRunIntent(cloudUrl, target.machine.id, input.harness, input.projectId, input.mode)
  ports.beforeSend?.(target.machine, intent.body.mode ?? 'ask')
  const reply = await ports.ask({ op: 'cloud-run-intent', intent: intent.body })
  if (!reply?.ok || reply.connected === false) return { ok: false as const, code: RUN_INTENT_CODES.find(code => code === reply?.code) ?? 'failed' as const }
  return { ok: true as const, link: intent.link, machine: target.machine, mode: intent.body.mode ?? 'ask' }
}

/** The same hand-off with the Nuvem as the target. Nothing starts until the person confirms in the browser. */
export async function initiateCloudRunIntent(input: CloudRunInput, ports: Pick<RunIntentPorts, 'enabled' | 'ask'>) {
  if (!(await ports.enabled())) return { ok: false as const, code: 'unlinked' as const }
  const status = await ports.ask({ op: 'cloud-status' })
  const cloudUrl = status?.ok && status.connected === true && typeof status.cloudUrl === 'string' ? normalizeCloudUrl(status.cloudUrl) : null
  if (!cloudUrl) return { ok: false as const, code: 'unlinked' as const }
  // Refused here, on the repository's own field and in words of this app: the Cloud was never asked.
  if (input.repo && !RUN_INTENT_REPO.test(input.repo)) return { ok: false as const, code: 'invalid_repo' as const, field: 'repo' as const }
  const intent = makeCloudRunIntent(cloudUrl, input)
  const reply = await ports.ask({ op: 'cloud-run-intent', intent: intent.body })
  if (reply?.ok && reply.connected !== false) return { ok: true as const, link: intent.link }
  const code = RUN_INTENT_CODES.find(c => c === reply?.code) ?? ('failed' as const)
  const field = code === 'invalid_body' ? CLOUD_FIELDS.find(f => f === reply?.field) : undefined
  // The same 404 names a computer in the other form; here it is the runner that is not served.
  return { ok: false as const, code: code === 'unknown_machine' ? ('cloud_unavailable' as const) : code, ...(field ? { field } : {}) }
}
