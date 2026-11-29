/** Pure installer table. It describes official commands; it never executes them. */
import { HARNESS_CATALOG, HERMES_MANAGED_SUBDIR, libcFromLoaders, redactSecrets, type HarnessId, type HarnessLibc } from '@agentistics/core'
import { defaultDataDir } from '../data-dir'

export type HarnessInstallPlatform = 'linux' | 'darwin' | 'unsupported'
export type HarnessInstallReason = 'ok' | 'unsupported-platform' | 'node-required'

export interface HarnessInstallFacts {
  platform: string
  nodePresent: boolean
  /** @deprecated unused: npm installs always target `npmPrefix` (see npmCommand). */
  npmGlobalWritable?: boolean
  npmPrefix: string
  /** `process.arch` — only the Node.js tarball name depends on it. */
  arch?: string
  /** The user's home; the Node.js tarball is unpacked under it, never system-wide. */
  home?: string
  /** Linux libc (`libcFromLoaders`). `musl` sends Hermes to the official page: its pinned uv is a glibc build. */
  libc?: HarnessLibc
}

/** Official Node.js LTS the user-level fallback unpacks (nodejs.org/dist, checked 2026-10). */
export const NODE_LTS_VERSION = '22.11.0'

/** Directories (relative to home) put in front of PATH for every install step and version check. */
export const USER_BIN_DIRS = ['.local/bin']

export function withUserBin(path: string | undefined, home: string): string {
  const dirs = USER_BIN_DIRS.map(d => `${home}/${d}`)
  const rest = (path ?? '').split(':').filter(p => p && !dirs.includes(p))
  return [...dirs, ...rest].join(':')
}

/**
 * The shell every installer script runs under, by ABSOLUTE path. `Bun.spawn` resolves a bare `sh`
 * against the child's PATH and THROWS when it is not there ("Executable not found in $PATH") — a
 * server launched from a macOS GUI/launcher can carry a PATH with no `/bin` at all. `/bin/sh` exists
 * on every Linux and macOS.
 */
export const INSTALL_SHELL = '/bin/sh'

/**
 * System directories the installers' own tools live in (`curl`, `bash`, `tar`, `shasum`, `uname`).
 * APPENDED to the user's PATH when missing — the user's order still decides which binary wins.
 * `/opt/homebrew/bin` is macOS Homebrew's prefix (npm/node installed by brew live there).
 */
export const INSTALL_SYSTEM_DIRS = ['/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin']

/** The PATH an installer runs with: the given one, plus every system directory it lacks. */
export function installSearchPath(path: string | undefined): string {
  const have = (path ?? '').split(':').filter(Boolean)
  const missing = INSTALL_SYSTEM_DIRS.filter(d => !have.includes(d))
  return [...have, ...missing].join(':')
}

/** What went wrong, short and bounded, for the dialog and the log. Never empty. */
export function installFailureDetail(
  outcome: { code: number | null; spawnError?: string; stderrTail?: string[] }, lang: 'pt' | 'en',
  what: 'installer' | 'uninstaller' = 'installer',
): string {
  const pt = lang === 'pt'
  const name = what === 'installer' ? (pt ? 'instalador' : 'installer') : (pt ? 'desinstalador' : 'uninstaller')
  if (outcome.spawnError) {
    return redactSecrets(`${pt ? `O ${name} não iniciou` : `The ${name} did not start`}: ${cleanInstallLine(outcome.spawnError)}`)
  }
  const code = outcome.code === null ? '?' : String(outcome.code)
  const head = pt ? `O ${name} saiu com código ${code}` : `The ${name} exited with code ${code}`
  const tail = (outcome.stderrTail ?? []).map(cleanInstallLine).filter(Boolean).slice(-3).join(' · ')
  const body = tail || (pt ? 'sem nenhuma mensagem' : 'without any message')
  return redactSecrets(`${head} (${body.slice(0, 300)}).`)
}

/** Strips ANSI escapes and bounds a line so a noisy installer cannot flood the modal. */
export function cleanInstallLine(raw: string): string {
  // eslint-disable-next-line no-control-regex
  return raw.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '').trim().slice(0, 200)
}

/**
 * Node.js prerequisite for the npm-based harnesses, installed for the USER only (official tarball
 * from nodejs.org unpacked under ~/.local, symlinks in ~/.local/bin). No sudo, no package manager.
 */
export function planNodeInstall(facts: HarnessInstallFacts): { reason: HarnessInstallReason; command?: string[] } {
  const platform = installPlatform(facts.platform)
  if (platform === 'unsupported') return { reason: 'unsupported-platform' }
  const arch = facts.arch === 'arm64' ? 'arm64' : facts.arch === 'x64' ? 'x64' : null
  if (!arch || !facts.home) return { reason: 'unsupported-platform' }
  const name = `node-v${NODE_LTS_VERSION}-${platform}-${arch}`
  const dest = `${facts.home}/.local/share/agentistics`
  const script = [
    'set -e',
    `mkdir -p "${dest}" "${facts.home}/.local/bin"`,
    `curl -fsSL "https://nodejs.org/dist/v${NODE_LTS_VERSION}/${name}.tar.gz" | tar -xz -C "${dest}"`,
    `for b in node npm npx; do ln -sf "${dest}/${name}/bin/$b" "${facts.home}/.local/bin/$b"; done`,
  ].join(' && ')
  return { reason: 'ok', command: [INSTALL_SHELL, '-c', script] }
}

export interface HarnessInstallPlan {
  harness: HarnessId
  reason: HarnessInstallReason
  command?: string[]
  verify: string[]
  package?: string
}

type HarnessPlanEntry = {
  package?: string
  command: (facts: HarnessInstallFacts) => string[]
  /** The harness's OWN updater, when it has one (it knows how it was installed: curl, npm, brew …). Absent = re-run `command`. */
  update?: () => string[]
  /** A standalone binary needs no Node.js (absent = the npm installers, which do). */
  noNode?: true
  /** Replaces the whole plan (Hermes: agentistics installs it itself, see `planHermesManagedInstall`). */
  plan?: (facts: HarnessInstallFacts) => HarnessInstallPlan
}

/**
 * HERMES, MANAGED. The commit the engine's Hermes integration was derived from (`integrations/hermes`,
 * `HERMES_EVIDENCE`) — a commit sha is a content pin, so the archive below can only ever be that tree.
 */
export const HERMES_PINNED_COMMIT = '1e0c7730d791f5ce855c5c78935cfea6fb1e43a9'

/**
 * uv 0.12.3, from astral-sh's own release, with the sha256 Hermes' official `scripts/install.sh` pins for the
 * same files (`uv_bootstrap_pin`, @1e0c7730). glibc only: a musl box (`facts.libc === 'musl'`) is
 * `unsupported-platform` here and `link` in the catalog (`muslLink`), so the row offers the official page.
 */
export const HERMES_UV_PINS: Partial<Record<string, { url: string; sha256: string }>> = {
  'linux-x64': { url: 'https://github.com/astral-sh/uv/releases/download/0.12.3/uv-x86_64-unknown-linux-gnu.tar.gz', sha256: '600cf9a742aca00d292673b16b5acffaa7b8c269a364ad0c2e79498dcb1fe101' },
  'linux-arm64': { url: 'https://github.com/astral-sh/uv/releases/download/0.12.3/uv-aarch64-unknown-linux-gnu.tar.gz', sha256: 'bb66cb52e7b1823aed1183630d8d8e5c958840d584a4c55ec10a4cfc168dcca2' },
  'darwin-x64': { url: 'https://github.com/astral-sh/uv/releases/download/0.12.3/uv-x86_64-apple-darwin.tar.gz', sha256: '4c9f52262a14da336e4a42ed24992d12d0c956acde87619e4611d321dffa602b' },
  'darwin-arm64': { url: 'https://github.com/astral-sh/uv/releases/download/0.12.3/uv-aarch64-apple-darwin.tar.gz', sha256: '546f7f8a6c70ff13a3a9d2bc958db3427298cebf3e0cb756f9177133b7068843' },
}

/**
 * PURE. The environment every uv step runs under. `UV_PYTHON_PREFERENCE=only-managed`: uv never binds the venv to a
 * system Python (the default `managed` still takes a system 3.12 before downloading one, and the venv would break
 * when the OS upgrades it). `UV_PYTHON_INSTALL_BIN=0`: the managed CPython puts no `python3.12` into
 * `~/.local/bin`. Cache, Pythons and uv's tool/bin dirs all stay inside the managed directory.
 */
export function hermesUvEnv(dir: string): string {
  return [
    'UV_NO_CONFIG=1',
    'UV_PYTHON_PREFERENCE=only-managed',
    'UV_PYTHON_INSTALL_BIN=0',
    `UV_CACHE_DIR="${dir}/cache"`,
    `UV_PYTHON_INSTALL_DIR="${dir}/python"`,
    `UV_PYTHON_BIN_DIR="${dir}/python/bin"`,
    `UV_TOOL_DIR="${dir}/tools"`,
    `UV_TOOL_BIN_DIR="${dir}/tools/bin"`,
  ].join(' ')
}

/** The managed directory for a home: absolute for a real one, home-relative for `''`, `~/…` for `'~'`. */
export const hermesManagedDir = (home: string) => `${defaultDataDir(home)}/${HERMES_MANAGED_SUBDIR}`

/**
 * PURE over its probe (the entries of `/lib`, or `null` when unreadable): which C library this Linux host runs.
 * Off Linux the probe is never asked and the answer is `unknown`, which narrows nothing.
 */
export function detectLibc(platform: string, probe: () => readonly string[] | null): HarnessLibc {
  return platform === 'linux' ? libcFromLoaders(probe()) : 'unknown'
}

/**
 * PURE. Hermes installed by agentistics itself, every byte under `~/.agentistics/harnesses/hermes`:
 * the pinned uv (checksum checked BEFORE it is unpacked), a uv-managed CPython, a venv, and `bin/hermes`.
 * No git, no system Python, no sudo — and never a shell rc edit (Hermes' own install.sh appends to ~/.bashrc;
 * the managed `bin/` is put on PATH by `USER_FALLBACK_BIN_DIRS` instead).
 */
export function planHermesManagedInstall(facts: HarnessInstallFacts): HarnessInstallPlan {
  const dir = facts.home ? hermesManagedDir(facts.home) : ''
  const base: HarnessInstallPlan = { harness: 'hermes', reason: 'unsupported-platform', verify: [`${dir}/bin/hermes`, '--version'] }
  const platform = installPlatform(facts.platform)
  const pin = platform === 'unsupported' ? undefined : HERMES_UV_PINS[`${platform}-${facts.arch}`]
  if (!facts.home || !pin) return base
  if (platform === 'linux' && facts.libc === 'musl') return base
  const uvEnv = hermesUvEnv(dir)
  const sha = `(command -v sha256sum >/dev/null 2>&1 && sha256sum -c - || shasum -a 256 -c -)`
  const script = [
    'set -eu',
    `mkdir -p "${dir}/uv" "${dir}/bin"`,
    `curl -fsSL "${pin.url}" -o "${dir}/uv.tar.gz"`,
    `echo "${pin.sha256}  ${dir}/uv.tar.gz" | ${sha}`,
    `tar -xzf "${dir}/uv.tar.gz" -C "${dir}/uv" --strip-components 1`,
    `rm -f "${dir}/uv.tar.gz"`,
    `${uvEnv} "${dir}/uv/uv" venv --clear --python 3.12 "${dir}/venv"`,
    `${uvEnv} "${dir}/uv/uv" pip install --python "${dir}/venv/bin/python" "hermes-agent[acp] @ https://github.com/NousResearch/hermes-agent/archive/${HERMES_PINNED_COMMIT}.tar.gz"`,
    `ln -sf "${dir}/venv/bin/hermes" "${dir}/bin/hermes"`,
  ].join(' && ')
  return { ...base, reason: 'ok', command: [INSTALL_SHELL, '-c', script] }
}

/** The environment the official kimi installer runs under: no shell rc edit (see HARNESS_INSTALLERS.kimi). */
export const KIMI_INSTALL_ENV = 'KIMI_NO_MODIFY_PATH=1'

/** One source of truth for the official installers used by the UI and the server. */
export const HARNESS_INSTALLERS: Record<HarnessId, HarnessPlanEntry> = {
  claude: { command: () => [INSTALL_SHELL, '-c', 'curl -fsSL https://claude.ai/install.sh | bash'] },
  codex: { package: '@openai/codex', command: f => npmCommand('@openai/codex', f) },
  gemini: { package: '@google/gemini-cli', command: f => npmCommand('@google/gemini-cli', f) },
  copilot: { package: '@github/copilot', command: f => npmCommand('@github/copilot', f) },
  // opencode's official installer (opencode.ai/docs) puts a standalone binary in ~/.opencode/bin; `opencode upgrade`
  // (1.17.9 --help) updates it by whatever method installed it — the one-click answer to "needs 1.18.0" (OPENCODE.CORREÇÕES).
  opencode: { command: () => [INSTALL_SHELL, '-c', 'curl -fsSL https://opencode.ai/install | bash'], update: () => ['opencode', 'upgrade'], noNode: true },
  // Official pages, read 2026-11-28 (see HARNESS_CATALOG's comments): non-interactive, user-level, checksum-verified by the vendor.
  // KIMI_NO_MODIFY_PATH: the script reads it (`KIMI_NO_MODIFY_PATH="${KIMI_NO_MODIFY_PATH:-}"`, then
  // `_update_path() { if [ -n "$KIMI_NO_MODIFY_PATH" ]; then _log "Skipping PATH update …"; return`), so it never
  // appends to ~/.bashrc / ~/.zshrc. `~/.kimi-code/bin` reaches PATH through USER_FALLBACK_BIN_DIRS instead.
  kimi: { command: () => [INSTALL_SHELL, '-c', `curl -fsSL https://code.kimi.com/kimi-code/install.sh | ${KIMI_INSTALL_ENV} bash`], noNode: true },
  antigravity: { command: () => [INSTALL_SHELL, '-c', 'curl -fsSL https://antigravity.google/cli/install.sh | bash'], noNode: true },
  hermes: { command: f => planHermesManagedInstall(f).command ?? [], noNode: true, plan: planHermesManagedInstall },
}

/**
 * ALWAYS the user prefix: with the app's private Node on PATH, `npm i -g` is "writable" yet lands
 * the binary in node-vX/bin, outside the PATH the app and the user's shell use (~/.local/bin).
 */
function npmCommand(pkg: string, facts: HarnessInstallFacts): string[] {
  return ['npm', 'i', '-g', '--prefix', facts.npmPrefix, pkg]
}

export function installPlatform(platform: string): HarnessInstallPlatform {
  return platform === 'linux' || platform === 'darwin' ? platform : 'unsupported'
}

export function planHarnessInstall(
  harness: HarnessInstallPlan['harness'], facts: HarnessInstallFacts, operation: 'install' | 'update' = 'install',
): HarnessInstallPlan {
  const entry = HARNESS_INSTALLERS[harness]
  const platform = installPlatform(facts.platform)
  const base = { harness, verify: [HARNESS_CATALOG[harness].bin, '--version'] }
  if (platform === 'unsupported') return { ...base, reason: 'unsupported-platform' }
  if (entry.plan) return entry.plan(facts)
  if (harness !== 'claude' && !entry.noNode && !facts.nodePresent) return { ...base, reason: 'node-required' }
  const command = operation === 'update' && entry.update ? entry.update() : entry.command(facts)
  return { ...base, reason: 'ok', command, ...(entry.package ? { package: entry.package } : {}) }
}

export function parseHarnessVersion(output: string): string | null {
  const match = output.match(/\b(?:v)?(\d+\.\d+(?:\.\d+)?(?:[-+][0-9A-Za-z.-]+)?)\b/)
  return match?.[1] ?? null
}
