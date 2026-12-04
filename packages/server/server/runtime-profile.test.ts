/**
 * runtime-profile.test.ts — the edge/full runtime policy. The decisions are pure, so most cases are
 * plain input objects; the last block runs the real boot to prove the wiring.
 */
import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  AUTONOMOUS_FLOWS_PRIOR_ENV,
  HARNESS_ORDER,
  applyAutonomousFlows,
} from '@agentistics/core'
import { applyRuntimeFlags, resolveRuntime, servicesFor } from './runtime-profile'
import { applyExperimentalFromDisk } from './experimental-boot'
import { applyExperimentalLive } from './experimental-web'
import { enforceRuntimeAtBoot } from './runtime-boot'

type Env = Record<string, string | undefined>

const SWITCHES = [
  'browser', 'terminals', 'foreignHarnesses', 'desktopIntegration', 'stt',
  'backgroundBackfill', 'housekeeping', 'updateCheck', 'telemetry',
] as const

describe('resolveRuntime: env → profile', () => {
  test('absent or empty is full', () => {
    expect(resolveRuntime({})).toEqual({ profile: 'full', conflict: null })
    expect(resolveRuntime({ AGENTISTICS_RUNTIME: '' }).profile).toBe('full')
  })

  test('the two known values are honoured', () => {
    expect(resolveRuntime({ AGENTISTICS_RUNTIME: 'full' }).profile).toBe('full')
    expect(resolveRuntime({ AGENTISTICS_RUNTIME: 'edge' }).profile).toBe('edge')
  })

  test('an unknown value fails closed to edge', () => {
    for (const raw of ['banana', 'EDGE', 'Full', ' ', '1']) {
      expect(resolveRuntime({ AGENTISTICS_RUNTIME: raw }).profile).toBe('edge')
    }
  })
})

describe('resolveRuntime: conflicts', () => {
  const edge = { AGENTISTICS_RUNTIME: 'edge' }

  test('edge with an explicit local or lan exposure is a conflict that names both variables', () => {
    for (const exposure of ['local', 'lan']) {
      const { conflict } = resolveRuntime({ ...edge, AGENTISTICS_EXPOSURE: exposure })
      expect(conflict).toContain('AGENTISTICS_RUNTIME')
      expect(conflict).toContain(`AGENTISTICS_EXPOSURE=${exposure}`)
    }
  })

  test('edge with the local shell opt-in is a conflict', () => {
    expect(resolveRuntime({ ...edge, AGENTISTICS_ALLOW_LOCAL_SHELL: '1' }).conflict)
      .toContain('AGENTISTICS_ALLOW_LOCAL_SHELL')
  })

  test('both mistakes are named in one refusal', () => {
    const { conflict } = resolveRuntime({ ...edge, AGENTISTICS_EXPOSURE: 'lan', AGENTISTICS_ALLOW_LOCAL_SHELL: '1' })
    expect(conflict).toContain('AGENTISTICS_EXPOSURE=lan')
    expect(conflict).toContain('AGENTISTICS_ALLOW_LOCAL_SHELL')
  })

  test('a typo that failed closed to edge says so in the refusal', () => {
    const { conflict } = resolveRuntime({ AGENTISTICS_RUNTIME: 'egde', AGENTISTICS_EXPOSURE: 'local' })
    expect(conflict).toContain('egde')
    expect(conflict).toContain('treated as edge')
  })

  test('edge with no exposure, public, empty or unknown exposure is not a conflict', () => {
    for (const exposure of [undefined, '', 'public', 'banana']) {
      expect(resolveRuntime({ ...edge, AGENTISTICS_EXPOSURE: exposure }).conflict).toBeNull()
    }
    expect(resolveRuntime({ ...edge, AGENTISTICS_ALLOW_LOCAL_SHELL: '0' }).conflict).toBeNull()
  })

  test('full never conflicts', () => {
    expect(resolveRuntime({ AGENTISTICS_EXPOSURE: 'local', AGENTISTICS_ALLOW_LOCAL_SHELL: '1' }).conflict).toBeNull()
  })
})

describe('servicesFor', () => {
  test('full keeps everything on and every harness in scope', () => {
    const s = servicesFor('full')
    for (const name of SWITCHES) expect([name, s[name]]).toEqual([name, true])
    expect(s.harnessScope).toEqual(HARNESS_ORDER)
    expect(Object.keys(s).sort()).toEqual([...SWITCHES, 'harnessScope'].sort())
  })

  test('edge turns every listed service off and scopes the harnesses to hermes', () => {
    const s = servicesFor('edge')
    for (const name of SWITCHES) expect([name, s[name]]).toEqual([name, false])
    expect(s.harnessScope).toEqual(['hermes'])
  })

  test('edge speech-to-text comes back only with its own explicit opt-in', () => {
    expect(servicesFor('edge', { AGENTISTICS_EDGE_STT: '1' }).stt).toBe(true)
    expect(servicesFor('edge', { AGENTISTICS_EDGE_STT: 'yes' }).stt).toBe(false)
    expect(servicesFor('edge', { AGENTISTICS_EDGE_STT: '1' }).terminals).toBe(false)
  })
})

describe('applyRuntimeFlags: the forced edge flags', () => {
  test('full leaves the environment identical', () => {
    const env: Env = { AGENTISTICS_FLOWS: '1', AGENTISTICS_HARNESS_CLAUDE: '1' }
    applyRuntimeFlags('full', env)
    expect(env).toEqual({ AGENTISTICS_FLOWS: '1', AGENTISTICS_HARNESS_CLAUDE: '1' })
  })

  test('edge overrides explicit values', () => {
    const env: Env = {
      AGENTISTICS_ADAPTER_CHAT: '0', AGENTISTICS_FLOWS: '1', AGENTISTICS_JOURNAL_BACKFILL: '1',
      AGENTISTICS_CLAUDE_USAGE: '1', AGENTISTICS_HARNESS_CLAUDE: '1',
    }
    applyRuntimeFlags('edge', env)
    expect(env.AGENTISTICS_ADAPTER_CHAT).toBe('1')
    expect(env.AGENTISTICS_FLOWS).toBe('0')
    expect(env.AGENTISTICS_JOURNAL_BACKFILL).toBe('0')
    expect(env.AGENTISTICS_CLAUDE_USAGE).toBe('0')
    expect(env.AGENTISTICS_ANTIGRAVITY_USAGE).toBe('0')
    expect(env.AGENTISTICS_OPENCODE_USAGE).toBe('0')
    for (const id of HARNESS_ORDER) {
      expect([id, env[`AGENTISTICS_HARNESS_${id.toUpperCase()}`]]).toEqual([id, id === 'hermes' ? undefined : '0'])
    }
  })

  test('neither the experimental switch nor autonomous mode can undo them on a running server', () => {
    for (const enabled of [true, false]) {
      const dir = mkdtempSync(join(tmpdir(), 'edge-flags-'))
      writeFileSync(join(dir, 'preferences.json'), JSON.stringify({ experimental: !enabled }))
      const env: Env = { AGENTISTICS_RUNTIME: 'edge', AGENTISTICS_DIR: dir }
      applyExperimentalFromDisk(env)
      applyExperimentalLive(enabled, env)
      applyAutonomousFlows(true, env)
      expect(env.AGENTISTICS_FLOWS).toBe('0')
      expect(env.AGENTISTICS_ADAPTER_CHAT).toBe('1')
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('boot with the preference and autonomous mode on still ends with the flows off', () => {
    const dir = mkdtempSync(join(tmpdir(), 'edge-flags-'))
    writeFileSync(join(dir, 'preferences.json'), JSON.stringify({ experimental: true, away: { active: true } }))
    // A marker inherited from a parent process must not let a later "away off" unset the forced value.
    const env: Env = { AGENTISTICS_RUNTIME: 'edge', AGENTISTICS_DIR: dir, [AUTONOMOUS_FLOWS_PRIOR_ENV]: '' }
    const applied = applyExperimentalFromDisk(env)
    expect(applied).not.toContain('flows')
    applyAutonomousFlows(false, env)
    expect(env.AGENTISTICS_FLOWS).toBe('0')
    rmSync(dir, { recursive: true, force: true })
  })

  test('an autonomous marker still present is cleared, so switching away off keeps the flows off', () => {
    const env: Env = { [AUTONOMOUS_FLOWS_PRIOR_ENV]: '', AGENTISTICS_FLOWS: '1' }
    applyRuntimeFlags('edge', env)
    applyAutonomousFlows(false, env)
    expect(env.AGENTISTICS_FLOWS).toBe('0')
  })

  test('boot without the edge runtime writes none of them', () => {
    const dir = mkdtempSync(join(tmpdir(), 'edge-flags-'))
    const env: Env = { AGENTISTICS_DIR: dir }
    applyExperimentalFromDisk(env)
    expect(env).toEqual({ AGENTISTICS_DIR: dir })
    rmSync(dir, { recursive: true, force: true })
  })
})

const PKG = join(import.meta.dir, '..')

/** A bare environment and PATH: should a refusal ever break, what starts cannot reach the real data
 *  directory, tmux socket or assistant CLIs. */
const spawnBoot = (home: string, args: string[], extra: Record<string, string>) => {
  const port = 20000 + Math.floor(Math.random() * 20000)
  return Bun.spawn([process.execPath, ...args], {
    env: {
      PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
      HOME: home, AGENTISTICS_DIR: join(home, '.agentistics'), TMUX_TMPDIR: home,
      PORT: String(port), WEB_PORT: String(port + 1),
      AGENTISTICS_ENGINE: '0', AGENTISTICS_BRIEFING: '0', AGENTISTICS_TELEMETRY: '0', AGENTISTICS_NO_UPDATE_CHECK: '1',
      ...extra,
    },
    stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
  })
}

/** Run an entry point of this package to its exit; `args[0]` is relative to the package. */
const run = async ([entry, ...rest]: string[], extra: Record<string, string>) => {
  const home = mkdtempSync(join(tmpdir(), 'edge-boot-'))
  const proc = spawnBoot(home, [join(PKG, entry!), ...rest], extra)
  const killer = setTimeout(() => proc.kill('SIGKILL'), 15_000)
  const [code, stdout, stderr] = await Promise.all([
    proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text(),
  ])
  clearTimeout(killer)
  rmSync(home, { recursive: true, force: true })
  return { code, stdout, stderr }
}

describe('boot (bin/cli.ts)', () => {
  for (const [name, args] of [['server', ['server']], ['start', ['start']], ['watch', ['watch']]] as const) {
    test(`\`agentop ${name}\` refuses a conflicting configuration with a message and exit 78`, async () => {
      const r = await run(['bin/cli.ts', ...args], { AGENTISTICS_RUNTIME: 'edge', AGENTISTICS_EXPOSURE: 'lan' })
      expect(r.code).toBe(78)
      expect(r.stderr).toContain('AGENTISTICS_EXPOSURE=lan')
    }, 30_000)
  }
})

describe('boot through the direct entry points (bun server/index.ts, no bin/cli.ts)', () => {
  test('a conflicting configuration exits 78 with the message', async () => {
    const r = await run(['server/index.ts'], { AGENTISTICS_RUNTIME: 'edge', AGENTISTICS_EXPOSURE: 'lan' })
    expect(r.code).toBe(78)
    expect(r.stderr).toContain('AGENTISTICS_EXPOSURE=lan')
  }, 30_000)

  test('the watcher daemon refuses it too', async () => {
    const r = await run(['server/otel-watcher.ts'], { AGENTISTICS_RUNTIME: 'edge', AGENTISTICS_EXPOSURE: 'lan' })
    expect(r.code).toBe(78)
  }, 30_000)

  test('edge without a conflict applies the forced flags to the running server', async () => {
    const home = mkdtempSync(join(tmpdir(), 'edge-direct-'))
    const preload = join(home, 'report-env.ts')
    writeFileSync(preload, `process.on('SIGUSR2', () => console.log('EDGEENV ' + JSON.stringify({
      chat: process.env.AGENTISTICS_ADAPTER_CHAT, flows: process.env.AGENTISTICS_FLOWS, claude: process.env.AGENTISTICS_HARNESS_CLAUDE,
    }) + ' END'))\n`)
    const proc = spawnBoot(home, ['--preload', preload, join(PKG, 'server/index.ts')], {
      AGENTISTICS_RUNTIME: 'edge', AGENTISTICS_ADAPTER_CHAT: '0', AGENTISTICS_FLOWS: '1',
    })
    const killer = setTimeout(() => proc.kill('SIGKILL'), 30_000)
    try {
      const reader = proc.stdout.getReader()
      const decoder = new TextDecoder()
      let out = ''
      let asked = false
      while (!out.includes(' END')) {
        const { value, done } = await reader.read()
        if (done) break
        out += decoder.decode(value, { stream: true })
        if (!asked && out.includes('listening on')) { asked = true; proc.kill('SIGUSR2') }
      }
      const line = /EDGEENV (.*) END/.exec(out)?.[1]
      expect(line && JSON.parse(line)).toEqual({ chat: '1', flows: '0', claude: '0' })
    } finally {
      clearTimeout(killer)
      proc.kill('SIGKILL')
      await proc.exited
      rmSync(home, { recursive: true, force: true })
    }
  }, 40_000)

  test('calling the boot guard twice has the effect of calling it once', () => {
    const env: Env = { AGENTISTICS_RUNTIME: 'edge', AGENTISTICS_FLOWS: '1', AGENTISTICS_EXPERIMENTAL_APPLIED: 'flows,journal' }
    enforceRuntimeAtBoot(env)
    const once = { ...env }
    enforceRuntimeAtBoot(env)
    expect(env).toEqual(once)
    expect(env.AGENTISTICS_FLOWS).toBe('0')
  })

  for (const entry of ['index.ts', 'otel-watcher.ts']) {
    test(`${entry} runs the guard before any other import`, async () => {
      const src = await Bun.file(join(import.meta.dir, entry)).text()
      expect(/^import .*$/m.exec(src)?.[0]).toBe("import './runtime-enforce'")
    })
  }
})

describe('diagnosing verbs keep working under a conflicting edge configuration', () => {
  const conflict = { AGENTISTICS_RUNTIME: 'edge', AGENTISTICS_EXPOSURE: 'lan' }

  test('--version prints the version and exits 0', async () => {
    const r = await run(['bin/cli.ts', '--version'], conflict)
    expect(r.code).toBe(0)
    expect(r.stdout).toContain('agentop v')
  }, 30_000)

  test('doctor runs its checks and reads the instance as public', async () => {
    const r = await run(['bin/cli.ts', 'doctor'], conflict)
    expect(r.code).not.toBe(78)
    expect(r.stdout).toContain('profile: public')
  }, 60_000)
})
