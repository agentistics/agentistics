/**
 * remote-runner/env.ts — PURE: the environment a remote execution's children get.
 *
 * The runner holds no real key. Whatever reaches a harness is the DUMMY key and the proxy's URLs: the real credential is
 * swapped in by the proxy outside the sandbox. This module builds that environment from an allowlist, never from "everything
 * minus a denylist", so a variable nobody thought about does not travel. The lease is read from a file and never enters it.
 */
export const DUMMY_KEY = 'agx-dummy'

export interface ProxyEnv {
  /** Base of the proxy, e.g. `http://proxy.runner-system.svc` (no trailing slash needed). */
  proxyUrl: string
  /** Behind the relay: its local CONNECT door (`connect-relay.ts`), where package managers go to reach the registries. */
  connectUrl?: string
  /** The runner CA bundle (public), when the proxy speaks TLS. */
  caFile?: string
  home: string
}

const PASS = ['PATH', 'LANG', 'LC_ALL', 'TERM', 'TZ', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR'] as const

/** The local relay (`relay.ts`): plain HTTP on this machine's loopback, which Claude and Gemini accept and which holds the mTLS itself. */
export const isLoopbackUrl = (u: string) => /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/.test(u)

export function childEnv(parent: Record<string, string | undefined>, p: ProxyEnv): Record<string, string> {
  const base = p.proxyUrl.replace(/\/+$/, '')
  // Behind the relay the children speak to 127.0.0.1 only: the outbound proxy variables name the relay's CONNECT door (never the
  // Cloud's proxy), loopback bypasses it, and no CA travels (the relay is the one TLS client).
  const viaRelay = isLoopbackUrl(base)
  const outbound = viaRelay ? p.connectUrl : base
  const env: Record<string, string> = {}
  for (const k of PASS) if (parent[k] !== undefined) env[k] = parent[k]!
  Object.assign(env, {
    HOME: p.home,
    ANTHROPIC_BASE_URL: `${base}/p/anthropic`,
    ANTHROPIC_API_KEY: DUMMY_KEY,
    // Gemini CLI reads this base URL (`GOOGLE_GEMINI_BASE_URL`, 0.55.1 and 0.74.1): HTTPS, or plain HTTP to localhost only.
    GOOGLE_GEMINI_BASE_URL: `${base}/p/gemini`,
    GEMINI_API_KEY: DUMMY_KEY,
    ...(outbound ? { HTTPS_PROXY: outbound, HTTP_PROXY: outbound, https_proxy: outbound, http_proxy: outbound } : {}),
    ...(outbound ? { NO_PROXY: viaRelay ? '127.0.0.1,localhost' : '', no_proxy: viaRelay ? '127.0.0.1,localhost' : '' } : {}),
    GIT_TERMINAL_PROMPT: '0',
    ...(p.caFile && !viaRelay ? { NODE_EXTRA_CA_CERTS: p.caFile, GIT_SSL_CAINFO: p.caFile } : {}),
  })
  return env
}

/** The git config that sends GitHub through the proxy, as `-c` arguments (no token anywhere). */
export function gitProxyArgs(proxyUrl: string): string[] {
  return ['-c', `url.${proxyUrl.replace(/\/+$/, '')}/git/github.com/.insteadOf=https://github.com/`]
}

/** Every name+value in `environ` that is not the dummy key, a proxy URL or a plain setting: what a sweep must not find. */
export function suspicious(environ: Record<string, string>, allow: { proxyUrl: string; connectUrl?: string }): string[] {
  const bad: string[] = []
  const base = allow.proxyUrl.replace(/\/+$/, '')
  for (const [k, v] of Object.entries(environ)) {
    if (/(KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|LEASE)/i.test(k) && v !== DUMMY_KEY) bad.push(k)
    else if (/^(sk-|ghp_|gho_|github_pat_|AIza|xox[bap]-)/.test(v)) bad.push(k)
    else if (/^https?:\/\//.test(v) && !v.startsWith(base) && v !== allow.connectUrl && /(URL|PROXY)/i.test(k)) bad.push(k)
  }
  return bad
}
