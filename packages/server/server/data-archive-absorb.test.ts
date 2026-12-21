/**
 * The archive-mirror absorption scenarios (data-archive-absorb.fixture.ts), run in a CHILD `bun test`
 * whose HOME, CLAUDE_DIR, data dir and every harness dir live under one temporary directory.
 *
 * Why a child: the scenarios write session metas into `SESSION_META_DIR` (under CLAUDE_DIR) and run
 * full builds. Bun shares ONE module registry across the test files of a run, so `config.ts` has
 * already fixed CLAUDE_DIR to the real `~/.claude` before this file loads — no env change here can move
 * it. In the shared suite the build walked every real project of the machine (44 s of a 60 s timeout),
 * timed out, left its fixtures in the owner's `~/.claude/usage-data/session-meta`, and its tail then
 * raced the next test's preferences file. Only a fresh process starts from an empty machine.
 */
import { describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

describe('archive mirror absorption (isolated child run)', () => {
  test('every R1/R3/R4 scenario passes against an empty, temporary machine', async () => {
    const root = mkdtempSync(join(tmpdir(), 'agentistics-absorb-'))
    try {
      const home = join(root, 'home')
      for (const d of ['.claude', '.codex', '.gemini', '.copilot', '.kimi-code', '.hermes', 'data']) mkdirSync(join(home, d), { recursive: true })
      const env: Record<string, string | undefined> = {
        ...process.env,
        HOME: home,
        CLAUDE_DIR: join(home, '.claude'),
        CODEX_DIR: join(home, '.codex'),
        GEMINI_DIR: join(home, '.gemini'),
        COPILOT_DIR: join(home, '.copilot'),
        KIMI_DIR: join(home, '.kimi-code'),
        HERMES_HOME: join(home, '.hermes'),
        ANTIGRAVITY_DIR: join(home, '.gemini', 'antigravity-cli'),
        AGENTISTICS_DIR: join(home, 'data'),
        AGENTISTICS_ABSORB_ISOLATED: '1',
        AGENTISTICS_ABSORB_ROOT: root,
      }
      delete env.AGENTISTICS_FLOWS
      delete env.AGENTISTICS_ARCHIVE_DIR
      delete env.AGENTISTICS_GIT_STATS_CACHE_FILE
      const child = Bun.spawn([process.execPath, 'test', join(import.meta.dir, 'data-archive-absorb.fixture.ts')], {
        cwd: join(import.meta.dir, '..'), env, stdout: 'pipe', stderr: 'pipe',
      })
      const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])
      const code = await child.exited
      const report = `${out}\n${err}`
      if (code !== 0) console.error(report)
      expect(code).toBe(0)
      expect(report).toMatch(/\b0 fail\b/)
      expect(report).toMatch(/\b11 pass\b/) // every scenario of the fixture ran, none was skipped
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 120_000)
})
