/**
 * mcp-harness.ts — the MCP panel for OpenCode and Hermes: list, add, replace, remove and test, in the assistant's own
 * configuration. The rules are the pure `mcp-harness-config.ts`; this is the IO.
 *
 * Writes touch only the MCP section: OpenCode's file is edited with `jsonc-parser` (comments and other keys stay),
 * Hermes is written by `hermes mcp …`. The `agentistics` server is the one thing nobody removes here: agentistics
 * hands it to every session itself.
 */
import { existsSync } from 'node:fs'
import { chmod, mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { applyEdits, modify, parse, type ParseError } from 'jsonc-parser/lib/esm/main.js'
import { HARNESS_LABELS, hasVaultHeader, vaultHeaderRefusalText } from '@agentistics/core'
import { HERMES_DIR } from './config'
import { agentisticsMcpLaunch, CANONICAL_MCP_NAME } from './mcp-launch'
import { opencodeConfigDir, stripJsonc } from './opencode-mcp'
import { findHarnessBinary, harnessSearchPath } from './sessions/user-path'
import { parseMcpPaste, type McpScope, type McpServer } from './mcp-config'
import { mcpRunState, type ProcArgv } from './mcp-status'
import {
  MANAGED_SCOPES, checkFromHermesTest, checkFromOpencodeList, hermesAddAnswers, hermesAddArgs,
  opencodeEntry, serversFromHermes, serversFromOpencode, specFromConfig, unwrapVault, usesVault, validManagedName, wrapVault,
  type ManagedCheck, type ManagedMcpHarness, type ServerSpec, type VaultLauncher,
} from './mcp-harness-config'
import type { McpEntry, McpListPayload, McpWriteResult } from './mcp-admin'

export interface McpHarnessIo {
  opencodeDir: string
  hermesDir: string
  binary: (name: string) => string | undefined
  run: (cmd: string[], opts: { cwd?: string; stdin?: string; timeoutMs?: number }) => Promise<{ code: number; out: string }>
  launcher: VaultLauncher
  procs: () => Promise<{ procs: ProcArgv[]; unavailable: Parameters<typeof mcpRunState>[2] }>
}

const CLI_ENTRY = path.resolve(import.meta.dir, '..', 'bin', 'cli.ts')

export function defaultMcpHarnessIo(procs: McpHarnessIo['procs']): McpHarnessIo {
  return {
    opencodeDir: opencodeConfigDir(),
    hermesDir: HERMES_DIR,
    binary: name => findHarnessBinary(name),
    run: async (cmd, opts) => {
      const proc = Bun.spawn(cmd, {
        stdin: new TextEncoder().encode(opts.stdin ?? ''), stdout: 'pipe', stderr: 'pipe',
        env: { ...process.env, PATH: harnessSearchPath(), NO_COLOR: '1' },
        ...(opts.cwd ? { cwd: opts.cwd } : {}),
      })
      const timer = setTimeout(() => proc.kill(), opts.timeoutMs ?? 90_000)
      const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
      await proc.exited
      clearTimeout(timer)
      return { code: proc.exitCode ?? 1, out: `${out}${err}`.trim() }
    },
    launcher: { command: process.execPath, args: existsSync(CLI_ENTRY) ? [CLI_ENTRY] : [] },
    procs,
  }
}

type Pt = { lang: 'pt' | 'en' }
const say = (lang: 'pt' | 'en', pt: string, en: string): McpWriteResult => ({ ok: false, message: lang === 'pt' ? pt : en })

const LABEL = HARNESS_LABELS

async function readText(file: string): Promise<string | null> {
  try { return await readFile(file, 'utf-8') } catch (e) { if ((e as { code?: string }).code === 'ENOENT') return null; throw e }
}

/** Atomic, keeping the file's mode (a new one is private: a server's env can hold a value the person typed). */
async function writeText(file: string, text: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true })
  const mode = await stat(file).then(s => s.mode & 0o777).catch(() => 0o600)
  const tmp = `${file}.agentop-${process.pid}.tmp`
  await writeFile(tmp, text, { mode })
  await chmod(tmp, mode)
  await rename(tmp, file)
}

// ── where the files are ────────────────────────────────────────────────────────────────────────

const OPENCODE_NAMES = ['opencode.json', 'opencode.jsonc'] as const

/** The directory holding a session's project config: the nearest one with `opencode.json[c]`, up to the git root. */
function projectConfigDir(cwd: string): string {
  for (let dir = cwd; ;) {
    if (OPENCODE_NAMES.some(n => existsSync(path.join(dir, n)))) return dir
    const up = path.dirname(dir)
    if (existsSync(path.join(dir, '.git')) || up === dir) return cwd
    dir = up
  }
}

const scopeDir = (io: McpHarnessIo, scope: McpScope, cwd?: string): string => scope === 'project' ? projectConfigDir(cwd!) : io.opencodeDir

const hermesFile = (io: McpHarnessIo) => path.join(io.hermesDir, 'config.yaml')

const parseJsonc = (text: string): { doc: unknown } | null => {
  try { return { doc: JSON.parse(text) } } catch { /* comments or trailing commas */ }
  try { return { doc: JSON.parse(stripJsonc(text)) } } catch { return null }
}

/** Both files of one scope, `.jsonc` last because it wins. */
async function opencodeFiles(io: McpHarnessIo, scope: McpScope, cwd?: string): Promise<Array<{ file: string; text: string; doc: unknown }>> {
  const out: Array<{ file: string; text: string; doc: unknown }> = []
  for (const name of OPENCODE_NAMES) {
    const file = path.join(scopeDir(io, scope, cwd), name)
    const text = await readText(file)
    if (text === null) continue
    out.push({ file, text, doc: text.trim() === '' ? {} : parseJsonc(text)?.doc })
  }
  return out
}

async function readHermes(io: McpHarnessIo): Promise<unknown> {
  const text = await readText(hermesFile(io))
  if (text === null) return {}
  try { return Bun.YAML.parse(text) } catch { return {} }
}

const rank: Record<McpScope, number> = { local: 0, project: 1, user: 2 }

async function configured(io: McpHarnessIo, harness: ManagedMcpHarness, cwd?: string): Promise<McpServer[]> {
  if (harness === 'hermes') return serversFromHermes(await readHermes(io))
  const all: McpServer[] = []
  for (const scope of MANAGED_SCOPES.opencode) {
    if (scope === 'project' && !cwd) continue
    for (const f of await opencodeFiles(io, scope, cwd)) {
      for (const s of serversFromOpencode(f.doc, scope, scope === 'project' ? cwd : undefined)) {
        const at = all.findIndex(x => x.name === s.name && x.scope === s.scope)
        if (at >= 0) all[at] = s
        else all.push(s)
      }
    }
  }
  // The narrowest definition of a name is the one in effect.
  const best = new Map<string, McpServer>()
  for (const s of all) { const cur = best.get(s.name); if (!cur || rank[s.scope] < rank[cur.scope]) best.set(s.name, s) }
  return [...best.values()]
}

const isDir = (v: unknown): v is string => typeof v === 'string' && path.isAbsolute(v)

export async function listManagedMcp(io: McpHarnessIo, harness: ManagedMcpHarness, projectPath?: string | null): Promise<McpListPayload> {
  const dir = isDir(projectPath) ? projectPath : undefined
  const servers = await configured(io, harness, dir)
  const own = servers.find(s => s.name === CANONICAL_MCP_NAME)
  const launch = agentisticsMcpLaunch()
  const builtin: McpServer = {
    ...(own ?? {
      name: CANONICAL_MCP_NAME, scope: 'user' as const, transport: 'stdio' as const, command: launch.command, args: launch.args,
      config: JSON.stringify({ command: launch.command, args: launch.args }, null, 2),
    }),
    builtin: true,
  }
  const { procs, unavailable } = await io.procs()
  const rows: McpEntry[] = [builtin, ...servers.filter(s => s.name !== CANONICAL_MCP_NAME).sort((a, b) => a.name.localeCompare(b.name))]
    .map(s => ({ ...s, run: mcpRunState(s, procs, unavailable) }))
  return {
    servers: rows, harness, ...(dir ? { projectPath: dir } : {}),
    canWrite: io.binary(harness) !== undefined,
  }
}

// ── writing ────────────────────────────────────────────────────────────────────────────────────

const noCli = (lang: 'pt' | 'en', h: ManagedMcpHarness): McpWriteResult => say(lang,
  `O ${LABEL[h]} não está instalado nesta máquina.`, `${LABEL[h]} is not installed on this machine.`)

interface Target extends Pt { harness: ManagedMcpHarness; scope: McpScope; projectPath?: string }

function targetProblem(io: McpHarnessIo, t: Target): McpWriteResult | null {
  if (!io.binary(t.harness)) return noCli(t.lang, t.harness)
  if (!MANAGED_SCOPES[t.harness].includes(t.scope)) return say(t.lang, `O ${LABEL[t.harness]} não tem esse escopo.`, `${LABEL[t.harness]} has no such scope.`)
  if (t.scope === 'project' && !isDir(t.projectPath)) return say(t.lang, 'Este escopo é resolvido contra um diretório, e nenhum foi informado.', 'This scope is resolved against a directory and none was given.')
  return null
}

const BUILTIN_REFUSAL = (lang: 'pt' | 'en') => say(lang,
  '"agentistics" é o MCP que o próprio agentistics entrega a cada sessão: não se adiciona, edita nem remove por aqui.',
  '"agentistics" is the MCP agentistics itself hands to every session: it cannot be added, edited or removed here.')
const BAD_NAME = (lang: 'pt' | 'en') => say(lang,
  'Nome de servidor inválido: use letras, números, "-" e "_" (até 64).', 'Invalid server name: use letters, numbers, "-" and "_" (up to 64).')

/** Write one server. `previous` is the entry being replaced, whose blanked values are kept when left blank. */
async function writeOne(io: McpHarnessIo, t: Target, name: string, spec: ServerSpec): Promise<{ ok: true; note?: string } | { ok: false; message: string }> {
  const wrapped = wrapVault(spec, io.launcher, t.harness)
  const bad = (pt: string, en: string) => ({ ok: false as const, message: t.lang === 'pt' ? pt : en })

  if (t.harness === 'opencode') {
    const files = await opencodeFiles(io, t.scope, t.projectPath)
    const broken = files.find(f => f.doc === undefined)
    if (broken) return bad(`${broken.file} não pôde ser lido como JSON — nada foi alterado.`, `${broken.file} does not read as JSON — nothing was changed.`)
    // The file that already defines it, else `.jsonc` (it wins), else `.json`.
    const target = files.find(f => isRecordWith(f.doc, name)) ?? files[files.length - 1]
    const file = target?.file ?? path.join(scopeDir(io, t.scope, t.projectPath), 'opencode.json')
    let text = target?.text.trim() ? target.text : '{\n  "$schema": "https://opencode.ai/config.json"\n}\n'
    text = applyEdits(text, modify(text, ['mcp', name], opencodeEntry(wrapped), { formattingOptions: formatting(text) }))
    await writeText(file, text)
    return { ok: true }
  }

  const hermes = io.binary('hermes')!
  const r = await io.run([hermes, ...hermesAddArgs(name, wrapped)], { stdin: hermesAddAnswers(wrapped), timeoutMs: 120_000 })
  const added = () => readHermes(io).then(doc => (doc as { mcp_servers?: Record<string, { enabled?: boolean }> } | null)?.mcp_servers?.[name])
  let entry = await added()
  if (!entry) return { ok: false, message: r.out || (t.lang === 'pt' ? 'o Hermes não gravou o servidor.' : 'Hermes did not save the server.') }
  for (const [k, v] of Object.entries(wrapped.headers)) {
    const set = await io.run([hermes, 'config', 'set', `mcp_servers.${name}.headers.${k}`, v], {})
    if (set.code !== 0) return { ok: false, message: set.out }
  }
  if (entry.enabled === false) {
    // Hermes saves a server it could not reach as disabled. A vault server cannot be reached from here (the value is
    // only resolved inside a granted session), and one with headers was tried before they were written.
    let reachable = usesVault(spec)
    if (!reachable && Object.keys(wrapped.headers).length > 0) {
      const test = await io.run([hermes, 'mcp', 'test', name], {})
      reachable = checkFromHermesTest(test.out, !wrapped.command).outcome === 'answers'
    }
    if (reachable) await io.run([hermes, 'config', 'set', `mcp_servers.${name}.enabled`, 'true'], {})
    entry = await added()
    if (entry?.enabled === false) {
      return { ok: true, note: t.lang === 'pt' ? 'Gravado, mas desativado pelo Hermes: ele não conseguiu conectar.' : 'Saved, but Hermes left it disabled: it could not connect.' }
    }
  }
  return { ok: true }
}

const isRecordWith = (doc: unknown, name: string): boolean => {
  const mcp = (doc as { mcp?: unknown } | undefined)?.mcp
  return typeof mcp === 'object' && mcp !== null && name in mcp
}

const formatting = (text: string) => {
  const indent = /\n([ \t]+)\S/.exec(text)?.[1] ?? '  '
  return { insertSpaces: !indent.startsWith('\t'), tabSize: indent.startsWith('\t') ? 1 : indent.length, eol: text.includes('\r\n') ? '\r\n' : '\n' }
}

async function removeOne(io: McpHarnessIo, t: Target, name: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const bad = (pt: string, en: string) => ({ ok: false as const, message: t.lang === 'pt' ? pt : en })
  const gone = () => bad(`"${name}" não está configurado no ${LABEL[t.harness]}.`, `"${name}" is not configured in ${LABEL[t.harness]}.`)
  if (t.harness === 'hermes') {
    if (!serversFromHermes(await readHermes(io)).some(s => s.name === name)) return gone()
    const r = await io.run([io.binary('hermes')!, 'mcp', 'remove', name], { stdin: 'y\ny\n' })
    return serversFromHermes(await readHermes(io)).some(s => s.name === name) ? { ok: false, message: r.out } : { ok: true }
  }
  const files = await opencodeFiles(io, t.scope, t.projectPath)
  const broken = files.find(f => f.doc === undefined)
  if (broken) return bad(`${broken.file} não pôde ser lido como JSON — nada foi alterado.`, `${broken.file} does not read as JSON — nothing was changed.`)
  const holding = files.filter(f => isRecordWith(f.doc, name))
  if (holding.length === 0) return gone()
  // Every file that defines it: leaving the other one would bring the server back.
  for (const f of holding) {
    // The last server takes the `mcp` key with it, so a file that had none goes back to having none.
    const only = Object.keys((f.doc as { mcp: Record<string, unknown> }).mcp).length === 1
    await writeText(f.file, applyEdits(f.text, modify(f.text, only ? ['mcp'] : ['mcp', name], undefined, { formattingOptions: formatting(f.text) })))
  }
  return { ok: true }
}

export async function installManagedMcp(io: McpHarnessIo, o: Target & { paste: string; name?: string }): Promise<McpWriteResult> {
  const problem = targetProblem(io, o)
  if (problem) return problem
  const parsed = parseMcpPaste(asClaudeShape(o.paste), o.name)
  if (!parsed.ok) {
    return say(o.lang, 'Não consegui ler esse JSON como um servidor MCP (precisa de `command` ou `url`, e de um nome).', 'That does not read as an MCP server (it needs `command` or `url`, and a name).')
  }
  const existing = await configured(io, o.harness, o.projectPath)
  const specs: Array<[string, ServerSpec]> = []
  for (const s of parsed.servers) {
    if (s.name.toLowerCase() === CANONICAL_MCP_NAME) return BUILTIN_REFUSAL(o.lang)
    if (!validManagedName(s.name)) return BAD_NAME(o.lang)
    if (existing.some(e => e.name === s.name && e.scope === o.scope)) return say(o.lang, `"${s.name}" já existe no ${LABEL[o.harness]}: edite-o na lista.`, `"${s.name}" already exists in ${LABEL[o.harness]}: edit it in the list.`)
    const spec = specFromConfig(JSON.parse(s.json) as Record<string, unknown>)
    if (hasVaultHeader(spec.headers)) return { ok: false, message: vaultHeaderRefusalText(o.lang) }
    specs.push([s.name, spec])
  }
  const done: string[] = []
  const notes: string[] = []
  for (const [name, spec] of specs) {
    const r = await writeOne(io, o, name, spec)
    if (!r.ok) return { ok: false, message: `${done.length ? (o.lang === 'pt' ? `Adicionado: ${done.join(', ')}. Parou em ${name}: ` : `Added: ${done.join(', ')}. Stopped at ${name}: `) : ''}${r.message}` }
    done.push(name)
    if (r.note) notes.push(`${name}: ${r.note}`)
  }
  return { ok: true, names: done, ...(notes.length ? { note: notes.join(' ') } : {}) }
}

/** A pasted `{"command": ["npx", …]}` (OpenCode's own shape) read as Claude's, which is what the paste reader takes. */
function asClaudeShape(paste: string): string {
  let doc: unknown
  try { doc = JSON.parse(paste) } catch { return paste }
  const fix = (v: unknown): unknown => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return v
    const o = v as Record<string, unknown>
    if (Array.isArray(o.command)) {
      const { command, environment, ...rest } = o
      const [head, ...args] = command as unknown[]
      return { ...rest, command: String(head ?? ''), args: args.map(String), ...(environment ? { env: environment } : {}) }
    }
    return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, k === 'env' || k === 'headers' ? x : fix(x)]))
  }
  return JSON.stringify(fix(doc))
}

export async function removeManagedMcp(io: McpHarnessIo, o: Target & { name: string }): Promise<McpWriteResult> {
  if (o.name.toLowerCase() === CANONICAL_MCP_NAME) return BUILTIN_REFUSAL(o.lang)
  const problem = targetProblem(io, o)
  if (problem) return problem
  if (!validManagedName(o.name)) return BAD_NAME(o.lang)
  const r = await removeOne(io, o, o.name)
  return r.ok ? { ok: true, names: [o.name] } : r
}

/** The files a replace can touch, so a failed second step puts them back exactly as they were. */
async function snapshot(io: McpHarnessIo, t: Target): Promise<() => Promise<void>> {
  const files = t.harness === 'hermes' ? [hermesFile(io)] : OPENCODE_NAMES.map(n => path.join(scopeDir(io, t.scope, t.projectPath), n))
  const before = await Promise.all(files.map(async f => [f, await readText(f)] as const))
  return async () => {
    for (const [f, text] of before) {
      if (text === null) await unlink(f).catch(() => {})
      else await writeText(f, text)
    }
  }
}

/** The entry as it is on disk, values included — read here so a blank in the editor keeps what was there. */
async function rawSpec(io: McpHarnessIo, t: Target, name: string): Promise<ServerSpec | null> {
  const maps: unknown[] = t.harness === 'hermes'
    ? [(await readHermes(io) as { mcp_servers?: unknown } | null)?.mcp_servers]
    : (await opencodeFiles(io, t.scope, t.projectPath)).map(f => (f.doc as { mcp?: unknown } | undefined)?.mcp)
  let found: Record<string, unknown> | null = null
  for (const m of maps) {
    const e = (m as Record<string, unknown> | undefined)?.[name]
    if (typeof e === 'object' && e !== null) found = e as Record<string, unknown>
  }
  return found ? unwrapVault(specFromConfig(found)) : null
}

const keepBlank = (next: Record<string, string>, old: Record<string, string>) =>
  Object.fromEntries(Object.entries(next).map(([k, v]) => [k, v === '' && k in old ? old[k]! : v]))

export async function replaceManagedMcp(io: McpHarnessIo, o: Target & { name: string; paste: string }): Promise<McpWriteResult> {
  if (o.name.toLowerCase() === CANONICAL_MCP_NAME) return BUILTIN_REFUSAL(o.lang)
  const problem = targetProblem(io, o)
  if (problem) return problem
  if (!validManagedName(o.name)) return BAD_NAME(o.lang)
  const parsed = parseMcpPaste(asClaudeShape(o.paste), o.name)
  if (!parsed.ok || parsed.servers.length !== 1) return say(o.lang, 'Não consegui ler esse JSON como UM servidor — nada foi alterado.', 'That JSON does not read as ONE server — nothing was changed.')
  const old = await rawSpec(io, o, o.name)
  if (!old) return say(o.lang, `"${o.name}" não está configurado — nada foi alterado.`, `"${o.name}" is not configured — nothing was changed.`)
  const asked = specFromConfig(JSON.parse(parsed.servers[0]!.json) as Record<string, unknown>)
  const next: ServerSpec = { ...asked, env: keepBlank(asked.env, old.env), headers: keepBlank(asked.headers, old.headers) }
  if (hasVaultHeader(next.headers)) return { ok: false, message: vaultHeaderRefusalText(o.lang) }
  const restore = await snapshot(io, o)
  const removed = await removeOne(io, o, o.name)
  if (!removed.ok) return removed
  const added = await writeOne(io, o, o.name, next)
  if (added.ok) return { ok: true, names: [o.name], ...(added.note ? { note: added.note } : {}) }
  await restore()
  return say(o.lang, `A alteração falhou e a configuração anterior foi restaurada: ${added.message}`, `The change failed and the previous configuration was restored: ${added.message}`)
}

// ── testing ────────────────────────────────────────────────────────────────────────────────────

export type ManagedCheckAnswer = ManagedCheck | null

/** The assistant's own test. `null` = no such server. The builtin has no entry to test through: the caller does it. */
export async function checkManagedMcp(io: McpHarnessIo, harness: ManagedMcpHarness, name: string, scope: string, projectPath?: string | null): Promise<ManagedCheckAnswer> {
  const dir = isDir(projectPath) ? projectPath : undefined
  const server = (await configured(io, harness, dir)).find(s => s.name === name && s.scope === scope)
  const bin = io.binary(harness)
  if (!server) return null
  if (!bin) return { outcome: 'uncheckable' }
  const raw = await rawSpec(io, { harness, scope: server.scope, lang: 'en', ...(dir ? { projectPath: dir } : {}) }, name)
  if (raw && usesVault(raw)) return { outcome: 'needs-session' }
  if (harness === 'hermes') {
    const r = await io.run([bin, 'mcp', 'test', name], {})
    return checkFromHermesTest(r.out, server.transport !== 'stdio')
  }
  const r = await io.run([bin, 'mcp', 'list'], { ...(dir ? { cwd: dir } : {}) })
  return checkFromOpencodeList(r.out, name, server.transport !== 'stdio')
}
