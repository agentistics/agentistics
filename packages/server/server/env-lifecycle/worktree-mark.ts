/**
 * DOCKER.AMBIENTES — who made a worktree. When agentistics runs `git worktree add` it leaves this file in the worktree's
 * PRIVATE git folder (`<common>/worktrees/<name>/`): outside the checkout, so `git status` never sees it, and gone with the
 * worktree. A worktree without it is somebody's own, wherever it sits and whoever worked in it, and is never removed.
 */
import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { featureOn } from '@agentistics/core'
import { confined } from './store'

export const WORKTREE_MARK = 'agentop-worktree.json'
interface WorktreeMark { v: 1; path: string; ino: number; createdAt: string }

/** Where the mark of the linked worktree at `path` goes: only when its `.git` file and git's own folder name each other. */
function markFile(path: string): string | null {
  try {
    const root = realpathSync(path), link = join(root, '.git')
    if (root !== resolve(path) || !lstatSync(link).isFile()) return null
    const admin = realpathSync(resolve(root, /^gitdir: (.+)$/m.exec(readFileSync(link, 'utf8'))![1]!))
    if (basename(dirname(admin)) !== 'worktrees' || realpathSync(resolve(admin, readFileSync(join(admin, 'gitdir'), 'utf8').trim())) !== link) return null
    return confined(dirname(dirname(admin)), `worktrees/${basename(admin)}/${WORKTREE_MARK}`)
  } catch { return null }
}

/** Sign a worktree we have just made. `wx`: a mark already there is never replaced. */
export function markWorktree(path: string): void {
  const root = realpathSync(path), file = markFile(root)
  if (!file) throw new Error(`${path} is not a linked worktree`)
  const mark: WorktreeMark = { v: 1, path: root, ino: lstatSync(root).ino, createdAt: new Date().toISOString() }
  writeFileSync(file, JSON.stringify(mark), { flag: 'wx', mode: 0o600 })
}

/** The one call after our own `git worktree add`. Unsigned (or with `docker-env` off) the worktree simply stays for ever. */
export function signNewWorktree(path: string): void {
  if (featureOn('docker-env')) try { markWorktree(path) } catch { /* no mark, no removal */ }
}

/** The mark of this very worktree, or null: absent, a link, another user's, malformed, or written for another folder. */
export function readWorktreeMark(path: string, uid = process.getuid?.() ?? -1): WorktreeMark | null {
  const file = markFile(path)
  if (!file) return null
  try {
    const f = lstatSync(file)
    if (!f.isFile() || f.uid !== uid || f.size > 4096) return null
    const m = JSON.parse(readFileSync(file, 'utf8')) as WorktreeMark
    return m?.v === 1 && m.path === path && m.ino === lstatSync(path).ino ? m : null
  } catch { return null }
}
