/** Local initiator. Only the encrypted body crosses the machine-authenticated Cloud door. */
import { createCipheriv, randomBytes, randomUUID } from 'node:crypto'
import { HARNESS_ORDER } from '@agentistics/core'
import { MODE_LADDER, type LadderMode } from './tunnel/remote-open'
import { normalizeCloudUrl } from './url'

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
    && typeof b.pc === 'string' && /^[A-Za-z0-9_-]{39,512}$/.test(b.pc)
}

/** Wire encoding: base64url(12-byte nonce || ciphertext || 16-byte GCM tag). */
export function makeRunIntent(cloudUrl: string, machineId: string, harness: string, projectId: string, mode?: LadderMode) {
  const base = normalizeCloudUrl(cloudUrl)
  if (!base || !IDENT.test(projectId)) throw new Error('invalid_intent')
  const intentId = randomUUID()
  const key = randomBytes(32)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(intentId + machineId + harness, 'utf8'))
  const pc = Buffer.concat([iv, cipher.update(projectId, 'utf8'), cipher.final(), cipher.getAuthTag()]).toString('base64url')
  const body: RunIntentBody = { intentId, machineId, harness, mode: mode ?? 'ask', pc }
  if (!validRunIntentBody(body)) throw new Error('invalid_intent')
  const link = new URL('/app/rodar', base)
  link.hash = new URLSearchParams({ i: intentId, k: key.toString('base64url') }).toString()
  key.fill(0)
  return { body, link: link.toString() }
}

export function isRunIntentLink(raw: string): boolean {
  try {
    const url = new URL(raw)
    const fragment = url.hash.slice(1)
    const params = new URLSearchParams(fragment)
    return normalizeCloudUrl(url.origin) !== null && !url.username && !url.password && !url.search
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
  },
  en: {
    hint: 'Open this link in an already approved browser within the next 10 minutes; nothing was started here.',
    unlinked: 'Connect this computer to Cloud and enable remote sessions to run on another computer.',
    none: 'No computer matches that name.', ambiguous: 'More than one computer matches that name:',
    failed: 'Could not create the request in Cloud. Try again.',
  },
} as const

export interface RunIntentPorts {
  enabled: () => Promise<boolean>
  ask: (header: { op: string } & Record<string, unknown>) => Promise<Record<string, unknown> | null>
}

/** No spawn port exists. Failure at any step ends the request here. */
export async function initiateRunIntent(input: { machine: string; harness: string; projectId: string; mode?: LadderMode }, ports: RunIntentPorts) {
  if (!(await ports.enabled())) return { ok: false as const, code: 'unlinked' as const }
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
  const reply = await ports.ask({ op: 'cloud-run-intent', intent: intent.body })
  if (!reply?.ok || reply.connected === false) return { ok: false as const, code: 'failed' as const }
  return { ok: true as const, link: intent.link }
}
