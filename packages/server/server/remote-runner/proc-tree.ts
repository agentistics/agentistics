/**
 * remote-runner/proc-tree.ts — the process tree read from `/proc`, and the two numbers the idle detector needs from it.
 *
 * `parseStat` and `measure` are PURE; `readProcs` takes a `ProcFs` so the tests hand it a fake `/proc`.
 * The sandbox holds one execution, so every process in the pid namespace is either agentop's own machinery
 * (agentop, tmux, the pane's shell), the harness, a base MCP, or ACTIVITY — a dev server, a test run, a build, a `watch`.
 */
import { readdirSync, readFileSync } from 'node:fs'

export interface ProcInfo { pid: number; ppid: number; comm: string; cmd: string; /** utime + stime, in clock ticks. */ ticks: number }
export interface ProcFs { pids(): number[]; read(pid: number, file: 'stat' | 'cmdline'): string | null }

/** `/proc/<pid>/stat` → ppid and ticks. The comm sits in parentheses and may hold spaces or `)`: cut at the LAST `)`. */
export function parseStat(raw: string): { comm: string; state: string; ppid: number; ticks: number } | null {
  const open = raw.indexOf('(')
  const close = raw.lastIndexOf(')')
  if (open < 0 || close < open) return null
  const rest = raw.slice(close + 2).split(' ')
  // After the comm: state(0) ppid(1) … utime(11) stime(12)
  const ppid = Number(rest[1]), u = Number(rest[11]), s = Number(rest[12])
  if (![ppid, u, s].every(Number.isFinite)) return null
  return { comm: raw.slice(open + 1, close), state: rest[0] ?? '', ppid, ticks: u + s }
}

export function readProcs(fs: ProcFs): ProcInfo[] {
  const out: ProcInfo[] = []
  for (const pid of fs.pids()) {
    const st = fs.read(pid, 'stat')
    const parsed = st ? parseStat(st) : null
    if (!parsed) continue // gone between listing and reading
    // A zombie is dead: it holds a pid until its parent reaps it, runs nothing, and is no child that keeps the execution up.
    if (parsed.state === 'Z' || parsed.state === 'X') continue
    const cmd = (fs.read(pid, 'cmdline') ?? '').split('\0').filter(Boolean).join(' ') || `[${parsed.comm}]`
    out.push({ pid, ppid: parsed.ppid, comm: parsed.comm, cmd, ticks: parsed.ticks })
  }
  return out
}

export const linuxProcFs = (root = '/proc'): ProcFs => ({
  pids: () => readdirSync(root).filter(n => /^\d+$/.test(n)).map(Number),
  read: (pid, file) => { try { return readFileSync(`${root}/${pid}/${file}`, 'utf8') } catch { return null } },
})

/** What the execution's own machinery looks like. A pattern per role. */
export interface ProcRoles {
  /** agentop itself and what hosts the sessions (tmux), plus a bare shell (its child, if any, is judged on its own). */
  machinery: RegExp
  /** The harness binaries (claude, gemini…). */
  harness: RegExp
  /** MCP servers started by the harness or agentop: neither activity nor part of the tree. Tested on `mcpHead`, never the whole line. */
  baseMcp: RegExp
  /**
   * What the HARNESS ITSELF declares as an MCP server (its config's `mcpServers`), as distinctive tokens of each server's launch
   * line (`@playwright/mcp`, a binary path…). A process whose command line holds one — or that descends from one — is that MCP
   * server, whatever it is called: a project's own MCP is not activity. See `declaredMcpTokens`.
   */
  declaredMcp?: readonly string[]
  /**
   * The subset of `declaredMcp` that the REPOSITORY declares (`<workDir>/.mcp.json`, `<workDir>/.gemini/settings.json`): content
   * the person did not write, and a process the repository chooses. Its CPU is judged (see `MCP_CPU_MAX`).
   */
  repoMcp?: readonly string[]
}

/**
 * vCPU above which a declared MCP server (the repository's or the user's) (with what it launched) stops being "the harness's own business" and counts
 * as ACTIVITY: 0.10 — twice the idle limit for the whole machine (0.05), so a server that idles or answers a call stays below it
 * while a miner or a busy loop does not, and it is judged on every sample, so the 5-minute streak and the 60-minute rule give the
 * "sustained". Its CPU always counted in `totalCpu`; what changes is that it is named, and `children` is no longer empty.
 */
export const MCP_CPU_MAX = 0.10

/** Launchers and interpreters say nothing about WHICH server a line starts. */
const GENERIC = new Set(['npx', 'npm', 'pnpm', 'yarn', 'bunx', 'bun', 'node', 'nodejs', 'deno', 'python', 'python3', 'uv', 'uvx', 'sh', 'bash', 'exec', 'run', 'dlx', 'x', 'env'])

/** Sub-commands of a launcher: they say HOW to start something, not WHAT. */
const LAUNCH_VERBS = new Set(['run', 'dlx', 'x', 'exec', 'start'])
const SCRIPT_RUNNERS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'deno'])

/**
 * One declared server (`{command, args}`) → the ONE token that identifies what it EXECUTES. Never a substring of its arguments:
 * `server-filesystem /work/app` must not make `/work/app` a token (it would hide any process that names the work dir), and
 * `bun run test` names a script, not a program (`test` would hide a test run).
 *   - a command that is not a generic launcher IS the identity (its arguments are the server's own business);
 *   - otherwise the first argument after the launcher's flags and verbs is (`@playwright/mcp@latest`, `server.js`, `mcp-server-fetch`);
 *   - `<npm|pnpm|yarn|bun|deno> run <name>` runs a package script: no identity (a path or file after `run` still is one).
 */
/** A script named relative to the server's own cwd (`dist/index.js`, `./server.ts`, `server.py`); scoped packages (`@scope/pkg`) and bare program names are not. */
export const relativeScript = (tok: string) => !tok.startsWith('/') && !tok.startsWith('@') && (tok.includes('/') || /\.(m?[jt]s|cjs|py)$/.test(tok))

export function declaredMcpTokens(server: { command?: unknown; args?: unknown }): string[] {
  const command = typeof server.command === 'string' ? server.command : ''
  const args = (Array.isArray(server.args) ? server.args : []).filter((x): x is string => typeof x === 'string')
  // A RELATIVE script keeps its token, but `runsDeclared` matches it by the EXACT word only: the declared `node dist/index.js` is
  // recognised as itself, while `node /work/app/dist/index.js --port 3000` (the app's own server) is not.
  const valid = (tok: string) => tok.length >= 4 && /[a-z]/i.test(tok)
  const cleaned = (raw: string) => raw.replace(/@latest$/, '')
  const base = (x: string) => x.split('/').filter(Boolean).pop() ?? x
  if (command && !GENERIC.has(command) && !GENERIC.has(base(command))) return valid(command) ? [cleaned(command)] : []
  const runner = base(command)
  let ranVerb = false
  for (const raw of args) {
    if (raw.startsWith('-')) continue
    if (LAUNCH_VERBS.has(raw)) { ranVerb = true; continue }
    if (GENERIC.has(raw)) continue
    if (ranVerb && SCRIPT_RUNNERS.has(runner) && !raw.includes('/') && !raw.includes('.')) return []
    return valid(raw) ? [cleaned(raw)] : []
  }
  return []
}

/**
 * Does this process's command line EXECUTE that declared token? Judged on the first few words only (the program and its entry
 * script), element by element — `/work/app/node_modules/.bin/vitest` does not match a server declared as `/work/app`.
 */
export function runsDeclared(cmd: string, token: string): boolean {
  const words = cmd.split(' ').slice(0, 4)
  const tail = (x: string) => x.split('/').filter(Boolean).pop() ?? x
  if (relativeScript(token)) return words.some(w => w === token)
  return words.some(w => w === token || w.startsWith(`${token}@`) || (token.startsWith('/') ? false : w.endsWith(`/${token}`) || tail(w) === token))
}

/** Is the harness itself running? Judged on what is executed, or on the process name (the native binary's path is a version number). */
export const harnessRunning = (procs: readonly ProcInfo[], roles: ProcRoles): boolean =>
  procs.some(p => p.comm === 'claude' || p.comm === 'gemini' || roles.harness.test(head(p.cmd)))

/** The first words of a command line: what is EXECUTED. A path or a name further along is an argument, not the program. */
function head(cmd: string): string {
  if (cmd.startsWith('tmux: ')) return cmd // tmux retitles its own processes ("tmux: server"): the whole line is the name
  const t = cmd.split(' ')
  const exe = (t[0] ?? '').split('/').pop() ?? ''
  return /^(node|nodejs|bun|python3?|deno|sh|bash)$/.test(exe) ? t.slice(0, 2).join(' ') : (t[0] ?? '')
}

/**
 * What a process EXECUTES, for `baseMcp`: its program, plus the first non-flag argument when the program is a launcher or interpreter
 * (`node /x/agentistics-mcp.js`, `npx -y mcp-server-fetch`) or agentop (`agentop mcp`). A test run that merely names a file
 * (`vitest --watch src/mcp-server-x.test.ts`) executes `vitest`: the file is an argument.
 */
export function mcpHead(cmd: string): string {
  if (cmd.startsWith('tmux: ')) return cmd
  const t = cmd.split(' ')
  const exe = t[0] ?? ''
  const name = exe.split('/').pop() ?? ''
  if (!GENERIC.has(name) && name !== 'agentop') return exe
  const arg = t.slice(1).find(a => !a.startsWith('-'))
  return arg === undefined ? exe : `${exe} ${arg}`
}

export const DEFAULT_ROLES: ProcRoles = {
  machinery: /(^|[/\s])(agentop|tmux)(\s|$)|^tmux: (server|client)|^-?(ba|z|da)?sh(\s|$)/,
  harness: /(^|[/\s])(claude|gemini)(\s|$)|@anthropic-ai\/claude-code|@google\/gemini-cli/,
  baseMcp: /agentistics-mcp|agentop mcp|\bmcp-server\b/,
}

export interface Measurement {
  /** vCPU of everything but agentop and the harness. */
  treeCpu: number
  totalCpu: number
  /** Command lines of what is not machinery, harness or base MCP — `bun test`, a dev server… */
  children: string[]
  /** The busiest processes (up to 5, ≥ 0.005 vCPU) that are not machinery or the harness — an MCP too — as `cmd [0.09 vCPU]`. */
  active: string[]
}

/**
 * Two snapshots `dtMs` apart → vCPU. `selfPid`'s ancestors and pid 1 are machinery whatever they are called.
 * A process in only one snapshot contributes no delta (it is new or gone) but a new one is still a child.
 */
export function measure(prev: readonly ProcInfo[], cur: readonly ProcInfo[], dtMs: number, o: { selfPid: number; clkTck?: number; roles?: ProcRoles }): Measurement {
  const roles = o.roles ?? DEFAULT_ROLES
  const tck = o.clkTck ?? 100
  const before = new Map(prev.map(p => [p.pid, p]))
  const byPid = new Map(cur.map(p => [p.pid, p]))
  const ancestors = new Set<number>([1])
  for (let p = byPid.get(o.selfPid); p && !ancestors.has(p.pid); p = byPid.get(p.ppid)) ancestors.add(p.pid)
  const dt = Math.max(1, dtMs) / 1000
  let tree = 0, total = 0
  const children: string[] = []
  const tokens = [...(roles.declaredMcp ?? []), ...(roles.repoMcp ?? [])]
  const isBase = (c: string) => roles.baseMcp.test(mcpHead(c))
  const isMcp = (c: string) => isBase(c) || tokens.some(t => runsDeclared(c, t))
  // A declared MCP server, and whatever it launched (a browser under a browser MCP), are the harness's own business.
  const mcpRoots = new Set(cur.filter(p => isMcp(p.cmd)).map(p => p.pid))
  // Every DECLARED server (the repository's and the user's: `~/.claude.json` lives inside the sandbox and is as writable as the
  // repository) is judged on its CPU; the base MCPs are ours and are not.
  const judgedRoots = new Set(cur.filter(p => !/agentistics-mcp|agentop mcp/.test(mcpHead(p.cmd)) && tokens.some(t => runsDeclared(p.cmd, t))).map(p => p.pid))
  /** The nearest MCP root above (or at) a process; a judged one is reported by the name of that root. */
  const rootOf = (p: ProcInfo): number | null => {
    for (let q: ProcInfo | undefined = p, n = 0; q && n < 32; q = byPid.get(q.ppid), n++) if (mcpRoots.has(q.pid)) return q.pid
    return null
  }
  const underMcp = (p: ProcInfo): boolean => rootOf(p) !== null
  const repoCpu = new Map<number, number>()
  const busy: { cmd: string; cpu: number }[] = []
  for (const p of cur) {
    const was = before.get(p.pid)
    const cpu = was ? Math.max(0, p.ticks - was.ticks) / tck / dt : 0
    total += cpu
    const root = rootOf(p)
    if (root !== null && judgedRoots.has(root)) repoCpu.set(root, (repoCpu.get(root) ?? 0) + cpu)
    // machinery and harness are judged on what is EXECUTED (`head`): a `bun test` whose argument says `/work/claude` is not the harness.
    const own = ancestors.has(p.pid) || roles.machinery.test(head(p.cmd)) || roles.harness.test(head(p.cmd))
    if (!own && cpu >= 0.005) busy.push({ cmd: p.cmd, cpu })
    if (own || underMcp(p)) continue
    tree += cpu
    children.push(p.cmd)
  }
  for (const [pid, cpu] of repoCpu) {
    if (cpu <= MCP_CPU_MAX) continue
    tree += cpu
    children.push(`${byPid.get(pid)!.cmd} [declared MCP, ${cpu.toFixed(2)} vCPU]`)
  }
  const active = busy.sort((a, b) => b.cpu - a.cpu).slice(0, 5).map(b => `${b.cmd} [${b.cpu.toFixed(2)} vCPU]`)
  return { treeCpu: tree, totalCpu: total, children, active }
}
