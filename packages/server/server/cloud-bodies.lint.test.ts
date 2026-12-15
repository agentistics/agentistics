import { expect, test } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { TALKS_TO_CLOUD, readsUnbounded } from './cloud/capped-lint-rules.testing'

/**
 * `cloud/capped-body.lint.test.ts` covers cloud/**. This one covers every OTHER server module that talks to the Cloud
 * (imports a cloud/ module, `@agentistics/contract` or `MachineClient`): such a file may not read a response body with a
 * bare `.json()` / `.text()` / `.arrayBuffer()` / `.bytes()` / `.blob()` / `.formData()` — it goes through
 * `cloud/capped-body.ts`, so a Cloud that answers with megabytes is refused before anything is parsed.
 */
const ROOT = import.meta.dir
const BARE = { test: readsUnbounded }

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

/**
 * Two files only DELEGATE to cloud/** (dynamic import of an op handler) and read loopback / request bodies of their own; they
 * hold no Cloud client and no Cloud response. Pinned: if one starts holding either, it leaves this list and is linted.
 */
const DELEGATORS = ['cli-start.ts', 'index.ts']

test('the delegators hold no Cloud client, no Cloud fetch and no contract import', () => {
  for (const f of DELEGATORS) {
    const src = strip(readFileSync(join(ROOT, f), 'utf8'))
    expect(/\bMachineClient\b|\bcloudFetch\b|@agentistics\/contract/.test(src)).toBe(false)
  }
})

test('no Cloud-facing module outside cloud/** reads a response body except through capped-body.ts', () => {
  const offenders = cloudFiles.filter((f) => !DELEGATORS.includes(rel(f))).filter((f) => BARE.test(strip(readFileSync(f, 'utf8')))).map(rel)
  expect(offenders).toEqual([])
})

test('the lint itself sees a violation (positive control, res.bytes() included)', () => {
  for (const read of ['res.json()', 'res.bytes()', 'res.blob()', 'res.formData()', 'res.arrayBuffer()', 'res.text()']) {
    expect(BARE.test(strip(`const v = await ${read}`))).toBe(true)
  }
  expect(BARE.test(strip('// res.bytes() in a comment'))).toBe(false)
  expect(TALKS_TO_CLOUD.test("import { x } from '../cloud/client'")).toBe(true)
  expect(TALKS_TO_CLOUD.test("import { PATHS } from '@agentistics/contract'")).toBe(true)
  // The dynamic import, a contract subpath and the escapes a plain `.json()` grep misses.
  expect(TALKS_TO_CLOUD.test("const m = await import('../cloud/client')")).toBe(true)
  expect(TALKS_TO_CLOUD.test("import { X } from '@agentistics/contract/board'")).toBe(true)
  for (const read of ['const { json } = res', "await res['json']()", 'Bun.readableStreamToText(res.body)', 'Bun.readableStreamToArrayBuffer(res.body)', 'res.body.getReader()']) {
    expect(BARE.test(strip(read))).toBe(true)
  }
})
