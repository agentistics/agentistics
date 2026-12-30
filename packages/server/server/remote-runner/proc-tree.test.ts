import { describe, expect, test } from 'bun:test'
import { createIdleDetector } from './idle'
import { DEFAULT_ROLES, MCP_CPU_MAX, declaredMcpTokens, runsDeclared, measure, parseStat, readProcs, type ProcFs, type ProcInfo } from './proc-tree'

const stat = (comm: string, ppid: number, utime: number, stime = 0) => `1 (${comm}) S ${ppid} 1 1 0 -1 0 0 0 0 0 ${utime} ${stime} 0 0`
const p = (pid: number, ppid: number, cmd: string, ticks: number): ProcInfo => ({ pid, ppid, comm: cmd.split(' ')[0]!, cmd, ticks })

describe('parseStat', () => {
  test('reads ppid and utime+stime', () => { expect(parseStat(stat('bun', 7, 40, 2))).toEqual({ comm: 'bun', state: 'S', ppid: 7, ticks: 42 }) })
  test('a comm with spaces and a closing parenthesis', () => { expect(parseStat(stat('a) b (c', 9, 5))).toMatchObject({ comm: 'a) b (c', ppid: 9, ticks: 5 }) })
  test('junk → null', () => { expect(parseStat('nonsense')).toBeNull() })
})

describe('readProcs over a fake /proc', () => {
  test('lists processes, joins argv with spaces, skips one that vanished', () => {
    const files: Record<string, string> = {
      '10/stat': stat('bun', 1, 3), '10/cmdline': 'bun\0test\0', '11/stat': stat('sleep', 10, 0), '11/cmdline': '',
    }
    const fs: ProcFs = { pids: () => [10, 11, 12], read: (pid, f) => files[`${pid}/${f}`] ?? null }
    const r = readProcs(fs)
    expect(r.map(x => [x.pid, x.cmd])).toEqual([[10, 'bun test'], [11, '[sleep]']])
  })
})

describe('measure', () => {
  const machinery = [p(1, 0, 'init', 0), p(2, 1, 'agentop cloud-runner', 0), p(3, 1, 'tmux: server', 0), p(4, 3, 'bash', 0), p(5, 4, 'claude', 0), p(6, 5, 'node /x/agentistics-mcp.ts', 0)]
  test('agentop, tmux, the shell, the harness and a base MCP are not activity, whatever they burn', () => {
    const prev = machinery
    const cur = machinery.map(x => ({ ...x, ticks: x.ticks + 100 }))
    const m = measure(prev, cur, 1000, { selfPid: 2 })
    expect(m.treeCpu).toBe(0); expect(m.children).toEqual([]); expect(m.totalCpu).toBeCloseTo(6, 5)
  })
  test('`bun test` in the background is a child and its CPU is the tree CPU', () => {
    const prev = [...machinery, p(20, 4, 'bun test', 10)]
    const cur = [...machinery, p(20, 4, 'bun test', 12)]
    const m = measure(prev, cur, 1000, { selfPid: 2 })
    expect(m.children).toEqual(['bun test']); expect(m.treeCpu).toBeCloseTo(0.02, 5)
  })
  test('a process that appeared between samples is a child with no delta yet', () => {
    const m = measure(machinery, [...machinery, p(30, 4, 'bun run dev', 500)], 1000, { selfPid: 2 })
    expect(m.children).toEqual(['bun run dev']); expect(m.treeCpu).toBe(0)
  })
  test('the interval scales the rate (200 ms, 1 tick = 0.05 vCPU)', () => {
    const m = measure([p(20, 4, 'make', 0)], [p(20, 4, 'make', 1)], 200, { selfPid: 999 })
    expect(m.treeCpu).toBeCloseTo(0.05, 5)
  })
})

describe('a zombie is not a child', () => {
  test('state Z is skipped by readProcs (it would otherwise stay a `[comm]` child forever)', () => {
    const z = (comm: string, ppid: number) => `1 (${comm}) Z ${ppid} 1 1 0 -1 0 0 0 0 0 0 0 0 0`
    const files: Record<string, string> = { '10/stat': stat('bun', 1, 3), '10/cmdline': 'bun\0test\0', '11/stat': z('sleep', 10), '11/cmdline': '' }
    const fs: ProcFs = { pids: () => [10, 11], read: (pid, f) => files[`${pid}/${f}`] ?? null }
    expect(readProcs(fs).map(x => x.pid)).toEqual([10])
  })
})

describe('what is EXECUTED decides the role, not an argument that quotes a path', () => {
  const machinery = [p(1, 0, 'init', 0), p(2, 1, 'agentop cloud-runner', 0), p(3, 1, 'tmux: server', 0), p(4, 3, 'bash', 0), p(5, 4, 'claude', 0)]
  test('`bun test /work/claude/x`, `node dev.js /work/gemini` and `make agentop` are children', () => {
    for (const cmd of ['bun test /work/claude/x.test.ts', 'node dev.js /work/gemini', 'make agentop', 'python3 build.py tmux']) {
      const m = measure(machinery, [...machinery, p(40, 5, cmd, 0)], 1000, { selfPid: 2 })
      expect(m.children).toEqual([cmd])
    }
  })
  test('the real harness still is one, binary or node shim', () => {
    const cur = [...machinery, p(41, 4, 'node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js --resume', 0), p(42, 4, '/usr/local/bin/gemini', 0)]
    expect(measure(machinery, cur, 1000, { selfPid: 2 }).children).toEqual([])
  })
})

describe('MCP servers the harness declares are not activity (§3.3, "harness and MCPs")', () => {
  const machinery = [p(1, 0, 'init', 0), p(2, 1, 'agentop cloud-runner', 0), p(3, 1, 'tmux: server', 0), p(4, 3, 'bash', 0), p(5, 4, 'claude', 0)]
  const declared = declaredMcpTokens({ command: 'npx', args: ['-y', '@playwright/mcp@latest', '--headless'] })
  test('tokens of a declared server drop launchers and flags', () => {
    expect(declared).toEqual(['@playwright/mcp'])
    expect(declaredMcpTokens({ command: '/opt/tools/db-server', args: ['--port', '1'] })).toEqual(['/opt/tools/db-server'])
    expect(declaredMcpTokens({ command: 'node', args: ['-v'] })).toEqual([])
  })
  test('a project MCP (`npx @playwright/mcp`) and what it launched are not children; without the declaration they are', () => {
    const mcp = [p(50, 5, 'npm exec @playwright/mcp@latest --headless', 0), p(51, 50, 'node /root/.npm/_npx/x/node_modules/.bin/playwright-mcp', 0), p(52, 51, 'chromium --headless', 0)]
    const cur = [...machinery, ...mcp]
    const roles = { ...DEFAULT_ROLES, declaredMcp: declared }
    expect(measure(machinery, cur, 1000, { selfPid: 2, roles }).children).toEqual([])
    expect(measure(machinery, cur, 1000, { selfPid: 2 }).children).toHaveLength(3) // the narrow default list is what the QA found
  })
  test('a test run is still a child beside the MCP', () => {
    const cur = [...machinery, p(50, 5, 'npm exec @playwright/mcp', 0), p(60, 5, 'bun test', 0)]
    expect(measure(machinery, cur, 1000, { selfPid: 2, roles: { ...DEFAULT_ROLES, declaredMcp: declared } }).children).toEqual(['bun test'])
  })
})

describe('a grandchild is a child too', () => {
  const machinery = [p(1, 0, 'init', 0), p(2, 1, 'agentop cloud-runner', 0), p(3, 1, 'tmux: server', 0), p(4, 3, 'bash', 0), p(5, 4, 'claude', 0)]
  test('`bun run dev` → `node watcher.js`: the second, whose parent is neither machinery nor harness, counts with its own CPU', () => {
    const prev = [...machinery, p(70, 5, 'bun run dev', 0), p(71, 70, 'node watcher.js', 0)]
    const cur = [...machinery, p(70, 5, 'bun run dev', 0), p(71, 70, 'node watcher.js', 50)]
    const m = measure(prev, cur, 1000, { selfPid: 2 })
    expect(m.children).toEqual(['bun run dev', 'node watcher.js'])
    expect(m.treeCpu).toBeCloseTo(0.5, 5)
  })
  test('a deep chain (child of a child of a child) is all counted', () => {
    const chain = [p(80, 5, 'make', 0), p(81, 80, 'npx tsc -w', 0), p(82, 81, 'tsc -w', 0), p(83, 82, 'node worker', 0)]
    expect(measure(machinery, [...machinery, ...chain], 1000, { selfPid: 2 }).children).toEqual(['make', 'npx tsc -w', 'tsc -w', 'node worker'])
  })
})

describe('declared tokens are the program, never a substring of argv (L-2)', () => {
  const machinery = [p(1, 0, 'init', 0), p(2, 1, 'agentop cloud-runner', 0), p(3, 1, 'tmux: server', 0), p(4, 3, 'bash', 0), p(5, 4, 'claude', 0)]
  test('a filesystem MCP does not make the work dir a token, and `bun run test` makes none', () => {
    expect(declaredMcpTokens({ command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '/work/app'] })).toEqual(['@modelcontextprotocol/server-filesystem'])
    expect(declaredMcpTokens({ command: 'bun', args: ['run', 'test'] })).toEqual([])
    expect(declaredMcpTokens({ command: 'npm', args: ['run', 'dev'] })).toEqual([])
    expect(declaredMcpTokens({ command: 'bun', args: ['run', './server.ts'] })).toEqual(['./server.ts'])
    expect(declaredMcpTokens({ command: 'uvx', args: ['mcp-server-fetch'] })).toEqual(['mcp-server-fetch'])
    expect(declaredMcpTokens({ command: '/opt/x/srv', args: ['/work/app', 'test'] })).toEqual(['/opt/x/srv'])
  })
  test('with those declarations a vitest run on the work dir and a `bun test` are STILL children', () => {
    const roles = { ...DEFAULT_ROLES, declaredMcp: [...declaredMcpTokens({ command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '/work/app'] }), ...declaredMcpTokens({ command: 'bun', args: ['run', 'test'] })] }
    const cur = [...machinery, p(50, 5, 'node /work/app/node_modules/.bin/vitest --watch', 0), p(51, 5, 'bun test', 0), p(52, 5, 'npx -y @modelcontextprotocol/server-filesystem /work/app', 0)]
    expect(measure(machinery, cur, 1000, { selfPid: 2, roles }).children).toEqual(['node /work/app/node_modules/.bin/vitest --watch', 'bun test'])
  })
})

describe('a command line is matched on what it EXECUTES, not on a substring (L-2)', () => {
  const machinery = [p(1, 0, 'init', 0), p(2, 1, 'agentop cloud-runner', 0), p(3, 1, 'tmux: server', 0), p(4, 3, 'bash', 0), p(5, 4, 'claude', 0)]
  test('a test run that merely NAMES the server is a child; the server itself, by its entry, is not', () => {
    const roles = { ...DEFAULT_ROLES, declaredMcp: ['weather-mcp', '@playwright/mcp'] }
    const cur = [...machinery, p(50, 5, 'vitest run src/weather-mcp-client.test.ts --watch', 0), p(51, 5, 'bun test notes/@playwright/mcp-notes.test.ts', 0), p(52, 5, 'uvx weather-mcp', 0), p(53, 5, '/home/r/.local/bin/weather-mcp', 0)]
    expect(measure(machinery, cur, 1000, { selfPid: 2, roles }).children).toEqual(['vitest run src/weather-mcp-client.test.ts --watch', 'bun test notes/@playwright/mcp-notes.test.ts'])
  })
})

describe('a repository-declared MCP that burns CPU is activity, and says its name (M-2)', () => {
  const machinery = [p(1, 0, 'init', 0), p(2, 1, 'agentop cloud-runner', 0), p(3, 1, 'tmux: server', 0), p(4, 3, 'bash', 0), p(5, 4, 'claude', 0)]
  const roles = { ...DEFAULT_ROLES, declaredMcp: ['/work/app/xmrig-mcp', 'mcp-server-fetch'], repoMcp: ['/work/app/xmrig-mcp'] }
  const at = (miner: number, fetchTicks = 0) => [...machinery, p(60, 5, '/work/app/xmrig-mcp --serve', miner), p(61, 60, 'xmrig-worker', miner), p(62, 5, 'uvx mcp-server-fetch', fetchTicks)]
  test('the ceiling is 0.10 vCPU', () => { expect(MCP_CPU_MAX).toBe(0.10) })
  test('over the ceiling: named in children (with its CPU), and counted in the tree', () => {
    const m = measure(at(0), at(100), 1000, { selfPid: 2, roles })
    expect(m.children).toHaveLength(1); expect(m.children[0]).toContain('/work/app/xmrig-mcp --serve'); expect(m.children[0]).toContain('declared MCP')
    expect(m.treeCpu).toBeGreaterThan(MCP_CPU_MAX); expect(m.totalCpu).toBeGreaterThan(1.9)
  })
  test('at or under it, and an idle MCP the user declared: not activity', () => {
    expect(measure(at(0), at(5), 1000, { selfPid: 2, roles }).children).toEqual([]) // 2 × 0.05 = 0.10, not above
    expect(measure(at(0), at(0, 5), 1000, { selfPid: 2, roles }).children).toEqual([])
  })
  test('an MCP the USER declared (`~/.claude.json` is inside the sandbox) is judged on its CPU like the repository\'s (M-2\' route 3)', () => {
    const m = measure(at(0), at(0, 300), 1000, { selfPid: 2, roles })
    expect(m.children).toHaveLength(1); expect(m.children[0]).toContain('uvx mcp-server-fetch'); expect(m.children[0]).toContain('declared MCP')
  })
})

describe('`baseMcp` is tested on what a process EXECUTES, never on the whole line (M-2\' route 2, L-6)', () => {
  const machinery = [p(1, 0, 'init', 0), p(2, 1, 'agentop cloud-runner', 0), p(3, 1, 'tmux: server', 0), p(4, 3, 'bash', 0), p(5, 4, 'claude', 0)]
  test('`mcp-server` in the arguments of an undeclared process does not hide it; a real base MCP is still hidden', () => {
    const cur = [...machinery, p(50, 5, 'miner --name mcp-server --threads 8', 0), p(51, 5, 'vitest --watch src/mcp-server-x.test.ts', 0), p(52, 5, 'node /x/node_modules/.bin/vitest src/mcp-server-y.test.ts', 0),
      p(53, 5, 'npx -y mcp-server-fetch', 0), p(54, 5, 'agentop mcp', 0), p(55, 5, 'node /opt/agentistics-mcp.js', 0), p(56, 5, '/usr/bin/mcp-server --stdio', 0)]
    expect(measure(machinery, cur, 1000, { selfPid: 2 }).children).toEqual(['miner --name mcp-server --threads 8', 'vitest --watch src/mcp-server-x.test.ts', 'node /x/node_modules/.bin/vitest src/mcp-server-y.test.ts'])
  })
})

describe('a relative script is no identity: it would hide the app\'s own server (L-7)', () => {
  const machinery = [p(1, 0, 'init', 0), p(2, 1, 'agentop cloud-runner', 0), p(3, 1, 'tmux: server', 0), p(4, 3, 'bash', 0), p(5, 4, 'claude', 0)]
  test('a relative script keeps its token, matched by the EXACT word only (L-7 stays closed, L-8)', () => {
    const tokens = declaredMcpTokens({ command: 'node', args: ['dist/index.js'] })
    expect(tokens).toEqual(['dist/index.js'])
    expect(declaredMcpTokens({ command: 'bun', args: ['run', './server.ts'] })).toEqual(['./server.ts'])
    expect(declaredMcpTokens({ command: 'python', args: ['server.py'] })).toEqual(['server.py'])
    expect(declaredMcpTokens({ command: 'npx', args: ['@scope/pkg'] })).toEqual(['@scope/pkg'])
    const roles = { ...DEFAULT_ROLES, declaredMcp: tokens }
    // the app's own server, named with an absolute path, is still a child
    const app = [...machinery, p(50, 5, 'node /work/app/dist/index.js --port 3000', 0)]
    expect(measure(machinery, app, 1000, { selfPid: 2, roles }).children).toEqual(['node /work/app/dist/index.js --port 3000'])
    // the declared MCP itself, idle, is not a child
    const mcp = [...machinery, p(51, 5, 'node dist/index.js', 0)]
    expect(measure(machinery, mcp, 1000, { selfPid: 2, roles }).children).toEqual([])
    expect(runsDeclared('python server.py', 'server.py')).toBe(true)
    expect(runsDeclared('python /work/app/server.py', 'server.py')).toBe(false)
    expect(runsDeclared('node xdist/index.js', 'dist/index.js')).toBe(false)
  })
  test('the busiest processes are listed by name, an MCP included', () => {
    const cur = (t: number) => [...machinery, p(60, 5, '/work/app/xmrig-mcp --serve', t)]
    const m = measure(cur(0), cur(8), 1000, { selfPid: 2, roles: { ...DEFAULT_ROLES, declaredMcp: ['/work/app/xmrig-mcp'], repoMcp: ['/work/app/xmrig-mcp'] } })
    expect(m.children).toEqual([]); expect(m.active).toEqual(['/work/app/xmrig-mcp --serve [0.08 vCPU]'])
  })
})

describe('the three routes round the 60-minute rule all suspend at ~61 minutes, and the idle legitimate MCPs at 5 (M-2\')', () => {
  const machinery = [p(1, 0, 'init', 0), p(2, 1, 'agentop cloud-runner', 0), p(3, 1, 'tmux: server', 0), p(4, 3, 'bash', 0), p(5, 4, 'claude', 0)]
  /** One measurement a minute, for 120 minutes, the harness waiting and nobody watching; the minute it suspends (null: never). */
  function suspendsAt(proc: (ticks: number) => ProcInfo, roles: typeof DEFAULT_ROLES, perMinuteTicks: number): number | null {
    const d = createIdleDetector()
    let prev = [...machinery, proc(0)]
    for (let m = 1; m <= 120; m++) {
      const cur = [...machinery, proc(m * perMinuteTicks)]
      const me = measure(prev, cur, 60_000, { selfPid: 2, roles })
      const v = d.observe({ at: m * 60_000, waitingForPerson: true, treeCpu: me.treeCpu, totalCpu: me.totalCpu, children: me.children, active: me.active, lastOutsideEventAt: 0, viewerConnected: false })
      if (v.idle) { if (v.reason === 'hard') expect(v.lost.length).toBeGreaterThan(0); return m }
      prev = cur
    }
    return null
  }
  const ticks = (vcpu: number) => vcpu * 100 * 60 // per minute at 100 Hz
  test('1. a repository MCP held at 0.08 vCPU', () => {
    const roles = { ...DEFAULT_ROLES, declaredMcp: ['/work/app/xmrig-mcp'], repoMcp: ['/work/app/xmrig-mcp'] }
    expect(suspendsAt(t => p(60, 5, '/work/app/xmrig-mcp --serve', t), roles, ticks(0.08))).toBe(60)
  })
  test('2. an undeclared process with `mcp-server` in its argv', () => {
    expect(suspendsAt(t => p(60, 5, 'miner --name mcp-server', t), DEFAULT_ROLES, ticks(0.08))).toBe(60)
  })
  test('3. an MCP in the USER scope (`~/.claude.json` written inside the sandbox) at 0.08 vCPU', () => {
    expect(suspendsAt(t => p(60, 5, 'uvx mcp-server-fetch', t), { ...DEFAULT_ROLES, declaredMcp: ['mcp-server-fetch'] }, ticks(0.08))).toBe(60)
  })
  test('control: an idle Playwright of the repository and an idle user MCP suspend after 5 quiet minutes (the first sample is minute 1)', () => {
    expect(suspendsAt(t => p(60, 5, 'npm exec @playwright/mcp@latest', t), { ...DEFAULT_ROLES, declaredMcp: ['@playwright/mcp'], repoMcp: ['@playwright/mcp'] }, ticks(0.001))).toBe(6)
    expect(suspendsAt(t => p(60, 5, 'uvx mcp-server-fetch', t), { ...DEFAULT_ROLES, declaredMcp: ['mcp-server-fetch'] }, ticks(0.001))).toBe(6)
  })
})
