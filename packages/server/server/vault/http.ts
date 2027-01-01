/**
 * vault/http.ts — the `/api/vault/*` routes Settings → Vault speaks (SECRETS.4 §2.4, §7.1).
 *
 * Moved out of `index.ts` verbatim and extended, so every route can be called by a test with a plain
 * `Request`. It owns NO rule: each route is a thin door onto a `gate.ts` function, and the gate's
 * `VAULT_ACTION_ROWS` decides what each action asks (a code, a gesture, a grant). The capability guard
 * (`/api/vault`, localShell) has already refused an exposed profile BEFORE this is called.
 *
 * What a response may carry: state, metadata, the otpauth URI once, the 24 words once. Both of those
 * travel with `Cache-Control: no-store` and are never logged (nothing here logs a body). The 24 words
 * are never ACCEPTED here — recovery is typed on a terminal (§4.3), so `POST /recover` says where.
 */
import { hostname } from 'node:os'
import { readJsonLimited } from '../limits'
import { originAllowed } from '../cors'
import * as gate from './gate'
import { readVaultView, lockVaultNow } from './inventory'
import { FRESH_BINDING, acceptVaultHeartbeatToken, armVaultHeartbeatToken, extendAutoLock, rotateVaultHeartbeatToken, unlockWithGesture, vaultIsOpen, vaultLang, vaultStatus } from './service'
import { isLoopbackAddress } from '../native-bind'
import { isTailnetAddress } from '../browser/browser-caller'
import { opInit } from './ops'
import { uiReply } from './ui-sentence'
import { handlePersonalHttp } from './personal-http'
import { handlePhoneHttp } from './phone-http'
import { passwordInput, withVaultPassword } from './password-context'
import { isUnlockMethod } from '@agentistics/vault'

export interface VaultHttpEnv {
  /** CORS headers the host adds to every answer. */
  cors: Record<string, string>
  /** What a 'read' grant is bound to: the HTTP session, or one fixed value on a local profile. */
  session: string
  /** The extra origins this server accepts (AGENTISTICS_ALLOWED_ORIGINS) and whether it is the dev server. */
  origins?: { allowlist: string[]; dev: boolean }
  /** v2.98.1: the TCP peer's address (`server.requestIP`). Absent = unknown = never loopback. */
  peer?: string | null
  /** BARRA-SEM-SENHA: the SOCKET identified the person — local or on the tailnet (`callerVerifiedPerson`). */
  verifiedPerson?: boolean
  /** No /proc to identify a local caller with (`callerNeedsVaultFallback`): the Vault proof stays the way in. */
  vaultFallback?: boolean
  /** RN.6c: who the SOCKET says is calling, read only by the route that sends a value off this computer. */
  caller?: () => import('../browser/browser-caller').CallerVerdict | Promise<import('../browser/browser-caller').CallerVerdict>
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])
/** Any of these means a proxy stood between the browser and this server — a tunnel, a remote-access relay. */
const PROXY_HEADERS = ['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip', 'cf-connecting-ip', 'true-client-ip', 'x-original-host']

function hostOf(h: string): string | null {
  try { return new URL(h.includes('://') ? h : `http://${h}`).hostname.toLowerCase() } catch { return null }
}

/**
 * PURE. v2.98.1: did this request come from a page opened ON this computer? ALL of: the TCP peer is a
 * loopback address, the `Host` header names localhost / 127.0.0.1 / [::1], no proxy header is present,
 * and — for an action (`requireOrigin`) — the browser-set `Origin` is loopback too. The LAN fails the
 * peer; a tunnel or a remote-access relay fails the Host (it names the public name) or carries a
 * proxy header; a hostile site in this browser fails the Origin (a browser never lets a page forge it)
 * and DNS rebinding fails the Host. docs/security.md §7b states what this does NOT exclude.
 */
export function loopbackRequest(req: { headers: Headers }, peer: string | null | undefined, opts: { requireOrigin: boolean }): boolean {
  if (!peer || !isLoopbackAddress(peer)) return false
  if (PROXY_HEADERS.some(h => req.headers.has(h))) return false
  const host = hostOf(req.headers.get('host') ?? '')
  if (!host || !LOOPBACK_HOSTS.has(host)) return false
  const origin = req.headers.get('origin')
  if (origin === null) return !opts.requireOrigin
  const o = hostOf(origin)
  return o !== null && LOOPBACK_HOSTS.has(o)
}

/**
 * PURE. May the person the socket identified (`verifiedPerson`) get the personal browser through THIS request?
 * These checks only ever NARROW that verdict — no header grants anything to a socket that was not the person:
 *  - a page on this computer (`loopbackRequest`);
 *  - a socket whose own address is on the tailnet;
 *  - `tailscale serve`, which arrives on a loopback socket: the Host is a `.ts.net` name, tailscaled named the
 *    tailnet user (`Tailscale-User-Login`) and it did not mark the request as coming from Funnel (the internet).
 * Any other proxy or tunnel is refused.
 */
export function personalIngress(req: { headers: Headers }, peer: string | null | undefined): boolean {
  if (!peer || req.headers.has('tailscale-funnel-request')) return false
  if (loopbackRequest(req, peer, { requireOrigin: true }) || isTailnetAddress(peer)) return true
  return isLoopbackAddress(peer)
    && (hostOf(req.headers.get('host') ?? '')?.endsWith('.ts.net') ?? false)
    && !!req.headers.get('tailscale-user-login')?.trim()
}

/**
 * PURE. May this request drive a vault action? (review M1)
 *
 * The host's CSRF check (csrf.ts) is a cookie-riding defence and waves through any request WITHOUT a
 * cookie — which is every request on the `local` profile, the default. A web page the user has open
 * could then send "simple" POSTs (text/plain, no preflight) to 127.0.0.1 and, blind, freeze the
 * authenticator gate (20 wrong codes), keep the vault from auto-locking, or raise Hello prompts nobody
 * asked for. So every non-GET here, cookie or not, needs BOTH:
 *  - `Content-Type: application/json` — a cross-origin page cannot send it without a CORS preflight,
 *    which this server answers with no Allow-Origin for a foreign origin;
 *  - same-origin provenance: `Sec-Fetch-Site: same-origin` (every current browser sends it), or, from a
 *    browser too old to, an `Origin` that IS this host (or an exactly allowlisted one, as in cors.ts).
 * A request with neither header is not a page of ours (the CLI speaks over vault.sock) and is refused.
 */
export function vaultRequestAllowed(
  req: { method: string; headers: Headers }, host: string, origins: { allowlist: string[]; dev: boolean } = { allowlist: [], dev: false },
): { ok: true } | { ok: false; code: 'not-json' | 'not-same-origin' } {
  const m = req.method.toUpperCase()
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return { ok: true }
  const ct = (req.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
  if (ct !== 'application/json') return { ok: false, code: 'not-json' }
  const site = req.headers.get('sec-fetch-site')
  if (site !== null) return site === 'same-origin' ? { ok: true } : { ok: false, code: 'not-same-origin' }
  const origin = req.headers.get('origin')
  if (origin && (origin === `http://${host}` || origin === `https://${host}` || originAllowed(origin, origins.allowlist, origins.dev))) return { ok: true }
  return { ok: false, code: 'not-same-origin' }
}

const statusOf = (code: unknown): number => (code === 'stepup-required' ? 401 : code === 'bad-request' ? 400 : 403)

/** v2.98.1: the ONE way a vault JSON body leaves this module — every sentence made page-safe (ui-sentence.ts). */
function send(body: Record<string, unknown>, status: number, headers: Record<string, string>): Response {
  return new Response(JSON.stringify(uiReply(body, vaultLang() === 'pt' ? 'pt' : 'en')), { status, headers })
}

const HEARTBEAT_COOKIE = 'agentistics-vault-heartbeat'
function cookieValue(req: Request, name: string): string | null {
  const raw = req.headers.get('cookie') ?? ''
  for (const part of raw.split(';')) {
    const i = part.indexOf('=')
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim() || null
  }
  return null
}
function heartbeatCookie(token: string): string {
  return `${HEARTBEAT_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict`
}
function expiredHeartbeatCookie(): string {
  return `${HEARTBEAT_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`
}
function addHeartbeatCookie(response: Response, token: string | null): Response {
  response.headers.append('Set-Cookie', token === null ? expiredHeartbeatCookie() : heartbeatCookie(token))
  return response
}

/**
 * Answers a `/api/vault*` request, or `null` for a path that is not one of ours.
 *
 * COFRE.DESBLOQUEIO: a vault protected by its own password asks for it wherever a gesture would be
 * asked. The page sends it in `x-vault-password` (never in a URL, never in a cookie); it is held for
 * THIS request only (password-context.ts) and read by nothing but the password protector.
 */
/** The gate session an HTTP request is bound to — shared with the browser padlock, which spends the grant. */
export function vaultHttpSession(envSession: string): string { return `http:${envSession}` }

export async function handleVaultHttp(req: Request, url: URL, env: VaultHttpEnv): Promise<Response | null> {
  if (!url.pathname.startsWith('/api/vault')) return null
  return withVaultPassword(passwordInput(req.headers.get('x-vault-password')), () => handleVaultHttpInner(req, url, env))
}

async function handleVaultHttpInner(req: Request, url: URL, env: VaultHttpEnv): Promise<Response | null> {
  const json = { ...env.cors, 'Content-Type': 'application/json' }
  const noStore = { ...json, 'Cache-Control': 'no-store' }
  const grant = req.headers.get('x-vault-grant')
  // Review H2: the single-use proof the reply to this page's own unlock carried (memory only, like the grant).
  const fresh = req.headers.get('x-vault-fresh')
  // Namespaced so no cookie value can ever read as the local CLI's channel ('socket', gate.ts).
  const session = vaultHttpSession(env.session)
  const path = url.pathname
  if (!path.startsWith('/api/vault')) return null
  const allowed = vaultRequestAllowed(req, url.host, env.origins)
  if (!allowed.ok) {
    await req.body?.cancel().catch(() => {})
    const pt = vaultLang() === 'pt'
    return send({
      ok: false, code: allowed.code,
      sentence: pt ? 'Esta ação do cofre só pode vir do painel do agentop nesta máquina.' : 'This vault action can only come from the agentop dashboard on this machine.',
    }, 403, noStore)
  }
  const body = async (): Promise<Record<string, unknown>> => {
    const r = await readJsonLimited<Record<string, unknown>>(req, 4096)
    return r.ok && r.value && typeof r.value === 'object' ? r.value : {}
  }
  const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max
  const codeOf = (b: Record<string, unknown>): string | undefined => (str(b.code, 16) ? b.code : undefined)
  const reply = (r: { ok: boolean } & Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    send({ ...r, ...extra }, r.ok ? 200 : statusOf(r.code), noStore)
  // v2.98.1: whether THIS request is a page on this computer (actions need the browser's Origin too).
  const loopback = loopbackRequest(req, env.peer, { requireOrigin: req.method !== 'GET' })
  const bad = () => reply({ ok: false, code: 'bad-request', sentence: vaultLang() === 'pt' ? 'Requisição inválida.' : 'Bad request.' })

  if (path === '/api/vault' && req.method === 'GET') {
    // The inventory only after a step-up (`list`); the state alone is always readable.
    const s = await vaultStatus()
    if (s.state !== 'open') return send({ ...(await readVaultView([], async () => [], session, loopback)), locked: true }, 200, noStore)
    const g = await gate.requireVaultStepUp('list', { grant, session, loopback })
    if (!g.ok) {
      return send({
        needsStepUp: true, code: g.code, sentence: g.sentence, state: s.state, lockedBy: s.lockedBy ?? null,
        // What the screen needs to draw the step-up prompt itself — facts only, never an inventory.
        view: { ...(await readVaultView([], async () => [], session, loopback)), locked: false },
      }, statusOf(g.code), noStore)
    }
    return send({ ...(await readVaultView(undefined, undefined, session, loopback)) }, 200, noStore)
  }
  if (path === '/api/vault/stepup' && req.method === 'POST') {
    // COFRE.DESBLOQUEIO: no code — the person's proof (a gesture here, or the vault password header).
    await body()
    return reply(await gate.stepUpForRead({ session, loopback }))
  }
  if (path === '/api/vault/extend' && req.method === 'POST') {
    const b = await body()
    const g = await gate.requireVaultStepUp('extend-open', { session, grant, loopback, gestureToken: typeof b.gestureToken === 'string' ? b.gestureToken : undefined })
    if (!g.ok) return reply(g)
    const left = extendAutoLock()
    if (left === null) return reply({ ok: false, code: String('locked'), sentence: vaultLang() === 'pt' ? 'O cofre já está trancado.' : 'The vault is already locked.' })
    // A token only for the page's own grant, and under the arm's 30 s throttle (null = too soon: no new cookie).
    const token = loopback && gate.grantValid(grant, session, 'read') ? armVaultHeartbeatToken() : null
    const res = reply({ ok: true, autoLockInMs: left })
    return token === null ? res : addHeartbeatCookie(res, token)
  }
  if (path === '/api/vault/lock' && req.method === 'POST') {
    const b = await body()
    const r = await lockVaultNow({ grant, session, loopback, code: codeOf(b) })
    return r.ok
      ? addHeartbeatCookie(send({ ok: true, vault: await readVaultView([], async () => [], session, loopback) }, 200, noStore), null)
      : send({ error: r.error, code: r.code, sentence: r.error }, statusOf(r.code), noStore)
  }
  if (path === '/api/vault/init' && req.method === 'POST') {
    // Create the vault from the page: the very code path `agentop vault init` takes (`opInit`), with
    // the same auth rules — creating needs no proof (there is nothing to protect yet) but, like an
    // unlock, only a page on THIS computer may do it. `passphrase` is for a machine with no keychain.
    if (!loopback) {
      await req.body?.cancel().catch(() => {})
      return reply({ ok: false, code: 'init-not-here', sentence: vaultLang() === 'pt'
        ? 'O cofre só pode ser criado a partir do painel aberto no próprio computador.'
        : 'The vault can only be created from the dashboard open on this computer itself.' })
    }
    const b = await body()
    if (b.passphrase !== undefined && !str(b.passphrase, 1024)) return bad()
    const r = await opInit(typeof b.passphrase === 'string' ? { passphrase: b.passphrase } : {})
    return reply(r.reply as { ok: boolean } & Record<string, unknown>)
  }
  if (path === '/api/vault/unlock' && req.method === 'POST') {
    // Raises the gesture IN THE SERVICE; the code follows on /unlock/code (§2.2). VAULT.PERSONAL §10:
    // NEVER from another device — a Hello prompt on an empty desk is a prompt someone else can answer,
    // or no one. A phone opens with its own passkey or device key (/api/vault/phone/unlock).
    if (!loopback) {
      await req.body?.cancel().catch(() => {})
      return reply({ ok: false, code: 'unlock-not-here', sentence: vaultLang() === 'pt'
        ? 'Daqui não dá para usar o Windows Hello do computador. Abra o cofre com a digital deste celular ou com o código (se o computador permitir).'
        : 'This device cannot use the computer\'s Windows Hello. Open the vault with this phone\'s biometrics, or with the code if the computer allows it.' })
    }
    // Review H2: the page may declare the ONE action this unlock is for (`personal-grant:<sid>`); the reply
    // then carries a single-use proof for exactly that action, this session — and nobody else's request.
    const b = await body()
    const binding = typeof b.for === 'string' && FRESH_BINDING.test(b.for) ? b.for : null
    const wasOpen = vaultIsOpen()
    const u = await unlockWithGesture(undefined, binding ? { session, binding } : undefined)
    const response = reply(u.ok ? { ok: true, state: u.state, ...(u.fresh ? { fresh: u.fresh } : {}) } : u)
    return u.ok && u.state === 'open' && !wasOpen ? addHeartbeatCookie(response, rotateVaultHeartbeatToken()) : response
  }
  if (path === '/api/vault/unlock/code' && req.method === 'POST') {
    const b = await body()
    if (!str(b.code, 16)) return bad()
    // Owner 2026-10-03: the code that completes the unlock IS the step-up — it hands back the
    // 5-minute 'read' grant, so the list right behind the unlock never asks for a second code.
    const r = await gate.completeUnlock(b.code)
    const response = reply(r.ok ? { ok: true, grant: gate.mintGrant(session, 'read') } : r)
    return r.ok ? addHeartbeatCookie(response, rotateVaultHeartbeatToken()) : response
  }
  if (path === '/api/vault/auto-lock' && req.method === 'POST') {
    const b = await body()
    return reply(await gate.setAutoLockMinutes(b.minutes, { grant, session, loopback, code: codeOf(b) }))
  }
  if (path === '/api/vault/confirm-each-use' && req.method === 'POST') {
    const b = await body()
    return reply(await gate.setConfirmEachUse(b.enabled, { grant, session, loopback, code: codeOf(b) }))
  }
  if (path === '/api/vault/unlock-policy' && req.method === 'POST') {
    // Owner decision 2026-10-02: changing what an unlock asks costs the code AND the gesture, fresh.
    const b = await body()
    return reply(await gate.setUnlockPolicy({ mode: b.mode, hours: b.hours }, { grant, session, loopback, code: codeOf(b) }))
  }
  if (path === '/api/vault/auth-policy' && req.method === 'POST') {
    // Owner decision 2026-10-06: which proof each kind of action asks. The new policy is parsed (a
    // critical kind can never be "nothing") and the change is gated by the CURRENT 'settings' choice.
    const b = await body()
    return reply(await gate.setAuthPolicy(b.policy, { grant, session, loopback, code: codeOf(b) }))
  }
  if (path === '/api/vault/delivery-owner' && req.method === 'POST') {
    // ENTREGA.GARANTIDA §2.3.1: the owner's fresh proof for ONE delivery move. The reply carries a single-use
    // `delivery` grant the page sends back in `X-Agentop-Owner-Grant` on the delivery request — never in a URL.
    const b = await body()
    if (!str(b.pieceKey, 200) || !str(b.move, 200)) return bad()
    const r = await gate.requireDeliveryOwner({ session, loopback }, { pieceKey: b.pieceKey, move: b.move })
    return reply(r.ok ? { ok: true, ownerGrant: r.grant } : r)
  }
  if (path === '/api/vault/browser-unlock' && req.method === 'POST') {
    // NAVEGADOR S4b: the person's fresh proof before taking over a session's browser. The single-use grant goes
    // back in `X-Agentop-Owner-Grant` on `POST /api/browser/lock {lock:'unlocked'}` — never in a URL or a log.
    const b = await body()
    if (!str(b.managedId, 64)) return bad()
    const r = await gate.requireBrowserUnlockOwner({ session, loopback }, b.managedId)
    return reply(r.ok ? { ok: true, ownerGrant: r.grant } : r)
  }
  if (path === '/api/vault/browser-profiles' && req.method === 'POST') {
    // NAVEGADOR S12 r4: the person's fresh proof before "Delete profiles". The single-use grant goes back in
    // `X-Agentop-Owner-Grant` on `POST /api/browser/profiles/delete` — never in a URL or a log.
    await body()
    const r = await gate.requireBrowserProfilesOwner({ session, loopback })
    return reply(r.ok ? { ok: true, ownerGrant: r.grant } : r)
  }
  if (path === '/api/vault/personal-browser' && req.method === 'POST') {
    // NAVEGADOR S10 r3: the person's fresh proof for their OWN browser. Returns a short-lived grant the UI keeps in
    // memory and sends in `X-Agentop-Personal-Grant` (never a URL, never a cookie). `{revoke:true, grant}` ends it.
    const b = await body()
    if (b.revoke === true) {
      const { personalGrants } = await import('../browser/personal-grant')
      personalGrants().revoke(b.grant)
      return reply({ ok: true })
    }
    const r = await gate.mintPersonalBrowserGrant({ session, loopback }, {
      verifiedPerson: env.verifiedPerson === true && personalIngress(req, env.peer),
      vaultFallback: env.vaultFallback === true,
      silent: b.silent === true,
    })
    return reply(r.ok ? { ok: true, personalGrant: r.grant, expiresAt: r.expiresAt } : r)
  }
  if (path === '/api/vault/delivery-owner-mode' && req.method === 'POST') {
    const b = await body()
    return reply(await gate.setOwnerProofMode(b.mode, { session, loopback }))
  }
  if (path === '/api/vault/activity' && req.method === 'POST') {
    // The dashboard's input heartbeat (§5.1): human interaction resets the idle clock.
    if (!loopback) {
      await req.body?.cancel().catch(() => {})
      return reply({ ok: false, code: 'activity-not-here', sentence: vaultLang() === 'pt'
        ? 'A atividade do cofre só pode vir do painel aberto no próprio computador.'
        : 'Vault activity can only come from the dashboard on this computer.' })
    }
    const beat = acceptVaultHeartbeatToken(cookieValue(req, HEARTBEAT_COOKIE))
    if (beat === 'too-soon') {
      return reply({ ok: false, code: 'activity-too-soon', sentence: vaultLang() === 'pt'
        ? 'A batida do cofre chegou cedo demais; a próxima conta em 30 segundos.'
        : 'The vault heartbeat arrived too soon; the next one counts after 30 seconds.' })
    }
    if (beat !== 'ok') {
      return reply({ ok: false, code: 'activity-token', sentence: vaultLang() === 'pt'
        ? 'Esta batida do cofre não tem um token válido.'
        : 'This vault heartbeat has no valid token.' })
    }
    return send({ ok: true }, 200, noStore)
  }
  if (path === '/api/vault/activity/arm' && req.method === 'POST') {
    // A page recovers its tab capability only with PROOF it passed the vault's own gate: loopback, the
    // real input gesture, AND a valid 'read' grant bound to this HTTP session (minted only by a step-up
    // the person completed). A local process with curl has no such grant, so it cannot mint a token and
    // keep the vault open. After a reload the page's in-memory grant is gone: it is refused here
    // (`activity-grant`) until the person's next step-up/unlock hands the page a new one; the page then
    // arms on the next trusted gesture. Until then the idle clock simply runs (fails safe: it locks).
    const b = await body()
    if (!loopback) {
      return reply({ ok: false, code: 'activity-not-here', sentence: vaultLang() === 'pt'
        ? 'A atividade do cofre só pode vir do painel aberto no próprio computador.'
        : 'Vault activity can only come from the dashboard on this computer.' })
    }
    if (!vaultIsOpen()) {
      return reply({ ok: false, code: 'vault-locked', sentence: vaultLang() === 'pt' ? 'O cofre já está trancado.' : 'The vault is already locked.' })
    }
    if (b.gesture !== true) {
      return reply({ ok: false, code: 'activity-gesture', sentence: vaultLang() === 'pt'
        ? 'Armar a atividade do cofre exige uma interação real nesta página.'
        : 'Arming vault activity requires a real interaction on this page.' })
    }
    if (!gate.grantValid(grant, session, 'read')) {
      return reply({ ok: false, code: 'activity-grant', sentence: vaultLang() === 'pt'
        ? 'Para manter o cofre aberto por atividade, confirme sua identidade nesta página.'
        : 'To keep the vault open by activity, confirm your identity on this page.' })
    }
    const token = armVaultHeartbeatToken()
    if (token === null) {
      return reply({ ok: false, code: 'activity-too-soon', sentence: vaultLang() === 'pt'
        ? 'O token de atividade foi armado há pouco; tente de novo em 30 segundos.'
        : 'The activity token was armed a moment ago; try again in 30 seconds.' })
    }
    return addHeartbeatCookie(send({ ok: true }, 200, noStore), token)
  }

  // ── SECRETS.4 §7.1: the enrolment wizard and the sections' actions ────────────────────────────

  if (path === '/api/vault/setup-code' && req.method === 'POST') {
    // The wizard's FIRST step on a page's first enrolment: the setup code is spent here, before any
    // gesture, and the proof is held for this session for the rest of the wizard.
    const b = await body()
    if (!str(b.setupCode, 16)) return bad()
    return reply(await gate.acceptSetupCode({ session, loopback, setupCode: b.setupCode }))
  }
  if (path === '/api/vault/authenticator/begin' && req.method === 'POST') {
    // Re-enrolment is gated by the OLD code inside `beginAuthenticator`; the URI is served once.
    const b = await body()
    const label = typeof b.label === 'string' && /^[\w .@-]{1,64}$/.test(b.label) ? b.label : (hostname().replace(/[^\w.-]/g, '') || 'this machine').slice(0, 64)
    const r = await gate.beginAuthenticator({ code: codeOf(b), session, loopback, ...(str(b.setupCode, 16) ? { setupCode: b.setupCode } : {}) }, label)
    return reply(r.ok ? { ok: true, uri: r.uri, secret: r.secret } : r)
  }
  if (path === '/api/vault/authenticator/confirm' && req.method === 'POST') {
    const b = await body()
    if (!str(b.code, 16)) return bad()
    const r = await gate.confirmAuthenticator(b.code, { session })
    // The code just verified (with the vault open) is the step-up: hand back the 5-minute 'read' grant.
    return reply(r.ok ? { ok: true, grant: gate.mintGrant(session, 'read') } : r)
  }
  if (path === '/api/vault/recovery/begin' && req.method === 'POST') {
    // The FIRST recovery key needs only the open vault; a rotation is gated (code + gesture).
    const b = await body()
    const r = await gate.beginRecoveryKey({ code: codeOf(b), session, loopback, ...(str(b.setupCode, 16) ? { setupCode: b.setupCode } : {}) })
    return reply(r.ok ? { ok: true, words: r.words, positions: r.positions } : r)
  }
  if (path === '/api/vault/recovery/confirm' && req.method === 'POST') {
    const b = await body()
    if (!Array.isArray(b.typed) || b.typed.length !== 3 || !b.typed.every(w => str(w, 16))) return bad()
    return reply(await gate.confirmRecoveryKey(b.typed as string[], { session }))
  }
  if (path === '/api/vault/recover' && req.method === 'POST') {
    // v2.98.1: the 24 words from a page ON this computer only. Refused BEFORE the body is read when the
    // request is not loopback, so the words never even reach this process from the network. They are
    // never logged and never echoed; their entropy is zeroed inside recoverWithWords.
    if (!loopback) { await req.body?.cancel().catch(() => {}); return reply(await gate.recoverFromPage('', { session, loopback })) }
    const b = await body()
    if (!str(b.words, 400)) return bad()
    const r = await gate.recoverFromPage(b.words, { session, loopback })
    b.words = ''
    return reply(r.ok ? { ok: true, todo: r.todo } : r)
  }
  if (path === '/api/vault/local-proof' && req.method === 'POST') {
    const r = await gate.proveLocalHuman({ session, loopback })
    return reply(r.ok ? { ok: true, kind: r.kind } : r)
  }
  if (path === '/api/vault/presence/probe' && req.method === 'POST') {
    const b = await body()
    if (!isUnlockMethod(b.protector)) return bad()
    return reply(await gate.probePresence(b.protector, { code: codeOf(b), session, loopback, ...(str(b.setupCode, 16) ? { setupCode: b.setupCode } : {}) }))
  }
  if (path === '/api/vault/presence/progress' && req.method === 'GET') {
    // Polled by the page while its probe / enrolment request is in flight: "confirmation i of n".
    return send({ ok: true, progress: gate.gestureProgress({ session }) }, 200, noStore)
  }
  if (path === '/api/vault/presence/enroll' && req.method === 'POST') {
    const b = await body()
    if (!isUnlockMethod(b.protector)) return bad()
    // The 24 words are never accepted here; a page may only choose NEW words (leader decision 2).
    const r = await gate.enrolPresence(b.protector, { code: codeOf(b), session, loopback, ...(str(b.setupCode, 16) ? { setupCode: b.setupCode } : {}), ...(b.replaceRecovery === true ? { replaceRecovery: true } : {}) })
    return reply(r.ok ? { ok: true, removed: r.removed, recoveryOwed: r.recoveryOwed, ...('held' in r && r.held ? { held: true } : {}) } : r)
  }
  if (path === '/api/vault/presence/disable' && req.method === 'POST') {
    const b = await body()
    // v2.98.1: the main machine's 24 words may come from a page ON this computer (never from elsewhere).
    const words = loopback && str(b.words, 400) ? b.words : undefined
    const r = await gate.disablePresence({ code: codeOf(b), session, loopback }, words)
    return reply(r.ok ? { ok: true, replacedBy: r.replacedBy } : r)
  }
  if (path === '/api/vault/credentials' && req.method === 'GET') {
    const r = await gate.listCredentials({ grant, session, loopback })
    return reply(r)
  }
  // VAULT.PERSONAL: answered through THIS module's `reply` (the one JSON exit, page filter included).
  const phoneRoute = await handlePhoneHttp({ req, path, url, session, grant, loopback, reply })
  if (phoneRoute) return phoneRoute
  const personal = await handlePersonalHttp({ req, path, url, session, grant, fresh, loopback, reply, ...(env.caller ? { caller: env.caller } : {}) })
  if (personal) return personal
  return null
}
