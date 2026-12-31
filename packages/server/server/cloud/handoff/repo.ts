/**
 * cloud/handoff/repo.ts — the session's repository, cloned with the PERSON's own git (their credential helper, their SSH
 * key) and put back at the commit, the local commits and the uncommitted changes the checkpoint has.
 *
 * The address is always github.com and the repository the Cloud's list named; the one the checkpoint claims must be the
 * same. Every call runs with hooks off and without submodules, large-file downloads or prompts, so nothing the session's
 * content brings is executed by the checkout.
 */
import type { Exec } from '../../remote-runner/exec'
import { HandoffError, isRepoSlug } from './rules'

export interface RepoInput {
  /** The folder just created, empty. */
  folder: string
  /** `owner/name`, from the Cloud's list. */
  repo: string
  /** What the checkpoint says of itself: untrusted. */
  claimed: { remote: string; branch: string; baseCommit: string }
  bundle: string | null
  patch: string | null
}

/** Always first on the command line, so no configuration of the person or of the repository wins over it. */
export const SAFE_GIT = [
  '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'core.protectNTFS=true', '-c', 'core.protectHFS=true',
  '-c', 'submodule.recurse=false', '-c', 'fetch.fsckObjects=true', '-c', 'protocol.ext.allow=never', '-c', 'protocol.file.allow=always',
  '-c', 'http.lowSpeedLimit=1000', '-c', 'http.lowSpeedTime=60',
] as const

/** Where git would look instead of the folder it is run in. */
const REDIRECTS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR', 'GIT_NAMESPACE', 'GIT_PREFIX']

export function gitEnv(own: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(own)) if (v !== undefined && !REDIRECTS.includes(k)) env[k] = v
  return { ...env, GIT_TERMINAL_PROMPT: '0', SSH_ASKPASS_REQUIRE: 'never', GIT_LFS_SKIP_SMUDGE: '1', LC_ALL: 'C' }
}

const RESTORED = 'refs/agentistics/restored'

/** Returns the paths that differ from the commit the session started from. */
export async function restoreRepo(exec: Exec, env: Record<string, string>, i: RepoInput): Promise<string[]> {
  if (!isRepoSlug(i.repo) || i.claimed.remote.toLowerCase() !== `github.com/${i.repo}`.toLowerCase()) throw new HandoffError('other_repo')
  const run = (args: string[], cwd: string | undefined = i.folder) => exec(['git', ...SAFE_GIT, ...args], { ...(cwd ? { cwd } : {}), env })
  const git = async (...args: string[]) => {
    const r = await run(args)
    if (r.code !== 0) throw new HandoffError('repo_failed')
    return new TextDecoder().decode(r.stdout)
  }

  let cloned = false
  for (const url of [`https://github.com/${i.repo}.git`, `git@github.com:${i.repo}.git`]) {
    cloned = (await run(['clone', '--quiet', '--no-checkout', '--no-recurse-submodules', '--origin', 'origin', '--', url, i.folder], '')).code === 0
    if (cloned) break
  }
  if (!cloned) throw new HandoffError('clone_failed')

  const base = i.claimed.baseCommit
  const has = async () => (await run(['cat-file', '-e', `${base}^{commit}`])).code === 0
  if (!(await has())) {
    // A rewritten branch no longer reaches the commit, but GitHub still serves it by its id for a while.
    await run(['fetch', '--quiet', '--no-tags', '--no-recurse-submodules', 'origin', base])
    if (!(await has())) throw new HandoffError('base_gone')
  }

  let target = base
  if (i.bundle) {
    await git('fetch', '--quiet', '--no-tags', '--no-recurse-submodules', i.bundle, `HEAD:${RESTORED}`)
    await git('merge-base', '--is-ancestor', base, RESTORED)
    target = (await git('rev-parse', '--verify', `${RESTORED}^{commit}`)).trim()
  }
  if (i.claimed.branch === 'HEAD') await git('checkout', '--quiet', '--no-recurse-submodules', '--detach', target)
  else {
    if ((await run(['check-ref-format', '--branch', i.claimed.branch])).code !== 0) throw new HandoffError('unsafe_content')
    await git('checkout', '--quiet', '--no-recurse-submodules', '-B', i.claimed.branch, target)
  }
  if (i.bundle) await git('update-ref', '-d', RESTORED)
  if (i.patch) await git('apply', '--index', '--whitespace=nowarn', i.patch)
  return (await git('diff', '--name-only', '--no-ext-diff', '--no-renames', '-z', base)).split('\0').filter(Boolean)
}
