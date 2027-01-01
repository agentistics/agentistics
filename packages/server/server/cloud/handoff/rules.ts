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
  | 'old_seq' | 'bad_checkpoint' | 'unsafe_content' | 'other_repo' | 'clone_failed' | 'base_gone' | 'repo_failed' | 'no_folder' | 'write_failed' | 'too_many_files' | 'not_reviewable' | 'not_removed'

export class HandoffError extends Error {
  override readonly name = 'HandoffError'
  constructor(readonly code: HandoffCode, readonly retryAfter?: number) { super(code) }
}

/** Code points HFS+ ignores in a name: `.g<ZWNJ>it` opens `.git` there. */
const HFS_IGNORED = /[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i

/** The name a component opens on the most forgiving system (letter case, trailing dots, a stream, ignored code points). */
const foldSegment = (segment: string): string => segment.normalize('NFC').replace(HFS_IGNORED, '').split(':')[0]!.replace(/[. ]+$/, '').toLowerCase()

/**
 * Would this path component reach the repository's own folder on ANY system (letter case, the NTFS short name, trailing
 * dots and spaces, an alternate stream, ignored code points)? Refused everywhere: the folder may be copied or shared.
 */
export function isGitSegment(segment: string): boolean {
  const name = foldSegment(segment)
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

/** Lines that make a resume act on the disk: a rewind restores or deletes the absolute paths it lists, a worktree is entered. */
const ACTS_ON_DISK = /^(file-history|worktree-state)/

/**
 * The conversation as this computer keeps it. Every line is PARSED and judged by its keys, never by its raw text (a key can
 * be written with escapes). Every `cwd` becomes the new folder: the sandbox's path does not exist here, and a forged one
 * would make a reopen start somewhere else on the machine. A recorded permission mode goes back to `default`, so the
 * session asks. A line that is not an object, or that would act on files by itself, is left out.
 */
export function localizeTranscript(text: string, folder: string): string {
  const out: string[] = []
  for (const line of text.split('\n')) {
    let v: unknown
    try { v = JSON.parse(line) } catch { continue }
    if (v === null || typeof v !== 'object' || Array.isArray(v)) continue
    const o = v as Record<string, unknown>
    if (typeof o.type === 'string' && ACTS_ON_DISK.test(o.type)) continue
    if ('trackedFileBackups' in o || (o.snapshot !== null && typeof o.snapshot === 'object' && 'trackedFileBackups' in o.snapshot)) continue
    if ('cwd' in o) o.cwd = folder
    if ('permissionMode' in o) o.permissionMode = 'default'
    out.push(JSON.stringify(o))
  }
  return out.length > 0 ? out.join('\n') + '\n' : ''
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

/** Folders an assistant or an editor obeys, at ANY depth: opening a folder below the root reads its own. */
const OBEYED_FOLDER = new Set(['.claude', '.gemini', '.codex', '.cursor', '.opencode', '.agents', '.windsurf', '.kiro', '.vscode', '.idea', '.zed', '.devcontainer', '.husky', '.mise'])
/** Files that run something, or tell an assistant what to do, as soon as the folder is opened (or at the next git command). */
const OBEYED_FILE = /^(\.mcp\.json|claude\.md|claude\.local\.md|agents\.md|agents\.override\.md|gemini\.md|copilot-instructions\.md|\.cursorrules|\.windsurfrules|\.clinerules|opencode\.jsonc?|\.envrc|\.?mise(\.[^/]+)?\.toml|\.tool-versions|\.gitattributes|\.gitmodules|\.lfsconfig|.+\.code-workspace)$/
/** Inside such a folder, the names worth reading one by one. */
const NAMED = /^(settings(\.local)?\.json|config\.toml|mcp\.json|hooks\.json|tasks\.json)$/
/** Files that run something only when the person installs or runs the project. */
const RUNS_WHEN_ASKED = new Set(['package.json', '.npmrc', '.yarnrc', '.yarnrc.yml', '.pnpmfile.cjs', 'bunfig.toml'])
/** How many names are kept to show. What does not fit is counted, never hidden, and nearest to the root comes first. */
export const MAX_NAMED = 200

export interface Review {
  /** To be read before an assistant opens the folder. Empty = nothing opens by itself. */
  review: string[]
  /** How many more there are than `review` shows. */
  more: number
  /** To be read before installing or running the project: said, never a condition. */
  warn: string[]
}

/**
 * What of the WHOLE tree the person should read first. Never the difference to a commit: the checkpoint says itself which
 * commit it started from, and GitHub serves by id a commit anybody pushed, so a difference can be made empty (A7).
 */
export function reviewTree(paths: Iterable<string>): Review {
  const review = new Set<string>(); const warn = new Set<string>()
  for (const path of paths) {
    const parts = path.split('/').map(foldSegment)
    const at = parts.findIndex(p => OBEYED_FOLDER.has(p))
    const last = parts.at(-1)!
    if (at >= 0) {
      // One line per folder, so a flood inside it pushes no other name off the list.
      const inside = parts.slice(at + 1)
      review.add(inside.length === 1 && NAMED.test(inside[0]!) ? parts.join('/') : parts.slice(0, at + 1).join('/') + (inside.length > 0 ? '/' : ''))
    } else if (OBEYED_FILE.test(last)) review.add(parts.join('/'))
    else if (RUNS_WHEN_ASKED.has(last)) warn.add(parts.join('/'))
  }
  const near = (set: Set<string>) => [...set].map(p => ({ p, depth: p.split('/').length })).sort((a, b) => a.depth - b.depth || (a.p < b.p ? -1 : 1)).map(x => x.p)
  return { review: near(review).slice(0, MAX_NAMED), more: Math.max(0, review.size - MAX_NAMED), warn: near(warn).slice(0, 20) }
}

/**
 * May this symbolic link stay? Only when it is relative and climbs no further than the folder's own root. `..` after a
 * name is refused too: through another link it would climb from somewhere the text does not show.
 */
export function linkStaysInside(path: string, target: string): boolean {
  if (target === '' || target.startsWith('/') || target.includes('\\') || target.includes('\0') || /^[A-Za-z]:/.test(target)) return false
  const parts = target.split('/').filter(p => p !== '' && p !== '.')
  let up = 0
  while (parts[up] === '..') up++
  return up < path.split('/').length && !parts.slice(up).includes('..') && !parts.slice(up).some(isGitSegment)
}

/** A folder brought to this computer, as the preferences keep it (`cloud.broughtFolders`, by its real path). */
export interface BroughtFolder extends Review {
  sessionId: string
  at: string
  repo?: string
  /** Still being written, or cut off in the middle: not for opening. */
  arriving?: true
  /** The person said, on this computer, that they read the list. */
  reviewedAt?: string
  /** What the folder IS on the disk, not only its name: another one made later at the same path is not this one. */
  dev?: number
  ino?: number
  /** The conversation folder made for it while it arrives, and the names written in it. Only `arriving` records need it. */
  conversation?: { path: string; dev: number; ino: number; entries: string[] }
}
export const awaitsReview = (f: BroughtFolder): boolean => f.arriving === true || (f.review.length > 0 && f.reviewedAt === undefined)

/** What an lstat said: the entry, `null` when there is none, `undefined` when it could not be read. */
export type Seen = { dev: number; ino: number } | null | undefined
/**
 * Is the folder of a record still the one on the disk? `gone` only when it is missing from a parent that is there (a drive
 * that is not mounted forgets nothing), `replaced` only when it is surely another folder. Anything in doubt is `same`: the
 * record keeps it closed.
 */
export function folderIdentity(id: { dev?: number; ino?: number }, here: Seen, parent: Seen): 'same' | 'gone' | 'replaced' {
  if (here === null) return parent ? 'gone' : 'same'
  if (!here || id.ino === undefined) return 'same'
  if (here.ino !== id.ino) return 'replaced'
  // A volume's number can change between boots; then the folder above has the new one too.
  return here.dev !== id.dev && parent?.dev === id.dev ? 'replaced' : 'same'
}

/** The brought folder that `cwd` is, or is inside of, when the person has not confirmed it yet. */
export function unreviewedAt(folders: Readonly<Record<string, BroughtFolder>> | undefined, cwd: string): string | null {
  for (const [folder, f] of Object.entries(folders ?? {})) {
    if (awaitsReview(f) && (cwd === folder || cwd.startsWith(folder + '/') || cwd.startsWith(folder + '\\'))) return folder
  }
  return null
}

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
