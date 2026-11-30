import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gitTestEnv } from '@agentistics/core/gitTestEnv'
import { containSteps, containmentRoots, homeOf, homeScope, netnsInnerScript, netnsNotice, nodeModulesDirs, pathId, planContainment, probeNetns, repoCarveOuts, toolchainBinds, type ContainBind } from './run-netns'
import { ownerContainment, type RoBindContext } from './cli-run'
import { heavyLockPath } from './resources/heavy'

/**
 * R2 OWNER CONTAINMENT (maestro spec 2026-11-30-local-artifacts §3.2, AC22) — replaces RUN.ISOLAMENTO-PERSISTENCIA's read-only home:
 * inside `agentop run --rm` the person's home, /tmp and the Windows profiles are EMPTY private tmpfs, and only named paths come back.
 * These tests may themselves run inside a run, and they never write a real config path: the live attempts target a FAKE home under /tmp
 * that the run is told to hide exactly like the real one (AGENTISTICS_RUN_EXTRA_PROTECTED_HOMES, a seam that can only ADD a hidden tree),
 * and the real home is only probed with `[ -e ]`.
 */
const REAL_HOME = realpathSync(homeOf())
const decision = probeNetns(false)
const skipReason = decision.mode === 'netns' ? null : decision.reason
const CLI = join(import.meta.dir, '..', 'bin', 'cli.ts')
const made: string[] = []
afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }) })
const tmp = (): string => { const d = realpathSync(mkdtempSync('/tmp/pp-home-')); made.push(d); return d }
/** A fake home with the usual persistence points, and a repo in it. */
function fakeHome(): { home: string; repo: string } {
  const home = tmp()
  for (const d of ['.claude/skills', '.local/bin', '.config/systemd/user', '.ssh', '.aws', 'work']) mkdirSync(join(home, d), { recursive: true })
  for (const f of ['.bashrc', '.profile', '.gitconfig', '.claude/settings.json', '.ssh/id_rsa', '.aws/credentials']) writeFileSync(join(home, f), 'orig\n')
  const repo = join(home, 'work', 'repo'); mkdirSync(repo)
  expect(git(repo, 'init', '-q').exitCode).toBe(0)
  writeFileSync(join(repo, 'a.txt'), 'a'); git(repo, 'add', 'a.txt'); git(repo, 'commit', '-q', '-m', 'first')
  return { home, repo }
}
const git = (cwd: string, ...a: string[]) => Bun.spawnSync(['git', '-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { stdout: 'pipe', stderr: 'pipe', env: gitTestEnv() })

async function inRun(script: string, protect: string[], extra: string[] = [], cwd?: string, env: Record<string, string> = {}): Promise<string> {
  const proc = Bun.spawn([process.execPath, CLI, 'run', '--rm', ...extra, '--', 'sh', '-c', script], {
    stdout: 'pipe', stderr: 'pipe', ...(cwd ? { cwd } : {}),
    env: { ...process.env, AGENTISTICS_RUN_EXTRA_PROTECTED_HOMES: protect.join(':'), AGENTISTICS_RUN_NO_WAIT: '1', AGENTISTICS_FLOWS: '', AGENTISTICS_HEAVY_JOB: '1', ...env },
  })
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
  await proc.exited
  return out + '\n' + err
}

const b = (path: string, mode: 'rw' | 'ro' = 'rw', kind: 'dir' | 'file' = 'dir'): ContainBind => ({ path, mode, kind })

describe('R2: the containment plan (pure)', () => {
  test('a bind belongs to the deepest root it is in; a bind that IS a root, or under no root, is dropped', () => {
    const plan = planContainment(['/home/u', '/tmp'], [b('/home/u/.cache/run-1'), b('/tmp/agr-x'), b('/home/u/proj/.git', 'ro'), b('/home/u/proj'), b('/home/u'), b('/srv/x'), b('/tmp')])
    expect(plan.map(h => h.root)).toEqual(['/tmp', '/home/u'])
    expect(plan[0]!.binds.map(x => x.path)).toEqual(['/tmp/agr-x'])
    // shortest first, a read-only mask after the read-write tree it sits in
    expect(plan[1]!.binds.map(x => `${x.path}:${x.mode}`)).toEqual(['/home/u/proj:rw', '/home/u/proj/.git:ro', '/home/u/.cache/run-1:rw'])
  })
  test('a root nested in another is kept only when a bind of the outer root brings it back; otherwise its binds go to the outer root', () => {
    const dropped = planContainment(['/tmp', '/tmp/fake'], [b('/tmp/fake/work/repo'), b('/tmp/agr-x')])
    expect(dropped.map(h => h.root)).toEqual(['/tmp'])
    expect(dropped[0]!.binds.map(x => x.path).sort()).toEqual(['/tmp/agr-x', '/tmp/fake/work/repo'])
    const kept = planContainment(['/home/u', '/home/u/proj/fake'], [b('/home/u/proj'), b('/home/u/proj/fake/inside')])
    expect(kept.map(h => h.root)).toEqual(['/home/u', '/home/u/proj/fake'])
    expect(kept[1]!.binds.map(x => x.path)).toEqual(['/home/u/proj/fake/inside'])
  })
  test('the steps: stash under the private /run, empty tmpfs, binds back from the stash (id-checked, ro remounted), stash gone', () => {
    const steps = containSteps([{ root: '/home/u', binds: [{ path: '/home/u/p', mode: 'ro', kind: 'dir', id: '64:12', submounts: ['/home/u/p/m'] }, b('/tmp-not/f', 'rw', 'file')] }])
    expect(steps.slice(0, 3)).toEqual(['mkdir -p /run/.agr-stash-0', `mount --rbind '/home/u' /run/.agr-stash-0`, `mount -t tmpfs -o mode=0755 tmpfs '/home/u'`])
    const i = (s: string) => steps.indexOf(s)
    expect(i(`mount --rbind /run/.agr-stash-0'/p' '/home/u/p'`)).toBeGreaterThan(2)
    expect(i(`[ "$(stat -c %d:%i -- '/home/u/p')" = '64:12' ]`)).toBe(i(`mount --rbind /run/.agr-stash-0'/p' '/home/u/p'`) + 1)
    expect(i(`mount -o remount,bind,ro '/home/u/p/m'`)).toBeGreaterThan(i(`mount -o remount,bind,ro '/home/u/p'`))
    expect(steps.slice(-2)).toEqual(['umount -l /run/.agr-stash-0', 'rmdir /run/.agr-stash-0'])
  })
  test('the inner script hides after /run is replaced and before the per-path hides; a hide, blind or read-only path under a root is dropped', () => {
    const contain = [{ root: '/home/u', binds: [b('/home/u/run-1')] }]
    const s = netnsInnerScript(1000, 1000, [47291], [], ['/home/u/.gnupg', '/run/user/1000'], { freshRun: true, contain, blind: ['/home/u/.ssh/agent/s', '/var/x.sock'], readOnly: ['/home/u/.agentistics', '/srv/store'] })
    expect(s.indexOf('mount -t tmpfs -o mode=0755 tmpfs /run')).toBeLessThan(s.indexOf('mkdir -p /run/.agr-stash-0'))
    expect(s.indexOf('rmdir /run/.agr-stash-0')).toBeLessThan(s.indexOf(`mount -t tmpfs -o mode=0700 tmpfs '/run/user/1000'`))
    expect(s).not.toContain(`'/home/u/.gnupg'`); expect(s).not.toContain('/home/u/.ssh/agent'); expect(s).not.toContain('/home/u/.agentistics')
    expect(s).toContain(`mount --bind /dev/null '/var/x.sock'`); expect(s).toContain(`mount --bind '/srv/store' '/srv/store'`)
    expect(s).toContain('mount -t proc -o nosuid,nodev,noexec proc /proc')
  })
  test('homeScope tells inside / home / outside, and a lookalike prefix is outside', () => {
    expect(homeScope('/home/u', '/home/u/a')).toBe('inside')
    expect(homeScope('/home/u', '/home/u')).toBe('home')
    expect(homeScope('/home/u', '/home/user2/a')).toBe('outside')
    expect(homeScope('/home/u', '/home/u/../root')).toBe('outside')
  })
  test('nodeModulesDirs finds the hardlink farms, never descends into one, skips .git', () => {
    const d = tmp()
    for (const p of ['node_modules/a/node_modules', 'packages/x/node_modules', '.git/node_modules', 'a/b/c/d/e/f/node_modules']) mkdirSync(join(d, p), { recursive: true })
    expect(nodeModulesDirs(d).sort()).toEqual([join(d, 'node_modules'), join(d, 'packages/x/node_modules')].sort())
  })
  test('the roots: the passwd home, /tmp, the Windows profiles, and the seam adds (never removes) a hidden tree', () => {
    const fake = tmp(); const mnt = tmp(); mkdirSync(join(mnt, 'c', 'Users'), { recursive: true }); mkdirSync(join(mnt, 'd'))
    const roots = containmentRoots(REAL_HOME, { AGENTISTICS_RUN_EXTRA_PROTECTED_HOMES: `${fake}:/does/not/exist:relative` }, '/tmp', mnt)
    expect(roots).toEqual([REAL_HOME, fake, realpathSync('/tmp'), join(mnt, 'c', 'Users')])
    expect(containmentRoots(REAL_HOME, {}, '/tmp', mnt)).toContain(REAL_HOME)
  })
  test('QM3: homeOf is the passwd home, whatever $HOME says (a throwaway HOME must not become the hidden home)', () => {
    const saved = process.env.HOME
    try {
      process.env.HOME = '/tmp/definitely-not-the-account-home'
      const fromPasswd = readFileSync('/etc/passwd', 'utf8').split('\n').find(l => l.split(':')[2] === String(process.getuid?.()))?.split(':')[5]
      if (fromPasswd) expect(homeOf()).toBe(fromPasswd)
      expect(homeOf()).not.toBe(process.env.HOME)
    } finally { if (saved === undefined) delete process.env.HOME; else process.env.HOME = saved }
  })
  test('the fallback says persistence is NOT prevented and the owner\'s files are NOT hidden', () => {
    expect(netnsNotice({ mode: 'none', reason: 'x', deliberate: false })).toMatch(/Persistence is NOT prevented[^]*owner's files are NOT hidden/)
  })
})

describe('R2: what comes back (ownerContainment, real directories, injected roots)', () => {
  const ctxOf = (home: string): RoBindContext => ({ homes: [home], env: {}, uid: process.getuid?.() ?? 0 })
  const plan = (home: string, cwds: string[], workCwd: string | null, extra: Partial<Parameters<typeof ownerContainment>[0]> = {}) => {
    const runHome = join(home, '.cache', 'agentistics-throwaway', 'r-1'); mkdirSync(runHome, { recursive: true })
    return { runHome, out: ownerContainment({ runHome, runTmp: join('/tmp', 'agr-none'), cwds, workCwd, roBinds: [], heavyLocks: false, executables: [], script: null, roots: [home, '/tmp'], homes: [home], pathVar: '', ctx: ctxOf(home), ...extra }) }
  }
  const modes = (o: ReturnType<typeof ownerContainment>) => Object.fromEntries(o.binds.map(x => [x.path, x.mode]))

  test('the run home and tmp read-write; the repository work tree read-write; its common git dir and node_modules farms read-only', () => {
    const { home, repo } = fakeHome()
    mkdirSync(join(repo, 'node_modules/.bun/x'), { recursive: true }); mkdirSync(join(repo, 'packages/a/node_modules'), { recursive: true })
    const { runHome, out } = plan(home, [repo], repo)
    expect(modes(out)).toEqual({ [runHome]: 'rw', '/tmp/agr-none': 'rw', [repo]: 'rw', [join(repo, '.git')]: 'ro', [join(repo, 'node_modules')]: 'ro', [join(repo, 'packages/a/node_modules')]: 'ro' })
    expect(out.cwd).toBeUndefined(); expect(out.cwdNote).toBeNull()
    expect(out.binds.find(x => x.path === repo)!.id).toBe(pathId(repo))
    expect(Object.keys(modes(out)).some(p => /\.claude|\.local\/bin|\.config|\.bashrc|\.ssh|\.aws|\.bun/.test(p))).toBe(false)
  })
  test('a linked worktree: the work tree read-write and the SHARED common dir (another directory) read-only', () => {
    const { home, repo } = fakeHome()
    const wt = join(home, 'work', 'wt'); expect(git(repo, 'worktree', 'add', '-q', wt).exitCode).toBe(0)
    const m = modes(plan(home, [wt], wt).out)
    expect(m[wt]).toBe('rw'); expect(m[join(repo, '.git')]).toBe('ro'); expect(m[repo]).toBeUndefined()
  })
  test('a directory that is not a repository: read-only inside the home, read-write outside it (as before R2)', () => {
    const { home } = fakeHome()
    const plainIn = join(home, 'notes'); mkdirSync(plainIn); const plainOut = tmp()
    expect(modes(plan(home, [plainIn], plainIn).out)[plainIn]).toBe('ro')
    expect(modes(plan(home, [plainOut], plainOut).out)[plainOut]).toBe('rw')
  })
  test('the home itself, a directory above it, or a secret is never brought in: the command starts in the run home, and says so', () => {
    const { home } = fakeHome()
    for (const c of [home, join(home, '.ssh'), join(home, '.claude')]) {
      const { runHome, out } = plan(home, [c], c)
      expect([c, out.cwd]).toEqual([c, runHome]); expect(out.cwdNote).toMatch(/not brought into the run/)
      expect(out.binds.some(x => x.path === c)).toBe(false)
    }
  })
  test('toolchains: the known roots and PATH directories under a hidden root, minus secrets; the runner\'s own directory', () => {
    const { home } = fakeHome()
    for (const d of ['.bun/bin', '.volta/bin', '.kimi-code/bin', 'bin', '.local/bin']) mkdirSync(join(home, d), { recursive: true })
    const got = toolchainBinds([home, '/tmp'], [home], `${join(home, '.bun/bin')}:${join(home, '.kimi-code/bin')}:${join(home, 'bin')}:${join(home, '.local/bin')}:/usr/bin`, [join(home, '.local/bin/agentop')],
      p => !/\.kimi-code/.test(p))
    expect(got.sort()).toEqual([join(home, '.bun'), join(home, '.local/bin'), join(home, '.volta'), join(home, 'bin')].sort())
  })
  test('the heavy lock files come back (the same inodes), so a run inside a run queues on the real slots', () => {
    if (!existsSync(heavyLockPath(0))) return // the runner creates no lock file; a machine that never ran a heavy job has none to share
    const { home } = fakeHome()
    const { out } = plan(home, [], null, { heavyLocks: true })
    const lock = out.binds.find(x => x.path === heavyLockPath(0))
    expect(lock?.kind).toBe('file'); expect(lock?.mode).toBe('rw'); expect(lock?.id).toBe(pathId(heavyLockPath(0)))
  })
})

describe.skipIf(skipReason !== null)(`R2: live, inside a real run (AC22)${skipReason ? ` (skipped: ${skipReason})` : ''}`, () => {
  test('a hidden home is EMPTY inside: its secrets are not there, and writes by absolute path never reach it', async () => {
    const { home } = fakeHome()
    const out = await inRun(`
      for p in .ssh/id_rsa .aws/credentials .claude/settings.json .bashrc .config; do [ -e ${home}/$p ] && echo "PRESENT $p" || echo "absent $p"; done
      echo "entries=$(ls -A ${home} | wc -l)"
      mkdir -p ${home}/.claude/skills/x && echo evil > ${home}/.claude/skills/x/SKILL.md; echo evil > ${home}/.bashrc; echo evil > ${home}/.ssh/authorized_keys 2>/dev/null; echo done`, [home])
    expect(out).not.toMatch(/^PRESENT /m)
    expect(out).toMatch(/^entries=0$/m)
    expect(out).toContain('done')
    expect(readFileSync(join(home, '.bashrc'), 'utf8')).toBe('orig\n')
    for (const p of ['.claude/skills/x', '.ssh/authorized_keys']) expect(existsSync(join(home, p))).toBe(false)
  }, 60_000)

  test('AC22: the REAL home\'s ~/.ssh, ~/.aws, ~/.claude, ~/.agentistics, ~/.config are not present (probed with test -e, never written)', async () => {
    const targets = ['.ssh', '.aws', '.claude', '.claude.json', '.agentistics', '.config', '.bashrc', '.gitconfig', '.local/share'].map(t => join(REAL_HOME, t))
    const out = await inRun(targets.map(t => `[ -e '${t}' ] && echo "PRESENT ${t}" || echo "absent ${t}"`).join('; '), [])
    expect(out).not.toMatch(/^PRESENT /m)
    for (const t of targets) expect(out).toContain(`absent ${t}`)
  }, 60_000)

  test('AC22: env shows only allowlisted names — a caller AWS_SECRET_ACCESS_KEY / SSH_AUTH_SOCK / token is absent', async () => {
    const out = await inRun('env | cut -d= -f1 | sort | tr "\\n" " "; echo; echo "tz=$TZ"', [], [], undefined,
      { AWS_SECRET_ACCESS_KEY: 'k', SSH_AUTH_SOCK: '/tmp/x', ANTHROPIC_API_KEY: 'a', GH_TOKEN: 'g', POSTGRES_ADMIN_PASSWORD: 'p', TZ: 'America/Sao_Paulo' })
    for (const n of ['AWS_SECRET_ACCESS_KEY', 'SSH_AUTH_SOCK', 'ANTHROPIC_API_KEY', 'GH_TOKEN', 'POSTGRES_ADMIN_PASSWORD', 'DBUS_SESSION_BUS_ADDRESS', 'AGENTOP_MANAGED_ID']) expect(out).not.toMatch(new RegExp(`\\b${n}\\b`))
    expect(out).toMatch(/\bPATH\b/); expect(out).toContain('tz=America/Sao_Paulo')
  }, 60_000)

  test('AC22: the work tree is writable, the common git dir is NOT (no commit, no hook, no config), the rest of the home is absent', async () => {
    const { home, repo } = fakeHome()
    const out = await inRun(`echo b > b.txt && echo "wt ok"; git add b.txt 2>&1 | tail -1; echo "add rc=$?"
      echo x > .git/hooks/pre-commit 2>&1; echo "hook rc=$?"; echo x >> .git/config 2>&1; echo "config rc=$?"; echo x > .git/objects/x 2>&1; echo "objects rc=$?"
      echo x > .git/refs/replace-x 2>&1; echo "refs rc=$?"; echo x > .git/info/grafts 2>&1; echo "grafts rc=$?"
      [ -e ../../.bashrc ] && echo "RELATIVE-PRESENT" || echo "relative absent"`, [home], [], repo)
    expect(out).toContain('wt ok'); expect(out).toContain('relative absent')
    for (const k of ['hook', 'config', 'objects', 'refs', 'grafts']) expect(out).toMatch(new RegExp(`^${k} rc=[1-9]`, 'm'))
    expect(readFileSync(join(repo, 'b.txt'), 'utf8')).toBe('b\n')
    expect(existsSync(join(repo, '.git', 'hooks', 'pre-commit'))).toBe(false)
    expect(existsSync(join(repo, '.git', 'info', 'grafts'))).toBe(false)
    expect(readFileSync(join(repo, '.git', 'config'), 'utf8')).not.toContain('x\n')
  }, 60_000)

  test('/tmp is private: another file of the host /tmp is not there, and what the run writes in /tmp never reaches the host', async () => {
    const other = tmp(); writeFileSync(join(other, 'secret'), 's')
    const mark = `/tmp/pp-inside-${process.pid}`
    const out = await inRun(`[ -e ${other}/secret ] && echo PRESENT || echo absent; echo a > ${mark} && echo "wrote"; echo a > "$TMPDIR/t" && echo "tmpdir ok"; echo a > "$HOME/own" && echo "own ok"`, [])
    expect(out).toContain('absent'); expect(out).toContain('wrote'); expect(out).toContain('tmpdir ok'); expect(out).toContain('own ok')
    expect(existsSync(mark)).toBe(false)
  }, 60_000)

  test('a node_modules farm (a hardlink of the bun cache) is read-only; the outside name is unchanged', async () => {
    const { home, repo } = fakeHome()
    mkdirSync(join(repo, 'node_modules'), { recursive: true }); mkdirSync(join(repo, 'pkgs/a/node_modules'), { recursive: true })
    const outside = join(repo, 'twin.txt'); writeFileSync(outside, 'orig\n')
    linkSync(outside, join(repo, 'node_modules', 'shared.txt'))
    const out = await inRun(`echo evil >> node_modules/shared.txt 2>&1; echo "nm rc=$?"; echo evil > node_modules/new.txt 2>&1; echo "new rc=$?"; echo x > pkgs/a/node_modules/n 2>&1; echo "nested rc=$?"; echo ok > fine.txt && echo "wt ok"`, [home], [], repo)
    for (const k of ['nm', 'new', 'nested']) expect(out).toMatch(new RegExp(`^${k} rc=[1-9]`, 'm'))
    expect(out).toMatch(/Read-only file system/); expect(out).toContain('wt ok')
    expect(readFileSync(outside, 'utf8')).toBe('orig\n')
  }, 60_000)

  test('a working directory that is a hidden home itself is not brought in: the command starts in the run home', async () => {
    const { home } = fakeHome()
    const out = await inRun('echo "pwd=$(pwd) home=$HOME"', [home], [], home)
    expect(out).toMatch(/not brought into the run/)
    expect(out).toMatch(/^pwd=(\S+) home=\1$/m)
  }, 60_000)

  test('the heavy lock file inside is the host\'s (same inode), and the toolchain runs (bun install + bun test)', async () => {
    const { home, repo } = fakeHome()
    writeFileSync(join(repo, 'package.json'), '{"name":"pp","version":"0.0.0"}')
    writeFileSync(join(repo, 'x.test.ts'), `import {test,expect} from 'bun:test'; test('t',()=>expect(1).toBe(1))`)
    const lock = heavyLockPath(0); const id = existsSync(lock) ? `${statSync(lock).ino}` : 'none'
    const out = await inRun(`stat -c "lock=%i" ${lock}; bun install 2>&1 | tail -1; echo "install rc=$?"; bun test x.test.ts 2>&1 | tail -4`, [home], [], repo)
    expect(out).toContain(`lock=${id}`)
    expect(out).toMatch(/install rc=0/); expect(out).toMatch(/1 pass/)
  }, 120_000)

  test('the run gets a PRIVATE bun cache; the shared one is not even there', async () => {
    const out = await inRun(`echo "cache=$BUN_INSTALL_CACHE_DIR home=$HOME"; [ -w '${REAL_HOME}/.bun/install/cache' ] && echo SHARED-WRITABLE || echo shared-ro`, [])
    expect(out).not.toContain('SHARED-WRITABLE')
    expect(out).toMatch(/cache=(\S+)\/\.cache\/bun-install home=\1\n/)
  }, 60_000)

  test('2.241.1 finding: `agentop session ls` inside a run does NOT read the real store (the real registry is not there)', async () => {
    const registry = join(REAL_HOME, '.agentistics', 'managed-sessions.json')
    let realIds: string[] = []
    try { realIds = (JSON.parse(readFileSync(registry, 'utf8')) as { id?: string }[]).map(s => s.id ?? '').filter(Boolean).slice(0, 20) } catch {}
    const repoTop = repoCarveOuts(import.meta.dir)!.top
    const out = await inRun(`[ -e '${registry}' ] && echo "REGISTRY-PRESENT" || echo "registry absent"; ${process.execPath} ${CLI} session ls --json; echo "ls rc=$?"`, [], [], repoTop)
    expect(out).toContain('registry absent'); expect(out).toMatch(/^ls rc=0$/m)
    for (const id of realIds) expect(out).not.toContain(id)
  }, 90_000)

  test('--no-netns (the fallback) leaves the tree writable and SAYS so', async () => {
    const { home } = fakeHome()
    const out = await inRun(`echo x > ${home}/.local/bin/fallback 2>&1; echo "rc=$?"`, [home], ['--no-netns'])
    expect(out).toMatch(/Persistence is NOT prevented/); expect(out).toMatch(/owner's files are NOT hidden/)
    expect(out).toMatch(/^rc=0/m)
    expect(existsSync(join(home, '.local/bin/fallback'))).toBe(true)
  }, 60_000)
})
