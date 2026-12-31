/** DOCKER.AMBIENTES — the mark of a worktree agentistics made: where it lives, and what does not pass for one. Real git. */
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gitTestEnv } from '@agentistics/core/gitTestEnv'
import { markWorktree, readWorktreeMark, signNewWorktree, WORKTREE_MARK } from './worktree-mark'

let dir: string, repo: string, wt: string
const FLAG = process.env.AGENTISTICS_DOCKER_ENV
const git = (cwd: string, ...a: string[]) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-C', cwd, ...a], { encoding: 'utf8', env: gitTestEnv({ PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: '1' }) })
  if (r.status !== 0) throw new Error(r.stderr)
  return r.stdout
}
const file = (name = 'a') => join(repo, '.git/worktrees', name, WORKTREE_MARK)
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'agentistics-wtmark-'))); repo = join(dir, 'repo'); wt = join(repo, '.worktrees/a')
  mkdirSync(repo); git(repo, 'init', '-q'); git(repo, 'commit', '-q', '--allow-empty', '-m', 'a'); git(repo, 'worktree', 'add', '-q', '-b', 'a', wt)
})
afterEach(() => { if (FLAG === undefined) delete process.env.AGENTISTICS_DOCKER_ENV; else process.env.AGENTISTICS_DOCKER_ENV = FLAG; rmSync(dir, { recursive: true, force: true }) })

test('it is read back, git does not see it, and it goes with the worktree', () => {
  expect(readWorktreeMark(wt)).toBeNull()
  markWorktree(wt)
  expect(readWorktreeMark(wt)).toMatchObject({ v: 1, path: wt })
  expect(git(wt, 'status', '--porcelain')).toBe('')
  expect(() => markWorktree(wt)).toThrow() // never replaced
  git(repo, 'worktree', 'remove', wt)
  expect(existsSync(file())).toBe(false)
})
test('only with docker-env on is a new worktree signed; one that cannot be signed is no error', () => {
  process.env.AGENTISTICS_DOCKER_ENV = '0'; signNewWorktree(wt); expect(existsSync(file())).toBe(false)
  process.env.AGENTISTICS_DOCKER_ENV = '1'; signNewWorktree(wt); signNewWorktree(wt); signNewWorktree(repo); expect(readWorktreeMark(wt)).not.toBeNull()
})
test('copied to another worktree, moved, recreated at the same path, linked, another user\'s or malformed: no proof', () => {
  markWorktree(wt)
  const text = readFileSync(file(), 'utf8'), b = join(repo, '.worktrees/b')
  git(repo, 'worktree', 'add', '-q', '-b', 'b', b); writeFileSync(file('b'), text); expect(readWorktreeMark(b)).toBeNull()
  expect(readWorktreeMark(wt, 424242)).toBeNull()
  renameSync(wt, join(dir, 'aside')); cpSync(join(dir, 'aside'), wt, { recursive: true }); expect(readWorktreeMark(wt)).toBeNull()
  rmSync(wt, { recursive: true }); renameSync(join(dir, 'aside'), wt); expect(readWorktreeMark(wt)).not.toBeNull()
  symlinkSync(wt, join(dir, 'via')); expect(readWorktreeMark(join(dir, 'via'))).toBeNull()
  renameSync(file(), join(dir, 'm')); symlinkSync(join(dir, 'm'), file()); expect(readWorktreeMark(wt)).toBeNull()
  rmSync(file()); writeFileSync(file(), 'junk'); expect(readWorktreeMark(wt)).toBeNull()
  rmSync(file()); markWorktree(wt); git(repo, 'worktree', 'move', wt, join(dir, 'moved')); expect(readWorktreeMark(join(dir, 'moved'))).toBeNull()
})
test('a link in git\'s own folder is never written through; a main checkout is never signed', () => {
  writeFileSync(join(dir, 'victim'), 'x'); symlinkSync(join(dir, 'victim'), file())
  expect(() => markWorktree(wt)).toThrow(); expect(readFileSync(join(dir, 'victim'), 'utf8')).toBe('x')
  expect(() => markWorktree(repo)).toThrow(); expect(readWorktreeMark(repo)).toBeNull()
  // A folder whose `.git` names a worktree that does not name it back: nothing else stands in the way of the write.
  rmSync(file())
  const fake = join(dir, 'fake'); mkdirSync(fake); writeFileSync(join(fake, '.git'), readFileSync(join(wt, '.git'))); expect(() => markWorktree(fake)).toThrow(); expect(existsSync(file())).toBe(false)
})
