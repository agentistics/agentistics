/**
 * cloud/handoff/rules.ts — PURE: what may be written of a session brought from the Cloud to this computer.
 *
 * A checkpoint was written by an agent in a sandbox, so every name and every field in it is untrusted input
 * (threat A7). These are the rules on NAMES and TEXT; what only the disk can answer (is this component a symlink?)
 * is `extract.ts`. Nothing here opens a file.
 */
import { isSafeEntryPath } from '../../../../vault/src/checkpoint/manifest'
import type { MachineHandoff } from '@agentistics/contract'

export type HandoffCode =
  | 'not_connected' | 'pair_again' | 'cooling' | 'unknown_handoff' | 'handoff_over' | 'busy' | 'unavailable' | 'unreachable'
  | 'old_seq' | 'bad_checkpoint' | 'unsafe_content' | 'other_repo' | 'clone_failed' | 'base_gone' | 'repo_failed' | 'no_folder' | 'write_failed'

export class HandoffError extends Error {
  override readonly name = 'HandoffError'
  constructor(readonly code: HandoffCode, readonly retryAfter?: number) { super(code) }
}

/** Code points HFS+ ignores in a name: `.g<ZWNJ>it` opens `.git` there. */
const HFS_IGNORED = /[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i

/**
 * Would this path component reach the repository's own folder on ANY system (letter case, the NTFS short name, trailing
 * dots and spaces, an alternate stream, ignored code points)? Refused everywhere: the folder may be copied or shared.
 */
export function isGitSegment(segment: string): boolean {
  const name = segment.normalize('NFC').replace(HFS_IGNORED, '').split(':')[0]!.replace(/[. ]+$/, '').toLowerCase()
  return name === '.git' || /^git~[0-9]+$/.test(name)
}

/** May this name be created under the folder, as far as its text says? */
export function isSafeName(path: string, platform: NodeJS.Platform = process.platform): boolean {
  // eslint-disable-next-line no-control-regex
  if (!isSafeEntryPath(path) || /[\u0000-\u001f\u007f]/.test(path)) return false
  return path.split('/').every(s => !isGitSegment(s) && (platform !== 'win32' || (!/[:<>"|?*]/.test(s) && !/[. ]$/.test(s) && !WINDOWS_DEVICE.test(s))))
}

const CONVERSATION_ID = /^[A-Za-z0-9_-]{1,128}$/

/**
 * Where one `harness/<path>` entry goes under the conversation's own folder, or null: not written. Only the `*.jsonl` of
 * THIS conversation (and its subagents') come: anything else there could be a setting the assistant obeys.
 */
export function conversationFile(harness: string, conversationId: string | null, path: string): string | null {
  if (!path.endsWith('.jsonl') || !isSafeName(path)) return null
  if (harness === 'claude') {
    if (conversationId === null || !CONVERSATION_ID.test(conversationId)) return null
    return path === `${conversationId}.jsonl` || path.startsWith(`${conversationId}/`) ? path : null
  }
  if (harness === 'gemini') return /^[^/]+\/(chats\/[^/]+\.jsonl)$/.exec(path)?.[1] ?? null
  return null
}

/**
 * The conversation as this computer keeps it. Every `cwd` becomes the new folder: the sandbox's path does not exist here,
 * and a forged one would make a reopen start somewhere else on the machine. A recorded permission mode goes back to
 * `default`, so the session asks. A line that is not an object passes as it is.
 */
export function localizeTranscript(text: string, folder: string): string {
  return text.split('\n').map(line => {
    if (!line.includes('"cwd"') && !line.includes('"permissionMode"')) return line
    let v: unknown
    try { v = JSON.parse(line) } catch { return line }
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return line
    const o = v as Record<string, unknown>
    if ('cwd' in o) o.cwd = folder
    if ('permissionMode' in o) o.permissionMode = 'default'
    return JSON.stringify(o)
  }).join('\n')
}

/** `owner/name`, the one shape that is cloned. */
const REPO = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/
export const isRepoSlug = (repo: string): boolean => REPO.test(repo) && !/\/\.{1,2}$/.test(repo)

/** `<repo>-nuvem-<slug>`; the slug is the session's own, so two sessions of one repository never share a name. */
export function folderName(h: Pick<MachineHandoff, 'repo' | 'sessionId'>, attempt = 1): string {
  const repo = (h.repo?.split('/')[1] ?? '').replace(/^[.-]+/, '') || 'sessao'
  const slug = h.sessionId.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || 'sessao'
  return `${repo}-nuvem-${slug}${attempt > 1 ? `-${attempt}` : ''}`
}

/** Files that make an assistant or an editor run something by itself: named to the person, who has not read them yet. */
const RUNS_BY_ITSELF = /^(\.mcp\.json|\.claude\/.+|\.gemini\/.+|\.codex\/.+|\.cursor\/.+|\.vscode\/(tasks|settings|launch)\.json|\.envrc|\.husky\/.+)$/i
/** Never cut short: a flood of files in one folder must not push another name off the list. Such a folder is named once. */
export const filesToReview = (changed: readonly string[]): string[] =>
  [...new Set(changed.filter(p => RUNS_BY_ITSELF.test(p)).map(p => p.toLowerCase())
    .map(p => (/^\.[a-z]+\/(settings(\.local)?\.json|config\.toml|mcp\.json)$/.test(p) || !/^\.(claude|gemini|codex|cursor|husky)\//.test(p) ? p : p.slice(0, p.indexOf('/') + 1))))].sort()

const ID = /^[A-Za-z0-9_-]{1,128}$/
/** The list as the Cloud sent it, or what of it is well formed: a row this computer cannot read is not offered. */
export function readHandoffs(raw: unknown): MachineHandoff[] {
  const list = (raw as { handoffs?: unknown } | null)?.handoffs
  if (!Array.isArray(list)) return []
  return list.slice(0, 100).flatMap((x): MachineHandoff[] => {
    const h = (x ?? {}) as Record<string, unknown>
    if (typeof h.id !== 'string' || !ID.test(h.id) || typeof h.sessionId !== 'string' || !ID.test(h.sessionId)) return []
    if (!Number.isSafeInteger(h.seq) || (h.seq as number) < 1 || typeof h.harness !== 'string' || !/^[a-z0-9-]{1,64}$/.test(h.harness)) return []
    if (h.repo !== undefined && (typeof h.repo !== 'string' || !isRepoSlug(h.repo))) return []
    if (typeof h.expiresAt !== 'string' || Number.isNaN(Date.parse(h.expiresAt))) return []
    return [{
      id: h.id, sessionId: h.sessionId, seq: h.seq as number, size: Number.isSafeInteger(h.size) && (h.size as number) >= 0 ? h.size as number : 0,
      harness: h.harness, ...(typeof h.repo === 'string' ? { repo: h.repo } : {}),
      ...(typeof h.branch === 'string' && !/[\u0000-\u001f]/.test(h.branch) ? { branch: h.branch.slice(0, 256) } : {}),
      // Only a verified harness is promised, whatever the answer says (D4).
      resumable: h.resumable === true && h.harness === 'claude', expiresAt: new Date(h.expiresAt).toISOString(),
    }]
  })
}

/** The folder where this person keeps projects: beside a clone of the same repository, else where most projects are. */
export function projectsFolder(known: readonly { path: string; remote?: string }[], repo: string | undefined, home: string, usable: (dir: string) => boolean): string {
  const parents = known.flatMap(k => {
    const path = k.path.replace(/[\\/]+$/, '')
    const at = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
    // A hidden component is a worktree or a tool's own folder, never where a person keeps projects.
    if (at <= 0 || /[\\/]\./.test(path)) return []
    return [{ parent: path.slice(0, at), same: repo !== undefined && (k.remote ?? '').toLowerCase().replace(/\.git$/, '').endsWith(`/${repo.toLowerCase()}`) }]
  })
  const count = new Map<string, number>()
  for (const p of parents) count.set(p.parent, (count.get(p.parent) ?? 0) + 1)
  const ranked = [
    ...parents.filter(p => p.same).map(p => p.parent),
    ...[...count].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([dir]) => dir),
  ]
  return ranked.find(usable) ?? home
}
