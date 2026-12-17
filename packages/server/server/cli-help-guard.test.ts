import { describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { COMMAND_USAGE, guardHelp, helpTokenIndex } from './cli-help-guard'
import { parseSessionArgs } from './sessions/cli-parse'

const HELPS = ['--help', '-h']

/** Every acting command line the QA found (plus siblings) — help first / middle / last. */
const ACTING: ReadonlyArray<{ command: string; args: string[] }> = [
  { command: 'task', args: ['criteria', 'T-1', 'met', '--key', 'k1'] },
  { command: 'task', args: ['criteria', 'T-1', 'fail', '--key', 'k1'] },
  { command: 'task', args: ['criteria', 'T-1', 'waive', '--key', 'k1', '--reason', 'r'] },
  { command: 'task', args: ['subtask', 'dismiss', 'T-1', 'S-1'] },
  { command: 'task', args: ['deliver', 'T-1'] },
  { command: 'task', args: ['abandon', 'T-1'] },
  { command: 'task', args: ['refile', '--apply'] },
  { command: 'briefing', args: ['install'] },
  { command: 'briefing', args: ['uninstall'] },
  { command: 'hooks', args: ['install'] },
  { command: 'hooks', args: ['uninstall', '--hook-only'] },
  { command: 'session', args: ['kill', 'abc123'] },
  { command: 'events', args: ['watch'] },
  { command: 'vault', args: ['reset'] },
  { command: 'backup', args: ['--to', 'cloud'] },
  { command: 'restore', args: ['cloud'] },
  { command: 'env', args: ['install'] },
  { command: 'experimental', args: ['enable'] },
  { command: 'tasks', args: ['limpar-revisao', '--apply', 'plan.json'] },
  { command: 'evidence', args: ['capture', 'http://x'] },
  { command: 'restart', args: ['server', '--rebuild'] },
  { command: 'autostart', args: ['server', 'enable'] },
  { command: 'clean', args: [] },
  { command: 'server', args: ['--bg'] },
  { command: 'env', args: ['grant', '--session', 'abc'] },
  { command: 'env', args: ['use', 'docker', '--all'] },
  { command: 'check-update', args: ['--refresh'] },
  { command: 'telemetry-bye', args: [] },
]

describe('guardHelp: a help token in ANY position never reaches the verb', () => {
  for (const { command, args } of ACTING) {
    for (const h of HELPS) {
      const placements: Array<[string, string[]]> = [
        ['first', [h, ...args]],
        ['middle', [...args.slice(0, 1), h, ...args.slice(1)]],
        ['last', [...args, h]],
      ]
      for (const [where, line] of placements) {
        test(`${command} ${line.join(' ')} (${where})`, () => {
          const g = guardHelp(command, line)
          expect(g).toBe(COMMAND_USAGE[command]!)
          expect(g!.toLowerCase()).toContain(`agentop ${command}`)
        })
      }
    }
  }
})

describe('guardHelp: a non-first help token is intercepted (kills "help only as first arg")', () => {
  for (const { command, args } of ACTING) {
    test(`${command} ${args.join(' ')} --help`, () => {
      expect(guardHelp(command, [...args, '--help'])).not.toBeNull()
    })
  }
})

describe('guardHelp: passthrough and values are untouched', () => {
  test('after a bare `--` the help token is a child program\'s', () => {
    expect(guardHelp('task', ['criteria', 'T', 'met', '--', '--help'])).toBeNull()
    expect(guardHelp('session', ['claude', '--', '-h'])).toBeNull()
    expect(helpTokenIndex(['a', '--', '--help'])).toBe(-1)
    // but a help token BEFORE the `--` still counts
    expect(helpTokenIndex(['a', '--help', '--', 'x'])).toBe(1)
  })
  test('the value of a free-text flag is not a request', () => {
    expect(guardHelp('session', ['claude', '-p', '-h'])).toBeNull()
    expect(guardHelp('session', ['claude', '--prompt', '--help', '--model', 'x'])).toBeNull()
    expect(guardHelp('task', ['criteria', 'T', 'edit', '--text', '--help'])).toBeNull()
    expect(guardHelp('task', ['criteria', 'T', 'waive', '--reason', '-h'])).toBeNull()
    expect(guardHelp('briefing', ['install', '--note', '-h'])).toBeNull()
  })
  test('an id flag is not a value: --key --help is still help', () => {
    expect(guardHelp('task', ['criteria', 'T', 'met', '--key', '--help'])).not.toBeNull()
  })
  test('a value-flag token elsewhere does not hide a later real help', () => {
    expect(guardHelp('session', ['claude', '-p', '-h', '--help'])).not.toBeNull()
  })
  test('commands that hand arguments to another program are never touched', () => {
    for (const c of ['run', 'heavy', 'mcp', '__relay-worker', '__upgrade-ui', 'tui']) {
      expect(guardHelp(c, ['--', 'x', '--help'])).toBeNull()
      expect(guardHelp(c, ['x', '--help'])).toBeNull()
    }
  })
  test('commands with their own any-position help keep it', () => {
    expect(guardHelp('task', ['evidence', 'add', '--help'])).toBeNull()
    expect(guardHelp('task', ['stage', 'run', '-h'])).toBeNull()
    expect(guardHelp('flow', ['fila', '--help'])).toBeNull()
    expect(guardHelp('doctor', ['--help'])).toBeNull()
  })
  test('non-help forms are unchanged', () => {
    for (const { command, args } of ACTING) expect(guardHelp(command, args)).toBeNull()
    expect(guardHelp(undefined, ['--help'])).toBeNull()
    expect(guardHelp('task', ['help'])).toBeNull()
    expect(guardHelp('task', ['criteria', 'T', 'edit', '--text', 'say help or -h'])).toBeNull()
  })
  test('`session --help` is the session usage, not an unknown harness', () => {
    expect(parseSessionArgs(['--help'])).toEqual({ kind: 'help' })
    expect(parseSessionArgs(['-h'])).toEqual({ kind: 'help' })
  })
})

describe('the dispatcher: usage, exit 0, and NOTHING touched (real bin/cli.ts, empty HOME)', () => {
  const cli = join(import.meta.dir, '..', 'bin', 'cli.ts')
  const run = async (command: string[], extra: Record<string, string> = {}) => {
    const home = mkdtempSync(join(tmpdir(), 'cli-help-guard-'))
    try {
      const env: Record<string, string> = { ...process.env as Record<string, string>, HOME: home, USERPROFILE: home, AGENTISTICS_DATA_DIR: join(home, '.agentistics'), PORT: '1', ...extra }
      delete env.AGENTISTICS_FLOWS
      const p = Bun.spawn([process.execPath, cli, ...command], { env, stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' })
      const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited])
      return { out, err, code, left: readdirSync(home).filter(n => n !== '.bun' && n !== '.cache'), existed: existsSync(join(home, '.agentistics')) }
    } finally { rmSync(home, { recursive: true, force: true }) }
  }
  const CASES: string[][] = [
    ['task', 'criteria', 'T-1', 'met', '--key', 'k', '--help'],
    ['task', 'criteria', 'T-1', 'waive', '-h'],
    ['task', 'subtask', 'dismiss', 'T-1', 'S-1', '--help'],
    ['task', 'deliver', 'T-1', '--help'],
    ['task', 'abandon', 'T-1', '-h'],
    ['briefing', 'install', '--help'],
    ['briefing', 'uninstall', '-h'],
    ['hooks', 'install', '--help'],
    ['hooks', 'uninstall', '-h'],
    ['session', 'kill', 'abc', '--help'],
    ['events', 'watch', '-h'],
    ['restart', 'server', '--help'],
    ['server', '--help'],
    ['env', 'grant', '--help'],
    ['env', 'grant', '--session', 'abc', '-h'],
    ['env', 'install', '--help'],
    ['env', 'install', '-h'],
    ['check-update', '--help'],
    ['check-update', '-h'],
    ['telemetry-bye', '--help'],
    ['telemetry-bye', '-h'],
  ]
  // `env install` runs the install when docker-env is on: help must win with the flag on AND off.
  for (const flag of ['0', '1']) {
    for (const c of CASES) {
      test(`${c.join(' ')} [docker-env=${flag}]`, async () => {
        const r = await run(c, { AGENTISTICS_DOCKER_ENV: flag })
        expect(r.code).toBe(0)
        expect(r.out.toLowerCase()).toContain('usage')
        expect(r.err).not.toContain('agentop env install:')
        expect(r.left).toEqual([])
        expect(r.existed).toBe(false)
      }, 90_000)
    }
  }
})

describe('the Cloud is internal: no CLI text about it without a configured Cloud URL', () => {
  const cli = join(import.meta.dir, '..', 'bin', 'cli.ts')
  const run = async (command: string[]) => {
    const home = mkdtempSync(join(tmpdir(), 'cli-cloud-hidden-'))
    try {
      const env: Record<string, string> = { ...process.env as Record<string, string>, HOME: home, USERPROFILE: home, AGENTISTICS_DATA_DIR: join(home, '.agentistics'), PORT: '1' }
      delete env.AGENTISTICS_FLOWS
      delete env.AGENTISTICS_CLOUD_URL
      const p = Bun.spawn([process.execPath, cli, ...command], { env, stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' })
      const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited])
      return { text: out + err, code }
    } finally { rmSync(home, { recursive: true, force: true }) }
  }
  test('COMMAND_USAGE for restore and backup names no Cloud restore', () => {
    expect(COMMAND_USAGE.restore).not.toMatch(/cloud/i)
    expect(COMMAND_USAGE.backup).not.toMatch(/restore cloud|--from cloud/i)
  })
  for (const c of [['restore', '--help'], ['backup', '--help'], ['backup', 'help']]) {
    test(`${c.join(' ')} does not mention restore cloud`, async () => {
      const r = await run(c)
      expect(r.text).not.toMatch(/restore cloud|--from cloud/i)
    }, 90_000)
  }
  test('`backup status` without a Cloud URL prints no cloud line', async () => {
    const r = await run(['backup', 'status'])
    expect(r.code).toBe(0)
    expect(r.text).not.toMatch(/cloud/i)
  }, 90_000)
})
