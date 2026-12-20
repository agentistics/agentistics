/**
 * USO.HARNESS-DESINSTALADO — an assistant with no CLI on this machine, but with a saved account, a
 * stored meter and a registered plan: absent from `plan_limits` (REST and MCP), marked in
 * `/api/accounts`, and all of it back the moment the CLI is installed again.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BillingSettings } from '@agentistics/core'
import { planLimitsTool } from '../../mcp/plan-limits-tool'
import { handleAccountsRequest } from './accounts-web'
import { harnessNotInstalledMessage } from './sessions/spawn-account'
import { createHarnessAccounts, __setHarnessAccountsForTest } from './harness-accounts'
import { __resetPlanLimitsForTest, __setLiveTranscriptPathForTest, __setManagedLookupForTest, __settlePersistForTest, ingestPlanLimits, planLimitsPayload } from './plan-limits'
import { resetHarnessAvailability } from './sessions/harness-available'
import { resetHarnessSpawnability } from './sessions/harness-spawnable'
import { resetHostWhich } from './host-which'

let dir = ''
const saved = { PATH: process.env.PATH, HOME: process.env.HOME, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR }

const install = (bin: string): void => {
  writeFileSync(join(dir, bin), '#!/bin/sh\nexit 0\n')
  chmodSync(join(dir, bin), 0o755)
  forgetPath()
}
// The server notices an install within 15s; a test cannot wait, so it forgets what it looked up.
const forgetPath = (): void => { resetHostWhich(); resetHarnessAvailability() }

beforeEach(() => {
  resetHarnessSpawnability()
  __setManagedLookupForTest(async () => [])
  __setLiveTranscriptPathForTest(async () => null)
  dir = mkdtempSync(join(tmpdir(), 'gone-test-'))
  // Its meters are written in its own folder: the shared default file would hand them to the next test file.
  __resetPlanLimitsForTest(join(dir, 'plan-limits.json'))
  process.env.PATH = dir
  process.env.HOME = dir
  process.env.CLAUDE_CONFIG_DIR = join(dir, 'claude-default-absent')
  __setHarnessAccountsForTest(createHarnessAccounts({ file: join(dir, 'accounts.json'), probe: async () => ({ key: 'kimi-login', label: 'Kimi login' }) }))
  install('claude')
})

afterEach(async () => {
  await __settlePersistForTest()
  __resetPlanLimitsForTest()
  for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v
  forgetPath()
  resetHarnessSpawnability()
  __setManagedLookupForTest(null)
  __setLiveTranscriptPathForTest(null)
  if (dir.includes('gone-test-')) rmSync(dir, { recursive: true, force: true })
})

const billing: BillingSettings = { profiles: { kimi: { periods: [
  { id: 'bp_k', mode: 'subscription', planId: 'other', label: 'Kimi Pro', from: '2020-01-01', price: { amount: 20, currency: 'USD' } },
] } } }

const accounts = async () => {
  const res = await handleAccountsRequest(new Request('http://localhost/api/accounts'), ['claude', 'kimi'])
  return await res.json() as { accounts: { harness: string; installed?: boolean; available: boolean }[]; notInstalled: string[] }
}

test('an uninstalled assistant is in no plan row, is marked in /api/accounts, and comes back on reinstall', async () => {
  const now = Date.now()
  for (const harness of ['claude', 'kimi'] as const) await ingestPlanLimits({
    harness, account: 'default', plan: 'Pro', updatedAt: now, source: 'claude-stream',
    windows: [{ kind: '5h', usedPct: 11, resetsAt: now + 3_600_000 }],
  })

  const gone = await planLimitsPayload(billing, now)
  for (const part of [gone.limits, gone.budgets, gone.hiddenFromAgents, gone.registered, gone.readings, gone.unmeasured ?? []]) {
    expect(part.map(r => r.harness)).not.toContain('kimi')
  }
  expect(gone.budgets.map(b => b.harness)).toEqual(['claude'])
  const tool = planLimitsTool({ kind: 'spec-impl' }, gone)
  expect(tool.budgets.map(b => b.harness)).toEqual(['claude'])
  expect(tool.freeSlotsByHarness).not.toHaveProperty('kimi')
  expect(tool.harnesses.kimi?.spawnable).toBe(false)

  const marked = await accounts()
  expect(marked.notInstalled).toContain('kimi')
  expect(marked.notInstalled).not.toContain('claude')
  expect(marked.accounts.find(a => a.harness === 'kimi')).toMatchObject({ installed: false, available: true })
  expect(marked.accounts.find(a => a.harness === 'claude')).not.toHaveProperty('installed')

  install('kimi')
  const back = await planLimitsPayload(billing, now)
  expect(back.budgets.map(b => b.harness).sort()).toEqual(['claude', 'kimi'])
  expect((await accounts()).accounts.find(a => a.harness === 'kimi')).not.toHaveProperty('installed')
})

const meter = (now: number) => ingestPlanLimits({ harness: 'kimi', account: 'default', updatedAt: now, source: 'claude-stream', windows: [{ kind: '5h', usedPct: 1, resetsAt: now + 3_600_000 }] })

test('a detection that RAN and found no CLI at all means every assistant is uninstalled', async () => {
  const now = Date.now()
  unlinkSync(join(dir, 'claude'))
  forgetPath()
  await meter(now)
  const payload = await planLimitsPayload(billing, now)
  expect(payload.limits).toEqual([])
  expect(payload.budgets).toEqual([])
  expect(payload.registered).toEqual([])
  expect((await accounts()).notInstalled).toEqual(expect.arrayContaining(['claude', 'kimi']))
})

test('a detection that could NOT run hides nothing, says so, and routes to none of them', async () => {
  const now = Date.now()
  await meter(now)
  process.env.PATH = join(dir, 'no-such-bin')
  process.env.HOME = join(dir, 'no-such-home')
  forgetPath()
  const payload = await planLimitsPayload(billing, now)
  expect(payload.limits.map(l => l.harness)).toEqual(['kimi'])
  expect(payload.budgets.length).toBeGreaterThan(0)
  for (const row of [...payload.budgets, ...payload.registered]) expect(row.installUnverified).toBe(true)
  const tool = planLimitsTool({ kind: 'spec-impl' }, payload)
  expect(tool.harnesses.kimi?.spawnable).toBe(false)
  expect(tool.freeSlotsByHarness.kimi ?? 0).toBe(0)
  const listed = await accounts()
  expect(listed.notInstalled).toEqual([])
  expect(listed.accounts.find(a => a.harness === 'kimi')).toMatchObject({ installUnverified: true })
  expect(listed.accounts.find(a => a.harness === 'kimi')).not.toHaveProperty('installed')
})

test('the sign-in path refuses an assistant that is not installed, before any account folder is made', async () => {
  const res = await handleAccountsRequest(new Request('http://localhost/api/accounts/roots', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ harness: 'kimi' }),
  }), ['claude', 'kimi'])
  expect(res.status).toBe(409)
  expect(await res.json()).toMatchObject({ error: 'harness_not_installed' })
})

for (const lang of ['pt', 'en']) test(`sign-in refusals answer in the asked language (${lang})`, async () => {
  const post = (harness: string) => handleAccountsRequest(new Request('http://localhost/api/accounts/roots', {
    method: 'POST', headers: { 'content-type': 'application/json', 'accept-language': lang }, body: JSON.stringify({ harness }),
  }), ['claude', 'kimi'])
  const notInstalled = await post('kimi')
  expect(notInstalled.status).toBe(409)
  const a = await notInstalled.json() as { error: string; message: string }
  expect(a.error).toBe('harness_not_installed')
  expect(a.message).toBe(harnessNotInstalledMessage('kimi', lang as 'pt' | 'en'))
  const unknown = await post('nope')
  expect(unknown.status).toBe(400)
  const b = await unknown.json() as { error: string; message: string }
  expect(b.error).toBe('unknown_harness')
  expect(b.message).toBe(lang === 'pt' ? 'Escolha um assistente válido para entrar na conta.' : 'Choose a valid assistant to sign in to.')
})

for (const lang of ['pt', 'en']) test(`unknown installation refuses sign-in before creating a root (${lang})`, async () => {
  process.env.PATH = join(dir, 'no-such-bin')
  process.env.HOME = join(dir, 'no-such-home')
  forgetPath()
  const base = join(dir, 'roots-must-not-exist')
  let launched = false
  const res = await handleAccountsRequest(new Request('http://localhost/api/accounts/roots', {
    method: 'POST', headers: { 'content-type': 'application/json', 'accept-language': lang }, body: JSON.stringify({ harness: 'kimi' }),
  }), ['kimi'], {}, { base, flagOn: () => true, login: async () => { launched = true; throw new Error('must not launch') } })
  expect(res.status).toBe(409)
  expect(await res.json()).toEqual({ error: 'harness_install_unverified', message: expect.stringContaining(lang === 'pt' ? 'instalação não verificada' : 'install not verified') })
  expect(existsSync(base)).toBe(false)
  expect(launched).toBe(false)
})
