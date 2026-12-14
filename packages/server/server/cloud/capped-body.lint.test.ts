import { expect, test } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Every body read of a response under cloud/** goes through capped-body.ts. A bare `.json()` / `.text()` /
 * `.arrayBuffer()` / `.blob()` buffers whatever the Cloud sends, whole, before anything can refuse it.
 */
const ROOT = import.meta.dir
const READER = 'capped-body.ts'
const BARE = /\.(json|text|arrayBuffer|bytes|blob|formData)\s*\(\s*\)/

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    if (statSync(p).isDirectory()) return sources(p)
    return /\.ts$/.test(n) && !/\.(test|testing)\.ts$/.test(n) && n !== READER ? [p] : []
  })
}

const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

test('no module under cloud/** reads a response body except through capped-body.ts', () => {
  const offenders = sources(ROOT).filter((f) => BARE.test(strip(readFileSync(f, 'utf8')))).map((f) => f.slice(ROOT.length + 1))
  expect(offenders).toEqual([])
})

test('the lint itself sees a violation (positive control)', () => {
  expect(BARE.test(strip('const v = await res.json().catch(() => ({}))'))).toBe(true)
  expect(BARE.test(strip('// res.json() in a comment'))).toBe(false)
  for (const read of ['res.bytes()', 'res.blob()', 'res.formData()', 'res.arrayBuffer()', 'res.text()']) {
    expect(BARE.test(strip(`const v = await ${read}`))).toBe(true)
  }
})
