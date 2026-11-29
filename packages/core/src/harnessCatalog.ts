/**
 * harnessCatalog.ts — the ONE list of assistants agentistics can install, find and remove.
 *
 * Every surface that offers a harness to install (Settings, the new-session dialog, the MCP, the CLI) reads THIS,
 * never its own list: the owner reported Settings showing four harnesses (only the ones with a Nay chat driver) while
 * Contas showed nine. It is a `Record<HarnessId, …>`, so a new harness does not compile until it is declared here.
 *
 * `install` says HOW, per OS — never the argv (that lives in the server's installer table, which reads this):
 * - `script`: the vendor's official non-interactive `curl … | bash` installer.
 * - `npm`: the vendor's npm package, into the user's own prefix.
 * - `managed`: agentistics installs it itself, into a directory it owns under its data directory (Hermes).
 * - `link`: no automated install here — the row is still listed, with the official page to install from.
 */
import type { HarnessId } from './types'

export type HarnessInstallKind = 'script' | 'npm' | 'managed' | 'link'
export type HarnessCatalogPlatform = 'linux' | 'darwin' | 'win32'

export interface HarnessCatalogEntry {
  /** The ONE display name of the assistant, in every language and on every screen (Settings, Accounts, sessions, MCP). */
  label: string
  /** The executable name looked up on PATH. */
  bin: string
  /** The official install / getting-started page. */
  docUrl: string
  install: Record<HarnessCatalogPlatform, HarnessInstallKind>
  /** The harness's own data (sessions, settings, sign-in). Shown as KEPT on uninstall; never removed. */
  keptData: string[]
  /** Linux on musl libc (Alpine) cannot take this installer: the row offers the official page instead. */
  muslLink?: true
}

/** The C library of a Linux host. `unknown` (could not tell, or not Linux) never narrows anything. */
export type HarnessLibc = 'glibc' | 'musl' | 'unknown'

const unix = (kind: HarnessInstallKind): HarnessCatalogEntry['install'] => ({ linux: kind, darwin: kind, win32: 'link' })

/** Directory, under agentistics' data directory, that Hermes is installed into and that agentistics owns entirely. */
export const HERMES_MANAGED_SUBDIR = 'harnesses/hermes'

export const HARNESS_CATALOG: Record<HarnessId, HarnessCatalogEntry> = {
  claude: { label: 'Claude Code', bin: 'claude', docUrl: 'https://docs.anthropic.com/en/docs/claude-code', install: unix('script'), keptData: ['~/.claude'] },
  codex: { label: 'Codex', bin: 'codex', docUrl: 'https://github.com/openai/codex', install: unix('npm'), keptData: ['~/.codex'] },
  gemini: { label: 'Gemini CLI', bin: 'gemini', docUrl: 'https://goo.gle/gemini-cli', install: unix('npm'), keptData: ['~/.gemini'] },
  copilot: { label: 'Copilot', bin: 'copilot', docUrl: 'https://docs.github.com/en/copilot/using-github-copilot/using-github-copilot-in-the-command-line', install: unix('npm'), keptData: ['~/.copilot'] },
  // antigravity.google/download § Antigravity CLI (read 2026-11-28): `curl -fsSL https://antigravity.google/cli/install.sh | bash`.
  antigravity: { label: 'Antigravity', bin: 'agy', docUrl: 'https://antigravity.google/download', install: unix('script'), keptData: ['~/.gemini/antigravity-cli'] },
  // kimi.com/code/docs … getting-started (read 2026-11-28): `curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash`.
  kimi: { label: 'Kimi', bin: 'kimi', docUrl: 'https://www.kimi.com/code/docs/en/kimi-code-cli/guides/getting-started.html', install: unix('script'), keptData: ['~/.kimi-code'] },
  opencode: { label: 'OpenCode', bin: 'opencode', docUrl: 'https://opencode.ai/docs/', install: unix('script'), keptData: ['~/.config/opencode', '~/.local/share/opencode'] },
  hermes: { label: 'Hermes', bin: 'hermes', docUrl: 'https://hermes-agent.nousresearch.com/docs/', install: unix('managed'), keptData: ['~/.hermes'], muslLink: true },
}

/**
 * PURE. How this harness is installed on `platform` (`process.platform`); any other OS is `link`. On Linux
 * with musl libc a `muslLink` entry is `link` too (Hermes' pinned uv is a glibc build).
 */
export function harnessInstallKind(id: HarnessId, platform: string, libc: HarnessLibc = 'unknown'): HarnessInstallKind {
  const entry = HARNESS_CATALOG[id]
  if (platform === 'linux' && libc === 'musl' && entry.muslLink) return 'link'
  return platform === 'linux' || platform === 'darwin' || platform === 'win32' ? entry.install[platform] : 'link'
}

/**
 * PURE. Which libc the dynamic loaders in `/lib` belong to — musl ships `ld-musl-<arch>.so.1` there, glibc
 * `ld-linux-*`. The same fact the repo's `install.sh` reads from `ldd --version`, without running a process.
 */
export function libcFromLoaders(libEntries: readonly string[] | null): HarnessLibc {
  if (!libEntries) return 'unknown'
  if (libEntries.some(e => e.startsWith('ld-musl-'))) return 'musl'
  if (libEntries.some(e => e.startsWith('ld-linux'))) return 'glibc'
  return 'unknown'
}
