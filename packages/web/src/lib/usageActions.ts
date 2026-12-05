/**
 * Which anonymous feature a request of this app to ITS OWN server stands for. One table instead of a call at every
 * button: the request is the action whichever screen started it. Only the closed catalogue name leaves this module;
 * the path, query and body are read to pick it and are never copied. Bodies of vault routes are never parsed.
 */
import type { FeatureName } from '@agentistics/core'

type Body = Record<string, unknown>
const ACT_VERBS: Record<string, FeatureName> = {
  prompt: 'web.acao.chat.enviar', broadcast: 'web.acao.chat.enviar', approve: 'web.acao.chat.permissao', interrupt: 'web.acao.chat.interromper',
  kill: 'web.acao.sessao.encerrar', rename: 'web.acao.sessao.renomear', setModel: 'web.acao.sessao.trocar_modelo', task: 'web.acao.sessao.vincular_tarefa',
}
/** A user preference counts only when it is the ONE thing written: a "save all" must not count every control. */
const PREF_KEYS: Record<string, FeatureName> = { theme: 'web.acao.config.tema', currency: 'web.acao.custos.moeda', monthlyBudgetUSD: 'web.acao.custos.orcamento' }

type Rule = { method: string; path: RegExp; pick: (body: () => Body) => FeatureName | undefined; throttled?: true }
const fixed = (name: FeatureName) => () => name
export const ACTION_RULES: Rule[] = [
  { method: 'POST', path: /^\/api\/fleet\/act$/, pick: body => ACT_VERBS[String(body().action)] },
  { method: 'POST', path: /^\/api\/fleet\/new$/, pick: fixed('web.acao.sessao.criar') },
  { method: 'POST', path: /^\/api\/fleet\/attach$/, pick: fixed('web.acao.chat.anexar') },
  { method: 'POST', path: /^\/api\/fleet\/transcribe$/, pick: fixed('web.acao.chat.ditar') },
  { method: 'POST', path: /^\/api\/session-groups(\/.*)?$/, pick: fixed('web.acao.sessao.pasta') },
  // Reads fired by a viewer: counted at most once per THROTTLE_MS, or a re-read would pose as a use.
  { method: 'GET', path: /^\/api\/fleet\/tree\/file$/, pick: fixed('web.acao.arquivos.abrir'), throttled: true },
  { method: 'GET', path: /^\/api\/fleet\/tree\/search$/, pick: fixed('web.acao.arquivos.buscar'), throttled: true },
  { method: 'PUT', path: /^\/api\/fleet\/tree\/file$/, pick: fixed('web.acao.arquivos.salvar') },
  { method: 'POST', path: /^\/api\/tasks$/, pick: fixed('web.acao.tarefa.criar') },
  { method: 'POST', path: /^\/api\/tasks\/(?!(statuses|types|from-message|message-suggestion)$)[^/]+$/, pick: body => typeof body().status === 'string' ? 'web.acao.tarefa.mover_status' : undefined },
  { method: 'POST', path: /^\/api\/tasks\/[^/]+\/subtasks$/, pick: body => { const b = body(); return b.id === undefined && typeof b.title === 'string' ? 'web.acao.tarefa.subtarefa' : undefined } },
  { method: 'POST', path: /^\/api\/tasks\/[^/]+\/comments$/, pick: body => { const b = body(); return b.id === undefined && !b.remove ? 'web.acao.tarefa.comentar' : undefined } },
  { method: 'POST', path: /^\/api\/tasks\/[^/]+\/sessions$/, pick: body => body().detach === undefined ? 'web.acao.sessao.vincular_tarefa' : undefined },
  { method: 'POST', path: /^\/api\/deliveries\/[^/]+$/, pick: body => body().action === 'approve' ? 'web.acao.live.aprovar' : undefined },
  { method: 'POST', path: /^\/api\/browser\/lock$/, pick: body => body().lock === 'unlocked' ? 'web.acao.navegador.cadeado' : undefined },
  { method: 'POST', path: /^\/api\/vault\/unlock$/, pick: fixed('web.acao.cofre.desbloquear') },
  { method: 'POST', path: /^\/api\/vault\/credentials$/, pick: fixed('web.acao.cofre.adicionar') },
  { method: 'POST', path: /^\/api\/nay-call\/start$/, pick: fixed('web.acao.nay.ligar') },
  { method: 'PUT', path: /^\/api\/user-prefs$/, pick: body => { const keys = Object.keys(body()); return keys.length === 1 ? PREF_KEYS[keys[0]!] : undefined } },
]

export const THROTTLE_MS = 60_000

export function actionFor(method: string, url: string, rawBody: unknown): { name: FeatureName; throttled: boolean } | undefined {
  if (!url.startsWith('/api/')) return undefined
  const path = url.split(/[?#]/)[0]!
  const rule = ACTION_RULES.find(r => r.method === method.toUpperCase() && r.path.test(path))
  if (!rule) return undefined
  let parsed: Body | undefined
  const body = (): Body => {
    if (parsed) return parsed
    try { const value = typeof rawBody === 'string' ? JSON.parse(rawBody) : undefined; parsed = value && typeof value === 'object' ? value as Body : {} } catch { parsed = {} }
    return parsed
  }
  const name = rule.pick(body)
  return name ? { name, throttled: rule.throttled === true } : undefined
}

export type UsageEvent = { name: FeatureName; surface: 'web'; activeOnly?: boolean }

/** The last answer about the counting switch; `undefined` until one arrived. Only a leaving page relies on it. */
let counting: boolean | undefined
export function noteCounting(value: boolean | undefined): void { counting = value }

function post(events: UsageEvent[], send: typeof fetch): Promise<unknown> {
  return send('/api/telemetry/track', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ events }), keepalive: true })
}

/**
 * Local counts, to this app's own server. The preference is read first, so with counting off the browser
 * makes no POST at all; an unreadable preference sends nothing. The server still drops what arrives
 * before the person has seen the notice.
 */
export async function sendUsage(events: UsageEvent[], send: typeof fetch = fetch): Promise<void> {
  try {
    const response = await send('/api/preferences')
    if (!response.ok) return
    counting = ((await response.json()) as { telemetryEnabled?: boolean }).telemetryEnabled !== false
    if (counting) await post(events, send)
  } catch { /* telemetry cannot fail the app */ }
}

/** A page going away cannot wait for a read: it sends only when counting is already known to be on. */
export function sendUsageOnLeave(event: UsageEvent, send: typeof fetch = fetch): void {
  if (counting === true) void Promise.resolve(post([event], send)).catch(() => {})
}

export const BATCH_DELAY_MS = 2000

/** A short batch. The timer is never pushed back, so a person who keeps changing screens still sends. */
export function createUsageQueue(deliver: (events: UsageEvent[]) => unknown, delayMs: number = BATCH_DELAY_MS): (event: UsageEvent) => void {
  let batch: UsageEvent[] = []
  return event => {
    if (batch.push(event) > 1) return
    setTimeout(() => { const events = batch; batch = []; void deliver(events) }, delayMs)
  }
}

export function trackWeb(name: FeatureName, send: typeof fetch = fetch): void {
  void sendUsage([{ name, surface: 'web' }], send)
}

/** Turning the switch off or on in this tab takes effect before the next leaving page could use a stale answer. */
function noteSwitchWrite(method: string, url: string, body: unknown): void {
  if (method.toUpperCase() !== 'PUT' || url !== '/api/preferences' || typeof body !== 'string') return
  try {
    const value = (JSON.parse(body) as { telemetryEnabled?: unknown }).telemetryEnabled
    if (typeof value === 'boolean') counting = value
  } catch { /* not a switch write */ }
}

/** Wraps `target.fetch` once and counts a catalogued action when the server answered it. Returns the undo. */
export function installActionObserver(target: { fetch: typeof fetch }, now: () => number = Date.now): () => void {
  const original = target.fetch
  const last = new Map<FeatureName, number>()
  const observed = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (typeof input === 'string') noteSwitchWrite(init?.method ?? 'GET', input, init?.body)
    const response = await original.call(target, input, init)
    try {
      const hit = response.ok && typeof input === 'string' ? actionFor(init?.method ?? 'GET', input, init?.body) : undefined
      if (hit && !(hit.throttled && now() - (last.get(hit.name) ?? -Infinity) < THROTTLE_MS)) {
        last.set(hit.name, now())
        trackWeb(hit.name, original.bind(target))
      }
    } catch { /* telemetry cannot fail a request */ }
    return response
  }) as typeof fetch
  target.fetch = observed
  return () => { if (target.fetch === observed) target.fetch = original }
}
