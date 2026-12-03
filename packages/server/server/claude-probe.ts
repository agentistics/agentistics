/**
 * claude-probe.ts — who is signed in on a Claude config root, as `claude` itself answers.
 *
 * agentistics never reads the Claude credential: on macOS it lives in the keychain and only `claude`
 * (through `security … -w`) opens it. So the identity of a login is what `claude auth status --json`
 * says, and everything this module adds is about not losing that answer:
 *
 * - every outcome is told apart (signed out, timed out, failed, unreadable output, no identity) and
 *   the reason is kept, so a sign-in that does not bind can say why;
 * - on macOS the keychain answer depends on the process/session boundary the question is asked from,
 *   so when the sign-in context does not identify the account it is asked once more outside tmux;
 * - a status that says "logged in" without naming anyone is named from the root's own `.claude.json`
 *   (`oauthAccount`, the very object the status reads). Only the e-mail and organization id leave it.
 *
 * Nothing here returns, logs or keeps the command's output beyond those fields.
 */
import { join } from 'node:path'

export type ClaudeRunner = (root: string | null, argv: string[]) => Promise<{ stdout: string; code: number }>

export type ClaudeStatus =
  | { kind: 'ok'; key: string; label: string; plan?: string }
  | { kind: 'signed_out' }
  | { kind: 'timeout' }
  | { kind: 'exit'; code: number }
  | { kind: 'no_json' }
  | { kind: 'no_identity'; loggedIn: boolean; plan?: string }

const text = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value : undefined

function identityOf(org: string | undefined, email: string | undefined, plan: string | undefined): ClaudeStatus | undefined {
  const key = org && email ? `${org}:${email}` : email ?? org
  return key ? { kind: 'ok', key, label: email ?? key, ...(plan ? { plan } : {}) } : undefined
}

/** PURE. One run of `claude auth status --json` → what it said. */
export function readClaudeStatus(result: { stdout: string; code: number }): ClaudeStatus {
  const { stdout, code } = result
  const start = stdout.indexOf('{')
  const end = stdout.lastIndexOf('}') + 1
  let raw: { orgId?: unknown; email?: unknown; subscriptionType?: unknown; loggedIn?: unknown } | null = null
  if (start >= 0 && end > start) {
    try { raw = JSON.parse(stdout.slice(start, end)) } catch { raw = null }
  }
  // Logged out, claude prints `{"loggedIn": false, …}` AND exits 1: read the answer first.
  if (raw?.loggedIn === false) return { kind: 'signed_out' }
  if (code === 124) return { kind: 'timeout' }
  if (code !== 0) return { kind: 'exit', code }
  if (!raw || typeof raw !== 'object') return { kind: 'no_json' }
  const plan = text(raw.subscriptionType)
  return identityOf(text(raw.orgId), text(raw.email), plan)
    ?? { kind: 'no_identity', loggedIn: raw.loggedIn === true, ...(plan ? { plan } : {}) }
}

/** PURE. Does `claude auth status --json` output say there is no login? Only `loggedIn` is read. */
export const claudeSignedOut = (stdout: string): boolean => readClaudeStatus({ stdout, code: 0 }).kind === 'signed_out'

/** The account a root's `.claude.json` names, or undefined. Only `oauthAccount`'s two names are read. */
async function accountInConfig(root: string, plan: string | undefined, readText?: (path: string) => Promise<string>): Promise<ClaudeStatus | undefined> {
  if (!readText) return undefined
  try {
    const doc = JSON.parse(await readText(join(root, '.claude.json'))) as { oauthAccount?: { emailAddress?: unknown; organizationUuid?: unknown } }
    return identityOf(text(doc?.oauthAccount?.organizationUuid), text(doc?.oauthAccount?.emailAddress), plan)
  } catch { return undefined }
}

const notes = new Map<string, string>()

/** Why the last probe of this root did not identify anyone; undefined when it did (or none ran). */
export const claudeProbeNote = (root: string | null): string | undefined => notes.get(root ?? '')

function describe(status: Exclude<ClaudeStatus, { kind: 'ok' }>): string {
  switch (status.kind) {
    case 'signed_out': return '`claude auth status` answered "not logged in"'
    case 'timeout': return '`claude auth status` did not answer in time'
    case 'exit': return `\`claude auth status\` failed with exit status ${status.code}`
    case 'no_json': return '`claude auth status` printed no status'
    case 'no_identity': return status.loggedIn
      ? '`claude auth status` answered "logged in" with no e-mail or organization'
      : '`claude auth status` named no account'
  }
}

/** How much an unidentified answer says: claude's own statement beats a run that never answered. */
const weight = (s: ClaudeStatus): number => s.kind === 'ok' ? 3 : s.kind === 'no_identity' ? 2 : s.kind === 'signed_out' ? 1 : 0

export async function probeClaudeStatus(
  root: string | null,
  // `readText` reads the root's `.claude.json` (the caller owns file access; this module stays pure of fs).
  deps: { run: ClaudeRunner; runOutside: ClaudeRunner; platform?: NodeJS.Platform; readText?: (path: string) => Promise<string> },
): Promise<ClaudeStatus> {
  const key = root ?? ''
  const argv = ['claude', 'auth', 'status', '--json']
  const ask = async (runner: ClaudeRunner): Promise<ClaudeStatus> => {
    const status = readClaudeStatus(await runner(root, argv))
    if (status.kind !== 'no_identity' || !status.loggedIn || root === null) return status
    return await accountInConfig(root, status.plan, deps.readText) ?? status
  }
  notes.set(key, '`claude auth status` has not answered yet')
  let status = await ask(deps.run)
  let twice = false
  if (status.kind !== 'ok' && (deps.platform ?? process.platform) === 'darwin') {
    const outside = await ask(deps.runOutside).catch(() => undefined)
    twice = outside !== undefined
    if (outside && weight(outside) > weight(status)) status = outside
  }
  if (status.kind === 'ok') notes.delete(key)
  else notes.set(key, describe(status) + (twice ? ' (asked in the sign-in context and outside it)' : ''))
  return status
}
