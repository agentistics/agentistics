import { test, expect, beforeAll, afterAll } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { runBackup } from './backup'
import { restoreMetrics } from './restore'
import { excludeFor, omittedSecrets } from './backup-plan'
import { machineKeyRestoreHint, omittedSecretsBlock, CONNECT_COMMAND } from './machine-key-hint'

test('the hint names the verb, in both languages', () => {
  const en = machineKeyRestoreHint({ lang: 'en', cloudConfigured: true, connectedHere: false })
  const pt = machineKeyRestoreHint({ lang: 'pt', cloudConfigured: true, connectedHere: false })
  expect(en).toContain(CONNECT_COMMAND)
  expect(pt).toContain(CONNECT_COMMAND)
})

test('silent unless a Cloud is configured here (Cloud is hidden until launch)', () => {
  expect(machineKeyRestoreHint({ lang: 'en', cloudConfigured: false, connectedHere: false })).toBeNull()
  expect(machineKeyRestoreHint({ lang: 'pt', cloudConfigured: false, connectedHere: false })).toBeNull()
})

test('silent when this machine is already connected', () => {
  expect(machineKeyRestoreHint({ lang: 'en', cloudConfigured: true, connectedHere: true })).toBeNull()
})

test('every machine-key path is a secret with a stated why that says it is tied to this computer', () => {
  const paths = [
    '.agentistics/cloud-identity.machine.sealed', '.agentistics/cloud-credential.machine.sealed',
    '.agentistics/cloud-audit.machine.sealed', '.agentistics/cloud-audit.machine.sealed.tmp',
    '.agentistics/cloud-credential.machine.sealed.tmp', '.agentistics/vault/cloud-machine/meta.json',
    '.agentistics/vault/cloud-machine/migrate.json', '.agentistics/vault/cloud-machine/dek.dpapi',
  ]
  for (const p of paths) {
    const r = excludeFor(p)
    expect(r?.reason, p).toBe('secret')
    expect(r?.restoreWith ?? '', p).not.toBe('')
    expect(r?.why ?? '', p).toMatch(/THIS computer/)
  }
  expect(omittedSecrets().some(r => r.pattern === '.agentistics/vault/cloud-machine/')).toBe(true)
})

describe_restore()

function describe_restore(): void {
  let oldHome = '', newHome = '', dest = '', records = ''
  beforeAll(() => {
    oldHome = mkdtempSync(join(tmpdir(), 'agentistics-mk-old-'))
    newHome = mkdtempSync(join(tmpdir(), 'agentistics-mk-new-'))
    dest = mkdtempSync(join(tmpdir(), 'agentistics-mk-arch-'))
    records = join(mkdtempSync(join(tmpdir(), 'agentistics-mk-rec-')), 'backups.jsonl')
    mkdirSync(join(oldHome, '.agentistics/sessions/claude'), { recursive: true })
    mkdirSync(join(oldHome, '.agentistics/vault/cloud-machine'), { recursive: true })
    mkdirSync(join(oldHome, '.claude'), { recursive: true })
    writeFileSync(join(oldHome, '.agentistics/sessions/claude/a.json'), JSON.stringify({ session_id: 'a', project_path: `${oldHome}/p` }))
    writeFileSync(join(oldHome, '.claude/stats-cache.json'), '{"totalCostUSD":7}')
    writeFileSync(join(oldHome, '.agentistics/cloud-credential.machine.sealed'), 'sealed-by-the-old-computer')
    writeFileSync(join(oldHome, '.agentistics/cloud-audit.machine.sealed.tmp'), 'half')
    writeFileSync(join(oldHome, '.agentistics/vault/cloud-machine/meta.json'), '{"v":1}')
    writeFileSync(join(oldHome, '.agentistics/vault/cloud-machine/migrate.json'), '{"v":1}')
  })
  afterAll(() => { for (const d of [oldHome, newHome, dest, dirname(records)]) rmSync(d, { recursive: true, force: true }) })

  test('a restore on a machine without the key carries no machine-key file and loses nothing else', async () => {
    const b = await runBackup({
      homeDir: oldHome, destDir: dest, layers: ['metrics'], harnesses: ['claude'],
      repos: [], agentopVersion: 'test', hostname: 'old', recordFile: records,
    })
    if (!b.ok) throw new Error(b.reason)
    const r = await restoreMetrics({ archive: b.record.path, homeDir: newHome, onLine: () => {} })
    expect(r.ok).toBe(true)
    // nothing else lost
    expect(readFileSync(join(newHome, '.agentistics/sessions/claude/a.json'), 'utf8')).toContain('"session_id":"a"')
    expect(readFileSync(join(newHome, '.agentistics/archive/stats-cache/stats-cache.json'), 'utf8')).toContain('7')
    // no machine-key file travelled
    expect(existsSync(join(newHome, '.agentistics/cloud-credential.machine.sealed'))).toBe(false)
    expect(existsSync(join(newHome, '.agentistics/cloud-audit.machine.sealed.tmp'))).toBe(false)
    expect(existsSync(join(newHome, '.agentistics/vault/cloud-machine'))).toBe(false)
    // and the restoring machine, with a Cloud configured and no connection, is told what to do
    const connectedHere = existsSync(join(newHome, '.agentistics/cloud-credential.machine.sealed'))
    expect(machineKeyRestoreHint({ lang: 'en', cloudConfigured: true, connectedHere })).toContain('agentop cloud login')
  })
}

test('without a Cloud URL the restore block never says "cloud" (EN and PT, real manifest rows)', async () => {
  const { cliStrings } = await import('../cli-i18n')
  const rows = omittedSecrets().map(r => ({ path: r.pattern, restoreWith: r.restoreWith ?? '' }))
  for (const lang of ['en', 'pt'] as const) {
    const lines = omittedSecretsBlock({ header: cliStrings(lang).backupSecretsOmitted, rows, lang, cloudConfigured: false, connectedHere: false })
    expect(lines.join('\n')).not.toMatch(/cloud/i)
    expect(lines.length).toBeGreaterThan(1)
  }
})

test('with a Cloud URL the rows and the hint are listed', () => {
  const rows = omittedSecrets().map(r => ({ path: r.pattern, restoreWith: r.restoreWith ?? '' }))
  const text = omittedSecretsBlock({ header: 'h', rows, lang: 'en', cloudConfigured: true, connectedHere: false }).join('\n')
  expect(text).toMatch(/agentop cloud login/)
  expect(text).toContain('agentop cloud login')
})
