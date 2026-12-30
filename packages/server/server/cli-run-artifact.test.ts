import { afterAll, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { memoryMaxBytes, parseArgs, planRun, roBindTarget, artifactTarget, runCapabilities, RunRefusal, RUN_CONTAINMENT, RUN_REFUSAL_EXIT, refusalLine, stateRoot } from './cli-run'
import { hostWhich } from './host-which'
import { ARTIFACT_WORK, artifactRootSteps, homeOf, netnsArgv, netnsInnerScript, probeNetns, submountsUnder } from './run-netns'
import { CURRENT_VERSION } from './version'

// D·R1 artefact mode (maestro spec 2026-11-30-local-artifacts §3.2): AC24, AC4c (runner), AC10 (queue part).
const CLI = join(import.meta.dir, '..', 'bin', 'cli.ts')
const CLI_RUN = join(import.meta.dir, 'cli-run.ts')
const uid = process.getuid?.() ?? -1

const netns = probeNetns(false)
const skipReason = netns.mode === 'netns' ? null : netns.reason
const userManager = Bun.spawnSync(['systemd-run', '--user', '--scope', '--quiet', '--', 'true']).exitCode === 0

const scratch = mkdtempSync('/tmp/agr-r1test-')
const runtime = process.env.XDG_RUNTIME_DIR
const exportRoot = runtime ? join(runtime, 'agentistics', 'art-export') : null
const made: string[] = []
afterAll(() => { for (const d of [...made, scratch]) rmSync(d, { recursive: true, force: true }) })

/** A real export under $XDG_RUNTIME_DIR (what the engine makes). */
function makeExport(): string {
  mkdirSync(exportRoot!, { recursive: true })
  const dir = mkdtempSync(join(exportRoot!, 'r1test-'))
  chmodSync(dir, 0o700)
  made.push(dir)
  return dir
}

const childEnv = (extra: Record<string, string> = {}): Record<string, string | undefined> =>
  ({ ...process.env, AGENTISTICS_RUN_NO_WAIT: '1', AGENTISTICS_FLOWS: '', AGENTISTICS_HEAVY_JOB: '1', ...extra })

async function finish(proc: { stdout: ReadableStream; stderr: ReadableStream; exited: Promise<number> }) {
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
  return { out, err, code: await proc.exited }
}
const run = (args: string[], env: Record<string, string> = {}) =>
  finish(Bun.spawn([process.execPath, CLI, 'run', ...args], { stdout: 'pipe', stderr: 'pipe', env: childEnv(env) }))
/** `runRun` with the containment seam: the only way to reach artefact mode before R2 exists (never reachable from argv or env). */
const runContained = (args: string[], env: Record<string, string> = {}) =>
  finish(Bun.spawn([process.execPath, '-e', `const { runRun } = await import(${JSON.stringify(CLI_RUN)}); process.exit(await runRun(${JSON.stringify(args)}, { containment: 1 }))`],
    { stdout: 'pipe', stderr: 'pipe', env: childEnv(env) }))
const lastLine = (s: string) => s.trimEnd().split('\n').at(-1)
/** Every process on this host holding `target` open (pid + cmdline), read from /proc. */
const holdersOf = (target: string): { pid: number; cmd: string }[] => readdirSync('/proc').filter(n => /^\d+$/.test(n)).flatMap(n => {
  let fds: string[] = []
  try { fds = readdirSync(`/proc/${n}/fd`) } catch { return [] }
  if (!fds.some(f => { try { return readlinkSync(`/proc/${n}/fd/${f}`) === target } catch { return false } })) return []
  let cmd = ''
  try { cmd = readFileSync(`/proc/${n}/cmdline`, 'utf8').replace(/\0/g, ' ').trim() } catch {}
  return [{ pid: Number(n), cmd }]
})
const refusalOf = (fn: () => unknown): string => { try { fn() } catch (e) { return e instanceof RunRefusal ? e.code : `error: ${(e as Error).message}` } return 'accepted' }

describe('--capabilities', () => {
  test('the §3.2 shape is pinned; this build HAS the owner containment (R2, AC22) and no offline (R3)', () => {
    expect(runCapabilities()).toEqual({ v: 1, agentop: CURRENT_VERSION, artifact: 1, passFd: 1, roBind: 1, memoryMax: 1, containment: 1, offline: 0 })
    expect(Object.keys(runCapabilities())).toEqual(['v', 'agentop', 'artifact', 'passFd', 'roBind', 'memoryMax', 'containment', 'offline'])
    expect(RUN_CONTAINMENT).toBe(1)
    // a build without R2 (the seam) reports 0, which is how the engine knows not to play an app there
    expect(runCapabilities(0).containment).toBe(0)
    expect(parseArgs(['--capabilities'])).toEqual({ action: 'capabilities' })
  })

  test('prints one JSON line, exits 0, needs no --rm and starts nothing', async () => {
    const home = mkdtempSync(join(scratch, 'caps-'))
    const r = await run(['--capabilities'], { HOME: home })
    expect(r.code).toBe(0)
    expect(r.out.trimEnd().split('\n')).toHaveLength(1)
    expect(JSON.parse(r.out)).toEqual(runCapabilities())
    expect(existsSync(join(home, '.cache', 'agentistics-throwaway'))).toBe(false)
  }, 60_000)

  test('version skew: an unknown option is still "unknown run option" with exit 2 (what an engine reads on an old runner)', async () => {
    const r = await run(['--capabilities-v9'])
    expect(r.code).toBe(2)
    expect(r.err).toContain('unknown run option: --capabilities-v9')
    expect(r.err).not.toMatch(/^agentop-run: refused/m)
  }, 60_000)
})

describe('argument rules', () => {
  const base = ['--rm', '--artifact', '/x']
  test('exit codes and the stderr line are the contract', () => {
    expect(RUN_REFUSAL_EXIT).toEqual({ no_isolation: 75, offline_unsupported: 76, bad_combination: 77, bad_path: 78 })
    expect(refusalLine('no_isolation')).toBe('agentop-run: refused no_isolation')
  })

  test.each([
    ['--serve', ['--serve']], ['--cwd', ['--cwd', '/w']], ['--seed-from', ['--seed-from', '/s']], ['--seed-real', ['--seed-real']],
    ['--port-offset', ['--port-offset', '3']], ['--no-netns', ['--no-netns']],
  ] as const)('--artifact with %s is bad_combination (77)', (_n, extra) => {
    expect(refusalOf(() => parseArgs([...base, ...extra, '--', 'true']))).toBe('bad_combination')
  })

  test('--artifact without a command, and --workdir without --artifact, are bad_combination', () => {
    expect(refusalOf(() => parseArgs(base))).toBe('bad_combination')
    expect(refusalOf(() => parseArgs(['--rm', '--workdir', 'a', '--', 'true']))).toBe('bad_combination')
  })

  test('--offline is offline_unsupported (76), with or without --artifact', () => {
    expect(refusalOf(() => parseArgs(['--rm', '--offline', '--', 'true']))).toBe('offline_unsupported')
    expect(refusalOf(() => parseArgs([...base, '--offline', '--', 'true']))).toBe('offline_unsupported')
  })

  test('--cwd without --serve is still a plain usage error', () => {
    expect(() => parseArgs(['--rm', '--cwd', '/w', '--', 'true'])).toThrow('only apply with --serve')
    expect(refusalOf(() => parseArgs(['--rm', '--cwd', '/w', '--', 'true']))).toStartWith('error:')
  })

  test('--memory-max takes 256M to 2G and defaults to 2G', () => {
    const parsed = parseArgs(['--rm', '--', 'true']) as { memoryMax: string }
    expect(parsed.memoryMax).toBe('2G')
    expect(memoryMaxBytes('256M')).toBe(256 * 1024 ** 2)
    expect(memoryMaxBytes('1G')).toBe(1024 ** 3)
    expect(memoryMaxBytes('2048M')).toBe(2 * 1024 ** 3)
    for (const bad of ['255M', '3G', '2049M', '1', '1g', '1.5G', '-1G', 'infinity', '']) expect(() => parseArgs(['--rm', '--memory-max', bad, '--', 'true'])).toThrow('--memory-max')
  })

  test('--pass-fd takes 4 to 9, repeatable, de-duplicated', () => {
    expect((parseArgs(['--rm', '--pass-fd', '4', '--pass-fd', '9', '--pass-fd', '4', '--', 'true']) as { passFds: number[] }).passFds).toEqual([4, 9])
    for (const bad of ['3', '10', '0', 'x', '']) expect(() => parseArgs(['--rm', '--pass-fd', bad, '--', 'true'])).toThrow('--pass-fd')
  })
})

describe('--ro-bind denylist (78)', () => {
  const home = mkdtempSync(join(scratch, 'home-'))
  const rt = mkdtempSync(join(scratch, 'rt-'))
  const denied = ['.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.config', '.claude', '.codex', '.gemini', '.copilot', '.agentistics', '.local/share/keyrings', '.password-store']
  for (const d of [...denied, '.volta/tools', '.local/share/fnm']) mkdirSync(join(home, d), { recursive: true })
  mkdirSync(join(home, '.agentistics', 'vault'), { recursive: true })
  writeFileSync(join(home, '.ssh', 'id'), 'k')
  symlinkSync(join(home, '.ssh'), join(scratch, 'sneaky'))
  const moved = mkdtempSync(join(scratch, 'claude-moved-'))
  const ctx = { homes: [home], env: { XDG_RUNTIME_DIR: rt, CLAUDE_CONFIG_DIR: moved }, uid }
  const code = (p: string) => refusalOf(() => roBindTarget(p, ctx))

  test.each(denied)('~/%s is refused, itself and anything inside it', d => {
    expect(code(join(home, d))).toBe('bad_path')
    mkdirSync(join(home, d, 'inner'), { recursive: true })
    expect(code(join(home, d, 'inner'))).toBe('bad_path')
  })

  test('/, the home, an ancestor of a denied path, the vault, the runtime dir, /run, a moved config dir, a symlink into one', () => {
    for (const p of ['/', home, dirname(home), scratch, join(home, '.local'), join(home, '.local', 'share'), join(home, '.agentistics', 'vault'), join(home, '.ssh', 'id'), rt, '/run', '/proc', moved, join(scratch, 'sneaky'), '/dev/null', 'relative/path', join(home, 'nope'), '']) {
      expect([p, code(p)]).toEqual([p, 'bad_path'])
    }
  })

  test('the real home of this account is refused too', () => {
    expect(refusalOf(() => roBindTarget(homedir()))).toBe('bad_path')
  })

  test('toolchain prefixes are accepted, by their real path', () => {
    expect(roBindTarget(join(home, '.volta', 'tools'), ctx)).toBe(realpathSync(join(home, '.volta', 'tools')))
    expect(roBindTarget(join(home, '.local', 'share', 'fnm'), ctx)).toBe(realpathSync(join(home, '.local', 'share', 'fnm')))
  })

  test('at most 8', () => {
    const many = Array.from({ length: 9 }, () => '/usr')
    expect(refusalOf(() => planRun({ artifact: null, workdir: null, passFds: [], roBinds: many, noNetns: false }, {}, () => ({ mode: 'netns' })))).toBe('bad_path')
  })

  test('without a mount namespace it cannot be honoured: no_isolation', () => {
    const none = () => ({ mode: 'none' as const, reason: 'x', deliberate: false })
    expect(refusalOf(() => planRun({ artifact: null, workdir: null, passFds: [], roBinds: ['/usr'], noNetns: false }, {}, none))).toBe('no_isolation')
  })

  test('submounts are found so each one is remounted read-only', () => {
    expect(submountsUnder('/a', 'x /a tmpfs\ny /a/b tmpfs\nz /a\\040b tmpfs\nw /a/c\\040d tmpfs')).toEqual(['/a/b', '/a/c d'])
  })

  test('refused on the command line with the one-line stderr', async () => {
    for (const p of [join(homedir(), '.ssh'), homedir()]) {
      const r = await run(['--rm', '--ro-bind', p, '--', 'true'])
      expect(r.code).toBe(78)
      expect(lastLine(r.err)).toBe('agentop-run: refused bad_path')
      expect(r.out).toBe('')
    }
  }, 60_000)
})

describe.skipIf(!exportRoot)('--artifact path rules (78) and no_isolation (75)', () => {
  const env = { XDG_RUNTIME_DIR: runtime }
  const target = (dir: string, wd: string | null = null) => refusalOf(() => artifactTarget(dir, wd, env, uid))

  test('only a 0700 directory directly under art-export/, owned by this uid, with no .git', () => {
    const ok = makeExport()
    expect(target(ok)).toBe('accepted')
    expect(target(scratch)).toBe('bad_path')
    expect(target(exportRoot!)).toBe('bad_path')
    mkdirSync(join(ok, 'sub'), { mode: 0o700 })
    expect(target(join(ok, 'sub'))).toBe('bad_path')
    expect(target(join(exportRoot!, 'does-not-exist'))).toBe('bad_path')
    expect(refusalOf(() => artifactTarget(ok, null, env, uid + 1))).toBe('bad_path')
    expect(refusalOf(() => artifactTarget(ok, null, {}, uid))).toBe('bad_path')
    chmodSync(ok, 0o755)
    expect(target(ok)).toBe('bad_path')
    chmodSync(ok, 0o700)
    writeFileSync(join(ok, '.git'), 'gitdir: /somewhere')
    expect(target(ok)).toBe('bad_path')
    // a link under art-export that points elsewhere is judged by where it points
    const link = join(exportRoot!, `r1test-link-${process.pid}`)
    symlinkSync(scratch, link)
    made.push(link)
    expect(target(link)).toBe('bad_path')
  })

  test('--workdir is relative, without .., and stays inside the export', () => {
    const dir = makeExport()
    mkdirSync(join(dir, 'app'))
    writeFileSync(join(dir, 'file'), 'x')
    symlinkSync(scratch, join(dir, 'out'))
    symlinkSync(join(dir, 'app'), join(dir, 'alias'))
    expect(artifactTarget(dir, 'app', env, uid).workdir).toBe('app')
    expect(artifactTarget(dir, 'alias', env, uid).workdir).toBe('app')
    expect(artifactTarget(dir, null, env, uid).workdir).toBe('.')
    for (const bad of ['../x', 'app/../..', '/etc', 'out', 'file', 'missing', '']) expect([bad, target(dir, bad)]).toEqual([bad, 'bad_path'])
  })

  test('no netns, or a build without containment (the seam), is no_isolation; a bad path is reported first', () => {
    const dir = makeExport()
    const opts = { artifact: dir, workdir: null, passFds: [], roBinds: [], noNetns: false }
    const none = () => ({ mode: 'none' as const, reason: 'user namespaces are not available', deliberate: false })
    const yes = () => ({ mode: 'netns' as const })
    expect(refusalOf(() => planRun(opts, {}, none))).toBe('no_isolation')
    expect(refusalOf(() => planRun(opts, { containment: 0 }, yes))).toBe('no_isolation')
    // a host without util-linux's pivot_root cannot contain anything, and says so
    expect(refusalOf(() => planRun(opts, {}, yes))).toBe(hostWhich('pivot_root') ? 'accepted' : 'no_isolation')
    expect(refusalOf(() => planRun({ ...opts, artifact: scratch }, {}, yes))).toBe('bad_path')
  })

  test('the checked export is pinned by device + inode (TOCTOU, D·R1.1 M4)', () => {
    const dir = makeExport()
    const st = Bun.spawnSync(['stat', '-c', '%d:%i', dir]).stdout.toString().trim()
    expect(artifactTarget(dir, null, env, uid).exportId).toBe(st)
  })

  test('on the command line: path and combination errors keep their codes, before anything starts', async () => {
    const dir = makeExport()
    const home = mkdtempSync(join(scratch, 'h-'))
    const marker = join(scratch, 'started')
    const cases: [string[], number, string][] = [
      [['--artifact', scratch], 78, 'bad_path'],
      [['--artifact', dir, '--workdir', '../x'], 78, 'bad_path'],
      [['--artifact', dir, '--serve'], 77, 'bad_combination'],
      [['--artifact', dir, '--cwd', scratch], 77, 'bad_combination'],
    ]
    for (const [args, exit, code] of cases) {
      const r = await run(['--rm', ...args, '--', 'touch', marker], { HOME: home })
      expect([args.at(-1), r.code, lastLine(r.err)]).toEqual([args.at(-1), exit, `agentop-run: refused ${code}`])
    }
    expect(existsSync(marker)).toBe(false)
    expect(existsSync(join(home, '.cache', 'agentistics-throwaway'))).toBe(false)
  }, 90_000)
})

describe('the setup script', () => {
  const art = { exportDir: '/rt/e', workdir: 'app', stage: '/h/.agr-art', root: '/h/.agr-root', exportId: '64:7' }

  test('without the new flags it carries none of their steps', () => {
    const s = netnsInnerScript(1000, 1000)
    expect(s).not.toContain('pivot_root')
    expect(s).not.toContain('<&- <&')
    expect(s).toContain('cd -- "$d"')
  })

  test('an artefact run parks the export before /run is emptied, pivots, enters /art/work/<workdir> and refuses with 75', () => {
    const s = netnsInnerScript(1000, 1000, [47291], [], ['/run/user/1000'], { freshRun: true, artifact: art })
    expect(s.indexOf("mount --bind '/rt/e' '/h/.agr-art'")).toBeLessThan(s.indexOf('mount -t tmpfs -o mode=0755 tmpfs /run'))
    expect(s).toContain(artifactRootSteps(art).join(' && '))
    expect(s).toContain(`cd -- '${ARTIFACT_WORK}/app'`)
    expect(s).toContain('exit 75')
    expect(s).not.toContain('exit 126')
  })

  test('passed descriptors are closed around the setup and in the waiting shell; gap descriptors for the command too', () => {
    const s = netnsInnerScript(1000, 1000, [47291], [], [], { passFds: [4, 6] })
    expect(s).toContain('} 4<&- 6<&-')
    expect(s).toContain('exec 4<&- 6<&-')
    expect(s).toContain('3<&- 5<&- &')
  })
})

// ---- real runs ----
describe.skipIf(skipReason !== null)(`D·R1 real runs${skipReason ? ` (skipped: ${skipReason})` : ''}`, () => {
  const bash = (script: string) => ['bash', '-c', script]

  test('--pass-fd: the command reads fd 4 and 6, fd 5 is absent, and NOTHING else holds them: not slirp, not the waiting shell, not the launcher (D·R1.1 M2)', async () => {
    const f4 = join(scratch, 'f4'), f6 = join(scratch, 'f6'), hold = join(scratch, 'hold')
    writeFileSync(f4, 'four\n'); writeFileSync(f6, 'six\n')
    const name = `r1fd-${process.pid}`
    // waits on `hold`: the run starts in `scratch` (a directory outside the home is brought back read-write), so the host file is visible
    const script = `cat <&4; cat <&6; [ -e /proc/$$/fd/5 ] && echo has5; [ -e /proc/$$/fd/3 ] && echo has3; ls -l /proc/$$/fd | grep -c f4; while [ ! -e ${hold} ]; do sleep 0.1; done`
    const proc = Bun.spawn(['bash', '-c', `exec "$0" "$@" 4<${f4} 6<${f6}`, process.execPath, CLI, 'run', '--rm', '--name', name, '--pass-fd', '4', '--pass-fd', '6', '--', ...bash(script)],
      { stdout: 'pipe', stderr: 'pipe', env: childEnv(), cwd: scratch })
    const result = finish(proc)
    const statePath = join(stateRoot(), `${name}.json`)
    let slirp: number | undefined
    try {
      for (let i = 0; i < 300 && !slirp; i++) { await Bun.sleep(100); try { slirp = JSON.parse(readFileSync(statePath, 'utf8')).slirpPid } catch {} }
      expect(slirp).toBeDefined()
      await Bun.sleep(500)
      const holders = [...holdersOf(realpathSync(f4)), ...holdersOf(realpathSync(f6))]
      expect(holders.length).toBeGreaterThan(0)
      for (const h of holders) expect([h.cmd, h.pid === proc.pid || h.pid === slirp || !/^(bash|sleep)\b/.test(h.cmd)]).toEqual([h.cmd, false])
    } finally { writeFileSync(hold, 'x') }
    const r = await result
    expect(r.code).toBe(0)
    expect(r.out).toContain('four\nsix\n1\n')
    expect(r.out).not.toContain('has5')
    expect(r.out).not.toContain('has3')
  }, 90_000)

  test('--pass-fd with nothing open there is bad_path: the runner\'s own descriptors are never handed over', async () => {
    for (const fd of ['4', '5', '6', '9']) {
      const r = await finish(Bun.spawn([process.execPath, CLI, 'run', '--rm', '--pass-fd', fd, '--', 'true'], { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', env: childEnv() }))
      expect([fd, r.code, lastLine(r.err)]).toEqual([fd, 78, 'agentop-run: refused bad_path'])
    }
  }, 90_000)

  test('a plain run goes through `agentop heavy`: it hands the passed descriptors to the command, and neither the slot\'s lock nor its watchdog holds them (D·R1.1 M2)', async () => {
    const f5 = join(scratch, 'h5'); writeFileSync(f5, 'through-heavy\n')
    const hold = join(scratch, 'hold-heavy')
    // a private lock directory: a test must never queue on the machine's real heavy lock
    const dirs = [mkdtempSync(join(scratch, 'hq-')), mkdtempSync(join(scratch, 'hl-'))]
    const job = `cat <&5; while [ ! -e ${hold} ]; do sleep 0.1; done`
    const js = `const { runHeavy } = await import(${JSON.stringify(join(import.meta.dir, 'resources', 'heavy-io.ts'))});
      process.exit(await runHeavy(['--pass-fd', '5', '--', 'sh', '-c', ${JSON.stringify(job)}], () => {}, ${JSON.stringify(dirs[0])}, ${JSON.stringify(dirs[1])}))`
    const proc = Bun.spawn(['bash', '-c', `exec "$0" "$@" 5<${f5}`, process.execPath, '-e', js], { stdout: 'pipe', stderr: 'pipe', env: childEnv() })
    const result = finish(proc)
    try {
      let holders: { pid: number; cmd: string }[] = []
      for (let i = 0; i < 100 && !holders.some(h => h.cmd.startsWith('sh -c cat')); i++) { await Bun.sleep(100); holders = holdersOf(realpathSync(f5)) }
      expect(holders.some(h => h.cmd.startsWith('sh -c cat'))).toBe(true)
      // the lock shell, the watchdog (and its sleep) and flock hold none of them; the queue process itself (bun) may, until the job ends
      for (const h of holders) expect([h.cmd, /agentop-heavy-(watch|lock)|^flock\b/.test(h.cmd)]).toEqual([h.cmd, false])
      expect(holders.filter(h => h.cmd.startsWith('sleep')).every(h => h.cmd === 'sleep 0.1')).toBe(true)
    } finally { writeFileSync(hold, 'x') }
    const r = await result
    expect([r.code, r.out]).toEqual([0, 'through-heavy\n'])
  }, 60_000)

  test('--ro-bind makes the path read-only inside; the rest of /tmp is the run\'s own (private: nothing reaches the host)', async () => {
    const dir = mkdtempSync(join(scratch, 'ro-'))
    writeFileSync(join(dir, 'tool'), 'present')
    const r = await run(['--rm', '--ro-bind', dir, '--', 'sh', '-c', `cat ${dir}/tool; echo; touch ${dir}/new 2>&1 || echo REFUSED; ls ${scratch} | wc -l; touch ${scratch}/outside && echo outside-ok`])
    expect(r.out).toContain('present')
    expect(r.out).toContain('REFUSED')
    expect(r.out).toContain('outside-ok')
    // only the bound directory of `scratch` exists inside
    expect(r.out).toMatch(/^1$/m)
    expect(existsSync(join(dir, 'new'))).toBe(false)
    expect(existsSync(join(scratch, 'outside'))).toBe(false)
  }, 60_000)

  test('D·R1.1 M3: --ro-bind refuses what a relocation variable points at (read at run time) and the Windows profiles', () => {
    const creds = mkdtempSync(join(scratch, 'creds-')); writeFileSync(join(creds, 'c.json'), '{}')
    const arch = mkdtempSync(join(scratch, 'arch-'))
    const mnt = mkdtempSync(join(scratch, 'mnt-')); mkdirSync(join(mnt, 'c', 'Users', 'me', '.ssh'), { recursive: true })
    const ctx = (env: Record<string, string>) => ({ homes: [homeOf()], env, uid, mntRoot: mnt })
    const refused = (p: string, env: Record<string, string>) => refusalOf(() => roBindTarget(p, ctx(env)))
    for (const [p, env] of [
      [join(creds, 'c.json'), { CLAUDE_CREDENTIALS_FILE: join(creds, 'c.json') }], [creds, { CODEX_AUTH_FILE: join(creds, 'c.json') }],
      [arch, { AGENTISTICS_ARCHIVE_DIR: arch }], [arch, { AGENTISTICS_JOURNAL_DIR: arch }], [arch, { AGENTISTICS_SOMETHING_NEW_FILE: join(arch, 'x') }],
      [join(mnt, 'c', 'Users', 'me'), {}], [join(mnt, 'c'), {}],
    ] as [string, Record<string, string>][]) expect([p, refused(p, env)]).toEqual([p, 'bad_path'])
    // the same paths without the variable are fine
    expect(refused(arch, {})).toBe('accepted')
    if (existsSync('/mnt/c/Users')) expect(refusalOf(() => roBindTarget('/mnt/c/Users'))).toBe('bad_path')
  })

  test.skipIf(!userManager)('--memory-max sets the scope\'s memory cap', async () => {
    const r = await run(['--rm', '--memory-max', '512M', '--', 'sh', '-c', 'cat "/sys/fs/cgroup$(sed -n "s/^0::\\(.*\\)/\\1/p" /proc/self/cgroup)/memory.max"'])
    expect(r.out).toContain(String(512 * 1024 ** 2))
  }, 60_000)

  describe.skipIf(!exportRoot)('artefact mode (containment seam)', () => {
    test('the export is /art/work, the command starts in the workdir, no heavy queue, the runtime dir stays hidden, fds pass', async () => {
      const dir = makeExport()
      mkdirSync(join(dir, 'app'))
      writeFileSync(join(dir, 'app', 'hello'), 'from-the-export')
      const f4 = join(scratch, 'a4'); writeFileSync(f4, 'env-block\n')
      const script = `pwd; cat hello; echo; cat <&4; echo made > ../written; ls -A ${runtime} | wc -l; touch /art/x 2>/dev/null || echo ROOT-RO; id -u; echo "heavy=${'$'}{AGENTISTICS_HEAVY_JOB:-none}"`
      const args = ['--rm', '--artifact', dir, '--workdir', 'app', '--pass-fd', '4', '--memory-max', '1G', '--', 'sh', '-c', script]
      // Simulate a caller outside a heavy job, even when the test hook itself runs under flock.
      // Clearing the env marker alone is insufficient: runRun also reads the real /proc ancestry.
      const env = childEnv()
      delete env.AGENTISTICS_HEAVY_JOB
      const r = await finish(Bun.spawn(['bash', '-c', `exec "$0" "$@" 4<${f4}`, process.execPath, '-e', `const { runRun } = await import(${JSON.stringify(CLI_RUN)}); process.exit(await runRun(${JSON.stringify(args)}, { containment: 1, ancestorCmdlines: () => [] }))`],
        { stdout: 'pipe', stderr: 'pipe', env }))
      expect([r.code, r.err.includes('refused'), lastLine(r.err)]).toEqual([0, false, 'agentop-run: exit 0'])
      expect(r.out).toContain(`${ARTIFACT_WORK}/app\nfrom-the-export\nenv-block\n0\nROOT-RO\n${uid}\nheavy=none\n`)
      expect(r.err).not.toContain('heavy')
      expect(readFileSync(join(dir, 'written'), 'utf8')).toBe('made\n')
      // nothing the namespace mounted is left behind on the host
      expect(readFileSync('/proc/self/mounts', 'utf8')).not.toContain('.agr-')
    }, 90_000)

    test('the command\'s own exit code comes back, even 75, with no refusal line', async () => {
      const r = await runContained(['--rm', '--artifact', makeExport(), '--', 'sh', '-c', 'exit 75'])
      expect(r.code).toBe(75)
      expect(r.err).not.toContain('agentop-run: refused')
    }, 60_000)

    test('D·R1.1 M1: the command cannot forge the refusal — the old marker, the refusal line and exit 75 are still the command\'s exit', async () => {
      const dir = makeExport()
      const forge = 'mkdir -p "$HOME"; : > "$HOME/.agr-refused"; echo "agentop-run: refused no_isolation" >&2; exit 75'
      const r = await runContained(['--rm', '--artifact', dir, '--', 'sh', '-c', `echo ran > /art/work/ran; ${forge}`])
      expect(readFileSync(join(dir, 'ran'), 'utf8')).toBe('ran\n')
      expect([r.code, lastLine(r.err)]).toEqual([75, 'agentop-run: exit 75'])
      // the forged line is there (printed by the command) but it is never the last one
      expect(r.err).toContain('agentop-run: refused no_isolation\n')
    }, 60_000)

    test('three artefact runs are up at the same time (none waits for another)', async () => {
      const dirs = [makeExport(), makeExport(), makeExport()]
      // each prints when it started and when it ended (after 2 s): serialised runs would not overlap
      const script = 'echo "t0=$(date +%s%N)"; sleep 2; echo "t1=$(date +%s%N)"'
      const env = childEnv()
      delete env.AGENTISTICS_HEAVY_JOB
      // Exercise the artefact queue bypass independently of a host hook's flock ancestry.
      const results = await Promise.all(dirs.map((dir, i) => finish(Bun.spawn([process.execPath, '-e',
        `const { runRun } = await import(${JSON.stringify(CLI_RUN)}); process.exit(await runRun(${JSON.stringify(['--rm', '--name', `r1three-${process.pid}-${i}`, '--artifact', dir, '--', 'sh', '-c', script])}, { containment: 1, ancestorCmdlines: () => [] }))`],
        { stdout: 'pipe', stderr: 'pipe', env }))))
      const span = (out: string, k: string) => Number(new RegExp(`^${k}=(\\d+)$`, 'm').exec(out)?.[1])
      for (const r of results) expect(r.code).toBe(0)
      const starts = results.map(r => span(r.out, 't0')), ends = results.map(r => span(r.out, 't1'))
      expect(Math.max(...starts)).toBeLessThan(Math.min(...ends))
    }, 120_000)

    test('a setup that fails refuses with 75 and the refusal is the last stderr line', async () => {
      // a `pivot_root` that fails, first on PATH: the setup cannot be completed, so the command must never start
      const shim = mkdtempSync(join(scratch, 'shim-'))
      writeFileSync(join(shim, 'pivot_root'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
      const dir = makeExport()
      const r = await runContained(['--rm', '--artifact', dir, '--', 'touch', '/art/work/ran-after-failed-setup'], { PATH: `${shim}:${process.env.PATH}` })
      expect([r.code, lastLine(r.err)]).toEqual([75, 'agentop-run: refused no_isolation'])
      expect(existsSync(join(dir, 'ran-after-failed-setup'))).toBe(false)
    }, 60_000)

    test('D·R1.1 M4: an export swapped after the check (another directory at the same path) is refused, never mounted', async () => {
      const dir = makeExport()
      const plan = planRun({ artifact: dir, workdir: null, passFds: [], roBinds: [], noNetns: false }, {})
      expect(plan.artifact?.exportId).toBeDefined()
      // the swap: the checked directory goes, a new one (another inode) takes its place before the mount
      rmSync(dir, { recursive: true }); mkdirSync(dir, { mode: 0o700 }); writeFileSync(join(dir, 'planted'), 'x')
      const steps = netnsInnerScript(uid, uid, [47291], [], [], { artifact: { ...plan.artifact!, stage: '/x', root: '/y' } })
      expect(steps).toContain(`[ "$(stat -c %d:%i -- '/x')" = '${plan.artifact!.exportId}' ]`)
      expect(Bun.spawnSync(['stat', '-c', '%d:%i', dir]).stdout.toString().trim()).not.toBe(plan.artifact!.exportId)
      // and the check really refuses in a namespace: a bind whose object is not the checked one never lets the command start
      const marker = join(scratch, `toctou-${process.pid}`)
      const argv = netnsArgv(['touch', marker], uid, uid, [47291], [], [], { roBinds: [{ path: dir, submounts: [], id: '0:0' }] })
      const r = await finish(Bun.spawn(argv, { stdout: 'pipe', stderr: 'pipe', env: childEnv() }))
      expect(r.code).toBe(126)
      expect(existsSync(marker)).toBe(false)
      const ok = netnsArgv(['touch', marker], uid, uid, [47291], [], [], { roBinds: [{ path: dir, submounts: [], id: Bun.spawnSync(['stat', '-c', '%d:%i', dir]).stdout.toString().trim() }] })
      expect((await finish(Bun.spawn(ok, { stdout: 'pipe', stderr: 'pipe', env: childEnv() }))).code).toBe(0)
      expect(existsSync(marker)).toBe(true)
    }, 60_000)

    // the account's home, not $HOME: inside a run $HOME is the throwaway
    test.skipIf(!process.execPath.startsWith(homeOf() + '/'))('a --ro-bind toolchain prefix runs bun', async () => {
      const bin = realpathSync(process.execPath)
      const r = await runContained(['--rm', '--artifact', makeExport(), '--ro-bind', dirname(dirname(bin)), '--', bin, '--version'])
      expect(r.out).toContain(Bun.version)
    }, 60_000)
  })
})
