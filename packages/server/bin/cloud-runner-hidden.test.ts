/**
 * `agentop cloud-runner` is a HIDDEN verb: in no help, no release note, no screen. The dispatcher knows it; nothing a person reads does.
 */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const CLI = join(import.meta.dir, 'cli.ts')
const SOURCE = readFileSync(CLI, 'utf8')

async function run(args: string[], env: Record<string, string> = {}) {
  const p = Bun.spawn([process.execPath, 'run', CLI, ...args], { env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '/tmp', ...env }, stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' })
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()])
  return { code: await p.exited, out, err }
}

describe('agentop cloud-runner stays hidden', () => {
  test('the HELP text in the source never names it', () => {
    const start = SOURCE.indexOf('const HELP = `')
    const end = SOURCE.indexOf('`.trim()', start)
    expect(start).toBeGreaterThan(0)
    expect(SOURCE.slice(start, end)).not.toMatch(/cloud-runner|remote runner/i)
  })
  test('`agentop --help` as it really prints does not list it', async () => {
    const r = await run(['--help'])
    expect(r.code).toBe(0)
    expect(r.out).toContain('Usage: agentop')
    expect(r.out).not.toMatch(/cloud-runner/i)
  }, 60_000)
  test('with no lease it answers a usage error on stderr, not the help, and exits 2', async () => {
    const r = await run(['cloud-runner'], { AGX_LEASE_FILE: '/nonexistent/lease' })
    expect(r.code).toBe(2)
    expect(r.out).not.toContain('Usage: agentop')
    expect(r.err).toContain('cloud-runner')
  }, 60_000)
})
