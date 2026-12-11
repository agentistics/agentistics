/**
 * The MCP panel for OpenCode and Hermes, on temp directories with a stand-in for the `hermes` CLI (it edits a real
 * `config.yaml`, with the prompts' answers on stdin). The real CLIs are exercised by the throwaway proof.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  checkManagedMcp, installManagedMcp, listManagedMcp, removeManagedMcp, replaceManagedMcp, type McpHarnessIo,
} from './mcp-harness'
import {
  checkFromHermesTest, checkFromOpencodeList, specFromConfig, unwrapVault, wrapVault,
} from './mcp-harness-config'
import { execWithVaultRefs, parseVaultExec } from './cli-vault'
import { handleManagedMcp } from './mcp-harness-web'

let root: string
let calls: Array<{ cmd: string[]; stdin?: string }>
let io: McpHarnessIo
/** What the fake `hermes mcp add` does with the next server: connect, or save it disabled. */
let hermesReaches = true

const hermesYaml = () => path.join(io.hermesDir, 'config.yaml')
const readHermes = async () => (Bun.YAML.parse(await readFile(hermesYaml(), 'utf-8')) ?? {}) as Record<string, any>
const writeHermes = (doc: unknown) => writeFile(hermesYaml(), Bun.YAML.stringify(doc, null, 2))
const opencodeFile = (name = 'opencode.json') => path.join(io.opencodeDir, name)

async function fakeHermes(args: string[]): Promise<{ code: number; out: string }> {
  const doc = await readHermes().catch(() => ({} as Record<string, any>))
  doc.mcp_servers ??= {}
  const [a, b, name] = args
  if (a === 'config' && b === 'set') {
    const keys = name!.split('.')
    let at = doc
    for (const k of keys.slice(0, -1)) at = at[k] ??= {}
    at[keys.at(-1)!] = args[3] === 'true' ? true : args[3]
  } else if (b === 'add') {
    const rest = args.slice(3)
    const entry: Record<string, unknown> = {}
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === '--command') entry.command = rest[++i]
      if (rest[i] === '--url') entry.url = rest[++i]
      if (rest[i] === '--env') {
        const env: Record<string, string> = {}
        while (rest[i + 1] && rest[i + 1] !== '--args') { const [k, ...v] = rest[++i]!.split('='); env[k!] = v.join('=') }
        entry.env = env
      }
      if (rest[i] === '--args') { entry.args = rest.slice(i + 1); break }
    }
    entry.enabled = hermesReaches
    doc.mcp_servers[name!] = entry
  } else if (b === 'remove') delete doc.mcp_servers[name!]
  else if (b === 'test') return { code: hermesReaches ? 0 : 1, out: hermesReaches ? '✓ Connected\n✓ Tools discovered: 2' : '✗ Connection failed: missing executable' }
  await writeHermes(doc)
  return { code: 0, out: 'ok' }
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'mcp-harness-'))
  calls = []
  hermesReaches = true
  io = {
    opencodeDir: path.join(root, 'opencode'), hermesDir: path.join(root, 'hermes'),
    binary: name => `/bin/fake-${name}`,
    run: async (cmd, opts) => {
      calls.push({ cmd, stdin: opts.stdin })
      if (cmd[0] === '/bin/fake-hermes') return fakeHermes(cmd.slice(1))
      return { code: 0, out: '●  ✓ f1 connected\n●  ✗ f2 failed\n      ENOENT: no such file' }
    },
    launcher: { command: '/opt/agentop', args: [] },
    procs: async () => ({ procs: [], unavailable: null }),
  }
  await mkdir(io.opencodeDir, { recursive: true })
  await mkdir(io.hermesDir, { recursive: true })
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

const paste = (name: string, cfg: Record<string, unknown>) => JSON.stringify({ mcpServers: { [name]: cfg } })

describe('OpenCode', () => {
  const t = { harness: 'opencode' as const, scope: 'user' as const, lang: 'en' as const }

  test('adds under `mcp` only, keeping comments, other keys and number-like arguments as strings', async () => {
    await writeFile(opencodeFile('opencode.jsonc'), '{\n  // mine\n  "model": "x/y",\n  "mcp": {\n    "old": { "type": "remote", "url": "http://a", "enabled": true }\n  }\n}\n')
    const r = await installManagedMcp(io, { ...t, paste: paste('f1', { command: 'node', args: ['-e', '0'], env: { A: 'b' } }) })
    expect(r).toEqual({ ok: true, names: ['f1'] })
    const text = await readFile(opencodeFile('opencode.jsonc'), 'utf-8')
    expect(text).toContain('// mine')
    expect(text).toContain('"model": "x/y"')
    const { stripJsonc } = await import('./opencode-mcp')
    expect((JSON.parse(stripJsonc(text)) as any).mcp.f1).toEqual({ type: 'local', command: ['node', '-e', '0'], environment: { A: 'b' }, enabled: true })
    expect(calls).toEqual([])
  })

  test('removing what was added gives back the file as it was, comments included', async () => {
    const before = '{\n  // mine\n  "model": "x/y"\n}\n'
    await writeFile(opencodeFile(), before)
    await installManagedMcp(io, { ...t, paste: paste('f1', { command: 'a' }) })
    await removeManagedMcp(io, { ...t, name: 'f1' })
    expect(await readFile(opencodeFile(), 'utf-8')).toBe(before)
  })

  test('lists the agentistics server as builtin, values blanked, and removes from every file that defines a name', async () => {
    await writeFile(opencodeFile('opencode.json'), JSON.stringify({ mcp: { f1: { type: 'local', command: ['a'], enabled: false } } }))
    await writeFile(opencodeFile('opencode.jsonc'), JSON.stringify({ mcp: { f1: { type: 'local', command: ['b'], environment: { K: 'secret' } } } }))
    const list = await listManagedMcp(io, 'opencode')
    expect(list.servers.map(s => [s.name, s.builtin === true])).toEqual([['agentistics', true], ['f1', false]])
    expect(list.servers[1]!.command).toBe('b')
    expect(list.servers[1]!.config).not.toContain('secret')
    expect(await removeManagedMcp(io, { ...t, name: 'f1' })).toEqual({ ok: true, names: ['f1'] })
    for (const f of ['opencode.json', 'opencode.jsonc']) expect(await readFile(opencodeFile(f), 'utf-8')).not.toContain('f1')
  })

  test('a project server goes to the repository file, found from a subdirectory', async () => {
    const repo = path.join(root, 'repo')
    await mkdir(path.join(repo, '.git'), { recursive: true })
    await mkdir(path.join(repo, 'sub'), { recursive: true })
    await writeFile(path.join(repo, 'opencode.json'), '{}')
    await installManagedMcp(io, { ...t, scope: 'project', projectPath: path.join(repo, 'sub'), paste: paste('p1', { url: 'http://x/mcp' }) })
    expect(JSON.parse(await readFile(path.join(repo, 'opencode.json'), 'utf-8')).mcp.p1.type).toBe('remote')
    expect((await listManagedMcp(io, 'opencode', path.join(repo, 'sub'))).servers.map(s => [s.name, s.scope])).toContainEqual(['p1', 'project'])
  })

  test('the test is the assistant’s own `opencode mcp list`', async () => {
    await writeFile(opencodeFile(), JSON.stringify({ mcp: { f1: { type: 'local', command: ['a'] }, f2: { type: 'local', command: ['b'] } } }))
    expect(await checkManagedMcp(io, 'opencode', 'f1', 'user')).toEqual({ outcome: 'answers' })
    expect(await checkManagedMcp(io, 'opencode', 'f2', 'user')).toEqual({ outcome: 'not-found' })
    expect(await checkManagedMcp(io, 'opencode', 'nope', 'user')).toBeNull()
  })

  test('an unreadable file is refused, never rewritten', async () => {
    await writeFile(opencodeFile(), '{ broken')
    const r = await installManagedMcp(io, { ...t, paste: paste('f1', { command: 'a' }) })
    expect(r.ok).toBe(false)
    expect(await readFile(opencodeFile(), 'utf-8')).toBe('{ broken')
  })
})

describe('Hermes', () => {
  const t = { harness: 'hermes' as const, scope: 'user' as const, lang: 'en' as const }

  test('add and remove go through `hermes mcp`, with the prompts answered, and never touch OpenCode', async () => {
    await writeFile(opencodeFile(), JSON.stringify({ mcp: { f1: { type: 'local', command: ['keep'] } } }))
    await installManagedMcp(io, { ...t, paste: paste('f1', { command: 'node', args: ['x.js'], env: { A: 'b' } }) })
    expect(calls[0]!.cmd).toEqual(['/bin/fake-hermes', 'mcp', 'add', 'f1', '--command', 'node', '--env', 'A=b', '--args', 'x.js'])
    expect(calls[0]!.stdin).toBe('y\ny\ny\n')
    expect((await listManagedMcp(io, 'hermes')).servers.map(s => s.name)).toEqual(['agentistics', 'f1'])
    expect(await removeManagedMcp(io, { ...t, name: 'f1' })).toEqual({ ok: true, names: ['f1'] })
    expect((await readHermes()).mcp_servers).toEqual({})
    expect(JSON.parse(await readFile(opencodeFile(), 'utf-8')).mcp.f1.command).toEqual(['keep'])
  })

  test('a URL is told it needs no authentication; headers are set with `config set`', async () => {
    await installManagedMcp(io, { ...t, paste: paste('u1', { url: 'http://x/mcp', headers: { 'X-Team': 'abc' } }) })
    expect(calls[0]!.stdin).toBe('n\ny\ny\ny\n')
    expect((await readHermes()).mcp_servers.u1.headers).toEqual({ 'X-Team': 'abc' })
  })

  test('a server Hermes could not reach says so', async () => {
    hermesReaches = false
    const r = await installManagedMcp(io, { ...t, paste: paste('f1', { command: 'nope' }) })
    expect(r.ok && r.note).toContain('disabled')
    expect((await listManagedMcp(io, 'hermes')).servers[1]!.enabled).toBe(false)
  })

  test('only the user scope exists', async () => {
    const r = await installManagedMcp(io, { ...t, scope: 'project', projectPath: root, paste: paste('f1', { command: 'a' }) })
    expect(r.ok).toBe(false)
    expect(calls).toEqual([])
  })
})

describe('the agentistics server', () => {
  for (const harness of ['opencode', 'hermes'] as const) {
    test(`${harness}: cannot be added, edited or removed`, async () => {
      await writeFile(opencodeFile(), JSON.stringify({ mcp: { agentistics: { type: 'local', command: ['agentop', 'mcp'] } } }))
      await writeHermes({ mcp_servers: { agentistics: { command: 'agentop', args: ['mcp'] } } })
      const before = [await readFile(opencodeFile(), 'utf-8'), await readFile(hermesYaml(), 'utf-8')]
      const t = { harness, scope: 'user' as const, lang: 'en' as const }
      for (const r of [
        await removeManagedMcp(io, { ...t, name: 'agentistics' }),
        await removeManagedMcp(io, { ...t, name: 'Agentistics' }),
        await replaceManagedMcp(io, { ...t, name: 'agentistics', paste: paste('agentistics', { command: 'x' }) }),
        await installManagedMcp(io, { ...t, paste: paste('agentistics', { command: 'x' }) }),
      ]) expect(r.ok).toBe(false)
      expect([await readFile(opencodeFile(), 'utf-8'), await readFile(hermesYaml(), 'utf-8')]).toEqual(before)
    })
  }
})

describe('replace', () => {
  const t = { harness: 'opencode' as const, scope: 'user' as const, lang: 'en' as const }

  test('a value left blank in the editor keeps what is saved', async () => {
    await installManagedMcp(io, { ...t, paste: paste('f1', { command: 'a', env: { K: 'v1' } }) })
    const shown = (await listManagedMcp(io, 'opencode')).servers[1]!.config
    expect((await replaceManagedMcp(io, { ...t, name: 'f1', paste: shown.replace('"a"', '"b"') })).ok).toBe(true)
    expect(JSON.parse(await readFile(opencodeFile(), 'utf-8')).mcp.f1).toMatchObject({ command: ['b'], environment: { K: 'v1' } })
  })

  test('a failed second step restores the file', async () => {
    await writeHermes({ mcp_servers: { f1: { command: 'a' } }, model: 'm' })
    const before = await readFile(hermesYaml(), 'utf-8')
    const run = io.run
    io.run = async (cmd, opts) => cmd[2] === 'add' ? { code: 1, out: 'boom' } : run(cmd, opts)
    const r = await replaceManagedMcp(io, { ...t, harness: 'hermes', name: 'f1', paste: paste('f1', { command: 'b' }) })
    expect(r.ok).toBe(false)
    expect(await readFile(hermesYaml(), 'utf-8')).toBe(before)
  })
})

describe('secrets', () => {
  test('a vault ref wraps the command and never lands as a value; the panel shows the server, not the wrapper', async () => {
    await installManagedMcp(io, { harness: 'opencode', scope: 'user', lang: 'en', paste: paste('v1', { command: 'npx', args: ['-y', 'p'], env: { API_KEY: 'vault://my-key', PLAIN: '1' } }) })
    const entry = JSON.parse(await readFile(opencodeFile(), 'utf-8')).mcp.v1
    expect(entry.command).toEqual(['/opt/agentop', 'vault', 'exec', '--env', 'API_KEY=vault://my-key', '--', 'npx', '-y', 'p'])
    expect(entry.environment).toEqual({ PLAIN: '1' })
    const row = (await listManagedMcp(io, 'opencode')).servers[1]!
    expect([row.command, row.args, row.envKeys]).toEqual(['npx', ['-y', 'p'], ['PLAIN', 'API_KEY']])
    expect(await checkManagedMcp(io, 'opencode', 'v1', 'user')).toEqual({ outcome: 'needs-session' })
  })

  test('Hermes passes the session identity through its filtered environment', () => {
    const spec = specFromConfig({ command: 'a', env: { K: 'vault://k' } })
    const wrapped = wrapVault(spec, { command: 'agentop', args: [] }, 'hermes')
    expect(wrapped.env).toEqual({ AGENTOP_MANAGED_ID: '${AGENTOP_MANAGED_ID}' })
    expect(unwrapVault(wrapped)).toEqual(spec)
  })

  test('`vault exec` takes only vault refs, then the command', () => {
    expect(parseVaultExec(['--env', 'K=vault://a', '--', 'npx', '--env', 'x'])).toEqual({ env: [['K', 'vault://a']], command: 'npx', args: ['--env', 'x'] })
    expect(parseVaultExec(['--env', 'K=plain', '--', 'a'])).toBeNull()
    expect(parseVaultExec(['--env', 'K=vault://a'])).toBeNull()
  })
})

describe('`agentop vault exec`', () => {
  const plan = parseVaultExec(['--env', 'API_KEY=vault://k', '--', 'server', '--port', '1'])!
  const run = async (resolve: (ref: string) => Promise<{ ok: boolean; value?: string; sentence?: string }>) => {
    const spawned: Array<{ argv: string[]; env: Record<string, string | undefined> }> = []
    const errors: string[] = []
    const asked: string[] = []
    const code = await execWithVaultRefs(plan, {
      env: { PATH: '/bin' }, error: line => errors.push(line),
      resolve: ref => { asked.push(ref); return resolve(ref) },
      spawn: async (argv, env) => { spawned.push({ argv, env }); return 0 },
    })
    return { code, spawned, errors, asked }
  }

  test('the value reaches the child’s environment and nothing else', async () => {
    const r = await run(async () => ({ ok: true, value: 'S3CRET-VALUE' }))
    expect(r.asked).toEqual(['vault://k'])
    expect(r.spawned).toEqual([{ argv: ['server', '--port', '1'], env: { PATH: '/bin', API_KEY: 'S3CRET-VALUE' } }])
    expect(r.spawned[0]!.argv.join(' ')).not.toContain('S3CRET-VALUE')
    expect(r.errors).toEqual([])
  })

  test('a reference the vault does not release starts nothing', async () => {
    const r = await run(async () => ({ ok: false, sentence: 'This secret was not granted to this session.' }))
    expect([r.code, r.spawned]).toEqual([1, []])
    expect(r.errors.join('')).toContain('not granted')
  })
})

describe('a vault reference in a remote server header', () => {
  const remote = (headers: Record<string, string>) => paste('r1', { url: 'http://x/mcp', headers })
  const REFUSAL = {
    pt: 'Servidores remotos não aceitam referência do cofre no cabeçalho; use um servidor local com a variável vault://',
    en: 'Remote servers do not accept a vault reference in a header; use a local server with a vault:// variable',
  }

  for (const harness of ['opencode', 'hermes'] as const) {
    test(`${harness}: refused in words, nothing is written`, async () => {
      for (const value of ['vault://tok', 'Bearer vault://tok']) {
        const r = await installManagedMcp(io, { harness, scope: 'user', lang: 'pt', paste: remote({ Authorization: value }) })
        expect(r).toEqual({ ok: false, message: REFUSAL.pt })
      }
      expect(calls).toEqual([])
      expect((await listManagedMcp(io, harness)).servers.map(s => s.name)).toEqual(['agentistics'])
    })

    test(`${harness}: one bad server stops the whole paste, and an edit leaves the saved one`, async () => {
      const both = JSON.stringify({ mcpServers: { ok1: { command: 'a' }, r1: { url: 'http://x', headers: { A: 'vault://t' } } } })
      expect((await installManagedMcp(io, { harness, scope: 'user', lang: 'en', paste: both })).ok).toBe(false)
      expect(calls).toEqual([])
      await installManagedMcp(io, { harness, scope: 'user', lang: 'en', paste: remote({ A: 'plain' }) })
      const before = (await listManagedMcp(io, harness)).servers
      const r = await replaceManagedMcp(io, { harness, scope: 'user', lang: 'en', name: 'r1', paste: remote({ A: 'vault://t' }) })
      expect(r).toEqual({ ok: false, message: REFUSAL.en })
      expect((await listManagedMcp(io, harness)).servers).toEqual(before)
    })

    test(`${harness}: the route answers the same refusal`, async () => {
      const r = await handleManagedMcp('install', { harness, scope: 'user', lang: 'pt', paste: remote({ A: 'vault://t' }) }, io)
      expect(r!.body).toEqual({ ok: false, message: REFUSAL.pt })
    })
  }
})

describe('the route', () => {
  test('absent or claude is the Claude panel; an unknown assistant is refused', async () => {
    expect(await handleManagedMcp('servers', {}, io)).toBeNull()
    expect(await handleManagedMcp('servers', { harness: 'claude' }, io)).toBeNull()
    expect((await handleManagedMcp('servers', { harness: 'codex' }, io))!.status).toBe(400)
  })
})

describe('the CLIs’ own words', () => {
  test('opencode mcp list and hermes mcp test', () => {
    expect(checkFromOpencodeList('\x1b[0m●  ✓ a \x1b[90mconnected\n●  ○ b disabled', 'b', false)).toEqual({ outcome: 'disabled' })
    expect(checkFromOpencodeList('●  ✗ a failed\n      status 401', 'a', true)).toEqual({ outcome: 'unreachable' })
    expect(checkFromHermesTest('✓ Connected (639ms)\n✓ Tools discovered: 1', false)).toEqual({ outcome: 'answers', tools: 1 })
    expect(checkFromHermesTest("✗ Connection failed (0.7s): missing executable '/x'", false)).toEqual({ outcome: 'not-found' })
  })
})
