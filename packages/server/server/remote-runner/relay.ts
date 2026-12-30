/**
 * remote-runner/relay.ts — the local mTLS relay of a remote execution.
 *
 * The Cloud's outbound proxy demands a TLS CLIENT certificate. No harness presents one, and Gemini CLI takes a base URL only over
 * HTTPS or plain HTTP to localhost. So `agentop cloud-runner` listens on 127.0.0.1 (an ephemeral port), accepts the harnesses' and
 * git's plain requests there, and forwards them to the proxy over mTLS:
 *
 *   Claude  ANTHROPIC_BASE_URL        = http://127.0.0.1:<port>/p/anthropic   (+ ANTHROPIC_API_KEY=agx-dummy)
 *   Gemini  GOOGLE_GEMINI_BASE_URL    = http://127.0.0.1:<port>/p/gemini      (+ GEMINI_API_KEY=agx-dummy)
 *   git     url.http://127.0.0.1:<port>/git/github.com/.insteadOf=https://github.com/
 *   npm…    HTTPS_PROXY = http://127.0.0.1:<second port>   (connect-relay.ts)
 *
 * Rules, each with a test:
 *   - it listens on 127.0.0.1 ONLY, and answers a request whose Host is not that address (a page cannot reach it by DNS rebinding);
 *   - the client certificate and key exist only in this object's memory: never an environment variable, never a file, never a log;
 *   - if the mTLS handshake fails the request is REFUSED (502 `mtls_failed`): it is never retried without the certificate;
 *   - a request carrying `Origin`, `Sec-Fetch-Site`, `Sec-Fetch-Dest` or `Sec-Fetch-User` (a browser's; `Sec-Fetch-Mode` alone is Node's fetch) is refused 403 before the upstream is touched (CSRF);
 *   - only `/p/…` and `/git/…` are forwarded, to the one configured HTTPS upstream; the dummy key is whatever the harness holds,
 *     the real credential is swapped in by the proxy outside the sandbox;
 *   - the proxy demands the execution's lease token on EVERY request (mTLS or not): the relay adds it as `x-agx-lease` and drops
 *     any `x-agx-lease` / `Proxy-Authorization` a child sent, so a child can neither inject nor swap it. The token exists here and
 *     in the runner's memory only, never in a child's environment or arguments. Git takes this same road (`insteadOf` above);
 *   - a MODEL CALL that spends tokens (`isModelCall`) and comes back 2xx is reported to `onModelCall` — when its answer starts and
 *     again when its body has been read through — and nothing else is: this is the idle rule's one activity signal from outside the
 *     sandbox (idle.ts, DESIGN).
 */
export interface RelayTls { cert: string; key: string; ca?: string }

export interface RelayOptions {
  /** The outbound proxy, `https://…` (a plain upstream is refused). */
  upstream: string
  tls: RelayTls
  /** The execution's lease token, sent to the proxy and to nobody else. */
  leaseToken: string
  /** Bun's `fetch` takes `tls` per request; injected for the tests. */
  fetch?: (url: string, init: RequestInit & { tls?: { cert: string; key: string; ca?: string } }) => Promise<Response>
  log?: (line: string) => void
  /** A token-spending model call was answered 2xx (idle.ts): called at the answer's headers and at the end of its body. */
  onModelCall?: () => void
}

/**
 * The calls that SPEND the person's tokens, and only those: Anthropic `POST /v1/messages` (what Claude Code sends, with or without
 * `?beta=true`) and Gemini `POST …/models/<m>:generateContent|streamGenerateContent`. `count_tokens`, `countTokens`, the model
 * lists and the batch routes are free or not a turn: they never count as activity, or a loop of free calls would hold the slot.
 */
export function isModelCall(method: string, pathname: string): boolean {
  if (method !== 'POST') return false
  if (pathname === '/p/anthropic/v1/messages') return true
  return /^\/p\/gemini\/v1(beta|alpha)?\/models\/[^/:]+:(generateContent|streamGenerateContent)$/.test(pathname)
}

export interface Relay { url: string; port: number; hostname: string; stop(): void }

const ALLOWED = /^\/(p|git)\//
/** Only the relay says who this execution is: whatever a child put in these is dropped. */
const LEASE_HEADERS = new Set(['x-agx-lease', 'proxy-authorization'])
/** `u.pathname` keeps `%2f` encoded, and it goes to the upstream as it came: the relay never decodes a path (the proxy must not either). */
const SIMPLE_FORM = /^\s*(application\/x-www-form-urlencoded|multipart\/form-data|text\/plain)\b/i
const BROWSER_ONLY = new Set(['sec-fetch-site', 'sec-fetch-dest', 'sec-fetch-user'])
const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'host', 'content-length'])

export function startRelay(o: RelayOptions): Relay {
  if (!/^https:\/\//.test(o.upstream)) throw new Error('the relay talks mTLS: its upstream must be https')
  if (!o.tls.cert || !o.tls.key) throw new Error('the relay needs the execution\'s client certificate and key')
  // Checked here, with a message that does not carry the value: a header the runtime rejects would print it.
  if (!/^[\x21-\x7e]+$/.test(o.leaseToken)) throw new Error('the relay needs the execution\'s lease token')
  const upstream = o.upstream.replace(/\/+$/, '')
  const doFetch = o.fetch ?? ((url, init) => fetch(url, init as RequestInit))
  const tls = { cert: o.tls.cert, key: o.tls.key, ...(o.tls.ca ? { ca: o.tls.ca } : {}) }
  const log = o.log ?? (() => {})

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      // A request line the server cannot parse (no Host, an authority-form CONNECT) is a refusal, never an exception.
      if (req.method === 'CONNECT') return json(405, 'method_not_allowed')
      const host = req.headers.get('host')
      if (!host) return json(400, 'bad_request')
      if (host !== `127.0.0.1:${server.port}`) return json(421, 'bad_host')
      let u: URL
      try { u = new URL(req.url) } catch { return json(400, 'bad_request') }
      // CSRF: the sandbox's own browser (Playwright MCP) can POST here with `no-cors`, and the proxy would add the real credential.
      // Harnesses and git never send `Origin` or `Sec-Fetch-*`; a browser always does. Refused before anything leaves the machine.
      // `Sec-Fetch-Mode` ALONE is tolerated: Node's fetch (undici) adds `sec-fetch-mode: cors` to every request, and the Gemini SDK
      // runs on it. A browser always adds `Site` and `Dest` too (to 127.0.0.1 as well), and `Origin` on every non-simple request.
      let browser = req.headers.has('origin')
      req.headers.forEach((_v, k) => { if (BROWSER_ONLY.has(k.toLowerCase())) browser = true })
      if (browser) return json(403, 'browser_request')
      // The only bodies a cross-site form can send are these three; no harness or git speaks them.
      if (req.method !== 'GET' && req.method !== 'HEAD' && SIMPLE_FORM.test(req.headers.get('content-type') ?? '')) return json(415, 'unsupported_media_type')
      if (!ALLOWED.test(u.pathname)) return json(404, 'not_relayed')
      const headers = new Headers()
      req.headers.forEach((v, k) => { if (!HOP.has(k.toLowerCase()) && !LEASE_HEADERS.has(k.toLowerCase())) headers.set(k, v) })
      headers.set('x-agx-lease', o.leaseToken)
      const hasBody = req.method !== 'GET' && req.method !== 'HEAD'
      let up: Response
      try {
        up = await doFetch(`${upstream}${u.pathname}${u.search}`, { method: req.method, headers, ...(hasBody ? { body: req.body, duplex: 'half' } : {}), redirect: 'manual', tls } as RequestInit)
      } catch (e) {
        // A failed handshake (a certificate the proxy does not take, a CA that does not match) is the proxy saying NO: say so, once, and stop.
        log(`[relay] upstream refused or unreachable: ${(e as { code?: string }).code ?? (e as Error).name}`)
        return json(502, 'mtls_failed')
      }
      const out = new Headers()
      up.headers.forEach((v, k) => { if (!HOP.has(k.toLowerCase()) && k.toLowerCase() !== 'content-encoding') out.set(k, v) })
      if (o.onModelCall && up.status >= 200 && up.status < 300 && isModelCall(req.method, u.pathname)) {
        const mark = () => { try { o.onModelCall!() } catch { /* a signal never breaks the relay */ } }
        mark()
        // A streamed answer can last minutes: its end is a second sign of the same call, so a long generation is not read as silence.
        const body = up.body ? up.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ flush: mark })) : null
        return new Response(body, { status: up.status, headers: out })
      }
      return new Response(up.body, { status: up.status, headers: out })
    },
  })
  return { url: `http://127.0.0.1:${server.port}`, port: server.port ?? 0, hostname: server.hostname ?? '', stop: () => { void server.stop(true) } }
}

const json = (status: number, code: string) => new Response(JSON.stringify({ error: code }), { status, headers: { 'content-type': 'application/json' } })
