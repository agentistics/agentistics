/** Mutation controls for the missing-logo request storm, run only inside an agentop throwaway. */
import { expect, test } from 'bun:test'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const repo = resolve(import.meta.dir, '../../..')
const server = 'packages/server/server/'
const web = 'packages/web/src/pages/settings/harnessProviders/'
const mutants = [
  { name: 'exempt all logo misses', file: server + 'logo-cache.ts', from: 'logoCache.has(rawId.toLowerCase()) || logoMissTtlMs(rawId) > 0', to: 'true', target: server + 'rate-limit.test.ts', pattern: '700 unique misses' },
  { name: 'drop missing-logo Cache-Control', file: server + 'harness-providers-web.ts', from: "'Cache-Control': `public, max-age=${Math.floor(ttlMs / 1000)}`", to: "'X-Mutant': 'no-cache-header'", target: server + 'harness-providers-web.test.ts', pattern: 'caches fresh and known-missing' },
  { name: 'retry failed logo on remount', file: web + 'hpParts.tsx', from: ' || failedLogoUrls.has(logo)', to: '', target: web + 'ProviderLogo.dom.test.tsx', pattern: 'remounts' },
]

for (const mutant of mutants) test(`kills mutant: ${mutant.name}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'logo-mutant-'))
  try {
    // Copy only the route dependencies and UI components, excluding installed/generated assets.
    cpSync(join(repo, 'packages'), join(root, 'packages'), { recursive: true, filter: p => !p.split('/').some(s => ['node_modules', 'dist', 'target', '.git'].includes(s)) })
    for (const f of ['package.json', 'tsconfig.json', 'bunfig.toml']) cpSync(join(repo, f), join(root, f))
    cpSync(join(repo, 'scripts'), join(root, 'scripts'), { recursive: true })
    symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'), 'dir')
    // The official build's engine slot imports <repo>/.engine; a copy without it cannot resolve engine/load.
    if (existsSync(join(repo, '.engine'))) symlinkSync(join(repo, '.engine'), join(root, '.engine'), 'dir')
    symlinkSync(join(repo, 'packages/web/node_modules'), join(root, 'packages/web/node_modules'), 'dir')
    const path = join(root, mutant.file)
    const src = readFileSync(path, 'utf8')
    expect(src.includes(mutant.from)).toBe(true)
    writeFileSync(path, src.replace(mutant.from, mutant.to))
    const child = Bun.spawn([process.execPath, 'test', mutant.target, '--test-name-pattern', mutant.pattern], { cwd: root, stdout: 'pipe', stderr: 'pipe' })
    const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
    const output = out + err
    console.log(`${mutant.name}: exit ${code}\n${output.split('\n').filter(line => line.includes('(fail)') || / [0-9]+ (pass|fail)$/.test(line)).join('\n')}`)
    expect(code).toBe(1)
    expect(output).toContain('(fail)')
    expect(output).not.toContain('Cannot find module')
  } finally { rmSync(root, { recursive: true, force: true }) }
}, 30_000)
