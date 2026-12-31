import { afterEach, test, expect } from 'bun:test'
import { localizeHealthIssue, type HealthIssue } from '@agentistics/core'
import {
  analyzeTailnetMtu, defaultRouteDevice, readTailnetMtuFacts, type TailnetMtuFacts, type TailnetMtuIo,
} from './tailnet-mtu'
import { HEALTH_TTL_MS, resetHealthCache, runHealthChecks, runHealthChecksCached, setTailnetProbe } from './health'

const run = (f: TailnetMtuFacts): HealthIssue[] => { const i: HealthIssue[] = []; analyzeTailnetMtu(f, i); return i }

afterEach(() => setTailnetProbe(null))

/** The owner's WSL on 2026-12-23: eth0 and tailscale0 both 1280. Measured fragment loss. */
test('warns when a full Tailscale packet cannot leave WSL whole', () => {
  const issues = run({ wsl: true, tunMtu: 1280, uplink: { name: 'eth0', mtu: 1280 } })
  expect(issues).toHaveLength(1)
  expect(issues[0]!.id).toBe('tailnet-mtu-fragments')
  expect(issues[0]!.severity).toBe('warning')
  expect(issues[0]!.description).toContain('eth0')
  expect(issues[0]!.guide).toContain('sudo ip link set dev eth0 mtu 1500')
  expect(issues[0]!.guide).toContain('TS_DEBUG_MTU=1220')
  expect(issues[0]!.guide).toContain('/etc/default/tailscaled')
  expect(issues[0]!.guide).toContain('sudo systemctl restart tailscaled')
})

test('the clamp follows the uplink, not a constant: 1300 gives 1240', () => {
  const [i] = run({ wsl: true, tunMtu: 1280, uplink: { name: 'eth0', mtu: 1300 } })
  expect(i!.guide).toContain('TS_DEBUG_MTU=1240')
  expect(i!.guide).not.toContain('TS_DEBUG_MTU=1220')
})

test('plain words, hedged, in both languages: where to run, sudo, which one is temporary', () => {
  const [i] = run({ wsl: true, tunMtu: 1280, uplink: { name: 'eth0', mtu: 1280 } })
  const en = localizeHealthIssue(i!, 'en')
  const pt = localizeHealthIssue(i!, 'pt')
  expect(en.title).toMatch(/may not/)
  expect(en.description).toMatch(/may be/)
  expect(en.guide).toMatch(/not PowerShell/)
  expect(en.guide).toMatch(/sudo/)
  expect(en.guide).toMatch(/only until WSL restarts/)
  expect(pt.title).toMatch(/podem não/)
  expect(pt.description).toMatch(/podem estar/)
  expect(pt.guide).toMatch(/não o PowerShell/)
  expect(pt.guide).toMatch(/senha/)
  expect(pt.guide).toMatch(/só até o WSL reiniciar/)
  // The commands are identical in both languages.
  expect(pt.guide).toContain('sudo ip link set dev eth0 mtu 1500')
  expect(pt.guide).toContain('TS_DEBUG_MTU=1220')
  expect(pt.title).not.toBe(en.title)
})

test('the boundary: exactly tunnel + overhead fits, one byte less does not', () => {
  expect(run({ wsl: true, tunMtu: 1280, uplink: { name: 'eth0', mtu: 1340 } })).toHaveLength(0)
  expect(run({ wsl: true, tunMtu: 1280, uplink: { name: 'eth0', mtu: 1339 } })).toHaveLength(1)
})

test('the ordinary WSL (eth0 1500) is silent', () => {
  expect(run({ wsl: true, tunMtu: 1280, uplink: { name: 'eth0', mtu: 1500 } })).toHaveLength(0)
})

/** Only WSL is judged: elsewhere the fragments were never measured to be lost. */
test('not WSL, no Tailscale, or no route: nothing to judge', () => {
  expect(run({ wsl: false, tunMtu: 1280, uplink: { name: 'eth0', mtu: 1280 } })).toHaveLength(0)
  expect(run({ wsl: true, tunMtu: null, uplink: { name: 'eth0', mtu: 1280 } })).toHaveLength(0)
  expect(run({ wsl: true, tunMtu: 1280, uplink: null })).toHaveLength(0)
})

test('reads the default route device from /proc/net/route', () => {
  const table = [
    'Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT',
    'docker0\t000011AC\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0',
    // 0.0.0.0/1 (a VPN's half-default) is not the default route: the mask must be zero too.
    'wg0\t00000000\t00000000\t0001\t0\t0\t0\t00000080\t0\t0\t0',
    'eth0\t00000000\t0110170A\t0003\t0\t0\t0\t00000000\t0\t0\t0',
  ].join('\n')
  expect(defaultRouteDevice(table)).toBe('eth0')
  expect(defaultRouteDevice(table.split('\n').slice(0, 2).join('\n'))).toBe(null)
  expect(defaultRouteDevice('')).toBe(null)
})

// ---- the IO reader, against a fake machine -------------------------------------------------------

const ROUTE = 'Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT\neth0\t00000000\t0110170A\t0003\t0\t0\t0\t00000000\t0\t0\t0\n'

function fakeIo(files: Record<string, string>, platform = 'linux'): TailnetMtuIo & { reads: string[] } {
  const reads: string[] = []
  return {
    platform, reads,
    readFile: async p => { reads.push(p); if (p in files) return files[p]!; throw new Error('ENOENT') },
  }
}

const WSL_FILES = {
  '/proc/sys/kernel/osrelease': '5.15.167.4-microsoft-standard-WSL2\n',
  '/sys/class/net/tailscale0/mtu': '1280\n',
  '/proc/net/route': ROUTE,
  '/sys/class/net/eth0/mtu': '1280\n',
}

test('IO: reads the measured WSL facts from proc and sysfs', async () => {
  expect(await readTailnetMtuFacts(fakeIo(WSL_FILES))).toEqual({ wsl: true, tunMtu: 1280, uplink: { name: 'eth0', mtu: 1280 } })
})

test('IO: a missing tailscale0 or uplink MTU is null, not a fault', async () => {
  const { ['/sys/class/net/tailscale0/mtu']: _t, ...noTun } = WSL_FILES
  expect(await readTailnetMtuFacts(fakeIo(noTun))).toEqual({ wsl: true, tunMtu: null, uplink: { name: 'eth0', mtu: 1280 } })
  const { ['/sys/class/net/eth0/mtu']: _u, ...noMtu } = WSL_FILES
  expect((await readTailnetMtuFacts(fakeIo(noMtu))).uplink).toBeNull()
  expect((await readTailnetMtuFacts(fakeIo({ ...WSL_FILES, '/sys/class/net/eth0/mtu': 'junk' }))).uplink).toBeNull()
})

test('IO: an interface name that is not a name is never put in a path', async () => {
  const io = fakeIo({ ...WSL_FILES, '/proc/net/route': ROUTE.replace('eth0', '../../etc') })
  expect((await readTailnetMtuFacts(io)).uplink).toBeNull()
  expect(io.reads.some(p => p.includes('..'))).toBe(false)
})

test('IO: not WSL (or not Linux) answers early and reads nothing else', async () => {
  const plain = fakeIo({ ...WSL_FILES, '/proc/sys/kernel/osrelease': '6.1.0-generic\n' })
  expect(await readTailnetMtuFacts(plain)).toEqual({ wsl: false, tunMtu: null, uplink: null })
  expect(plain.reads).toEqual(['/proc/sys/kernel/osrelease'])
  const mac = fakeIo(WSL_FILES, 'darwin')
  expect(await readTailnetMtuFacts(mac)).toEqual({ wsl: false, tunMtu: null, uplink: null })
  expect(mac.reads).toEqual([])
})

test('IO: a read that never answers is abandoned at the deadline, and the next probe recovers', async () => {
  const hung: TailnetMtuIo = { platform: 'linux', readFile: () => new Promise<string>(() => {}) }
  const t0 = Date.now()
  expect(await readTailnetMtuFacts(hung, 50)).toEqual({ wsl: false, tunMtu: null, uplink: null })
  expect(Date.now() - t0).toBeLessThan(1000)
  expect(await readTailnetMtuFacts(fakeIo(WSL_FILES), 50)).toEqual({ wsl: true, tunMtu: 1280, uplink: { name: 'eth0', mtu: 1280 } })
})

// ---- the integration in the health checks --------------------------------------------------------

test('runHealthChecks carries the warning when the probe finds the condition', async () => {
  setTailnetProbe(async () => ({ wsl: true, tunMtu: 1280, uplink: { name: 'eth0', mtu: 1280 } }))
  expect((await runHealthChecks()).some(i => i.id === 'tailnet-mtu-fragments')).toBe(true)
})

test('through the health cache: a never-answering probe does not hold it, and a later refresh recovers', async () => {
  resetHealthCache()
  const hung: TailnetMtuIo = { platform: 'linux', readFile: () => new Promise<string>(() => {}) }
  setTailnetProbe(() => readTailnetMtuFacts(hung, 50))
  const t0 = Date.now()
  const first = await runHealthChecksCached(1_000)
  expect(Date.now() - t0).toBeLessThan(5_000)
  expect(first.some(i => i.id === 'tailnet-mtu-fragments')).toBe(false)
  // Past the TTL: the old answer is returned at once and a healthy-read refresh replaces it in the background.
  setTailnetProbe(() => readTailnetMtuFacts(fakeIo(WSL_FILES), 50))
  await runHealthChecksCached(1_000 + HEALTH_TTL_MS)
  let seen = false
  for (let n = 0; n < 100 && !seen; n++) {
    await new Promise(r => setTimeout(r, 50))
    seen = (await runHealthChecksCached(1_000 + HEALTH_TTL_MS + 1)).some(i => i.id === 'tailnet-mtu-fragments')
  }
  expect(seen).toBe(true)
  resetHealthCache()
})

test('runHealthChecks stays quiet on a healthy probe and survives a throwing one', async () => {
  setTailnetProbe(async () => ({ wsl: true, tunMtu: 1280, uplink: { name: 'eth0', mtu: 1500 } }))
  expect((await runHealthChecks()).some(i => i.id === 'tailnet-mtu-fragments')).toBe(false)
  setTailnetProbe(async () => { throw new Error('boom') })
  expect(Array.isArray(await runHealthChecks())).toBe(true)
})
