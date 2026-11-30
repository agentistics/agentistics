import { describe, expect, test } from 'bun:test'
import { HARNESS_CATALOG, HARNESS_ORDER, harnessInstallKind } from '@agentistics/core'
import {
  HARNESS_INSTALLERS, HERMES_PINNED_COMMIT, HERMES_SOURCE_PIN, HERMES_UV_PINS, hermesUvEnv, KIMI_INSTALL_ENV, planHarnessInstall, planHermesManagedInstall, detectLibc, hermesManagedDir } from './harness-install-plan'
import { HARNESS_KEPT_DATA, planHarnessUninstall, UNINSTALL_PACKAGES } from './harness-uninstall-plan'
import { USER_FALLBACK_BIN_DIRS, userSearchPath } from './user-path'

const HOME = '/tmp/fake-home'
const MANAGED = `${HOME}/.agentistics/harnesses/hermes`
const base = { platform: 'linux', arch: 'x64', home: HOME, nodePresent: false, npmPrefix: `${HOME}/.local` }

describe('one harness catalog', () => {
  test('every harness id has a catalog entry, an installer row, an uninstall row and kept data', () => {
    for (const id of HARNESS_ORDER) {
      expect(HARNESS_CATALOG[id].docUrl).toMatch(/^https:\/\//)
      expect(Object.hasOwn(HARNESS_INSTALLERS, id)).toBe(true)
      expect(Object.hasOwn(UNINSTALL_PACKAGES, id)).toBe(true)
      expect(HARNESS_KEPT_DATA[id]).toEqual(HARNESS_CATALOG[id].keptData)
    }
    expect(HARNESS_ORDER).toContain('kimi')
    expect(HARNESS_ORDER).toContain('antigravity')
    expect(HARNESS_ORDER).toContain('hermes')
  })

  test('install kind per OS: windows is a link for every harness, hermes is managed on unix', () => {
    for (const id of HARNESS_ORDER) expect(harnessInstallKind(id, 'win32')).toBe('link')
    expect(harnessInstallKind('hermes', 'linux')).toBe('managed')
    expect(harnessInstallKind('hermes', 'darwin')).toBe('managed')
    expect(harnessInstallKind('kimi', 'freebsd')).toBe('link')
  })
})

describe('installer plans for the harnesses that had none', () => {
  test('kimi and antigravity: their official curl installers, no Node needed, verified through their own bin', () => {
    expect(planHarnessInstall('kimi', base)).toMatchObject({
      reason: 'ok', command: ['/bin/sh', '-c', 'curl -fsSL https://code.kimi.com/kimi-code/install.sh | KIMI_NO_MODIFY_PATH=1 bash'], verify: ['kimi', '--version'],
    })
    expect(planHarnessInstall('antigravity', base)).toMatchObject({
      reason: 'ok', command: ['/bin/sh', '-c', 'curl -fsSL https://antigravity.google/cli/install.sh | bash'], verify: ['agy', '--version'],
    })
    for (const platform of ['linux', 'darwin']) expect(planHarnessInstall('kimi', { ...base, platform }).reason).toBe('ok')
  })

  test('kimi: the official script runs with KIMI_NO_MODIFY_PATH set, and its bin dir is found without any rc edit', () => {
    expect(KIMI_INSTALL_ENV).toBe('KIMI_NO_MODIFY_PATH=1')
    const script = planHarnessInstall('kimi', base).command?.[2] ?? ''
    // the variable must reach BASH (the script), not curl: it sits right before `bash` in the pipe
    expect(script).toMatch(/\| KIMI_NO_MODIFY_PATH=1 bash$/)
    expect(USER_FALLBACK_BIN_DIRS).toContain('.kimi-code/bin')
    expect(userSearchPath('/usr/bin', HOME, d => d === `${HOME}/.kimi-code/bin`).split(':')).toContain(`${HOME}/.kimi-code/bin`)
  })

  test('windows gets no automated install for any harness (the row links to the official page instead)', () => {
    for (const id of HARNESS_ORDER) expect(planHarnessInstall(id, { ...base, platform: 'win32' }).reason).toBe('unsupported-platform')
  })
})

describe('hermes managed install (agentistics installs it itself)', () => {
  const plan = planHarnessInstall('hermes', base)
  const script = plan.command?.[2] ?? ''

  test('a single shell script, verified through the managed binary', () => {
    expect(plan.reason).toBe('ok')
    expect(plan.command?.slice(0, 2)).toEqual(['/bin/sh', '-c'])
    expect(plan.verify).toEqual([`${MANAGED}/bin/hermes`, '--version'])
  })

  test('every path it writes is under the managed directory; it never edits a shell rc file', () => {
    const paths = script.match(/\/tmp\/fake-home[^\s"';|&)]*/g) ?? []
    expect(paths.length).toBeGreaterThan(3)
    for (const p of paths) expect(p.startsWith(MANAGED)).toBe(true)
    expect(script).not.toMatch(/bashrc|zshrc|profile|fish/)
    expect(script).not.toContain('sudo')
    expect(script).toContain('UV_NO_CONFIG=1')
    expect(script).toContain(`UV_PYTHON_INSTALL_DIR="${MANAGED}/python"`)
    expect(script).toContain(`UV_CACHE_DIR="${MANAGED}/cache"`)
  })

  test('uv never uses a system Python and never writes a python executable outside the managed directory', () => {
    const env = hermesUvEnv(MANAGED)
    expect(env).toContain('UV_PYTHON_PREFERENCE=only-managed')
    expect(env).toContain('UV_PYTHON_INSTALL_BIN=0')
    expect(env).toContain(`UV_PYTHON_BIN_DIR="${MANAGED}/python/bin"`)
    expect(env).toContain(`UV_TOOL_DIR="${MANAGED}/tools"`)
    expect(env).toContain(`UV_TOOL_BIN_DIR="${MANAGED}/tools/bin"`)
    // every uv invocation in the plan carries that environment
    const uvSteps = script.split('\n').filter(step => step.includes('/uv/uv"'))
    expect(uvSteps.length).toBe(2)
    for (const step of uvSteps) expect(step.startsWith(env)).toBe(true)
  })

  test('musl: no managed install (the pinned uv is glibc); the catalog offers the official page instead', () => {
    expect(planHermesManagedInstall({ ...base, libc: 'musl' }).reason).toBe('unsupported-platform')
    expect(planHarnessInstall('hermes', { ...base, libc: 'musl' }).command).toBeUndefined()
    expect(planHermesManagedInstall({ ...base, libc: 'glibc' }).reason).toBe('ok')
    expect(planHermesManagedInstall({ ...base, libc: 'unknown' }).reason).toBe('ok')
    // a macOS host never reads as musl
    expect(planHermesManagedInstall({ ...base, platform: 'darwin', libc: 'musl' }).reason).toBe('ok')
    expect(harnessInstallKind('hermes', 'linux', 'musl')).toBe('link')
    expect(harnessInstallKind('hermes', 'linux', 'glibc')).toBe('managed')
    // the vendors' own scripts handle musl themselves: unchanged
    expect(harnessInstallKind('kimi', 'linux', 'musl')).toBe('script')
    expect(planHarnessInstall('kimi', { ...base, libc: 'musl' }).reason).toBe('ok')
  })

  test('libc is detected from /lib through an injected probe', () => {
    expect(detectLibc('linux', () => ['ld-musl-x86_64.so.1', 'apk'])).toBe('musl')
    expect(detectLibc('linux', () => ['ld-musl-aarch64.so.1'])).toBe('musl')
    expect(detectLibc('linux', () => ['ld-linux-x86-64.so.2', 'x86_64-linux-gnu'])).toBe('glibc')
    expect(detectLibc('linux', () => ['x86_64-linux-gnu'])).toBe('unknown')
    expect(detectLibc('linux', () => null)).toBe('unknown')
    let asked = false
    expect(detectLibc('darwin', () => { asked = true; return ['ld-musl-x86_64.so.1'] })).toBe('unknown')
    expect(asked).toBe(false)
  })

  test('uv is pinned and sha256-checked before it runs; hermes is pinned to one commit', () => {
    const pin = HERMES_UV_PINS['linux-x64']!
    expect(script).toContain(pin.url)
    expect(script).toContain(pin.sha256)
    expect(script.indexOf(pin.sha256)).toBeLessThan(script.indexOf('tar -xzf'))
    expect(HERMES_PINNED_COMMIT).toMatch(/^[0-9a-f]{40}$/)
    // the source of exactly that commit, checked before it is unpacked; never installed as a wheel/sdist
    expect(HERMES_SOURCE_PIN.url).toBe(`https://github.com/NousResearch/hermes-agent/archive/${HERMES_PINNED_COMMIT}.tar.gz`)
    expect(HERMES_SOURCE_PIN.tarSha256).toMatch(/^[0-9a-f]{64}$/)
    expect(script).not.toContain('hermes-agent[acp] @')
  })

  test('picks the uv build per OS and arch, refuses what it has no pin for', () => {
    expect(planHermesManagedInstall({ ...base, platform: 'darwin', arch: 'arm64' }).command?.[2]).toContain(HERMES_UV_PINS['darwin-arm64']!.sha256)
    expect(planHermesManagedInstall({ ...base, arch: 'arm64' }).command?.[2]).toContain(HERMES_UV_PINS['linux-arm64']!.sha256)
    expect(planHermesManagedInstall({ ...base, arch: 'ia32' }).reason).toBe('unsupported-platform')
    expect(planHermesManagedInstall({ ...base, home: undefined }).reason).toBe('unsupported-platform')
    expect(planHermesManagedInstall({ ...base, platform: 'win32' }).reason).toBe('unsupported-platform')
  })

  test('the managed bin directory is on the search path sessions and detection use', () => {
    expect(USER_FALLBACK_BIN_DIRS).toContain('.agentistics/harnesses/hermes/bin')
    expect(hermesManagedDir('~')).toBe('~/.agentistics/harnesses/hermes')
    expect(userSearchPath('/usr/bin', HOME, d => d === `${MANAGED}/bin`).split(':')).toContain(`${MANAGED}/bin`)
  })
})

describe('uninstall plans', () => {
  const facts = (binPath: string | null, realPath = binPath) => ({ platform: 'linux', home: HOME, binPath, realPath })

  test('managed hermes: removes the managed directory and nothing else', () => {
    const plan = planHarnessUninstall('hermes', facts(`${MANAGED}/bin/hermes`, `${MANAGED}/venv/bin/hermes`))
    expect(plan).toMatchObject({ reason: 'ok', method: 'managed', command: ['/bin/rm', '-rf', '--', MANAGED], removes: [MANAGED] })
    for (const arg of plan.command!.slice(3)) expect(arg.startsWith(MANAGED)).toBe(true)
    // the editable install's source lives in `src/` under that directory, so it goes with it
    expect(planHarnessInstall('hermes', base).command![2]).toContain(`-e "${MANAGED}/src[`)
  })

  test('a hermes outside the managed directory is never deleted (manual sentence)', () => {
    expect(planHarnessUninstall('hermes', facts(`${HOME}/.local/bin/hermes`)).reason).toBe('manual')
    // a link in the managed bin that resolves OUTSIDE the managed dir is not ours either
    expect(planHarnessUninstall('hermes', facts(`${MANAGED}/bin/hermes`, `${HOME}/.hermes/hermes-agent/venv/bin/hermes`)).reason).toBe('manual')
  })

  test('kimi and agy: only the exact binary their official installer creates; their data dirs are kept', () => {
    expect(planHarnessUninstall('kimi', facts(`${HOME}/.kimi-code/bin/kimi`)))
      .toMatchObject({ reason: 'ok', method: 'native', command: ['/bin/rm', '-f', '--', `${HOME}/.kimi-code/bin/kimi`] })
    expect(planHarnessUninstall('antigravity', facts(`${HOME}/.local/bin/agy`)))
      .toMatchObject({ reason: 'ok', method: 'native', command: ['/bin/rm', '-f', '--', `${HOME}/.local/bin/agy`] })
    expect(planHarnessUninstall('antigravity', facts('/usr/bin/agy')).reason).toBe('manual')
    expect(HARNESS_KEPT_DATA.kimi).toEqual(['~/.kimi-code'])
  })

  test('kimi installed through npm is removed with npm', () => {
    const bin = `${HOME}/.local/bin/kimi`
    const real = `${HOME}/.local/lib/node_modules/@moonshot-ai/kimi-code/dist/cli.js`
    expect(planHarnessUninstall('kimi', { ...facts(bin, real), prefixWritable: true }))
      .toMatchObject({ reason: 'ok', method: 'npm', command: ['npm', 'uninstall', '-g', '--prefix', `${HOME}/.local`, '@moonshot-ai/kimi-code'] })
  })
})
