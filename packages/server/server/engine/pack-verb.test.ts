/**
 * J.5 D3 (QA r2 #2) — the `pack` verb is DISPATCHED (`agentop pack …` reaches the engine instead of "Unknown command"),
 * and the pack text check of the pre-commit / check-public-branches FAILS LOUD on an official build where it cannot run.
 */
import { describe, expect, it } from 'bun:test'
import { gitTestEnv } from '@agentistics/core/gitTestEnv'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { ENGINE_VERBS } from '../cli-i18n'
import { engineHelpLines, resolveEngineVerb } from './cli'

const repoRoot = join(import.meta.dir, '../../../..')
const SCRIPT = join(repoRoot, 'scripts/pack-text-check.sh')

describe('the pack verb', () => {
  it('every engine verb, pack included, is dispatched by bin/cli.ts (no fixed list drifts from ENGINE_VERBS)', () => {
    expect(ENGINE_VERBS).toContain('pack')
    const cli = readFileSync(join(repoRoot, 'packages/server/bin/cli.ts'), 'utf8')
    const line = cli.split('\n').find(l => l.includes("command === 'code' || command === 'provider'")) ?? ''
    for (const v of ENGINE_VERBS) expect(line).toContain(`command === '${v}'`)
  })

  it('runs where the engine offers it; a community build answers in a sentence (exit 2), not "Unknown command"', () => {
    const cmd = { verb: 'pack' as const, summary: { en: 'packs', pt: 'pacotes' }, run: async () => 0 }
    const st = { present: true as const, manifest: { version: '1.0.0', apiVersion: '1.32.0' } as never }
    const found = resolveEngineVerb('pack', st, [cmd], 'en')
    expect('run' in found && found.run.verb).toBe('pack')
    const none = resolveEngineVerb('pack', { present: false, reason: 'community-build' } as never, [], 'en')
    expect('refuse' in none && none.refuse).toContain('agentop pack')
  })

  it('the help lists pack only where the engine offers it (a maintainer verb)', () => {
    expect(engineHelpLines(null).join('\n')).not.toContain('  pack')
    const cmd = { verb: 'pack' as const, summary: { en: 'Agentistics packs check', pt: 'x' }, run: async () => 0 }
    expect(engineHelpLines([cmd]).join('\n')).toContain('Agentistics packs check')
  })
})

/** A temp git repo + a PATH holding only the fakes and the system tools (never the real agentop). */
function sandbox(fakes: Record<string, string>, engineCheck?: string) {
  const d = mkdtempSync(join(tmpdir(), 'pack-text-check-'))
  const bin = join(d, 'bin'); mkdirSync(bin)
  for (const [name, body] of Object.entries(fakes)) { const p = join(bin, name); writeFileSync(p, `#!/usr/bin/env bash\n${body}\n`); chmodSync(p, 0o755) }
  const repo = join(d, 'repo'); mkdirSync(repo)
  spawnSync('git', ['init', '-q'], { cwd: repo, env: gitTestEnv() })
  if (engineCheck !== undefined) {
    const p = join(d, 'engine/engine/scripts/packs/check.ts'); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, engineCheck)
  }
  symlinkSync(process.execPath, join(bin, 'bun'))
  const run = (env: Record<string, string> = {}) => {
    const r = spawnSync('bash', [SCRIPT, '--staged'], { cwd: repo, encoding: 'utf8', env: { PATH: `${bin}:/usr/bin:/bin`, HOME: d, ...env } })
    return { rc: r.status, err: r.stderr }
  }
  return { run, engineDir: join(d, 'engine') }
}
/** Behaves as the real binary: offline and piped, the engine line comes only with `--engine`. */
const OFFICIAL_VERSION = 'if [ "$1" = --version ]; then echo "agentop v9.9.9"; { [ "${AGENTISTICS_NO_UPDATE_CHECK:-}" != 1 ] || [ "${2:-}" = --engine ]; } && echo "engine 1.0.0 (api 1.32.0)"; exit 0; fi'

describe('scripts/pack-text-check.sh — never silent on an official build', () => {
  it('community build, no engine anywhere: exit 0 with a note', () => {
    const r = sandbox({}).run()
    expect(r.rc).toBe(0)
    expect(r.err).toContain('check skipped')
  })

  it('AGENTISTICS_OFFICIAL=1 without a checker: exit 3, loud', () => {
    const r = sandbox({}).run({ AGENTISTICS_OFFICIAL: '1' })
    expect(r.rc).toBe(3)
    expect(r.err).toContain('refused: this is an official build')
  })

  it('an official agentop whose engine lacks the verb ("Unknown command", the QA r2 case): exit 3, not a silent pass', () => {
    const r = sandbox({ agentop: `${OFFICIAL_VERSION}\necho "Unknown command: $1" >&2; exit 1` }).run()
    expect(r.rc).toBe(3)
  })

  it('the command the script runs, given to the REAL cli, still prints the engine line', () => {
    const asked = readFileSync(SCRIPT, 'utf8').match(/(AGENTISTICS_NO_UPDATE_CHECK=1) agentop (--version[^|]*?) 2>\/dev\/null \|/)
    expect(asked).not.toBeNull()
    const cli = join(repoRoot, 'packages/server/bin/cli.ts')
    const r = spawnSync(process.execPath, [cli, ...asked![2]!.split(' ')], {
      encoding: 'utf8', env: { ...process.env, AGENTISTICS_NO_UPDATE_CHECK: '1' },
    })
    expect(r.status).toBe(0)
    // A community checkout says `engine: none …`; either way the line is there for the script to read.
    expect(r.stdout).toMatch(/^engine[ :]/m)
  }, 60_000)

  it('an agentop that offers the verb: its verdict is the hook\'s (1 = trace, 0 = clean, other = refused)', () => {
    const verb = (rc: number) => `${OFFICIAL_VERSION}\n[ "$1" = pack ] && [ "$2" = catalog ] && exit 0\n[ "$1" = pack ] && [ "$2" = check ] && exit ${rc}\nexit 1`
    expect(sandbox({ agentop: verb(0) }).run().rc).toBe(0)
    expect(sandbox({ agentop: verb(1) }).run().rc).toBe(1)
    expect(sandbox({ agentop: verb(2) }).run().rc).toBe(1)
  })

  it('an engine checkout (AGENTISTICS_ENGINE_DIR) is used first', () => {
    const s = sandbox({}, 'process.exit(1)\n')
    expect(s.run({ AGENTISTICS_ENGINE_DIR: s.engineDir }).rc).toBe(1)
    const c = sandbox({}, 'process.exit(0)\n')
    const ok = c.run({ AGENTISTICS_ENGINE_DIR: c.engineDir }); expect(ok.err).toBe(''); expect(ok.rc).toBe(0)
  })
})
