import { test, expect, beforeAll, afterAll } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { runBackup } from './backup'

// WIRING test: runs the REAL CLI (`bin/cli.ts restore <archive>`) in an empty HOME, so the gate in
// cli-backup.ts (`resolveCloudUrl(...).ok` -> omittedSecretsBlock) is what is under test, not the pure helper.
const CLI = join(import.meta.dir, '../../bin/cli.ts')

let oldHome = '', dest = '', records = '', archive = ''
const homes: string[] = []

beforeAll(async () => {
  oldHome = mkdtempSync(join(tmpdir(), 'agentistics-gate-old-'))
  dest = mkdtempSync(join(tmpdir(), 'agentistics-gate-arch-'))
  records = join(mkdtempSync(join(tmpdir(), 'agentistics-gate-rec-')), 'backups.jsonl')
  mkdirSync(join(oldHome, '.agentistics/sessions/claude'), { recursive: true })
  mkdirSync(join(oldHome, '.claude'), { recursive: true })
  writeFileSync(join(oldHome, '.agentistics/sessions/claude/a.json'), JSON.stringify({ session_id: 'a', project_path: `${oldHome}/p` }))
  writeFileSync(join(oldHome, '.claude/stats-cache.json'), '{"totalCostUSD":7}')
  const b = await runBackup({ homeDir: oldHome, destDir: dest, layers: ['metrics'], harnesses: ['claude'], repos: [], agentopVersion: 'test', hostname: 'old', recordFile: records })
  if (!b.ok) throw new Error(b.reason)
  archive = b.record.path
})
afterAll(() => { for (const d of [oldHome, dest, dirname(records), ...homes]) rmSync(d, { recursive: true, force: true }) })

async function restoreInEmptyHome(cloudUrl?: string): Promise<{ out: string; code: number }> {
  const home = mkdtempSync(join(tmpdir(), 'agentistics-gate-new-'))
  homes.push(home)
  const env: Record<string, string> = { PATH: process.env.PATH ?? '', HOME: home, LANG: 'en_US.UTF-8' }
  if (cloudUrl) env.AGENTISTICS_CLOUD_URL = cloudUrl
  const p = Bun.spawn([process.execPath, CLI, 'restore', archive], { env, stdout: 'pipe', stderr: 'pipe', cwd: home })
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()])
  return { out: out + err, code: await p.exited }
}

test('restore in an empty HOME with no Cloud URL never prints "cloud"', async () => {
  const { out, code } = await restoreInEmptyHome()
  expect(out).toContain('These were NOT in the backup')
  expect(out, out).not.toMatch(/cloud/i)
  expect(code).toBe(0)
}, 60000)

test('restore with a Cloud URL lists the Cloud rows and prints the hint with the real command', async () => {
  const { out } = await restoreInEmptyHome('https://cloud.example.invalid')
  expect(out).toMatch(/cloud-credential/)
  expect(out).toContain('tied to the computer it was made on')
  expect(out).toContain('agentop cloud login')
}, 60000)
