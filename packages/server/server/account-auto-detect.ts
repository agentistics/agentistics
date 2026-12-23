/**
 * account-auto-detect.ts — CONTAS.LOGIN-AUTO S1: reading WHO is already signed in, without ever touching
 * the secret that proves it.
 *
 * Everything here is gated by ONE predicate, `autoDetectHere()` (macOS, or Linux that is not WSL). On WSL
 * the owner mounted three accounts by hand and the provider apps live on the Windows side, so the
 * product behaves exactly as it did before this module existed: callers consult the predicate at CALL time
 * and fall through to the old code path when it is false.
 *
 * Rules every reader follows:
 *  - a reader receives text/JSON the caller already opened, extracts ONE whitelisted string and returns it;
 *    the document never leaves the function;
 *  - an unknown or malformed format yields `null` ("no name"), never a throw and never a wrong name;
 *  - a login's EXISTENCE is judged by `LOGIN_MARKER` (names only, never contents).
 */
import { release } from 'node:os'
import { join } from 'node:path'
import { HARNESS_LABELS, type HarnessId } from '@agentistics/core'
import { isWsl, type LoginEnv } from './cloud/login-env'

let forced: boolean | undefined
/** Tests only: pin the answer of the no-argument call (the host's own platform is what production reads). */
export function __setAutoDetectForTest(value: boolean | undefined): void { forced = value }

/** darwin, or linux that is not WSL. The ONLY switch for the new detection; WSL keeps today's behaviour. */
export function autoDetectHere(e?: LoginEnv): boolean {
  if (e === undefined && forced !== undefined) return forced
  const env = e ?? { platform: process.platform, env: process.env, kernelRelease: release() }
  return env.platform === 'darwin' || (env.platform === 'linux' && !isWsl(env))
}

/**
 * A file whose EXISTENCE (never its content) shows a harness without an identity probe has been
 * signed in. A harness with neither a probe nor a marker never binds a root by itself: "the login
 * session ended" is not a login (someone can close the pane). Being on disk, the evidence survives a
 * server restart.
 */
export const LOGIN_MARKER: Record<HarnessId, { path: string; anyEntryBut?: string[] } | null> = {
  claude: null, codex: null, copilot: null, antigravity: null, opencode: null, hermes: null,
  // kimi writes `config.toml` with its DEFAULT text on first start (so it is no evidence of a login)
  // and keeps the device-code login's token in `<KIMI_CODE_HOME>/credentials/` (its toolkit's
  // `FileTokenStorage(join(homeDir, 'credentials'))`, read from the kimi 0.41 bundle, 2026-10-16).
  // That folder also holds MCP OAuth state under `mcp/`, which is not a kimi login, so the marker is
  // "credentials/ has an entry other than mcp". Names only; no file in it is ever read.
  kimi: { path: 'credentials', anyEntryBut: ['mcp'] },
  gemini: { path: join('.gemini', 'oauth_creds.json') },
}

/** Does the root show a login? Existence (and, for a folder marker, entry NAMES) only — never content. */
export async function hasLoginMarker(
  harness: HarnessId, root: string,
  /** The caller's own `stat` / `readdir`: this module opens nothing itself (the doors lint pins who may touch the disk). */
  io: { stat: (path: string) => Promise<unknown>; readdir: (path: string) => Promise<string[]> },
): Promise<boolean> {
  const marker = LOGIN_MARKER[harness]
  if (!marker) return false
  const at = join(root, marker.path)
  if (!marker.anyEntryBut) return io.stat(at).then(() => true, () => false)
  const names = await io.readdir(at).catch(() => [] as string[])
  return names.some(n => !marker.anyEntryBut!.includes(n))
}

/** What a harness is called on a row that is signed in but cannot say as whom. */
export const connectedLabel = (harness: HarnessId): string => `${HARNESS_LABELS[harness].replace(/ CLI$/, '')} · conectado`

const MAIL = /^[^\s@]{1,64}@[^\s@]{1,190}$/
const asMail = (v: unknown): string | null => typeof v === 'string' && MAIL.test(v.trim()) ? v.trim() : null

/** gemini's `google_accounts.json` (`{active, old[]}`): the ACTIVE e-mail, or null. `old` is never read. */
export function geminiActiveAccount(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  return asMail((raw as { active?: unknown }).active)
}

/**
 * Codex's `auth.json`: the `email` claim of the id token's payload — one claim through the decoder
 * billing detection already uses (`readJwtClaim`, handed in so this module imports no file-touching code),
 * nothing else of the token read, nothing stored or logged. Absent
 * or unreadable: null (the caller keeps the account-id prefix).
 */
export function codexEmailClaim(raw: unknown, readJwtClaim: (jwt: string, claim: string) => unknown): string | null {
  const tokens = (raw as { tokens?: unknown } | null)?.tokens
  if (!tokens || typeof tokens !== 'object') return null
  const idToken = (tokens as { id_token?: unknown }).id_token
  if (typeof idToken !== 'string' || !idToken) return null
  return asMail(readJwtClaim(idToken, 'email'))
}

/**
 * GitHub CLI's `hosts.yml` (`<host>:` then indented `user: <login>`): the login of `host`, else of the
 * first host that names one. A line-level scan of two keys, so any other field — the token above all —
 * is never captured. Anything that does not look like a GitHub login yields null.
 */
export function ghHostsLogin(text: string, host?: string): { host: string; login: string } | null {
  const found: Array<{ host: string; login: string }> = []
  let at: string | null = null
  for (const line of text.split(/\r?\n/)) {
    const head = /^([A-Za-z0-9.-]+):\s*$/.exec(line)
    if (head) { at = head[1]!; continue }
    if (/^\S/.test(line)) { at = null; continue }
    const user = at ? /^\s+user:\s*['"]?([A-Za-z0-9][A-Za-z0-9_-]{0,38})['"]?\s*$/.exec(line) : null
    if (at && user) found.push({ host: at, login: user[1]! })
  }
  return (host ? found.find(f => f.host === host) : undefined) ?? found[0] ?? null
}

/** The variables through which gemini signs in with a key instead of a Google login. */
export const GEMINI_KEY_VARS = ['GEMINI_API_KEY', 'GOOGLE_API_KEY'] as const

/** Is one of them set (non-empty) in this environment? PRESENCE only: the value is never returned. */
export const geminiKeyInEnv = (env: Record<string, string | undefined>): boolean =>
  GEMINI_KEY_VARS.some(v => typeof env[v] === 'string' && env[v]!.trim() !== '')

/**
 * Switches through which gemini signs in with Google Cloud credentials it finds itself (Vertex AI with ADC,
 * Compute/Cloud Shell ADC) — gemini-cli-core 0.74.1 `getAuthTypeFromEnv`. `'true'` only; presence, never a value.
 */
export const GEMINI_ADC_SWITCHES = ['GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_GENAI_USE_GCA', 'GEMINI_CLI_USE_COMPUTE_ADC', 'CLOUD_SHELL'] as const
export const geminiAdcInEnv = (env: Record<string, string | undefined>): boolean =>
  GEMINI_ADC_SWITCHES.some(v => env[v] === 'true')

/**
 * kimi's `config.toml`: does a provider carry a credential (`api_key` inline or `api_key_env`)? kimi 2.9.1 signs
 * in with a provider key without writing `credentials/`. A line-level boolean: no value leaves the function.
 */
export function kimiProviderKeyInConfig(text: string): boolean {
  return text.split(/\r?\n/).some(line => /^\s*api_key(?:_env)?\s*=\s*(?:"[^"]|'[^']|[^\s#"'])/.test(line))
}

/** Does a `.env` text assign a non-empty value to one of them? A boolean: no value leaves the function. */
export function geminiKeyInDotenv(text: string): boolean {
  return text.split(/\r?\n/).some(line => new RegExp(`^\\s*(?:export\\s+)?(?:${GEMINI_KEY_VARS.join('|')})\\s*=\\s*(?:"[^"]|'[^']|[^\\s#"'])`).test(line))
}
