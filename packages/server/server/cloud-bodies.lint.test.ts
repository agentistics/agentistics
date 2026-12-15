import { expect, test } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

/**
 * `cloud/capped-body.lint.test.ts` covers cloud/**. This one covers every OTHER server module that talks to the Cloud
 * (imports a cloud/ module, `@agentistics/contract` or `MachineClient`): such a file may not read a response body with a
 * bare `.json()` / `.text()` / `.arrayBuffer()` / `.bytes()` / `.blob()` / `.formData()` — it goes through
 * `cloud/capped-body.ts`, so a Cloud that answers with megabytes is refused before anything is parsed.
 */
const ROOT = import.meta.dir
const BARE = /\.(json|text|arrayBuffer|bytes|blob|formData)\s*\(\s*\)/
const TALKS_TO_CLOUD = /from\s+['"](?:\.\.?\/)+cloud\/|from\s+['"]@agentistics\/contract['"]|\bMachineClient\b/

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    if (statSync(p).isDirectory()) return n === 'cloud' || n === 'node_modules' ? [] : sources(p)
    return /\.ts$/.test(n) && !/\.(test|testing|generated)\.ts$/.test(n) ? [p] : []
  })
}

const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
const rel = (f: string) => f.slice(ROOT.length + 1)

const cloudFiles = sources(ROOT).filter((f) => TALKS_TO_CLOUD.test(strip(readFileSync(f, 'utf8'))))

test('the scan sees the Cloud-facing modules it is meant to guard', () => {
  const names = cloudFiles.map(rel)
  for (const must of ['board-sync/transport.ts', 'vault/grants.ts', 'vault/ops.ts']) expect(names).toContain(must)
})

test('no Cloud-facing module outside cloud/** reads a response body except through capped-body.ts', () => {
  const offenders = cloudFiles.filter((f) => BARE.test(strip(readFileSync(f, 'utf8')))).map(rel)
  expect(offenders).toEqual([])
})

test('the lint itself sees a violation (positive control, res.bytes() included)', () => {
  for (const read of ['res.json()', 'res.bytes()', 'res.blob()', 'res.formData()', 'res.arrayBuffer()', 'res.text()']) {
    expect(BARE.test(strip(`const v = await ${read}`))).toBe(true)
  }
  expect(BARE.test(strip('// res.bytes() in a comment'))).toBe(false)
  expect(TALKS_TO_CLOUD.test("import { x } from '../cloud/client'")).toBe(true)
  expect(TALKS_TO_CLOUD.test("import { PATHS } from '@agentistics/contract'")).toBe(true)
})
