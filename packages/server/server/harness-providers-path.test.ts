import { afterEach, expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EngineHarnessProviders } from '@agentistics/engine-api'
import { handleHarnessProvidersRequest } from './harness-providers-web'
import { hermesManagedDir } from './sessions/harness-install-plan'
import { adoptUserBinOnPath } from './sessions/user-path'

const before = { HOME: process.env.HOME, PATH: process.env.PATH }
let home = ''
afterEach(() => {
  process.env.HOME = before.HOME
  process.env.PATH = before.PATH
  if (home) rmSync(home, { recursive: true, force: true })
})

/** The engine runs `hermes` by name, exactly like this. */
const runsHermes = () => new Promise<boolean>(resolve => {
  try {
    const child = spawn('hermes', ['config', 'set', 'model.default', 'm1'], { stdio: 'ignore' })
    child.once('error', () => resolve(false))
    child.once('exit', code => resolve(code === 0))
  } catch { resolve(false) }
})

test('D2: a Hermes installed after the server started is on the PATH when its model is saved (no restart)', async () => {
  home = mkdtempSync(join(tmpdir(), 'agx-hp-path-'))
  process.env.HOME = home
  process.env.PATH = '/usr/bin:/bin'
  expect(await runsHermes()).toBe(false) // the server is already up and cannot see it

  // …now the person installs Hermes from the screen: agentistics' own folder, which no shell file names.
  const bin = join(hermesManagedDir(home), 'bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, 'hermes'), '#!/bin/sh\nexit 0\n')
  chmodSync(join(bin, 'hermes'), 0o755)

  let accepted: boolean | null = null
  const hp = {
    setModels: async () => {
      accepted = await runsHermes()
      return accepted
        ? { ok: true, value: {} }
        : { ok: false, code: 'write-failed', sentence: { en: 'Hermes did not accept the model setting.', pt: 'O Hermes não aceitou a configuração do modelo.' } }
    },
  } as unknown as EngineHarnessProviders
  const res = await handleHarnessProvidersRequest(
    new Request('http://localhost/api/harness-providers/set-models', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ connectionId: 'custom:x', harness: 'hermes', enabled: null, default: 'm1' }),
    }),
    { hp, adoptPath: adoptUserBinOnPath, verifySession: async () => null, resolveRef: async () => ({ ok: false, code: 'none' }), audit: () => {}, ip: '127.0.0.1' },
  )
  expect(accepted as boolean | null).toBe(true)
  expect(res.status).toBe(200)
})

test('D2: the real route hands the PATH adoption to the handler', () => {
  const index = readFileSync(join(import.meta.dir, 'index.ts'), 'utf8')
  const call = index.slice(index.indexOf('return handleHarnessProvidersRequest(req, {'))
  expect(call.slice(0, call.indexOf('})'))).toContain('adoptPath: adoptUserBinOnPath,')
})
