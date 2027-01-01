import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { Glob } from 'bun'

const SRC = join(import.meta.dir, '..')

test('web code never calls randomUUID directly: it is missing over plain http (use lib/uid)', () => {
  const offenders: string[] = []
  for (const file of new Glob('**/*.{ts,tsx}').scanSync({ cwd: SRC, absolute: true })) {
    const path = relative(SRC, file)
    if (path === join('lib', 'uid.ts') || /\.test\.tsx?$/.test(path)) continue
    readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      if (/\brandomUUID\s*(\?\.)?\(/.test(line)) offenders.push(`${path}:${i + 1}`)
    })
  }
  expect(offenders).toEqual([])
})
