/**
 * cloud-routes.ts — `/api/cloud/*`: what the web app (and the desktop shell, which draws the same pages)
 * needs from the machine's Cloud pairing. It decides nothing of its own: pairing, keys and backups are the
 * SERVICE ops of PV.4b/4c/9b/9c, the destination rule is `resolveDestinations`, and the one write of the
 * person's choice is `backup.toCloud` (the Cloud switch and the Backup destination are that same value).
 *
 * No reply carries a token, a key or a DEK. The two things that do pass are the 24 words (once, to be
 * written down, behind the vault's gesture) and the words typed to open a key (in, once, same gesture),
 * and both are answered only to a page on this computer.
 *
 * Capability: `/api/cloud` is `localShell` (capability-guard.ts). Every non-GET also needs a JSON content
 * type and same-origin provenance, the vault routes' rule (`vaultRequestAllowed`): a cross-site page must
 * not be able to start a sign-in or switch the backups off.
 */
/*
 * Everything with a capability (the service ops, preferences, the vault's gate and request checks, the
 * browser) is HANDED IN as `CloudRoutesDeps`; `cloudRouteDeps()` in backup-routes.ts wires the real ones.
 * This module only decides (delivery/doors.lint.test.ts: it gains no writer or process of its own).
 */
import { readJsonLimited } from './limits'
import {
  isProxyMethod, proxyPath, proxyResponseHeaders, proxyCallerRefusal, MAX_PROXY_QUERY, MAX_REQUEST_BYTES, PROXY_PREFIX,
  type ProxyRequest, type ProxyResult,
} from './cloud/proxy'
import type { CallerVerdict } from './browser/browser-caller'
import { CLOUD_CAPABILITY, cloudOffers, readCloudCapabilities } from '@agentistics/core'
import { resolveAccountUrl } from './cloud/url'
import { readToCloud, type ToCloud } from './cloud/backup-mode'
import type { CloudReply, WebLogin, WebLoginView } from './cloud/web-login'
import { passwordInput, withVaultPassword } from './vault/password-context'
import { uiReply } from './vault/ui-sentence'
import { initiateCloudRunIntent, initiateRunIntent, RUN_INTENT_TEXT } from './cloud/run-intent'
import { displayText } from './cloud/display-text'
import { cloudLaunched } from './cloud/launch'
import { MODE_LADDER, type LadderMode } from './cloud/tunnel/remote-open'

export type CloudAsk = (req: { op: string } & Record<string, unknown>) => Promise<CloudReply | null>

export interface CloudRouteEnv {
  cors: Record<string, string>
  peer: string | null
  origins: { allowlist: string[]; dev: boolean }
  /** Who is on the other end of THIS request's socket (`identifyCaller`); read for every write. */
  caller: () => CallerVerdict | Promise<CallerVerdict>
}

export interface CloudStatusJson {
  /** A Cloud URL is configured (`resolveAccountUrl` adds the default account page). */
  configured: boolean
  configError?: string
  connected: boolean
  cloudUrl?: string
  /** The Cloud stopped accepting this machine's credential. */
  pairAgain?: string
  /** The service could not be asked (vault locked, Cloud unreachable): said, never read as "signed out". */
  problem?: string
  machine?: { id: string; name: string; os: string | null; pairedAt: string; flows: Record<string, boolean> }
  plan?: { id: string; usedBytes: number | null; quotaBytes: number | null }
  key?: {
    local: boolean
    cloud: boolean
    waitingForKey: boolean
    wordsPending: boolean
    wordsToastAt: string | null
    /** The destination (Cloud, workspace, key) still needs the person's confirmation. */
    unconfirmed: boolean
  }
  backup: {
    toCloud: ToCloud
    schedule: string
    atHour: number | null
    lastAt: string | null
    /** Scheduled backups go to the Cloud right now. */
    cloudActive: boolean
    /** Why not, when they do not. */
    reason: string | null
    githubRepo: string | null
  }
  /** (1.6) The owner's account; absent where the Cloud does not offer it. */
  account?: { email: string | null; signInMethods: string[]; capabilities?: string[]; recoveryPendingUntil?: string | null }
  /** (1.6) The owner's computers, this one included (read-only: removing is done at `manageUrl`). */
  computers: { id: string; name: string; os: string | null; lastBackupAt: string | null; thisMachine: boolean }[]
  /** (1.6) The Cloud's own page where a computer is removed. */
  manageUrl?: string
  /** "A new computer was connected" notices (1.5); this machine's own is left out. */
  paired: { id: string; name: string; os: string | null; at: string }[]
  login: WebLoginView | null
  /** The page is not on this computer: signing in uses a code. */
  remote: boolean
}

type Reply = Record<string, unknown>

export type Gate = { ok: true } | { ok: false; code: string; sentence: string }

export interface CloudRoutesDeps {
  ask: CloudAsk
  /** The vault's step-up for `cloud-backup-confirm`, for an HTTP page. */
  confirm: (req: Request, env: CloudRouteEnv) => Promise<Gate>
  /** The gated key ops, with that confirmation (the socket ones carry none over HTTP). */
  gated: (op: string, header: Record<string, unknown>, confirm: () => Promise<Gate>) => Promise<CloudReply | null>
  login: WebLogin
  /** Hands a URL to the system browser of THIS computer. */
  openUrl: (url: string) => Promise<boolean>
  lang: () => 'pt' | 'en'
  /** The vault routes' own rules: same-origin JSON for anything but a GET, and "is this page on this computer". */
  allowed: (req: Request, host: string, origins: CloudRouteEnv['origins']) => { ok: true } | { ok: false; code: string }
  loopback: (req: Request, peer: string | null, opts: { requireOrigin: boolean }) => boolean
  preferences: () => Promise<{ cloud?: { url?: string } }>
  /** What this machine's own files say about backups (schedule, destination, the last run, GitHub). */
  backup: (connected: boolean, ask: CloudAsk) => Promise<CloudStatusJson['backup']>
  setToCloud: (v: ToCloud) => Promise<void>
  /** D2: the per-machine "Accept sessions requested from afar" switch (off by default; this computer only). */
  remoteSessions?: { get: () => Promise<boolean>; set: (on: boolean) => Promise<void> }
  /** `cloudUrl|workspaceId|fingerprint` (backup-ops.ts). */
  destinationOf: (cloudUrl: string, workspaceId: string, fingerprint: string) => string
  /** `/api/cloud/proxy/v1/*` (cloud/proxy.ts). Absent: nothing is proxied. */
  proxy?: {
    /** The engine's list: may this call be repeated at the Cloud? Absent engine: false. */
    allows: (method: string, path: string) => Promise<boolean | 'download'>
    /** The service sends it; `null` = the service did not answer. */
    forward: (req: ProxyRequest) => Promise<ProxyResult | null>
    take: () => { ok: true } | { ok: false; retryAfter: number }
  }
}

/** The restricted opener: only the current sign-in's own URL, `https`, or `http` on this computer. */
export function openableUrl(url: string): boolean {
  if (!/^https?:\/\/[A-Za-z0-9.:@_~/?=&%+-]+$/.test(url)) return false
  try {
    const u = new URL(url)
    return u.protocol === 'https:' || ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)
  } catch {
    return false
  }
}

let cache: { at: number; value: Account } | null = null
const CACHE_MS = 20_000
export const forgetCloudStatus = (): void => { cache = null }

type Account = Omit<CloudStatusJson, 'login' | 'remote' | 'backup' | 'configured' | 'configError'>

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
export const text = (v: unknown, max = 120): string => (typeof v === 'string' ? displayText(v).slice(0, max) : '')

/** The part of the status the Cloud is asked for (cached briefly: every page polls this route). */
/** (1.6) E-mail, usage and the computer list over the machine's own credential; each part only when it was answered. */
function applyAccount(out: Account, reply: Record<string, unknown>): void {
  const acc = reply.account as { email?: unknown; plan?: unknown; usage?: { bytes?: unknown; quotaBytes?: unknown } | null; signInMethods?: unknown; capabilities?: unknown; recoveryPendingUntil?: unknown } | null | undefined
  if (acc) {
    const capabilities = readCloudCapabilities(acc.capabilities)
    out.account = {
      ...(capabilities ? { capabilities } : {}),
      ...(typeof acc.recoveryPendingUntil === 'string' ? { recoveryPendingUntil: text(acc.recoveryPendingUntil, 40) } : {}),
      email: typeof acc.email === 'string' ? text(acc.email, 320) : null,
      signInMethods: Array.isArray(acc.signInMethods) ? acc.signInMethods.map((m) => text(m, 32)).filter(Boolean) : [],
    }
    const id = text(acc.plan, 32) || out.plan?.id
    if (id) out.plan = { id, usedBytes: num(acc.usage?.bytes) ?? out.plan?.usedBytes ?? null, quotaBytes: num(acc.usage?.quotaBytes) ?? out.plan?.quotaBytes ?? null }
  }
  const list = reply.computers as { computers?: unknown; manageUrl?: unknown } | null | undefined
  if (!list) return
  if (typeof list.manageUrl === 'string' && openableUrl(list.manageUrl.split('#')[0]!)) out.manageUrl = text(list.manageUrl, 2048)
  if (Array.isArray(list.computers)) {
    out.computers = (list.computers as Record<string, unknown>[]).slice(0, 200).map((c) => ({
      id: text(c.id), name: text(c.name, 80), os: c.os ? text(c.os, 32) : null,
      lastBackupAt: typeof c.lastBackupAt === 'string' ? text(c.lastBackupAt, 40) : null, thisMachine: c.thisMachine === true,
    }))
  }
}

export async function readCloudAccount(ask: CloudAsk, destinationOf: CloudRoutesDeps['destinationOf']): Promise<Account> {
  const s = await ask({ op: 'cloud-status' }).catch(() => null)
  if (!s) return { connected: false, computers: [], paired: [], problem: 'service' }
  if (!s.ok) return { connected: false, computers: [], paired: [], problem: text(s.sentence, 300) || text(s.code) }
  if (!s.connected) return { connected: false, computers: [], paired: [], ...(s.cloudUrl ? { cloudUrl: text(s.cloudUrl, 500) } : {}), ...(s.pairAgain ? { pairAgain: text(s.pairAgain, 300) } : {}) }
  const m = (s.machine ?? {}) as Record<string, unknown>
  const plan = (m.plan ?? null) as { id?: unknown; backup?: { quotaBytes?: unknown; usedBytes?: unknown } | null } | null
  const out: Account = {
    connected: true,
    cloudUrl: text(s.cloudUrl, 500),
    machine: { id: text(m.id), name: text(m.name), os: m.os ? text(m.os, 32) : null, pairedAt: text(m.pairedAt, 40), flows: (m.flows ?? {}) as Record<string, boolean> },
    ...(plan?.id ? { plan: { id: text(plan.id, 32), usedBytes: num(plan.backup?.usedBytes), quotaBytes: num(plan.backup?.quotaBytes) } } : {}),
    computers: [],
    paired: [],
  }
  const a = await ask({ op: 'cloud-account' }).catch(() => null)
  if (a?.ok) applyAccount(out, a as Record<string, unknown>)
  const k = await ask({ op: 'cloud-keys-status' }).catch(() => null)
  if (k?.ok) {
    const dest = typeof k.workspaceId === 'string' && typeof k.fingerprint === 'string' ? destinationOf(String(s.cloudUrl), k.workspaceId, k.fingerprint) : null
    out.key = {
      local: k.local === true,
      cloud: k.cloud === true,
      waitingForKey: k.waitingForKey === true,
      wordsPending: k.wordsPending === true,
      wordsToastAt: typeof k.wordsToastAt === 'string' ? k.wordsToastAt : null,
      unconfirmed: k.local === true && dest !== null && k.confirmedDestination !== dest,
    }
  } else if (k) out.problem = text(k.sentence, 300)
  const n = await ask({ op: 'cloud-backup-notices', include: 'machine_paired' }).catch(() => null)
  if (n?.ok && Array.isArray(n.notices)) {
    const seen = new Set<string>()
    for (const raw of n.notices as Record<string, unknown>[]) {
      const id = text(raw.machineId)
      if (raw.step !== 'machine_paired' || !id || id === out.machine!.id || seen.has(id)) continue
      seen.add(id)
      out.paired.push({ id, name: text(raw.machineName, 80), os: raw.os ? text(raw.os, 32) : null, at: text(raw.createdAt, 40) })
    }
  }
  return out
}

export async function readCloudStatus(deps: CloudRoutesDeps, remote: boolean, now = Date.now()): Promise<CloudStatusJson> {
  if (!cache || now - cache.at > CACHE_MS) cache = { at: now, value: await readCloudAccount(deps.ask, deps.destinationOf) }
  const account = cache.value
  // Reading the status never touches the network of the default account URL: only a credential does.
  const url = resolveAccountUrl(process.env, await deps.preferences(), account.connected ? account.cloudUrl : null)
  const backup = await deps.backup(account.connected, deps.ask)
  // An account server that does not offer backups is never a destination, whatever the saved choice says.
  const noBackup = account.connected && account.account !== undefined && !cloudOffers(account.account.capabilities, CLOUD_CAPABILITY.backup)
  return {
    ...account,
    configured: url.ok || account.connected,
    ...(url.ok || account.connected ? {} : { configError: url.sentence }),
    backup: noBackup ? { ...backup, cloudActive: false, reason: 'no-capability' } : backup,
    login: deps.login.get(),
    remote,
  }
}

const REMOTE_ONLY = (lang: 'pt' | 'en'): Reply => ({
  ok: false, code: 'local-only',
  sentence: lang === 'pt' ? 'Isto só pode ser feito no próprio computador.' : 'This can only be done on this computer itself.',
})

/**
 * A-1: the 403 for a write that is not the person's (`proxyCallerRefusal`), or null to go on. A failed
 * identification is a missing verdict, so it refuses too.
 */
async function refuseNonPerson(req: Request, env: CloudRouteEnv, deps: CloudRoutesDeps, headers: Record<string, string>): Promise<Response | null> {
  let verdict: CallerVerdict | null = null
  try { verdict = await env.caller() } catch { /* fail closed below */ }
  const refusal = proxyCallerRefusal(verdict, deps.lang())
  if (!refusal) return null
  await req.body?.cancel().catch(() => {})
  // `error` beside `code`: the Cloud app's pages read a refusal's code from `error`.
  return new Response(JSON.stringify({ ok: false, error: refusal.code, ...refusal }), { status: 403, headers })
}

/**
 * One call the web app asks the Cloud for as the machine's owner. The checks, in order, stop at the first
 * "no" (the capability and the CSRF rules ran before this): path, method, the engine's list, who is calling
 * (writes), body, rate, and then the service, which is the only one holding a token.
 */
async function proxyCall(req: Request, url: URL, env: CloudRouteEnv, deps: CloudRoutesDeps): Promise<Response> {
  const json = { ...env.cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
  const refuse = async (code: string, status: number, retryAfter?: number): Promise<Response> => {
    await req.body?.cancel().catch(() => {})
    return new Response(JSON.stringify({ ok: false, code }), { status, headers: { ...json, ...(retryAfter ? { 'Retry-After': String(retryAfter) } : {}) } })
  }
  if (url.search.length > MAX_PROXY_QUERY) return refuse('bad-request', 414)
  const path = proxyPath(url.pathname)
  if (!path) return refuse('not_proxied', 404)
  if (!isProxyMethod(req.method)) return refuse('method_not_allowed', 405)
  const proxy = deps.proxy
  const allowed = proxy ? await proxy.allows(req.method, path) : false
  if (!proxy || !allowed) return refuse('not_proxied', 404)

  // A-1: every write this list lets through changes remote state (the runner's sessions, the person's
  // preferences, the organisation), so all of them are the person's. Reads are not asked.
  if (req.method !== 'GET') {
    const refused = await refuseNonPerson(req, env, deps, json)
    if (refused) return refused
  }

  let body: Uint8Array | undefined
  const writes = req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH'
  if (writes && req.body && req.headers.get('content-length') !== '0') {
    const r = await readJsonLimited<unknown>(req, MAX_REQUEST_BYTES)
    if (!r.ok) return refuse(r.error === 'too_large' ? 'too_large' : 'bad-request', r.error === 'too_large' ? 413 : 400)
    body = new TextEncoder().encode(JSON.stringify(r.value))
  } else if (!writes && req.body && req.headers.get('content-length') !== '0') {
    return refuse('bad-request', 400)
  }

  const rate = proxy.take()
  if (!rate.ok) return refuse('rate_limited', 429, rate.retryAfter)

  const h = (name: string) => req.headers.get(name) ?? undefined
  const result = await proxy.forward({
    method: req.method, path, search: url.search, download: allowed === 'download',
    ...(h('accept') ? { accept: h('accept') } : {}),    ...(h('accept-language') ? { acceptLanguage: h('accept-language') } : {}),
    ...(h('if-none-match') ? { ifNoneMatch: h('if-none-match') } : {}),
    ...(body ? { body } : {}),
  }).catch(() => null)
  if (!result) return refuse('service-down', 503)
  if (!result.ok) return refuse(result.code, result.status, result.retryAfter)
  const empty = result.status === 204 || result.status === 304 || result.status === 205
  return new Response(empty ? null : (result.body as unknown as BodyInit), {
    status: result.status,
    headers: { ...env.cors, ...proxyResponseHeaders(result.headers, allowed === 'download') },
  })
}

export async function handleCloudRoute(req: Request, url: URL, env: CloudRouteEnv, deps: CloudRoutesDeps): Promise<Response | null> {
  const path = url.pathname
  if (path !== '/api/cloud' && !path.startsWith('/api/cloud/')) return null
  const headers = { ...env.cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
  const send = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers })
  const reply = (r: CloudReply | Reply | null) => {
    if (!r) return send({ ok: false, code: 'service-down', sentence: 'The agentop service did not answer.' }, 503)
    const ok = (r as Reply).ok === true
    const code = String((r as Reply).code ?? '')
    return send(ok ? r : uiReply(r as Record<string, unknown>, deps.lang()), ok ? 200 : code === 'stepup-required' ? 401 : code === 'bad-request' ? 400 : 403)
  }

  const allowed = deps.allowed(req, url.host, env.origins)
  if (!allowed.ok) {
    await req.body?.cancel().catch(() => {})
    return send({ ok: false, code: allowed.code }, 403)
  }
  if (path.startsWith(`${PROXY_PREFIX}/`) || path === PROXY_PREFIX) return proxyCall(req, url, env, deps)
  // A-1: the local writes are the person's too. Asked here, once, so a new route is covered without saying so.
  if (req.method !== 'GET') {
    const refused = await refuseNonPerson(req, env, deps, headers)
    if (refused) return refused
  }
  const here = deps.loopback(req, env.peer, { requireOrigin: req.method !== 'GET' })
  const body = async (): Promise<Record<string, unknown>> => {
    const r = await readJsonLimited<Record<string, unknown>>(req, 4096)
    return r.ok && r.value && typeof r.value === 'object' ? r.value : {}
  }
  const bad = () => send({ ok: false, code: 'bad-request' }, 400)

  if (path === '/api/cloud/status' && req.method === 'GET') return send(await readCloudStatus(deps, !here))

  // A session taken from the Cloud to this computer (cloud/handoff). While the Cloud is not launched these paths do not exist.
  const handoff = /^\/api\/cloud\/handoffs(?:\/([A-Za-z0-9_-]{1,128})\/bring|\/(reviewed|clear))?$/.exec(path)
  if (handoff && cloudLaunched()) {
    if (!handoff[1] && !handoff[2] && req.method === 'GET') return reply(await deps.ask({ op: 'cloud-handoff', action: 'list', lang: deps.lang() }))
    if ((handoff[1] || handoff[2]) && req.method === 'POST') {
      const b = await body()
      // The person's gesture is on the computer that receives (D2): a page open elsewhere cannot make it.
      if (!here) return send(REMOTE_ONLY(deps.lang()), 403)
      if (handoff[2]) return typeof b.folder === 'string' ? reply(await deps.ask({ op: 'cloud-handoff', action: handoff[2], folder: b.folder, lang: deps.lang() })) : bad()
      return reply(await deps.ask({ op: 'cloud-handoff', action: 'bring', id: handoff[1], lang: deps.lang() }))
    }
  }

  // A session of this computer sent to the Cloud (cloud/export). While the Cloud is not launched these paths do not exist.
  const exporting = /^\/api\/cloud\/exports(\/check)?$/.exec(path)
  if (exporting && cloudLaunched()) {
    if (!exporting[1] && req.method === 'GET') {
      const r = await deps.ask({ op: 'cloud-export', action: 'list', lang: deps.lang() })
      // The link holds the key of the request: only a page on this computer gets it.
      const jobs = r?.ok && Array.isArray(r.jobs) ? r.jobs as Record<string, unknown>[] : null
      return reply(jobs && !here ? { ...r, jobs: jobs.map(({ link: _, ...j }) => j) } : r)
    }
    if (req.method === 'POST') {
      const b = await body()
      if (!here) return send(REMOTE_ONLY(deps.lang()), 403)
      if (typeof b.sessionId !== 'string' || Object.keys(b).length !== 1) return bad()
      const r = await deps.ask({ op: 'cloud-export', action: exporting[1] ? 'check' : 'start', sessionId: b.sessionId, lang: deps.lang() })
      if (exporting[1] || !r?.ok || typeof r.link !== 'string') return reply(r)
      return reply({ ...r, opened: await deps.openUrl(r.link).catch(() => false) })
    }
  }

  if (path === '/api/cloud/run-intents' && req.method === 'POST') {
    if (!here) return send(REMOTE_ONLY(deps.lang()), 403)
    const b = await body()
    if (b.target === 'cloud') {
      const fields = ['target', 'harness', 'mode', 'repo', 'branch', 'model']
      if (Object.keys(b).some(k => !fields.includes(k) || typeof b[k] !== 'string') || typeof b.harness !== 'string'
        || (b.mode !== undefined && !(MODE_LADDER as readonly unknown[]).includes(b.mode))) return bad()
      const text = RUN_INTENT_TEXT[deps.lang()]
      const { target: _cloud, ...input } = b as Record<string, string>
      try {
        const result = await initiateCloudRunIntent(input as { harness: string; mode?: LadderMode; repo?: string; branch?: string; model?: string }, {
          enabled: () => deps.remoteSessions?.get() ?? Promise.resolve(false), ask: deps.ask,
        })
        if (!result.ok) return send({ ok: false, code: result.code, sentence: text[result.code], ...('field' in result ? { field: result.field } : {}) }, result.code === 'invalid_repo' ? 400 : 409)
        const opened = await deps.openUrl(result.link).catch(() => false)
        return send({ ok: true, link: result.link, opened, sentence: text.confirm })
      } catch { return send({ ok: false, code: 'intent_failed', sentence: text.failed }, 502) }
    }
    if (Object.keys(b).some(k => !['machine', 'harness', 'projectId', 'mode'].includes(k))
      || typeof b.machine !== 'string' || typeof b.harness !== 'string' || typeof b.projectId !== 'string'
      || (b.mode !== undefined && !(MODE_LADDER as readonly unknown[]).includes(b.mode))) return bad()
    const text = RUN_INTENT_TEXT[deps.lang()]
    try {
      const result = await initiateRunIntent({ machine: b.machine, harness: b.harness, projectId: b.projectId, ...(b.mode ? { mode: b.mode as LadderMode } : {}) }, {
        enabled: () => deps.remoteSessions?.get() ?? Promise.resolve(false), ask: deps.ask,
      })
      if (!result.ok) return send({ ok: false, code: result.code, sentence: text[result.code], ...('machines' in result ? { machines: result.machines } : {}) }, 409)
      const opened = await deps.openUrl(result.link).catch(() => false)
      return send({ ok: true, link: result.link, opened, sentence: text.hint })
    } catch { return send({ ok: false, code: 'intent_failed', sentence: text.failed }, 502) }
  }

  if (path === '/api/cloud/login' && req.method === 'POST') {
    const b = await body()
    const paired = await deps.ask({ op: 'cloud-status' }).catch(() => null)
    const resolved = resolveAccountUrl(process.env, await deps.preferences(), paired && paired.ok && paired.connected ? String(paired.cloudUrl ?? '') : null)
    if (!resolved.ok) return send({ ok: false, code: 'no-cloud-url', sentence: resolved.sentence }, 409)
    return send({ ok: true, login: await deps.login.start({ url: resolved.url, remote: !here, device: b.device === true }) })
  }
  const m = /^\/api\/cloud\/login\/([0-9a-f-]{36})(\/code|\/cancel|\/open)?$/.exec(path)
  if (m) {
    const id = m[1]!
    if (!m[2] && req.method === 'GET') {
      const view = deps.login.get(id)
      return view ? send({ ok: true, login: view }) : send({ ok: false, code: 'no_pairing' }, 404)
    }
    if (m[2] === '/code' && req.method === 'POST') {
      await body()
      const view = await deps.login.useCode(id)
      return view ? send({ ok: true, login: view }) : send({ ok: false, code: 'no_pairing' }, 404)
    }
    if (m[2] === '/open' && req.method === 'POST') {
      await body()
      if (!here) return send(REMOTE_ONLY(deps.lang()), 403)
      const url = deps.login.get(id)?.authorizationUrl
      if (!url || !openableUrl(url)) return send({ ok: false, code: 'no_pairing' }, 404)
      return send({ ok: await deps.openUrl(url) })
    }
    if (m[2] === '/cancel' && req.method === 'POST') {
      await body()
      return send({ ok: deps.login.cancel(id) })
    }
    return bad()
  }

  if (path === '/api/cloud/logout' && req.method === 'POST') {
    await body()
    const r = await deps.ask({ op: 'cloud-logout', local: false })
    forgetCloudStatus()
    return reply(r)
  }

  // (1.6) This machine's own consent switches. The ones a machine may not switch ON are not offered at all.
  if (path === '/api/cloud/consent' && req.method === 'POST') {
    const b = await body()
    if ((b.flow !== 'metrics' && b.flow !== 'sessionTitles' && b.flow !== 'backup') || typeof b.on !== 'boolean') return bad()
    const r = await deps.ask({ op: 'cloud-consent-set', flow: b.flow, on: b.on })
    forgetCloudStatus()
    return reply(r)
  }

  // The restricted opener again, for the one other URL: where computers are managed, as the Cloud gave it.
  if (path === '/api/cloud/manage/open' && req.method === 'POST') {
    await body()
    if (!here) return send(REMOTE_ONLY(deps.lang()), 403)
    const url2 = cache?.value.manageUrl
    return url2 ? send({ ok: await deps.openUrl(url2.split('#')[0]!) }) : send({ ok: false, code: 'no_pairing' }, 404)
  }

  if (path === '/api/cloud/remote-sessions' && (req.method === 'GET' || req.method === 'POST')) {
    if (!deps.remoteSessions) return send({ ok: false, code: 'no-switch' }, 404)
    if (req.method === 'GET') return send({ ok: true, on: await deps.remoteSessions.get() })
    const b = await body()
    if (!here) return send(REMOTE_ONLY(deps.lang()), 403)
    if (typeof b.on !== 'boolean') return bad()
    await deps.remoteSessions.set(b.on)
    return send({ ok: true, on: b.on })
  }

  if (path === '/api/cloud/destination' && req.method === 'POST') {
    const b = await body()
    if (b.mode !== 'auto' && b.mode !== 'on' && b.mode !== 'off') return bad()
    await deps.setToCloud(readToCloud(b.mode))
    forgetCloudStatus()
    return send({ ok: true, toCloud: b.mode })
  }

  const gatedRoute = path === '/api/cloud/words' || path === '/api/cloud/keys/recover' || path === '/api/cloud/confirm'
  if (gatedRoute && req.method === 'POST') {
    const b = await body()
    if (!here) return send(REMOTE_ONLY(deps.lang()), 403)
    const header: Record<string, unknown> = {}
    let op = path === '/api/cloud/words' ? 'cloud-keys-words-begin' : 'cloud-backup-confirm'
    if (path === '/api/cloud/keys/recover') {
      if (typeof b.words !== 'string' || !b.words.trim() || b.words.length > 1024) return bad()
      op = 'cloud-keys-recover'
      header.words = b.words.trim()
    }
    const r = await withVaultPassword(passwordInput(req.headers.get('x-vault-password')), () => deps.gated(op, header, () => deps.confirm(req, env)))
    forgetCloudStatus()
    return reply(r)
  }

  if (path === '/api/cloud/words/confirm' && req.method === 'POST') {
    const b = await body()
    if (!here) return send(REMOTE_ONLY(deps.lang()), 403)
    const r = await deps.ask({ op: 'cloud-keys-words-confirm', handle: b.handle, typed: b.typed })
    forgetCloudStatus()
    return reply(r)
  }

  return send({ error: 'not_found' }, 404)
}
