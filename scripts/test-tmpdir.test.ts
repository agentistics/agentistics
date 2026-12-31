import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { MAX_RUN_TMP_BYTES, openRunTmp } from './test-run-tmp.testing'

const PRELOAD = resolve(import.meta.dir, 'test-tmpdir.testing.ts')
// Under `/tmp` itself: these tests need folders SHORTER than the socket budget, whatever TMPDIR the
// run was started with.
const sandbox = realpathSync(mkdtempSync('/tmp/tt-'))
afterAll(() => rmSync(sandbox, { recursive: true, force: true }))

const folder = () => mkdtempSync(join(sandbox, 'f-'))
/** A folder whose own path is already past the socket budget. */
function longFolder(): string {
  const dir = join(folder(), 'x'.repeat(MAX_RUN_TMP_BYTES))
  mkdirSync(dir)
  return dir
}

describe('openRunTmp', () => {
  test('a relative TMPDIR is pinned: removal after a cwd change still removes the folder it made', () => {
    const base = folder(), elsewhere = folder(), cwd = process.cwd()
    try {
      process.chdir(sandbox)
      const run = openRunTmp(relative(sandbox, base))
      expect(run.dir).toStartWith(`${base}/`)
      process.chdir(elsewhere)
      run.remove()
      expect(existsSync(run.dir)).toBe(false)
      expect(readdirSync(base)).toEqual([])
    } finally { process.chdir(cwd) }
  })

  test('a link on the way to TMPDIR, repointed afterwards, does not redirect the removal', () => {
    const first = folder(), second = folder(), link = join(sandbox, 'link')
    symlinkSync(first, link)
    const run = openRunTmp(link)
    const decoy = join(second, basename(run.dir))
    mkdirSync(decoy)
    unlinkSync(link)
    symlinkSync(second, link)
    run.remove()
    expect(readdirSync(first)).toEqual([])
    expect(existsSync(decoy)).toBe(true)
  })

  test('another directory, or a link, now at the path is left alone', () => {
    const swapped = openRunTmp(folder())
    renameSync(swapped.dir, `${swapped.dir}.moved`)
    mkdirSync(swapped.dir)
    swapped.remove()
    expect(existsSync(swapped.dir)).toBe(true)

    const linked = openRunTmp(folder()), target = folder()
    writeFileSync(join(target, 'keep'), '')
    renameSync(linked.dir, `${linked.dir}.moved`)
    symlinkSync(target, linked.dir)
    linked.remove()
    expect(existsSync(linked.dir)).toBe(true)
    expect(existsSync(join(target, 'keep'))).toBe(true)
  })

  test('a TMPDIR too long for sockets sends the folder to the fallback', () => {
    const long = longFolder(), fallback = folder()
    const run = openRunTmp(long, fallback)
    expect(run.parent).toBe(fallback)
    expect(dirname(run.dir)).toBe(fallback)
    expect(Buffer.byteLength(run.dir)).toBeLessThanOrEqual(MAX_RUN_TMP_BYTES)
    expect(readdirSync(long)).toEqual([])
    run.remove()
    expect(readdirSync(fallback)).toEqual([])
  })

  test('with no usable fallback it stays under the TMPDIR it was given', () => {
    const long = longFolder()
    const run = openRunTmp(long, join(sandbox, 'absent'))
    expect(run.parent).toBe(long)
    run.remove()
  })

  test('a nested run reuses the folder and leaves its removal to the outer one', () => {
    const outer = openRunTmp(folder())
    const inner = openRunTmp(outer.dir)
    expect([inner.dir, inner.parent, inner.reused]).toEqual([outer.dir, outer.parent, true])
    inner.remove()
    expect(existsSync(outer.dir)).toBe(true)
    outer.remove()
    expect(existsSync(outer.dir)).toBe(false)
  })
})

/** A throwaway project with one test file, and an empty folder to be its run's TMPDIR. */
function project(source: string) {
  const cwd = folder(), parent = folder()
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

  test('a run nested in this one shares its TMPDIR and does not remove it', () => {
    const p = project(`test('same folder', () => { expect(tmpdir()).toBe(${JSON.stringify(tmpdir())}) })`)
    const run = Bun.spawnSync(p.cmd, { cwd: p.cwd, env: { ...process.env } })
    expect(run.stderr.toString()).toContain('1 pass')
    expect(existsSync(tmpdir())).toBe(true)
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
