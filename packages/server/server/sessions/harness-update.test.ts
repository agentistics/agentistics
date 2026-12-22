import { afterEach, describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HERMES_PINNED_COMMIT, hermesManagedDir, planHermesManagedInstall } from './harness-install-plan'
import { harnessUpdateAvailable, hermesNeedsUpdate, hermesUpdateAvailable } from './harness-version'

const homes: string[] = []
function home(opts: { bin?: boolean; pin?: string }): string {
  const h = mkdtempSync(join(tmpdir(), 'hermes-update-'))
  homes.push(h)
  const dir = hermesManagedDir(h)
  mkdirSync(join(dir, 'bin'), { recursive: true })
  if (opts.bin) writeFileSync(join(dir, 'bin', 'hermes'), '')
  if (opts.pin !== undefined) writeFileSync(join(dir, 'pin'), `${opts.pin}\n`)
  return h
}
afterEach(() => { for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }) })

describe('hermesNeedsUpdate (pure)', () => {
  it('is false without a managed binary — a copy somebody else installed is not ours to replace', () => {
    expect(hermesNeedsUpdate(false, null)).toBe(false)
    expect(hermesNeedsUpdate(false, 'old')).toBe(false)
  })
  it('is true for a managed copy with no record, or with another commit', () => {
    expect(hermesNeedsUpdate(true, null)).toBe(true)
    expect(hermesNeedsUpdate(true, 'deadbeef')).toBe(true)
  })
  it('is false when the recorded pin is the current one', () => {
    expect(hermesNeedsUpdate(true, `${HERMES_PINNED_COMMIT}\n`)).toBe(false)
  })
})

describe('hermesUpdateAvailable (reads the managed dir)', () => {
  it('offers the update for a pre-pin install and for an older pin, not for a current one', async () => {
    expect(await hermesUpdateAvailable(home({ bin: true }))).toBe(true)
    expect(await hermesUpdateAvailable(home({ bin: true, pin: 'abc123' }))).toBe(true)
    expect(await hermesUpdateAvailable(home({ bin: true, pin: HERMES_PINNED_COMMIT }))).toBe(false)
    expect(await hermesUpdateAvailable(home({ bin: false, pin: 'abc123' }))).toBe(false)
  })
  it('only Hermes, and only when installed', async () => {
    const h = home({ bin: true })
    expect(await harnessUpdateAvailable('hermes', true, h)).toBe(true)
    expect(await harnessUpdateAvailable('hermes', false, h)).toBe(false)
    expect(await harnessUpdateAvailable('opencode', true, h)).toBe(false)
    expect(await harnessUpdateAvailable('claude', true, h)).toBe(false)
  })
})

describe('the managed install script records the pin the update check reads', () => {
  const plan = planHermesManagedInstall({ platform: 'linux', arch: 'x64', libc: 'glibc', home: '/h', nodePresent: false, npmGlobalWritable: false, npmPrefix: '/h/.local' })
  const script = plan.command?.[2] ?? ''
  it('clears the record first and writes it just before the binary is linked', () => {
    const dir = hermesManagedDir('/h')
    expect(script).toContain(`rm -f "${dir}/bin/hermes" "${dir}/pin"`)
    const write = script.indexOf(`echo "${HERMES_PINNED_COMMIT}" > "${dir}/pin"`)
    const link = script.indexOf(`ln -sf "${dir}/venv/bin/hermes"`)
    expect(write).toBeGreaterThan(0)
    expect(write).toBeLessThan(link)
  })
})
