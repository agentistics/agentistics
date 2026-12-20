import { afterAll, afterEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  __setProviderEnvSource, harnessProviderEnvSync, mergeConfigContent, prepareHarnessProviderEnv, providerHarnessOfArgv, providerSecretsForBin, splitProviderEnv, withPlainProviderEnv,
} from './harness-provider-env'
import { planTmuxLaunch } from './tmux-launch'
import { relayEnv } from './structured-durable'
import { tmuxBackend } from './backend-tmux'
import { TMUX_SOCKET } from './tmux-socket'
import { AGENTISTICS_DATA_DIR } from '../config'
import { waitFor } from './wait-for.testing'

const BINS = { opencode: 'opencode', hermes: 'hermes' }

const KEY = 'sk-or-TESTKEY-1234567890abcdef'
const CONTENT = JSON.stringify({ provider: { openrouter: { options: { apiKey: '{env:AGX_OC_OPENROUTER_KEY}' } } }, model: 'openrouter/x' })

afterEach(() => __setProviderEnvSource(undefined))

describe('harness-provider-env', () => {
  it('splits the config content (references only) from the keys', () => {
    const s = splitProviderEnv({ OPENCODE_CONFIG_CONTENT: CONTENT, AGX_OC_OPENROUTER_KEY: KEY, 'bad name': 'x' })
    expect(s.plain).toEqual({ OPENCODE_CONFIG_CONTENT: CONTENT })
    expect(s.secret).toEqual({ AGX_OC_OPENROUTER_KEY: KEY })
    expect(s.plain.OPENCODE_CONFIG_CONTENT).not.toContain(KEY)
  })

  it('merges our config content over the child own, ours winning on a clash', () => {
    const theirs = JSON.stringify({ mcp: { agentistics: { type: 'local' } }, model: 'theirs/m' })
    const merged = JSON.parse(mergeConfigContent(theirs, CONTENT)!)
    expect(merged.mcp.agentistics.type).toBe('local')
    expect(merged.model).toBe('openrouter/x')
    expect(merged.provider.openrouter.options.apiKey).toBe('{env:AGX_OC_OPENROUTER_KEY}')
    expect(mergeConfigContent('not json', CONTENT)).toBe(CONTENT)
    expect(mergeConfigContent(undefined, undefined)).toBeUndefined()
    expect(withPlainProviderEnv({ A: '1' }, null)).toEqual({ A: '1' })
  })

  it('knows the harness an argv starts', () => {
    expect(providerHarnessOfArgv(['opencode', '--model', 'x'], BINS)).toBe('opencode')
    expect(providerHarnessOfArgv(['/usr/local/bin/hermes'], BINS)).toBe('hermes')
    expect(providerHarnessOfArgv(['claude'], BINS)).toBeNull()
    expect(providerHarnessOfArgv(['hermes'], { opencode: 'opencode' })).toBeNull() // a harness with no spec never matches
    expect(providerHarnessOfArgv([], BINS)).toBeNull()
  })

  it('asks the engine for opencode/hermes only, caches it for the sync launch, and survives a failure', async () => {
    const asked: string[] = []
    __setProviderEnvSource(async h => { asked.push(h); return { OPENCODE_CONFIG_CONTENT: CONTENT, AGX_OC_OPENROUTER_KEY: KEY } })
    expect(await prepareHarnessProviderEnv('claude')).toBeNull()
    const s = await prepareHarnessProviderEnv('opencode')
    expect(s?.secret.AGX_OC_OPENROUTER_KEY).toBe(KEY)
    expect(harnessProviderEnvSync('opencode')).toEqual(s)
    expect(asked).toEqual(['opencode'])
    // ok, now the engine fails: the last known env is kept (__setProviderEnvSource clears; reseed first)
    __setProviderEnvSource(async () => ({ AGX_HM_X_KEY: KEY }))
    await prepareHarnessProviderEnv('hermes')
    __setProviderEnvSource(async () => { throw new Error('down') })
    expect(await prepareHarnessProviderEnv('hermes')).toBeNull() // cache was cleared by the reseed
  })

  it('the engine the CALLER hands in is the source (the module imports no engine loader)', async () => {
    const hp = { spawnEnv: async () => ({ AGX_OC_OPENROUTER_KEY: KEY }) }
    expect((await prepareHarnessProviderEnv('opencode', hp))?.secret.AGX_OC_OPENROUTER_KEY).toBe(KEY)
    expect(await prepareHarnessProviderEnv('opencode', null)).toBeNull()
    expect(harnessProviderEnvSync('opencode')).toBeNull()
  })

  it('a relay carries the keys in its OWN env (by spec.harness, else the bin), never in the spec it writes', async () => {
    __setProviderEnvSource(async () => ({ OPENCODE_CONFIG_CONTENT: CONTENT, AGX_OC_OPENROUTER_KEY: KEY }))
    await prepareHarnessProviderEnv('opencode')
    const spec = { bin: '/opt/oc/bin/opencode-wrapper', args: ['acp'], cwd: '/w', env: { AGENTOP_MANAGED_ID: 'm1' }, harness: 'opencode' }
    const env = relayEnv({ PATH: '/bin', AGENTOP_MANAGED_ID: 'parent' }, spec)
    expect(env.AGX_OC_OPENROUTER_KEY).toBe(KEY)
    expect(env.AGENTOP_MANAGED_ID).toBe('m1')
    expect(JSON.stringify(spec)).not.toContain(KEY)
    expect(relayEnv({}, { bin: 'opencode', env: {} }).AGX_OC_OPENROUTER_KEY).toBe(KEY)
    expect(relayEnv({}, { bin: 'claude', env: {} }).AGX_OC_OPENROUTER_KEY).toBeUndefined()
    expect(providerSecretsForBin('hermes', BINS)).toBeNull() // nothing cached for hermes
  })

  it('no engine: nothing is added', async () => {
    __setProviderEnvSource(null)
    expect(await prepareHarnessProviderEnv('opencode')).toBeNull()
    expect(harnessProviderEnvSync('opencode')).toBeNull()
  })
})

describe('tmux launcher with provider keys (r9: never a key on disk)', () => {
  it('the launcher FILE names only a buffer; the keys ride stdin into a tmux buffer, never a file nor an argv', () => {
    const plan = planTmuxLaunch(['opencode'], '/ctx/s', 'n1', { AGX_OC_OPENROUTER_KEY: KEY, OPENCODE_CONFIG_CONTENT: CONTENT }, 'agx-test')
    expect(plan.argv).toEqual(['/bin/sh', '/ctx/s/launch-n1.sh'])
    expect(plan.argv.join(' ')).not.toContain(KEY)
    expect(plan.file!.text).not.toContain(KEY)
    expect(plan.file!.text).not.toContain('AGX_OC_OPENROUTER_KEY')
    expect(plan.file!.text).toContain("show-buffer -b agentop-env-n1")
    expect(plan.file!.text.startsWith('#!/bin/sh\nrm -f -- "$0"\n')).toBe(true)
    expect(plan.file!.text.trimEnd().endsWith("exec 'opencode'")).toBe(true)
    const sb = plan.secretBuffer!
    expect(sb.load).toEqual(['-L', 'agx-test', 'load-buffer', '-b', 'agentop-env-n1', '-'])
    expect(sb.load.join(' ')).not.toContain(KEY)
    expect(sb.drop).toEqual(['-L', 'agx-test', 'delete-buffer', '-b', 'agentop-env-n1'])
    expect(sb.stdin).toContain(`export AGX_OC_OPENROUTER_KEY='${KEY}'`)
  })

  it('no keys: no buffer at all (an ordinary pane is unchanged)', () => {
    expect(planTmuxLaunch(['opencode'], '/ctx', 'n').secretBuffer).toBeUndefined()
  })

  it('drops a bad name or a value with a line break rather than writing half of it', () => {
    const plan = planTmuxLaunch(['hermes'], '/ctx', 'n', { 'BAD-NAME': 'x', GOOD: 'a\nb' })
    expect(plan.file).toBeUndefined()
    expect(plan.argv).toEqual(['hermes'])
  })

  it('a quote in a value is shell-safe: the child reads it back byte for byte (buffer served from memory)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hp-launch-'))
    const bin = mkdtempSync(join(tmpdir(), 'hp-fake-tmux-'))
    const tricky = `k'ey"$(echo pwned)\`x\``
    const plan = planTmuxLaunch(['sh', '-c', 'printf %s "$AGX_T_KEY"'], dir, 't', { AGX_T_KEY: tricky }, 'agx-test')
    // A fake tmux that serves the buffer from ITS OWN environment (memory), never from a file.
    writeFileSync(join(bin, 'tmux'), '#!/bin/sh\ncase "$*" in *show-buffer*) printf %s "$FAKE_BUF";; esac\n', { mode: 0o700 })
    writeFileSync(plan.file!.path, plan.file!.text, { mode: 0o600 })
    const p = Bun.spawnSync(plan.argv, { stdout: 'pipe', env: { PATH: `${bin}:${process.env.PATH ?? '/usr/bin:/bin'}`, FAKE_BUF: plan.secretBuffer!.stdin } })
    expect(new TextDecoder().decode(p.stdout)).toBe(tricky)
  })
})

// Real tmux on the throwaway socket `bun test`'s isolated data dir gives this process — never the owner's fleet.
const haveTmux = Bun.which('tmux') !== null && process.platform === 'linux' && TMUX_SOCKET !== 'agentop'
describe.skipIf(!haveTmux)('r9 end to end: an OpenCode pane gets its key and no file under session-context ever holds it', () => {
  afterAll(async () => { await Bun.spawn(['tmux', '-L', TMUX_SOCKET, 'kill-server'], { stdout: 'ignore', stderr: 'ignore', stdin: 'ignore' }).exited })
  it('sentinel reaches the child env; scanned files, argv and leftover buffers do not hold it', async () => {
    const SENTINEL = `AGXSENTINEL-${Date.now().toString(36)}-9f8e7d6c5b4a`
    __setProviderEnvSource(async () => ({ OPENCODE_CONFIG_CONTENT: CONTENT, AGX_OC_OPENROUTER_KEY: SENTINEL }))
    const bin = mkdtempSync(join(tmpdir(), 'hp-fake-oc-'))
    const out = join(mkdtempSync(join(tmpdir(), 'hp-out-')), 'got')
    // The fake `opencode` records what it received, then waits like a harness would.
    writeFileSync(join(bin, 'opencode'), `#!/bin/sh\nprintf %s "$AGX_OC_OPENROUTER_KEY" > '${out}'\nexec sleep 30\n`, { mode: 0o700 })
    const id = `hpkeys${Date.now().toString(36)}`
    // Absolute path: the login PATH may hold a real opencode; the harness is still recognised by its base name.
    await tmuxBackend.spawn({ id, cwd: '/tmp', argv: [join(bin, 'opencode')] })
    let got = ''
    await waitFor(() => {
      try { got = readFileSync(out, 'utf8') } catch { /* not yet */ }
      return got.length > 0
    }, 'OpenCode child env capture', 5000, 50)
    expect(got).toBe(SENTINEL)
    const leaks: string[] = []
    const walk = (d: string) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (e.isFile() && readFileSync(p, 'utf8').includes(SENTINEL)) leaks.push(p) } }
    try { walk(join(AGENTISTICS_DATA_DIR, 'session-context')) } catch { /* nothing written there */ }
    expect(leaks).toEqual([])
    const buffers = Bun.spawnSync(['tmux', '-L', TMUX_SOCKET, 'list-buffers', '-F', '#{buffer_name}'], { stdout: 'pipe', stderr: 'ignore' })
    expect(new TextDecoder().decode(buffers.stdout)).not.toContain('agentop-env-')
    const panes = Bun.spawnSync(['tmux', '-L', TMUX_SOCKET, 'list-panes', '-a', '-F', '#{pane_start_command}'], { stdout: 'pipe', stderr: 'ignore' })
    expect(new TextDecoder().decode(panes.stdout)).not.toContain(SENTINEL)
    await tmuxBackend.kill(id)
  }, 20_000)
})
