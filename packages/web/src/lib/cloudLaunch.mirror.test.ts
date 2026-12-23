import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// The web constant and the server/TUI mirror are one decision: flipping only one would show the Cloud on a
// surface the owner has not launched it on (owner order, 2026-12-17).
const read = (p: string) => readFileSync(join(import.meta.dir, p), 'utf8')
const flag = (src: string) => /const CLOUD_LAUNCHED = (true|false)/.exec(src)?.[1]

test('the web flag and the server flag are both off, and move together', () => {
  const web = flag(read('./cloudLaunch.ts'))
  const server = flag(read('../../../server/server/cloud/launch.ts'))
  expect(web).toBe('false')
  expect(server).toBe(web)
})
