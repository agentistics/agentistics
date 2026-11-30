/**
 * The managed Hermes plan, RUN. The old test compared the script's text and passed while every real install
 * failed (Hermes refuses a wheel/sdist; a 3.12 venv could not start it; no `mcp` extra). These run the exact
 * script the product runs, against a fake uv and a fake source archive served from `file://`, and assert what
 * it DOES: which Python it asks for, which extras, that the source is checked before it is unpacked, and that
 * every failure leaves no `bin/hermes` behind.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import {
  HERMES_NO_PYTHON_MESSAGE, HERMES_SOURCE_MISMATCH_MESSAGE, hermesManagedDir, planHermesManagedInstall, type HermesInstallPins,
} from './harness-install-plan'

const FAKE_UV = `#!/bin/sh
echo "$*" >> "$FAKE_UV_LOG"
case "$1" in
  venv)
    if [ -n "\${FAKE_NO_PYTHON:-}" ]; then echo "error: No download found for request: cpython-3.14" >&2; exit 2; fi
    for a; do last="$a"; done
    mkdir -p "$last/bin"
    printf '#!/bin/sh\\nif [ -n "\${FAKE_NO_MCP:-}" ]; then echo "ModuleNotFoundError: mcp" >&2; exit 1; fi\\nexit 0\\n' > "$last/bin/python"
    chmod +x "$last/bin/python" ;;
  pip)
    prev=""; py=""
    for a; do [ "$prev" = "--python" ] && py="$a"; prev="$a"; done
    printf '#!/bin/sh\\necho "hermes 0.0.0"\\n' > "$(dirname "$py")/hermes"
    chmod +x "$(dirname "$py")/hermes" ;;
esac
`

let root = ''
let pins: HermesInstallPins
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'hermes-plan-'))
  mkdirSync(join(root, 'pkg/uv-0.12.3'), { recursive: true })
  writeFileSync(join(root, 'pkg/uv-0.12.3/uv'), FAKE_UV)
  chmodSync(join(root, 'pkg/uv-0.12.3/uv'), 0o755)
  mkdirSync(join(root, 'pkg/hermes-agent-pin'), { recursive: true })
  writeFileSync(join(root, 'pkg/hermes-agent-pin/pyproject.toml'), '[project]\nname = "hermes-agent"\n')
  for (const [out, dir] of [['uv.tar.gz', 'uv-0.12.3'], ['src.tar.gz', 'hermes-agent-pin']] as const) {
    const r = Bun.spawnSync(['tar', '-czf', join(root, out), '-C', join(root, 'pkg'), dir])
    if (r.exitCode !== 0) throw new Error(r.stderr.toString())
  }
  pins = {
    uv: { 'linux-x64': { url: `file://${root}/uv.tar.gz`, sha256: sha256(readFileSync(join(root, 'uv.tar.gz'))) } },
    source: { url: `file://${root}/src.tar.gz`, tarSha256: sha256(gunzipSync(readFileSync(join(root, 'src.tar.gz')))) },
  }
})

afterAll(() => { if (root) rmSync(root, { recursive: true, force: true }) })

let n = 0
function run(over: Partial<HermesInstallPins> = {}, env: Record<string, string> = {}, home = join(root, `home-${++n}`)) {
  mkdirSync(home, { recursive: true })
  const plan = planHermesManagedInstall({ platform: 'linux', arch: 'x64', home, nodePresent: false, npmPrefix: `${home}/.local` }, { ...pins, ...over })
  expect(plan.reason).toBe('ok')
  const log = join(home, 'uv.log')
  const r = Bun.spawnSync(plan.command!, { cwd: home, env: { ...process.env, FAKE_UV_LOG: log, ...env }, stdout: 'pipe', stderr: 'pipe' })
  const dir = hermesManagedDir(home)
  return {
    home, dir, code: r.exitCode, stderr: r.stderr.toString(),
    uv: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [],
  }
}

describe('managed Hermes install, executed', () => {
  test('installs the pinned source EDITABLE, on Python 3.14, with the acp and mcp extras', () => {
    const r = run()
    expect(r.stderr).toBe('')
    expect(r.code).toBe(0)
    expect(r.uv).toEqual([
      `venv --clear --python 3.14 ${r.dir}/venv`,
      `pip install --python ${r.dir}/venv/bin/python -e ${r.dir}/src[acp,mcp]`,
    ])
    expect(readFileSync(`${r.dir}/src/pyproject.toml`, 'utf8')).toContain('hermes-agent')
    const v = Bun.spawnSync([`${r.dir}/bin/hermes`, '--version'])
    expect(v.stdout.toString()).toContain('hermes')
    // nothing left behind but the install itself
    expect(existsSync(`${r.dir}/src.tar.gz`)).toBe(false)
    expect(existsSync(`${r.dir}/uv.tar.gz`)).toBe(false)
  })

  test('a source that is not the pinned commit is refused before it is unpacked; nothing is installed', () => {
    const r = run({ source: { ...pins.source, tarSha256: '0'.repeat(64) } })
    expect(r.code).not.toBe(0)
    expect(r.stderr).toContain(HERMES_SOURCE_MISMATCH_MESSAGE)
    expect(r.uv).toEqual([])
    for (const p of ['bin/hermes', 'src', 'venv', 'src.tar.gz']) expect(existsSync(`${r.dir}/${p}`)).toBe(false)
  })

  test('a uv download that fails its checksum stops everything', () => {
    const r = run({ uv: { 'linux-x64': { ...pins.uv['linux-x64']!, sha256: 'f'.repeat(64) } } })
    expect(r.code).not.toBe(0)
    expect(r.uv).toEqual([])
    expect(existsSync(`${r.dir}/bin/hermes`)).toBe(false)
  })

  test('no Python 3.14 available: a clear sentence, and no broken environment', () => {
    const r = run({}, { FAKE_NO_PYTHON: '1' })
    expect(r.code).not.toBe(0)
    expect(r.stderr.trim().split('\n').at(-1)).toBe(HERMES_NO_PYTHON_MESSAGE)
    for (const p of ['bin/hermes', 'venv', 'src']) expect(existsSync(`${r.dir}/${p}`)).toBe(false)
  })

  test('an environment where `mcp` does not import is not linked as installed', () => {
    const r = run({}, { FAKE_NO_MCP: '1' })
    expect(r.code).not.toBe(0)
    expect(existsSync(`${r.dir}/bin/hermes`)).toBe(false)
    expect(existsSync(`${r.dir}/venv`)).toBe(false)
  })

  test('a failed re-install does not leave the previous link pointing at a half-removed environment', () => {
    const home = join(root, 'home-reinstall')
    expect(run({}, {}, home).code).toBe(0)
    const again = run({}, { FAKE_NO_PYTHON: '1' }, home)
    expect(again.code).not.toBe(0)
    expect(existsSync(`${again.dir}/bin/hermes`)).toBe(false)
  })
})
