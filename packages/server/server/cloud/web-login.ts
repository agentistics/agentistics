/**
 * cloud/web-login.ts — the "Sign in to Cloud" flow a PAGE drives (PV.9d), the asynchronous twin of
 * `cli-cloud.ts`'s login. The same service ops (`cloud-login-par` / `-exchange` / `-start` / `-poll`) do the
 * work; this module only holds the state a page polls, and no code, token or key: the loopback `code` goes
 * straight to the exchange.
 *
 *   loopback   the page opens `authorizationUrl`; the listener on 127.0.0.1 catches the redirect and the
 *              service redeems it. "Use a code" (offered after `CALLBACK_HINT_MS`) cancels it and starts the
 *              device flow under the same id.
 *   device     taken at once when the page is not on this computer (a phone's 127.0.0.1 is not this machine),
 *              over SSH / headless, when the Cloud has no loopback, or when no listener could be opened.
 *
 * One sign-in at a time: a new one cancels the previous. Everything is injected, so the rules are tests.
 */
/*
 * Imports nothing from the rest of the server: the PKCE listener, the polling loop and the "where is this
 * machine" decisions are HANDED IN (backup-routes.ts wires the real ones), so this module is a pure state
 * machine and gains no file or process capability of its own (delivery/doors.lint.test.ts).
 */
import { randomUUID } from 'node:crypto'

export type CloudReply =
  | ({ ok: true } & Record<string, unknown>)
  | { ok: false; code: string; sentence: string }
export type LoopbackOutcome = { status: 'code'; code: string } | { status: 'exchanged'; reply: ({ ok: boolean } & Record<string, unknown>) | null } | { status: 'error'; error: string } | { status: 'timeout' }
export interface LoopbackListener {
  readonly port: number
  /** Runs the code's redemption before the browser is answered (see `cloud/loopback.ts`). */
  onCode?(exchange: (code: string) => Promise<({ ok: boolean } & Record<string, unknown>) | null>): void
  wait(timeoutMs: number): Promise<LoopbackOutcome>
  close(): void
}

export type WebLoginPhase = 'browser' | 'code' | 'connected' | 'denied' | 'expired' | 'failed'
export type DeviceReason = 'remote' | 'ssh' | 'headless' | 'unavailable' | 'asked'

export interface WebLoginView {
  id: string
  phase: WebLoginPhase
  startedAt: number
  expiresAt: number
  /** When the "Use a code" button appears (browser phase only). */
  hintAt?: number
  authorizationUrl?: string
  userCode?: string
  verificationUri?: string
  verificationUriComplete?: string
  /** Why the code path was taken. */
  reason?: DeviceReason
  /** The Cloud's own refusal, for `failed`. */
  sentence?: string
}

export interface WebLoginDeps<Env = unknown> {
  newState: () => string
  poll: <R extends { status: string }>(start: { interval: number; expiresIn: number }, poll: () => Promise<R>, sleep?: (ms: number) => Promise<unknown>) => Promise<R | { status: 'expired' }>
  detectOs: (env: Env) => string
  planLogin: (env: Env, opts: { device: boolean }) => { mode: 'loopback' } | { mode: 'device'; reason: 'flag' | 'ssh' | 'headless' }
  /** After this long without a callback the page offers the code. */
  hintMs: number
  ask: (req: { op: string } & Record<string, unknown>) => Promise<CloudReply | null>
  hostname: () => string
  loginEnv: () => Env | Promise<Env>
  /** The one-shot 127.0.0.1 listener (`cloud/loopback.ts` resolves once it is bound). */
  listen: (state: string, opts: { accountOrigin: string }) => LoopbackListener | Promise<LoopbackListener>
  /** Runs once after a successful sign-in (the automatic backup set-up). */
  afterPaired?: () => Promise<void>
  now?: () => number
  sleep?: (ms: number) => Promise<unknown>
}

export const NO_SERVICE = 'The agentop service did not answer. Restart it (`agentop restart server`) and try again.'

const str = (v: unknown, max = 500): string => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').slice(0, max) : '')

export function createWebLogin<Env>(deps: WebLoginDeps<Env>) {
  const now = deps.now ?? Date.now
  interface Flow { view: WebLoginView; cancelled: boolean; listener: LoopbackListener | null; url: string; name: string; os: string }
  let current: Flow | null = null

  const stop = (f: Flow) => {
    f.cancelled = true
    f.listener?.close()
    f.listener = null
  }
  const finish = (f: Flow, phase: WebLoginPhase, sentence?: string) => {
    if (f.cancelled) return
    f.listener?.close()
    f.listener = null
    f.view = { id: f.view.id, phase, startedAt: f.view.startedAt, expiresAt: f.view.expiresAt, ...(sentence ? { sentence } : {}) }
  }
  const paired = async (f: Flow) => {
    finish(f, 'connected')
    await deps.afterPaired?.().catch(() => {})
  }

  async function runDevice(f: Flow, reason: DeviceReason): Promise<void> {
    const start = await deps.ask({ op: 'cloud-login-start', url: f.url, name: f.name, os: f.os })
    if (f.cancelled) return
    if (!start || !start.ok) return finish(f, 'failed', start ? str(start.sentence) : NO_SERVICE)
    const expiresIn = Number(start.expiresIn)
    f.view = {
      id: f.view.id, phase: 'code', reason, startedAt: f.view.startedAt, expiresAt: now() + expiresIn * 1000,
      userCode: str(start.userCode, 64), verificationUri: str(start.verificationUri), verificationUriComplete: str(start.verificationUriComplete),
    }
    void deps.poll(
      { interval: Number(start.interval), expiresIn },
      async () => {
        if (f.cancelled) return { status: 'expired' as const }
        const r = await deps.ask({ op: 'cloud-login-poll', handle: start.handle })
        if (!r || !r.ok) return { status: 'failed' as const, sentence: r ? str(r.sentence) : NO_SERVICE }
        return r as unknown as { status: string }
      },
      deps.sleep,
    ).then(async (r) => {
      if (f.cancelled) return
      if (r.status === 'paired') return paired(f)
      if (r.status === 'denied') return finish(f, 'denied')
      if (r.status === 'failed') return finish(f, 'failed', (r as { sentence?: string }).sentence)
      finish(f, 'expired')
    }).catch(() => finish(f, 'failed', NO_SERVICE))
  }

  async function runLoopback(f: Flow): Promise<void> {
    const state = deps.newState()
    let listener: LoopbackListener
    try {
      listener = await deps.listen(state, { accountOrigin: f.url })
    } catch {
      return runDevice(f, 'unavailable')
    }
    if (f.cancelled) return listener.close()
    f.listener = listener
    const par = await deps.ask({ op: 'cloud-login-par', url: f.url, name: f.name, os: f.os, port: listener.port, state })
    if (f.cancelled) return listener.close()
    if (!par || !par.ok) {
      listener.close()
      f.listener = null
      // A Cloud without loopback (older, or switched off), or a running service older than the op.
      if (par && (par.code === 'loopback_disabled' || par.code === 'bad-request')) return runDevice(f, 'unavailable')
      return finish(f, 'failed', par ? str(par.sentence) : NO_SERVICE)
    }
    const total = Math.max(1, Number(par.expiresIn)) * 1000
    f.view = {
      id: f.view.id, phase: 'browser', startedAt: f.view.startedAt, expiresAt: now() + total,
      hintAt: now() + deps.hintMs, authorizationUrl: str(par.authorizationUrl, 2048),
    }
    // The browser is held until this finishes, then sent to the account page that says "connected".
    listener.onCode?.((code) => deps.ask({ op: 'cloud-login-exchange', handle: par.handle, code }))
    void listener.wait(total).then(async (outcome) => {
      if (f.cancelled || f.listener !== listener) return
      if (outcome.status === 'timeout') return finish(f, 'expired')
      if (outcome.status === 'exchanged') {
        const r = outcome.reply
        if (!r || !r.ok) return finish(f, 'failed', r ? str(r.sentence) : NO_SERVICE)
        return paired(f)
      }
      if (outcome.status === 'error') return outcome.error === 'access_denied' ? finish(f, 'denied') : finish(f, 'failed')
      const r = await deps.ask({ op: 'cloud-login-exchange', handle: par.handle, code: outcome.code })
      if (f.cancelled) return
      if (!r || !r.ok) return finish(f, 'failed', r ? str(r.sentence) : NO_SERVICE)
      await paired(f)
    }).catch(() => finish(f, 'failed', NO_SERVICE))
  }

  return {
    /** `remote` = the page is not on this computer. */
    async start(o: { url: string; remote: boolean; device?: boolean }): Promise<WebLoginView> {
      if (current) stop(current)
      const env = await deps.loginEnv()
      const t = now()
      const f: Flow = {
        view: { id: randomUUID(), phase: 'browser', startedAt: t, expiresAt: t + 600_000 },
        cancelled: false, listener: null, url: o.url, name: str(deps.hostname(), 80) || 'agentop', os: deps.detectOs(env),
      }
      current = f
      const plan = deps.planLogin(env, { device: o.device === true })
      const reason: DeviceReason | null = o.remote ? 'remote' : plan.mode === 'device' ? (plan.reason === 'flag' ? 'asked' : plan.reason) : null
      try {
        if (reason) await runDevice(f, reason)
        else await runLoopback(f)
      } catch {
        finish(f, 'failed', NO_SERVICE)
      }
      return f.view
    },

    get(id?: string): WebLoginView | null {
      if (!current || current.cancelled || (id !== undefined && current.view.id !== id)) return null
      return current.view
    },

    /** "Use a code": drop the loopback request and start the device flow. */
    async useCode(id: string): Promise<WebLoginView | null> {
      if (!current || current.cancelled || current.view.id !== id) return null
      const old = current
      stop(old)
      const f: Flow = { ...old, view: { ...old.view, phase: 'code' }, cancelled: false, listener: null }
      current = f
      try {
        await runDevice(f, 'asked')
      } catch {
        finish(f, 'failed', NO_SERVICE)
      }
      return f.view
    },

    cancel(id: string): boolean {
      if (!current || current.view.id !== id) return false
      stop(current)
      current = null
      return true
    },
  }
}

export type WebLogin = ReturnType<typeof createWebLogin<never>>
