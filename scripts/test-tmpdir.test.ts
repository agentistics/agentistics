import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'

const PRELOAD = resolve(import.meta.dir, 'test-tmpdir.testing.ts')
const sandbox = mkdtempSync(join(tmpdir(), 'tt-'))
afterAll(() => rmSync(sandbox, { recursive: true, force: true }))

/** A throwaway project with one test file, and an empty folder to be its run's TMPDIR. */
function project(source: string) {
  const cwd = mkdtempSync(join(sandbox, 'p-')), parent = mkdtempSync(join(sandbox, 't-'))
  writeFileSync(join(cwd, 'leak.test.ts'), `
    import { expect, test } from 'bun:test'
    import { mkdtempSync, writeFileSync } from 'node:fs'
    import { tmpdir } from 'node:os'
    import { join } from 'node:path'
    mkdtempSync(join(tmpdir(), 'at-load-'))
    ${source}
  `)
  const cmd = [process.execPath, 'test', '--preload', PRELOAD, './leak.test.ts']
  return { cwd, parent, cmd, env: { ...process.env, TMPDIR: parent } }
}

describe('the run TMPDIR', () => {
  test('os.tmpdir() follows the preload', () => {
    expect(basename(process.env.TMPDIR!)).toStartWith('agt-')
    expect(tmpdir()).toBe(process.env.TMPDIR!)
  })

  test('a child given the env lands in it too', () => {
    const child = Bun.spawnSync([process.execPath, '-e', 'console.log(require("node:os").tmpdir())'], { env: { ...process.env } })
    expect(child.stdout.toString().trim()).toBe(tmpdir())
  })

  test('a whole run leaves nothing behind, failing tests included', () => {
    const p = project(`test('leaks and fails', () => { mkdtempSync(join(tmpdir(), 'in-test-')); expect(1).toBe(2) })`)
    const run = Bun.spawnSync(p.cmd, { cwd: p.cwd, env: p.env })
    expect(run.exitCode).toBe(1)
    expect(run.stderr.toString()).toContain('leaks and fails')
    expect(readdirSync(p.parent)).toEqual([])
  })

  test('a run stopped by SIGTERM leaves nothing behind either', async () => {
    const ready = join(sandbox, 'ready')
    const p = project(`test('waits', async () => { writeFileSync(${JSON.stringify(ready)}, ''); await Bun.sleep(30_000) }, 40_000)`)
    const run = Bun.spawn(p.cmd, { cwd: p.cwd, env: p.env, stdout: 'ignore', stderr: 'ignore' })
    for (let i = 0; i < 200 && !existsSync(ready); i++) await Bun.sleep(50)
    expect(readdirSync(p.parent)).toHaveLength(1)
    run.kill('SIGTERM')
    expect(await run.exited).toBe(143)
    expect(readdirSync(p.parent)).toEqual([])
  }, 20_000)
})
