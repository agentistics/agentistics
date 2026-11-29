/**
 * cloud/loopback.ts — the machine's half of "login = pairing" (contract 1.5): PKCE and the one-shot
 * listener the browser is redirected to (RFC 8252 §7.3).
 *
 * The listener binds the IPv4 loopback literal only, on an ephemeral port, waits for ONE valid
 * `GET /cb` carrying the `state` this machine pushed, and then closes. Anything else is refused with
 * the status `fixtures/v1/pairing-callback.json` says and the listener keeps waiting. The `code` is
 * a one-time credential that only redeems with this machine's DPoP key and PKCE verifier; it is
 * still never logged, and the page it is delivered on tells the browser not to leak it (no-referrer,
 * no-store). It never reaches a log, an error or a reply — only the exchange.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { PUSHED_AUTHORIZATION } from '@agentistics/contract'

const b64url = (b: Uint8Array): string => Buffer.from(b).toString('base64url')

/** PKCE (RFC 7636) S256: a 43-character verifier and its challenge. */
export function newPkce(): { verifier: string; challenge: string } {
  const verifier = b64url(randomBytes(32))
  return { verifier, challenge: b64url(createHash('sha256').update(verifier).digest()) }
}

/** 22 URL-safe characters (128 bits); inside the contract's `statePattern`. */
export const newState = (): string => b64url(randomBytes(16))

export const redirectUriFor = (port: number): string => `http://127.0.0.1:${port}${PUSHED_AUTHORIZATION.callbackPath}`

const CODE = new RegExp(PUSHED_AUTHORIZATION.codePattern)
const STATE = new RegExp(PUSHED_AUTHORIZATION.statePattern)
export const isCode = (v: string): boolean => CODE.test(v)
export const isState = (v: string): boolean => STATE.test(v)

export type CallbackVerdict =
  | { result: 'code'; code: string }
  | { result: 'error'; error: string }
  | { result: 'refused'; status: 400 | 404 }

const sameState = (a: string, b: string): boolean => {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

/** What the listener makes of one request. Pure: the fixture `pairing-callback.json` is its table. */
export function judgeCallback(method: string, path: string, query: string, expectedState: string): CallbackVerdict {
  if (method !== 'GET' || path !== PUSHED_AUTHORIZATION.callbackPath) return { result: 'refused', status: 404 }
  const q = new URLSearchParams(query)
  const states = q.getAll('state')
  if (states.length !== 1 || !sameState(states[0]!, expectedState)) return { result: 'refused', status: 400 }
  const codes = q.getAll('code')
  const errors = q.getAll('error')
  if (codes.length + errors.length !== 1) return { result: 'refused', status: 400 }
  if (codes.length === 1) return isCode(codes[0]!) ? { result: 'code', code: codes[0]! } : { result: 'refused', status: 400 }
  const error = errors[0]!
  return (PUSHED_AUTHORIZATION.callbackErrors as readonly string[]).includes(error) ? { result: 'error', error } : { result: 'refused', status: 400 }
}

export type LoopbackOutcome = { status: 'code'; code: string } | { status: 'error'; error: string } | { status: 'timeout' }

export interface LoopbackListener {
  readonly port: number
  readonly redirectUri: string
  /** Resolves with the first valid callback, or `timeout`. Callable once. */
  wait(timeoutMs: number): Promise<LoopbackOutcome>
  close(): void
}

const page = (title: string, line: string): string =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
  `<title>${title}</title><body style="font:16px system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1rem">` +
  `<h1 style="font-size:1.25rem">${title}</h1><p>${line}</p></body></html>`

const HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
  'x-content-type-options': 'nosniff',
} as const

const reply = (status: number, title: string, line: string): Response => new Response(page(title, line), { status, headers: HEADERS })

/** Binds 127.0.0.1 on an ephemeral port (never the agentistics ports: the OS picks a free one). */
export function startLoopbackListener(state: string): LoopbackListener {
  let settle: (o: LoopbackOutcome) => void = () => {}
  const done = new Promise<LoopbackOutcome>((resolve) => { settle = resolve })
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      const url = new URL(req.url)
      // A DNS-rebinding page reaches this socket under another Host: only the literal we bound answers.
      if (req.headers.get('host') !== `127.0.0.1:${server.port}`) return reply(400, 'Not here', 'This address only answers the agentistics app.')
      const verdict = judgeCallback(req.method, url.pathname, url.search.slice(1), state)
      if (verdict.result === 'refused') return reply(verdict.status, 'Not here', 'This address only answers the agentistics app.')
      if (verdict.result === 'code') {
        settle({ status: 'code', code: verdict.code })
        return reply(200, 'You are signed in', 'You can close this tab and go back to the agentistics app.')
      }
      settle({ status: 'error', error: verdict.error })
      return reply(200, 'Sign-in stopped', 'Nothing was connected. You can close this tab and go back to the agentistics app.')
    },
  })
  const port = server.port as number
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    // Graceful: the answer to the callback that just settled is still in flight.
    void server.stop()
  }
  return {
    port,
    redirectUri: redirectUriFor(port),
    async wait(timeoutMs) {
      let timer: ReturnType<typeof setTimeout> | undefined
      const timeout = new Promise<LoopbackOutcome>((resolve) => { timer = setTimeout(() => resolve({ status: 'timeout' }), timeoutMs) })
      try {
        return await Promise.race([done, timeout])
      } finally {
        clearTimeout(timer)
      }
    },
    close,
  }
}
