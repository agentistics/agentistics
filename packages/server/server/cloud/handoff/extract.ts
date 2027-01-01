/**
 * cloud/handoff/extract.ts — the ONE module that writes what a brought session contains.
 *
 * Its own extractor, not `remote-runner/checkpoint-io.ts`: that one runs inside a throwaway sandbox and follows a symlink.
 * Here (threat A7) every folder on the way is read with lstat and must be a real folder, every file is created exclusively
 * and never through a link, and everything goes into a folder this module has just created. Whatever fails, only the
 * folders made here are removed.
 *
 * Residual risk, accepted: between an lstat and the mkdir/open/rm after it, another process of the SAME user could swap a
 * folder for a link (Node has no `openat`). That process can already write anywhere this one can; nothing that comes in a
 * checkpoint runs while it is being written, so the content itself cannot win that race.
 */
import { closeSync, constants, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, writeSync, createReadStream } from 'node:fs'
import { dirname, join } from 'node:path'
import { readTar } from '../../../../vault/src/checkpoint/tar'
import { HandoffError, folderIdentity, isSafeName, type BroughtFolder, type Seen } from './rules'

/** A folder this module created, known by what it is on the disk and not only by its name. */
export interface FreshFolder { path: string; dev: number; ino: number }

const lstat = (path: string) => { try { return lstatSync(path) } catch { return null } }
export const isFree = (path: string): boolean => lstat(path) === null
export const isRealFolder = (path: string): boolean => lstat(path)?.isDirectory() === true
/** The folder with every link resolved (an assistant files a conversation under its real path), or null. */
export const realFolder = (path: string): string | null => { try { const p = realpathSync(path); return isRealFolder(p) ? p : null } catch { return null } }

/** Creates `path`; null when anything is already there, so an existing folder is never written into. */
export function createFresh(path: string): FreshFolder | null {
  try { mkdirSync(path) } catch (e) {
    if ((e as { code?: string }).code === 'EEXIST') return null
    throw new HandoffError('write_failed')
  }
  const st = lstatSync(path)
  return { path, dev: st.dev, ino: st.ino }
}

/** Removes a folder created here, if it still is that same folder. */
export function removeFresh(folder: FreshFolder): void {
  const st = lstat(folder.path)
  if (st?.isDirectory() && st.dev === folder.dev && st.ino === folder.ino) rmSync(folder.path, { recursive: true, force: true })
}

const seen = (path: string): Seen => { try { return lstatSync(path) } catch (e) { return (e as { code?: string }).code === 'ENOENT' ? null : undefined } }
export const folderState = (path: string, id: { dev?: number; ino?: number }) => folderIdentity(id, seen(path), seen(dirname(path)))

function removeSame(path: string, id: { dev?: number; ino?: number }): void {
  const st = seen(path)
  if (st && id.ino !== undefined && folderState(path, id) === 'same') removeFresh({ path, dev: st.dev, ino: st.ino })
}

/**
 * Removes what bringing a session made and did not finish. The conversation folder stays whole when it holds a name that
 * was not written by us: somebody used it since.
 */
export function discardCutOff(path: string, f: BroughtFolder): void {
  const c = f.conversation
  if (c && seen(c.path) && readdirSync(c.path).every(n => c.entries.includes(n))) removeSame(c.path, c)
  removeSame(path, f)
}

/** `<parent>/<name>`, with the parent made to exist (an assistant never used here has no folder yet). */
export function inExisting(parent: string, name: string): string {
  mkdirSync(parent, { recursive: true })
  return join(parent, name)
}

/** A private place for the opened parts until all of them are verified. */
export function createSpool(tmp: string): FreshFolder {
  const path = mkdtempSync(join(tmp, 'agentistics-handoff-'))
  const st = lstatSync(path)
  return { path, dev: st.dev, ino: st.ino }
}

/** Opens a NEW file at `rel` under `root`; refuses a link, an existing file and a name that reaches git's own folder. */
function openInside(root: string, rel: string, mode: number): number {
  if (!isSafeName(rel) || !isRealFolder(root)) throw new HandoffError('unsafe_content')
  const parts = rel.split('/')
  let at = root
  for (const segment of parts.slice(0, -1)) {
    at = join(at, segment)
    const st = lstat(at)
    if (st === null) mkdirSync(at)
    else if (!st.isDirectory()) throw new HandoffError('unsafe_content')
  }
  try {
    return openSync(join(at, parts.at(-1)!), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), mode)
  } catch (e) {
    throw new HandoffError(['EEXIST', 'ELOOP'].includes((e as { code?: string }).code ?? '') ? 'unsafe_content' : 'write_failed')
  }
}

function writeAll(fd: number, bytes: Uint8Array): void {
  for (let at = 0; at < bytes.length;) at += writeSync(fd, bytes, at)
}

/** A sink for one new file. `close` is safe to call twice. */
export function newFile(root: string, rel: string, mode = 0o644): { write(chunk: Uint8Array): void; end(): void } {
  const fd = openInside(root, rel, mode)
  let open = true
  return {
    write: chunk => { writeAll(fd, chunk) },
    end: () => { if (open) { open = false; closeSync(fd) } },
  }
}

/** A conversation's file: readable by its owner only, as the assistant itself keeps them. */
export function writeFresh(root: string, rel: string, text: string): void {
  const f = newFile(root, rel, 0o600)
  try { f.write(new TextEncoder().encode(text)) } finally { f.end() }
}

export const readSpooled = (path: string): string => readFileSync(path, 'utf8')

/** An empty file costs the archive nothing and the disk an inode: how many a session may bring. */
export const MAX_UNTRACKED = 50_000

/** The untracked files of the session, into the folder. Returns the names written. */
export async function extractUntracked(tarPath: string, root: string, max = MAX_UNTRACKED): Promise<string[]> {
  const names: string[] = []
  let file: ReturnType<typeof newFile> | null = null
  try {
    for await (const ev of readTar(createReadStream(tarPath) as AsyncIterable<Uint8Array>)) {
      if (ev.kind === 'start' && names.length >= max) throw new HandoffError('too_many_files')
      if (ev.kind === 'start') { file = newFile(root, ev.name); names.push(ev.name) }
      else if (ev.kind === 'data') file!.write(ev.chunk)
      else { file!.end(); file = null }
    }
  } finally { file?.end() }
  return names
}
