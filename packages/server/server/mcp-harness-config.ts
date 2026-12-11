/**
 * mcp-harness-config.ts — PURE: the MCP servers of OpenCode and Hermes, in the shape the MCP panel already speaks.
 *
 * `mcp-config.ts` is Claude's version of the same questions. This one answers them for the two assistants whose
 * configuration lives elsewhere (measured on OpenCode 1.19.5 and Hermes 2026.9.24):
 *
 * - OpenCode keeps them under `mcp` in `~/.config/opencode/opencode.json[c]` (user) and `<repo>/opencode.json[c]`
 *   (project), `{type:'local', command:[…], environment}` or `{type:'remote', url, headers}`, each with `enabled`.
 *   `opencode mcp add` turns a numeric argument into a JSON number (and then refuses its own file), and there is no
 *   `remove`, so the file is edited here, only under `mcp`, with comments and unknown keys left as they were.
 * - Hermes keeps them under `mcp_servers` in `~/.hermes/config.yaml` and has `hermes mcp add/remove/test`, which
 *   asks questions on stdin; the answers are built here.
 *
 * SECRETS. A `vault://name` value in a stdio server's `env` is never resolved into the file: the command is wrapped
 * in `agentop vault exec`, which asks the vault for the value when the server starts (granted session only).
 */
import type { McpScope, McpServer, McpTransport } from './mcp-config'

export const MANAGED_MCP_HARNESSES = ['opencode', 'hermes'] as const
export type ManagedMcpHarness = (typeof MANAGED_MCP_HARNESSES)[number]
export const isManagedMcpHarness = (v: unknown): v is ManagedMcpHarness =>
  typeof v === 'string' && (MANAGED_MCP_HARNESSES as readonly string[]).includes(v)

/** Where each assistant can keep a server. Hermes has one file and no per-directory one. */
export const MANAGED_SCOPES: Record<ManagedMcpHarness, McpScope[]> = {
  opencode: ['user', 'project'],
  hermes: ['user'],
}

/** Narrower than Claude's: Hermes addresses an entry by a dotted path (`mcp_servers.<name>.…`). */
const NAME_SHAPE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
export const validManagedName = (name: string): boolean => NAME_SHAPE.test(name)

/** A server, in the assistant-neutral form: what a pasted JSON means before it is written anywhere. */
export interface ServerSpec {
  command?: string
  args: string[]
  env: Record<string, string>
  url?: string
  headers: Record<string, string>
  transport: McpTransport
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

const stringMap = (v: unknown): Record<string, string> => {
  if (!isRecord(v)) return {}
  const out: Record<string, string> = {}
  for (const [k, x] of Object.entries(v)) if (typeof x === 'string' || typeof x === 'number' || typeof x === 'boolean') out[k] = String(x)
  return out
}

const strings = (v: unknown): string[] => Array.isArray(v) ? v.filter(a => typeof a === 'string' || typeof a === 'number').map(String) : []

/** A config object — Claude's shape (`command` + `args` + `env`) or OpenCode's (`command: […]` + `environment`). */
export function specFromConfig(cfg: Record<string, unknown>): ServerSpec {
  const list = Array.isArray(cfg.command) ? strings(cfg.command) : null
  const command = list ? list[0] : typeof cfg.command === 'string' && cfg.command !== '' ? cfg.command : undefined
  const args = list ? list.slice(1) : strings(cfg.args)
  const url = typeof cfg.url === 'string' && cfg.url !== '' ? cfg.url : undefined
  const type = typeof cfg.type === 'string' ? cfg.type.toLowerCase() : ''
  const transport: McpTransport = type === 'sse' || type === 'ws' || type === 'http' ? type
    : url && !command ? 'http' : 'stdio'
  return {
    ...(command ? { command } : {}),
    args,
    env: stringMap(cfg.env ?? cfg.environment),
    ...(url ? { url } : {}),
    headers: stringMap(cfg.headers),
    transport,
  }
}

// ── the vault wrapper ──────────────────────────────────────────────────────────────────────────

export const isVaultRef = (v: string): boolean => v.startsWith('vault://')
/** Hermes runs an MCP child with a filtered environment; this is how the session identity reaches `vault exec`. */
export const HERMES_SESSION_PASSTHROUGH = '${AGENTOP_MANAGED_ID}'

export interface VaultLauncher { command: string; args: string[] }

/** A spec whose `vault://` env values are resolved at start by `agentop vault exec`, never stored. */
export function wrapVault(spec: ServerSpec, launcher: VaultLauncher, harness: ManagedMcpHarness): ServerSpec {
  const refs = Object.entries(spec.env).filter(([, v]) => isVaultRef(v))
  if (refs.length === 0 || !spec.command) return spec
  const env = Object.fromEntries(Object.entries(spec.env).filter(([, v]) => !isVaultRef(v)))
  if (harness === 'hermes') env.AGENTOP_MANAGED_ID = HERMES_SESSION_PASSTHROUGH
  return {
    ...spec,
    command: launcher.command,
    args: [...launcher.args, 'vault', 'exec', ...refs.flatMap(([k, v]) => ['--env', `${k}=${v}`]), '--', spec.command, ...spec.args],
    env,
  }
}

/** The exact inverse, so the panel shows the server the person added and not the wrapper around it. */
export function unwrapVault(spec: ServerSpec): ServerSpec {
  const i = spec.args.findIndex((a, n) => a === 'vault' && spec.args[n + 1] === 'exec')
  if (i < 0) return spec
  const sep = spec.args.indexOf('--', i + 2)
  if (sep < 0 || sep + 1 >= spec.args.length) return spec
  const env = { ...spec.env }
  if (env.AGENTOP_MANAGED_ID === HERMES_SESSION_PASSTHROUGH) delete env.AGENTOP_MANAGED_ID
  for (let n = i + 2; n + 1 < sep; n += 2) {
    if (spec.args[n] !== '--env') return spec
    const [k, ...v] = spec.args[n + 1]!.split('=')
    env[k!] = v.join('=')
  }
  const [command, ...args] = spec.args.slice(sep + 1)
  return { ...spec, command: command!, args, env }
}

export const usesVault = (spec: ServerSpec): boolean => Object.values(spec.env).some(isVaultRef)

// ── reading ────────────────────────────────────────────────────────────────────────────────────

/** What the panel shows: env VALUES blanked (a `vault://` name is not a secret and stays), headers likewise. */
function toServer(name: string, spec: ServerSpec, scope: McpScope, projectPath: string | undefined, enabled: boolean): McpServer {
  const blank = (m: Record<string, string>) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, isVaultRef(v) ? v : '']))
  const shown: Record<string, unknown> = {
    ...(spec.command ? { command: spec.command, ...(spec.args.length ? { args: spec.args } : {}) } : {}),
    ...(spec.url ? { type: spec.transport === 'stdio' ? 'http' : spec.transport, url: spec.url } : {}),
    ...(Object.keys(spec.env).length ? { env: blank(spec.env) } : {}),
    ...(Object.keys(spec.headers).length ? { headers: blank(spec.headers) } : {}),
  }
  return {
    name,
    scope,
    transport: spec.transport,
    config: JSON.stringify(shown, null, 2),
    ...(spec.command ? { command: spec.command } : {}),
    ...(spec.args.length ? { args: spec.args } : {}),
    ...(Object.keys(spec.env).length ? { envKeys: Object.keys(spec.env) } : {}),
    ...(spec.url ? { url: spec.url } : {}),
    ...(projectPath ? { projectPath } : {}),
    ...(enabled ? {} : { enabled: false }),
  }
}

function serversFromEntries(map: unknown, scope: McpScope, projectPath?: string): McpServer[] {
  if (!isRecord(map)) return []
  return Object.entries(map).flatMap(([name, raw]) => {
    if (name === '' || !isRecord(raw)) return []
    return [toServer(name, unwrapVault(specFromConfig(raw)), scope, projectPath, raw.enabled !== false)]
  })
}

export const serversFromOpencode = (doc: unknown, scope: McpScope, projectPath?: string): McpServer[] =>
  serversFromEntries(isRecord(doc) ? doc.mcp : undefined, scope, projectPath)

export const serversFromHermes = (doc: unknown): McpServer[] =>
  serversFromEntries(isRecord(doc) ? doc.mcp_servers : undefined, 'user')

// ── writing ────────────────────────────────────────────────────────────────────────────────────

/** The OpenCode entry: one `command` array, `environment`, and `enabled` (a missing one is refused by OpenCode). */
export function opencodeEntry(spec: ServerSpec): Record<string, unknown> {
  if (spec.command) {
    return {
      type: 'local', command: [spec.command, ...spec.args],
      ...(Object.keys(spec.env).length ? { environment: spec.env } : {}),
      enabled: true,
    }
  }
  return {
    type: 'remote', url: spec.url,
    ...(Object.keys(spec.headers).length ? { headers: spec.headers } : {}),
    enabled: true,
  }
}

/** `hermes mcp add <name> …`. `--args` swallows the rest of the line, so it goes last. */
export function hermesAddArgs(name: string, spec: ServerSpec): string[] {
  const out = ['mcp', 'add', name]
  if (spec.command) {
    out.push('--command', spec.command)
    const env = Object.entries(spec.env)
    if (env.length) out.push('--env', ...env.map(([k, v]) => `${k}=${v}`))
    if (spec.args.length) out.push('--args', ...spec.args)
  } else {
    out.push('--url', spec.url ?? '')
  }
  return out
}

/**
 * The answers `hermes mcp add` reads, in order: a URL server is first asked whether it needs authentication (no —
 * headers are set with `config set` afterwards), then "enable all tools?" or "save anyway?" (yes).
 */
export const hermesAddAnswers = (spec: ServerSpec): string => `${spec.command ? '' : 'n\n'}y\ny\ny\n`

// ── testing ────────────────────────────────────────────────────────────────────────────────────

export type ManagedCheck =
  | { outcome: 'answers'; tools?: number }
  | { outcome: 'not-found' | 'exited' | 'timeout' | 'unreachable' | 'disabled' | 'uncheckable' | 'needs-session' }

// eslint-disable-next-line no-control-regex
const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')

/** One server's verdict out of `opencode mcp list` ("● ✓ name connected", the error on the next line). */
export function checkFromOpencodeList(out: string, name: string, remote: boolean): ManagedCheck {
  const lines = stripAnsi(out).split('\n')
  const row = new RegExp(`[✓✗○]\\s+${name.replace(/[-]/g, '\\-')}\\s+(.+?)\\s*$`)
  const at = lines.findIndex(l => row.test(l))
  if (at < 0) return { outcome: 'uncheckable' }
  const status = row.exec(lines[at]!)![1]!.toLowerCase()
  if (status.startsWith('connected')) return { outcome: 'answers' }
  if (status.startsWith('disabled')) return { outcome: 'disabled' }
  const detail = lines.slice(at + 1, at + 3).join(' ')
  if (/ENOENT|not found/i.test(detail)) return { outcome: 'not-found' }
  if (/timed? ?out/i.test(detail)) return { outcome: 'timeout' }
  return { outcome: remote ? 'unreachable' : 'exited' }
}

/** The verdict of `hermes mcp test <name>`. */
export function checkFromHermesTest(out: string, remote: boolean): ManagedCheck {
  const text = stripAnsi(out)
  if (/✓ Connected/.test(text)) {
    const n = /Tools discovered:\s*(\d+)/.exec(text)
    return { outcome: 'answers', ...(n ? { tools: Number(n[1]) } : {}) }
  }
  if (/missing executable|No such file/i.test(text)) return { outcome: 'not-found' }
  if (/timed? ?out/i.test(text)) return { outcome: 'timeout' }
  if (/Connection failed|✗/.test(text)) return { outcome: remote ? 'unreachable' : 'exited' }
  return { outcome: 'uncheckable' }
}
