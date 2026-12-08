import { afterAll, describe, expect, test } from 'bun:test'
import { chmodSync, closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UPGRADE_WAIT_MS } from '../../web/src/lib/appReload'
import {
  PROBE_AFTER_SWAP_LIMITS_MS, PROBE_AFTER_SWAP_WAITS_MS, PROBE_LIMITS_MS, PROBE_TOTAL_MAX_MS, PROBE_WAITS_MS,
  probeFailureReason, probeWorstCaseMs,
} from './upgrade-progress'
import { MIN_BINARY_BYTES, checkBinaryVersionOutput, installDownloadedBinary, probeBinary, type ProbeOptions } from './upgrade'
import { cliStrings } from './cli-i18n'

const dir = mkdtempSync(join(tmpdir(), 'agentistics-probe-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

let n = 0
function fake(script: string): string {
  const path = join(dir, `bin-${++n}`)
  writeFileSync(path, `#!/bin/sh\n${script}\n`)
  chmodSync(path, 0o755)
  return path
}

const check = (out: string) => checkBinaryVersionOutput(out, '9.9.9')
const OK = 'echo "agentop v9.9.9"'

async function probe(bin: string, opts: ProbeOptions = {}) {
  const log: string[] = []
  const result = await probeBinary(bin, check, { limitsMs: [5_000, 5_000, 5_000], waitsMs: [10, 10], log: l => log.push(l), ...opts })
  return { result, log }
}

const reasonOf = async (bin: string, opts: ProbeOptions = {}) => {
  const { result } = await probe(bin, opts)
  if (result.ok) throw new Error('expected a failure')
  return { reason: probeFailureReason(result, '9.9.9'), result }
}

describe.skipIf(process.platform === 'win32')('probeBinary', () => {
  test('a binary that identifies itself passes on the first run, with no log', async () => {
    const { result, log } = await probe(fake(OK))
    expect(result).toEqual({ ok: true, found: '9.9.9', attempts: 1 })
    expect(log).toEqual([])
  })

  test('the binary is asked offline', async () => {
    const { result } = await probe(fake(`[ "$AGENTISTICS_NO_UPDATE_CHECK" = 1 ] && ${OK}`))
    expect(result.ok).toBe(true)
  })

  // Linux refuses to execute a file somebody still has open for writing.
  test.skipIf(process.platform !== 'linux')('busy file, then ok: the same file is asked again', async () => {
    const bin = fake(OK)
    let fd: number | null = openSync(bin, 'r+')
    const { result, log } = await probe(bin, { sleep: async () => { if (fd !== null) { closeSync(fd); fd = null } } })
    expect(result).toEqual({ ok: true, found: '9.9.9', attempts: 2 })
    expect(log).toHaveLength(1)
    expect(log[0]).toContain('ETXTBSY')
  })

  test('slow, then ok: a run past the limit is killed and asked again', async () => {
    const marker = join(dir, 'ran-once')
    const bin = fake(`[ -f ${marker} ] || { : > ${marker}; exec sleep 30; }\n${OK}`)
    const { result, log } = await probe(bin, { limitsMs: [300, 5_000] })
    expect(result).toEqual({ ok: true, found: '9.9.9', attempts: 2 })
    expect(log[0]).toContain('no answer within 0.3 s')
  })

  test('non-zero exit: the code and the last stderr line are kept', async () => {
    const { reason, result } = await reasonOf(fake('echo first >&2; echo "error: cannot load" >&2; exit 3'))
    expect(result.attempts).toBe(3)
    expect(reason).toBe('new version check failed [exit]: exit code 3; last error line: error: cannot load (3 attempts)')
  })

  test('killed by a signal: the signal is named', async () => {
    const { reason } = await reasonOf(fake('kill -9 $$'))
    expect(reason).toContain('[signal]: stopped by SIGKILL')
  })

  test('a version line does not count when the run failed', async () => {
    const { result } = await probe(fake(`${OK}; exit 1`))
    expect(result.ok).toBe(false)
  })

  test('wrong version: refused at once, never asked twice', async () => {
    const { reason, result } = await reasonOf(fake('echo "agentop v1.0.0"'))
    expect(result.attempts).toBe(1)
    expect(reason).toBe('new version check failed [version]: it reports v1.0.0, expected v9.9.9')
  })

  test('exit 0 with no version line', async () => {
    const { reason } = await reasonOf(fake('true'))
    expect(reason).toContain('[silent]: exit code 0 without a version line')
  })

  test('a file that cannot be started names the error code', async () => {
    const { reason } = await reasonOf(join(dir, 'is-not-there'))
    expect(reason).toContain('[spawn]: could not start (ENOENT)')
  })

  test('no recorded reason reads as a download failure', async () => {
    for (const script of ['exit 1', 'kill -9 $$', 'true', 'echo "agentop v1.0.0"']) {
      expect((await reasonOf(fake(script))).reason).not.toMatch(/download/i)
    }
  })

  test('the first run gets the longest limit and BOTH rounds together fit the total bound', () => {
    expect(PROBE_LIMITS_MS[0]).toBeGreaterThan(Math.max(...PROBE_LIMITS_MS.slice(1), ...PROBE_AFTER_SWAP_LIMITS_MS))
    const total = probeWorstCaseMs(PROBE_LIMITS_MS, PROBE_WAITS_MS)
      + probeWorstCaseMs(PROBE_AFTER_SWAP_LIMITS_MS, PROBE_AFTER_SWAP_WAITS_MS)
    expect(total).toBeLessThanOrEqual(PROBE_TOTAL_MAX_MS)
    expect(PROBE_TOTAL_MAX_MS).toBeLessThanOrEqual(150_000)
    expect(PROBE_TOTAL_MAX_MS).toBeLessThan(UPGRADE_WAIT_MS)
  })

  test('the installer gives the check after the swap its own, shorter schedule', () => {
    const src = readFileSync(join(import.meta.dir, 'upgrade.ts'), 'utf8')
    expect(src).toContain('identify(currentBin, { limitsMs: PROBE_AFTER_SWAP_LIMITS_MS, waitsMs: PROBE_AFTER_SWAP_WAITS_MS })')
    expect(src).toContain('identify(tmpPath)')
  })
})

describe('agentop --version', () => {
  const cli = join(import.meta.dir, '..', 'bin', 'cli.ts')
  const version = async (env: Record<string, string>, ...flags: string[]) => {
    const p = Bun.spawn([process.execPath, cli, '--version', ...flags], {
      stdout: 'pipe', stderr: 'ignore', env: { ...process.env, ...env },
    })
    const out = await new Response(p.stdout).text()
    expect(await p.exited).toBe(0)
    return out.trim().split('\n')
  }

  test('asked by an updater (offline, piped) it prints the version alone and loads no engine', async () => {
    const lines = await version({ AGENTISTICS_NO_UPDATE_CHECK: '1' })
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/^agentop v\d+\.\d+\.\d+$/)
  }, 30_000)

  test('--engine asks for the engine line even offline and piped', async () => {
    const lines = await version({ AGENTISTICS_NO_UPDATE_CHECK: '1' }, '--engine')
    expect(lines).toHaveLength(2)
    expect(lines[1]).toMatch(/^engine[ :]/)
  }, 60_000)
})

describe.skipIf(process.platform !== 'linux')('installDownloadedBinary', () => {
  test('a binary that does not identify itself is never installed', async () => {
    const current = join(dir, 'agentop')
    writeFileSync(current, 'the working binary')
    // Passes the byte gate (ELF magic, big enough) and cannot be executed.
    const bytes = new Uint8Array(MIN_BINARY_BYTES + 1)
    bytes.set([0x7f, 0x45, 0x4c, 0x46])
    const out = await installDownloadedBinary(bytes, current, '9.9.9', cliStrings('en'), { limitsMs: [5_000], log: () => {} })
    expect(out.ok).toBe(false)
    expect(out.reason).toContain('new version check failed [')
    expect(readFileSync(current, 'utf8')).toBe('the working binary')
    expect(existsSync(`${current}.bak`)).toBe(false)
  })
})
