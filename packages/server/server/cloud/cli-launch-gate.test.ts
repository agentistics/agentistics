// LC4 r3 — the CLI never names the Cloud before launch: the flag, or a URL the PERSON set (env/preferences); the built-in
// default account URL never counts.
import { afterEach, describe, expect, test } from 'bun:test'
import { parseCloudArgs, runCloud, type CloudCliDeps } from '../cli-cloud'
import { parseBackupArgs } from '../cli-backup'
import { cloudVisible, setCloudLaunchedForTests } from './launch'

const NEUTRAL = 'agentop cloud: not available on this machine.'
async function run(args: string[], env: Record<string, string> = {}, prefs: { cloud?: { url?: string } } = {}) {
  const lines: string[] = []
  const deps: CloudCliDeps = { env, prefs: async () => prefs, ask: async () => null, serviceDown: 'down', out: (l) => lines.push(l), err: (l) => lines.push(l) }
  const code = await runCloud(args, deps)
  return { code, text: lines.join('\n') }
}
afterEach(() => setCloudLaunchedForTests(null))

describe('cloudVisible', () => {
  test('off and nothing explicit: hidden (the default account URL is not a choice)', () => {
    expect(cloudVisible({}, {})).toBe(false)
    expect(cloudVisible({ AGENTISTICS_CLOUD_URL: '  ' }, { cloud: { url: '' } })).toBe(false)
  })
  test('explicit env or preference URL shows it', () => {
    expect(cloudVisible({ AGENTISTICS_CLOUD_URL: 'https://x.test' }, {})).toBe(true)
    expect(cloudVisible({}, { cloud: { url: 'https://x.test' } })).toBe(true)
  })
  test('launched shows it', () => {
    setCloudLaunchedForTests(true)
    expect(cloudVisible({}, {})).toBe(true)
  })
})

describe('agentop cloud help and errors', () => {
  test('flag off, no explicit URL: help and a wrong verb print only the neutral line', async () => {
    for (const a of [['--help'], ['nope'], ['login', '--bogus']]) {
      const r = await run(a)
      expect(r.text).toBe(NEUTRAL)
    }
  })
  test('explicit URL (env or prefs): the table is listed, also on error', async () => {
    for (const r of [await run(['--help'], { AGENTISTICS_CLOUD_URL: 'https://x.test' }), await run(['nope'], {}, { cloud: { url: 'https://x.test' } })]) {
      expect(r.text).toContain('agentop cloud login')
    }
  })
  test('launched: listed with no URL', async () => {
    setCloudLaunchedForTests(true)
    expect((await run(['--help'])).text).toContain('agentop cloud login')
    expect((await run(['nope'])).code).toBe(2)
  })
  test('parseCloudArgs still parses verbs while hidden (they keep working when called)', () => {
    expect(parseCloudArgs(['login', '--device']).kind).toBe('login')
  })
})

describe('agentop backup --to', () => {
  test('bad value: neutral when the Cloud is hidden, the Cloud wording when shown', () => {
    const hidden = parseBackupArgs(['--to', 'x'], false)
    const shown = parseBackupArgs(['--to', 'x'], true)
    expect(hidden).toMatchObject({ kind: 'error' })
    expect((hidden as { message: string }).message).not.toMatch(/cloud/i)
    expect((shown as { message: string }).message).toMatch(/Cloud/)
  })
})
