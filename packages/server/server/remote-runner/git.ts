/**
 * remote-runner/git.ts — the clone of the session's repository, through the proxy.
 *
 * `url.<proxy>/git/github.com/.insteadOf=https://github.com/`: the git client believes it talks to GitHub, the proxy holds the
 * installation token and injects it. No token is in the environment, in a URL or in `.git/config` (the rewrite is passed with
 * `-c` and also written as the repository's own config so a later `git push` from the harness takes the same road).
 */
import { gitProxyArgs } from './env'
import { text, type Exec } from './exec'

/** `owner/name` only — the one shape the clone accepts. A URL, a path or a `..` is refused before git sees it. */
export const REPO_SLUG = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/

export interface CloneInput { repo: string; branch?: string; workDir: string; proxyUrl: string; env: Record<string, string> }
export type CloneResult = { ok: true; baseCommit: string } | { ok: false; reason: 'bad_repo' | 'clone_failed' }

export async function cloneThroughProxy(exec: Exec, i: CloneInput): Promise<CloneResult> {
  if (!REPO_SLUG.test(i.repo) || i.repo.includes('..')) return { ok: false, reason: 'bad_repo' }
  const insteadOf = gitProxyArgs(i.proxyUrl)
  const args = ['git', ...insteadOf, 'clone', ...(i.branch ? ['--branch', i.branch] : []), `https://github.com/${i.repo}.git`, i.workDir]
  const r = await exec(args, { env: i.env })
  if (r.code !== 0) return { ok: false, reason: 'clone_failed' }
  // The same rewrite, kept in the repository's config: the harness's own `git push` goes through the proxy too.
  await exec(['git', 'config', `url.${i.proxyUrl.replace(/\/+$/, '')}/git/github.com/.insteadOf`, 'https://github.com/'], { cwd: i.workDir, env: i.env })
  const head = await exec(['git', 'rev-parse', 'HEAD'], { cwd: i.workDir, env: i.env })
  return head.code === 0 ? { ok: true, baseCommit: text(head.stdout).trim() } : { ok: false, reason: 'clone_failed' }
}
