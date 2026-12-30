import { describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gitTestEnv } from './gitTestEnv'

/**
 * A `bun build --compile` binary loads `.env` and `bunfig.toml` from whatever directory it is
 * STARTED in, unless it is compiled with these flags off. A shipped `agentop` would then take
 * environment keys, and a `preload` script, from the user's current folder.
 *
 * Nothing fails when a new compile step forgets them, so the guard is a grep over every tracked
 * build file. Markdown, tests (their fixtures are not shipped) and comment lines are not read.
 */

const ROOT = join(import.meta.dir, '..', '..', '..')
const FLAGS = ['--no-compile-autoload-dotenv', '--no-compile-autoload-bunfig']

const SCANNED = /(\.(ya?ml|json|sh|ps1|toml|[cm]?[jt]sx?)|(^|\/)(Dockerfile[^/]*|Makefile))$/
const SKIPPED = /(\.test\.[cm]?[jt]sx?$|\.fixture\.|^docs\/)/

/** `bun build … --compile` as a shell command, or `'build', '--compile'` as an argv array. */
function isCompile(command: string): boolean {
  return (/\bbun\s+build\s/.test(command) && /--compile(?![\w-])/.test(command))
    || /['"]build['"]\s*,\s*['"]--compile['"]/.test(command)
}

/** The compile commands of one file, with `\` continuations joined and chains split. */
function compileCommands(src: string): string[] {
  return src
    .replace(/\\\r?\n/g, ' ')
    .split('\n')
    .filter((line) => !/^\s*(#|\/\/|\/?\*)/.test(line))
    .flatMap((line) => line.split(/&&|\|\||;/))
    .filter(isCompile)
    .map((command) => command.trim())
}

function found(): { rel: string; command: string }[] {
  return execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, env: gitTestEnv(), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0')
    .filter((rel) => SCANNED.test(rel) && !SKIPPED.test(rel) && existsSync(join(ROOT, rel)))
    .flatMap((rel) => compileCommands(readFileSync(join(ROOT, rel), 'utf8')).map((command) => ({ rel, command })))
}

describe('compiled binaries do not load .env or bunfig.toml from the working directory', () => {
  it('recognises the forms it polices', () => {
    expect(compileCommands('RUN x; \\\n  bun build --minify \\\n  --compile cli.ts')).toHaveLength(1)
    expect(compileCommands(`spawn(bun, ['build', '--compile', entry])`)).toHaveLength(1)
    expect(compileCommands('# bun build --compile cli.ts\n * `bun build --compile` resolves')).toEqual([])
  })

  it('finds the compile steps it is meant to police', () => {
    const files = new Set(found().map((f) => f.rel))
    for (const rel of [
      '.github/workflows/release.yml',
      '.github/workflows/install-e2e.yml',
      'Dockerfile',
      'package.json',
      'packages/server/package.json',
    ]) expect(files).toContain(rel)
  })

  it('every compile passes both flags', () => {
    const offenders = found()
      .filter(({ command }) => !FLAGS.every((flag) => command.includes(flag)))
      .map(({ rel, command }) => `${rel}  ${command}`)
    expect(offenders, `add ${FLAGS.join(' ')} to:\n${offenders.join('\n')}`).toEqual([])
  })
})
