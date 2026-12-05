/**
 * agentistics-request.lint.test.ts — every non-browser client of this API sends `X-Agentistics-Request: 1`
 * on a state-changing call (spec 2026-11-30 §6.1, slice S8). Without it the server's body rule answers a
 * bodiless write or a multipart upload with 415, so a client that forgets the header breaks silently the
 * day it first sends one. A grep over the clients' own source, the shape `tokens.lint.test.ts` uses.
 */
import { describe, expect, it } from 'bun:test'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const PACKAGES = join(import.meta.dir, '../..')
const read = (p: string) => readFileSync(join(PACKAGES, p), 'utf8')

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p)
  }
  return out
}

const HEADER = /X-Agentistics-Request|withAgentisticsRequest/

/** Every `fetch(` aimed at this machine's agentistics port whose init names a writing method. */
export function unmarkedLocalWrites(src: string): string[] {
  const out: string[] = []
  const marks = [...src.matchAll(/\bfetch\(\s*`http:\/\/(?:127\.0\.0\.1|localhost):\$\{[^}]+\}/g)]
  marks.forEach((m, i) => {
    const next = marks[i + 1]
    const window = src.slice(m.index!, Math.min(m.index! + 500, next ? next.index! : src.length))
    if (!/method:\s*['"`](POST|PUT|PATCH|DELETE)['"`]/.test(window)) return
    if (!HEADER.test(window)) out.push(window.split('\n')[0]!.trim())
  })
  return out
}

describe('the S8 header in every client', () => {
  it('the scanner finds an unmarked write and passes a marked one', () => {
    expect(unmarkedLocalWrites("await fetch(`http://127.0.0.1:${PORT}/api/x`, { method: 'POST', body: '{}' })")).toHaveLength(1)
    expect(unmarkedLocalWrites("await fetch(`http://127.0.0.1:${PORT}/api/x`, { method: 'DELETE', headers: { 'X-Agentistics-Request': '1' } })")).toEqual([])
    expect(unmarkedLocalWrites("await fetch(`http://localhost:${PORT}/api/health`)")).toEqual([])
  })

  it('the agentop CLI: every write to the local service carries it', () => {
    const offenders: string[] = []
    for (const file of walk(join(PACKAGES, 'server/server'))) {
      for (const hit of unmarkedLocalWrites(readFileSync(file, 'utf8'))) offenders.push(`${file.slice(PACKAGES.length + 1)}: ${hit}`)
    }
    expect(offenders).toEqual([])
    // The settings helper takes a caller's init, so it cannot be read off a literal method.
    expect(read('server/server/cli-start.ts')).toContain('fetch(`http://127.0.0.1:${PORT}${path}`, withAgentisticsRequest({ ...init')
  })

  it('the MCP bridge: every call to the API goes through apiFetch, which adds it', () => {
    const src = read('mcp/agentistics-mcp.ts')
    expect(src).toContain('const apiFetch = (url: string, init?: RequestInit): Promise<Response> => fetch(url, withAgentisticsRequest(init));')
    expect(src.match(/(?<![\w.])fetch\(`\$\{API\}/g) ?? []).toEqual([])
    expect(read('mcp/engine-tools.ts')).toMatch(/withAgentisticsRequest\(\{ method: "POST"/)
  })

  it('the VS Code extension host: its one writer carries it', () => {
    const src = read('vscode/src/api.ts')
    const post = src.slice(src.indexOf('private async post('), src.indexOf('private async post(') + 600)
    expect(post).toContain("'X-Agentistics-Request': '1'")
  })

  it('the web app: every multipart upload carries it (defence for browsers without Sec-Fetch-Site)', () => {
    const offenders: string[] = []
    for (const file of walk(join(PACKAGES, 'web/src'))) {
      const src = readFileSync(file, 'utf8')
      for (const m of src.matchAll(/fetch\(`\/api\/(?:fleet\/attach|tasks\/[^`]*\/files)[^`]*`,\s*\{[^}]*\}/g)) {
        if (!HEADER.test(m[0])) offenders.push(`${file.slice(PACKAGES.length + 1)}: ${m[0]}`)
      }
    }
    expect(offenders).toEqual([])
  })
})
