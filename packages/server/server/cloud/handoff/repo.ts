/**
 * cloud/handoff/repo.ts — the session's repository, cloned with the PERSON's own git (their credential helper, their SSH
 * key) and put back at the commit, the local commits and the uncommitted changes the checkpoint has.
 *
 * The address is always github.com and the repository the Cloud's list named; the one the checkpoint claims must be the
 * same. Every call runs with hooks off and without submodules, large-file downloads or prompts, so nothing the session's
 * content brings is executed by the checkout.
 */
import type { Exec } from '../../remote-runner/exec'
import { HandoffError, isRepoSlug, linkStaysInside } from './rules'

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
  '-c', 'submodule.recurse=false', '-c', 'fetch.fsckObjects=true', '-c', 'protocol.ext.allow=never',
  '-c', 'http.lowSpeedLimit=1000', '-c', 'http.lowSpeedTime=60',
] as const

/**
 * What git, ssh and the person's credential helper need, and nothing else of the service's environment: no token of this
 * program, and nothing (`GIT_DIR` and its family) that makes git look anywhere but the folder it is run in.
 */
const GIT_NEEDS = new Set([
  'PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'TMPDIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'DISPLAY', 'WAYLAND_DISPLAY',
  'SSH_AUTH_SOCK', 'SSH_AGENT_PID', 'GIT_SSH', 'GIT_SSH_COMMAND', 'GIT_SSH_VARIANT', 'GIT_ASKPASS', 'GIT_EXEC_PATH', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_NOSYSTEM', 'GH_CONFIG_DIR', 'GNUPGHOME',
  'GIT_SSL_CAINFO', 'GIT_SSL_CAPATH', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'CURL_CA_BUNDLE', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
  'WSL_INTEROP', 'WSL_DISTRO_NAME', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'PATHEXT', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'PROGRAMFILES', 'TEMP', 'TMP',
])

/** A transfer over a slow line may take long; anything else that does is stuck. The queue behind it waits for neither for ever. */
const NETWORK_MS = 20 * 60_000
const LOCAL_MS = 5 * 60_000
/** Files of the whole tree. Beyond it a few bytes of a pack could be made to fill the disk with names. */
export const MAX_TREE_FILES = 300_000
const LISTING_MAX = 64 * 1024 * 1024

export function gitEnv(own: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(own)) if (v !== undefined && GIT_NEEDS.has(k.toUpperCase())) env[k] = v
  return { ...env, GIT_TERMINAL_PROMPT: '0', SSH_ASKPASS_REQUIRE: 'never', GIT_LFS_SKIP_SMUDGE: '1', LC_ALL: 'C' }
}

const RESTORED = 'refs/agentistics/restored'

/** Returns every path of the tree as it was left: the content is judged whole, never against a commit the checkpoint names. */
export async function restoreRepo(exec: Exec, env: Record<string, string>, i: RepoInput, maxFiles = MAX_TREE_FILES): Promise<string[]> {
  if (!isRepoSlug(i.repo) || i.claimed.remote.toLowerCase() !== `github.com/${i.repo}`.toLowerCase()) throw new HandoffError('other_repo')
  const run = (args: string[], o: { cwd?: string; stdin?: Uint8Array; timeoutMs?: number } = {}) =>
    exec(['git', ...SAFE_GIT, ...args], { cwd: i.folder, timeoutMs: LOCAL_MS, maxOutput: LISTING_MAX, env, ...o })
  const git = async (...args: string[]) => {
    const r = await run(args)
    if (r.code !== 0) throw new HandoffError('repo_failed')
    return new TextDecoder().decode(r.stdout)
  }

  let cloned = false
  for (const url of [`https://github.com/${i.repo}.git`, `git@github.com:${i.repo}.git`]) {
    cloned = (await run(['clone', '--quiet', '--no-checkout', '--no-recurse-submodules', '--origin', 'origin', '--', url, i.folder], { cwd: undefined, timeoutMs: NETWORK_MS })).code === 0
    if (cloned) break
  }
  if (!cloned) throw new HandoffError('clone_failed')

  const base = i.claimed.baseCommit
  const has = async () => (await run(['cat-file', '-e', `${base}^{commit}`])).code === 0
  if (!(await has())) {
    // A rewritten branch no longer reaches the commit, but GitHub still serves it by its id for a while.
    await run(['fetch', '--quiet', '--no-tags', '--no-recurse-submodules', 'origin', base], { timeoutMs: NETWORK_MS })
    if (!(await has())) throw new HandoffError('base_gone')
  }

  let target = base
  if (i.bundle) {
    // A bundle is a file: allowed for this one call, as git's own default allows it, whatever the person set for the rest.
    await git('-c', 'protocol.file.allow=user', 'fetch', '--quiet', '--no-tags', '--no-recurse-submodules', i.bundle, `HEAD:${RESTORED}`)
    await git('merge-base', '--is-ancestor', base, RESTORED)
    target = (await git('rev-parse', '--verify', `${RESTORED}^{commit}`)).trim()
  }
  const lines = async (...args: string[]) => {
    const r = await run(args)
    if (r.code === 125) throw new HandoffError('too_many_files')
    if (r.code !== 0) throw new HandoffError('repo_failed')
    return new TextDecoder().decode(r.stdout).split('\0').filter(Boolean)
  }
  // Counted before they exist: a tree that repeats itself is small in a pack and endless on the disk.
  const files = (await lines('ls-tree', '-r', '-z', '--name-only', target)).length + (i.patch ? (await lines('apply', '--numstat', '-z', i.patch)).length : 0)
  if (files > maxFiles) throw new HandoffError('too_many_files')
  if (i.claimed.branch === 'HEAD') await git('checkout', '--quiet', '--no-recurse-submodules', '--detach', target)
  else {
    if ((await run(['check-ref-format', '--branch', i.claimed.branch])).code !== 0) throw new HandoffError('unsafe_content')
    await git('checkout', '--quiet', '--no-recurse-submodules', '-B', i.claimed.branch, target)
  }
  if (i.bundle) await git('update-ref', '-d', RESTORED)
  if (i.patch) await git('apply', '--index', '--whitespace=nowarn', i.patch)
  const tree = (await lines('ls-files', '-s', '-z')).map(l => ({ link: l.startsWith('120000 '), id: l.split(' ')[1]!, path: l.slice(l.indexOf('\t') + 1) }))
  const links = tree.filter(e => e.link)
  if (links.length > 0) {
    // A link out of the folder would hand the assistant a file of the person's (a key, a token) as if it were the project's.
    const r = await run(['cat-file', '--batch'], { stdin: new TextEncoder().encode(links.map(e => e.id + '\n').join('')) })
    if (r.code !== 0) throw new HandoffError('repo_failed')
    let at = 0
    for (const e of links) {
      const eol = r.stdout.indexOf(10, at)
      const size = Number(/^[0-9a-f]+ blob ([0-9]+)$/.exec(new TextDecoder().decode(r.stdout.subarray(at, eol)))?.[1] ?? NaN)
      if (eol < 0 || !Number.isSafeInteger(size)) throw new HandoffError('repo_failed')
      if (!linkStaysInside(e.path, new TextDecoder().decode(r.stdout.subarray(eol + 1, eol + 1 + size)))) throw new HandoffError('unsafe_content')
      at = eol + 1 + size + 1
    }
  }
  return tree.map(e => e.path)
}
