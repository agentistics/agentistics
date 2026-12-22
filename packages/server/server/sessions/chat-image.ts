/**
 * chat-image.ts — `agentistics_chat_image`: a session shows the owner an image that lives OUTSIDE its
 * workspace, inline in its own chat.
 *
 * WHY A DOOR AND NOT `curl /api/fleet/attach`. A session in no-questions mode has its `curl` refused by
 * the policy, so the upload route was unreachable for exactly the agent that needs it. This is the same
 * act behind the MCP's own proof: the file is read HERE, checked, and handed to the ONE existing writer
 * (`storeAttachment`) — no second store, no new raw write. The answer is the Markdown the session writes;
 * the chat already draws an attachment path inline (`ChatImage`).
 *
 * What it refuses, each in a plain sentence (never a code the model has to decode):
 * - a caller that is not a VERIFIED session, or that names a session other than itself;
 * - a path that, with every symlink followed, lands in a place that holds secrets (agentop's own
 *   directory, the vault, the keys and credential folders of this machine and of every harness);
 * - anything whose first bytes are not png / jpeg / gif / webp — the extension is never trusted;
 * - anything over `MAX_CHAT_IMAGE_BYTES`.
 */

import { basename, extname, join, resolve, sep } from 'node:path'
import { forbiddenPath } from './viewed-file'

/** The ceiling for one image shown in a chat: tighter than a general upload (`MAX_ATTACHMENT_BYTES`). */
export const MAX_CHAT_IMAGE_BYTES = 8 * 1024 * 1024

export type ImageKind = 'png' | 'jpeg' | 'gif' | 'webp'

/** PURE: what these bytes ARE, by signature — `null` for anything else (text renamed `.png`, SVG, …). */
export function sniffImage(b: Uint8Array): ImageKind | null {
  const at = (i: number, ...v: number[]) => v.every((x, k) => b[i + k] === x)
  if (b.length >= 8 && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'png'
  if (b.length >= 3 && at(0, 0xff, 0xd8, 0xff)) return 'jpeg'
  if (b.length >= 6 && at(0, 0x47, 0x49, 0x46, 0x38) && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61) return 'gif'
  if (b.length >= 12 && at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'webp'
  return null
}

const EXT_OF: Record<ImageKind, string> = { png: 'png', jpeg: 'jpg', gif: 'gif', webp: 'webp' }

/** Directories under the user's home that hold credentials of this machine or of a harness. */
const SECRET_HOME_DIRS = [
  '.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.netrc', '.config/gcloud', '.config/gh', '.config/opencode',
  '.local/share/opencode', '.claude', '.codex', '.gemini', '.copilot', '.kimi-code', '.hermes',
]

/** PURE: is this REAL (symlink-resolved) path somewhere an image must never be read from? */
export function deniedImagePath(
  realIn: string,
  o: { home: string; dataDir: string; extraDirs?: string[]; platform?: string },
): boolean {
  // macOS (APFS/HFS+) and Windows ignore letter case by default, and a realpath may keep the CASE THE CALLER
  // TYPED: `~/.AWS` is `~/.aws` there (and a name may be NFC or NFD). So on those platforms the path and every deny entry are compared NFC-normalised and
  // lower-cased (fail closed). Linux stays case-sensitive: `~/.AWS` is a different folder.
  const plat = o.platform ?? process.platform
  const ci = plat === 'darwin' || plat === 'win32'
  const fold = (s: string) => (ci ? s.normalize('NFC').toLowerCase() : s)
  const real = fold(realIn)
  const dataDir = fold(o.dataDir)
  const under = (d: string) => {
    const dir = fold(d)
    return !!dir && (real === dir || real.startsWith(dir.endsWith(sep) ? dir : dir + sep))
  }
  if (under(o.dataDir)) return true
  for (const d of o.extraDirs ?? []) if (under(d)) return true
  if (o.home && SECRET_HOME_DIRS.some(d => under(join(o.home, d)))) return true
  return forbiddenPath(real, dataDir)
}

export interface ChatImageRequest {
  path?: unknown
  alt?: unknown
  /** Optional: the session the image is for. Only ever the caller's OWN. */
  sessionId?: unknown
}

/** What a read-only open hands back: the three calls this needs (a node:fs/promises FileHandle fits). */
export interface ChatImageHandle {
  /** The open file descriptor (a FileHandle has it): the Linux post-open check resolves it through /proc. */
  fd?: number
  stat: () => Promise<{ size: number; dev: number | bigint; ino: number | bigint; nlink: number | bigint; isFile(): boolean }>
  read: (buf: Uint8Array, offset: number, length: number, position: number) => Promise<{ bytesRead: number }>
  close: () => Promise<void>
}

/** The READS this needs, handed in (node:fs/promises) so this module imports no filesystem module itself. */
export interface ChatImageFs {
  realpath: (p: string) => Promise<string>
  /** `stat` FOLLOWS links: asked of the real path BEFORE the open, it says what the open would touch. */
  stat: (p: string) => Promise<{ dev: number | bigint; ino: number | bigint; isFile: () => boolean }>
  /** A read-only open (the route hands `fs.open` in under this name: the lint reads any `open(` call as a writer). */
  openReadOnly: (p: string, flags: number) => Promise<ChatImageHandle>
  /** `fs.constants` — O_NOFOLLOW makes the open itself refuse a link swapped in after the check. */
  constants: { O_RDONLY: number; O_NOFOLLOW: number; O_NONBLOCK: number; O_NOFOLLOW_ANY?: number }
  /**
   * The macOS self-test's scratch directory (make / link / dispose), HANDED IN like the rest so this
   * module imports no filesystem module. Absent → the self-test cannot run → the tool stays off on macOS.
   */
  scratch?: {
    /** A fresh private directory under the given prefix; returns its path. */
    makeDir: (prefix: string) => Promise<string>
    /** A directory (and its parents) at the path. */
    makeSub: (p: string, o: { recursive: boolean }) => Promise<unknown>
    /** A symbolic link at `p` pointing to `target`. */
    makeLink: (target: string, p: string) => Promise<unknown>
    /** Remove the whole tree at `p`. */
    dispose: (p: string, o: { recursive: boolean; force: boolean }) => Promise<unknown>
  }
  /** Where the scratch directory is made (`os.tmpdir()`), handed in for the same reason. */
  tmpdir?: () => string
}

export interface ChatImageDeps {
  fs: ChatImageFs
  home: string
  dataDir: string
  extraDirs: string[]
  /** The platform the kernel guarantees are judged for (default `process.platform`); tests inject it. */
  platform?: string
  /**
   * The one attachment writer (`storeAttachment`, attachment-web.ts), HANDED IN by the route that already
   * imports it — this module names no writer itself, so it is no new importer of a raw-writer helper.
   */
  store: (lang: 'pt' | 'en', file: { name: string; bytes: Uint8Array }, sessionId?: string) => Promise<{ ok: boolean; path?: string; name?: string; message?: string }>
}

export type ChatImageAnswer =
  | { ok: true; path: string; markdown: string }
  | { ok: false; status: number; message: string }

const TOO_BIG = `That image is over the ${MAX_CHAT_IMAGE_BYTES / (1024 * 1024)} MB limit.`
const UNSUPPORTED = 'Showing images from outside the workspace is not available on this system yet.'
/** macOS 11+ `<fcntl.h>`: the open refuses a symlink in ANY component of the path, not only the last. */
const O_NOFOLLOW_ANY_DARWIN = 0x20000000
const no = (status: number, message: string): ChatImageAnswer => ({ ok: false, status, message })

/** Alt text that cannot break out of the Markdown it is placed in. */
function cleanAlt(alt: unknown, fallback: string): string {
  const s = (typeof alt === 'string' ? alt : '').replace(/[\[\]()\r\n\s]+/g, ' ').trim().slice(0, 120)
  return s || fallback
}

let darwinSelfTest: Promise<boolean> | null = null
/** Tests only: forget the cached self-test verdict. */
export function resetDarwinSelfTest(): void { darwinSelfTest = null }

/**
 * ONE-TIME (per process) proof that this macOS kernel honours O_NOFOLLOW_ANY: a symlinked PARENT must make
 * the open fail. A flag the kernel silently ignored would reopen the parent-swap race, so a pass is required
 * before the first read; any failure (open succeeds, scratch missing, setup error) disables the tool.
 */
function darwinHonoursNoFollowAny(deps: ChatImageDeps, flags: number): Promise<boolean> {
  darwinSelfTest ??= (async () => {
    const sc = deps.fs.scratch
    if (!sc || !deps.fs.tmpdir) return false
    let made = ''
    try {
      made = await sc.makeDir(join(deps.fs.tmpdir(), 'agentistics-nofollow-'))
      // Resolved first: on macOS the tmp dir sits under /var, itself a link to /private/var, which would
      // make the positive control below fail for a reason that has nothing to do with the flag.
      const dir = await deps.fs.realpath(made)
      await sc.makeSub(join(dir, 'real', 'sub'), { recursive: true })
      await sc.makeLink(join(dir, 'real'), join(dir, 'link'))
      // The probe: through a symlinked PARENT the open must fail with ELOOP — and only ELOOP. Any other
      // error (ENOENT, EACCES, EISDIR…) proves nothing about the flag, so it disables the tool.
      let probe: ChatImageHandle | null = null
      try {
        probe = await deps.fs.openReadOnly(join(dir, 'link', 'sub'), flags)
      } catch (err) {
        if ((err as { code?: unknown } | null)?.code !== 'ELOOP') return false
      }
      if (probe) {
        await probe.close().catch(() => {})
        return false // opened THROUGH the link: the flag is not honoured
      }
      // Positive control: the same flags on the real, link-free path MUST open, or the flag set is broken.
      try {
        const ctl = await deps.fs.openReadOnly(join(dir, 'real', 'sub'), flags)
        await ctl.close().catch(() => {})
        return true
      } catch {
        return false
      }
    } catch {
      return false
    } finally {
      if (made) await sc.dispose(made, { recursive: true, force: true }).catch(() => {})
    }
  })().then(ok => {
    if (!ok) console.warn('chat-image: O_NOFOLLOW_ANY is not honoured on this system; showing outside images is disabled.')
    return ok
  })
  return darwinSelfTest
}

/** `sender` is the VERIFIED session id (or `null` when the proof did not check out). */
export async function attachChatImage(
  sender: string | null,
  req: ChatImageRequest,
  deps: ChatImageDeps,
): Promise<ChatImageAnswer> {
  if (!sender) return no(403, 'Only a session started by agentistics can show an image in its chat.')
  if (typeof req.sessionId === 'string' && req.sessionId !== '' && req.sessionId !== sender) {
    return no(403, 'A session can only show images in its own chat.')
  }
  if (typeof req.path !== 'string' || req.path.trim() === '') return no(400, 'Give the absolute path of an image file.')
  if (!req.path.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(req.path)) return no(400, 'The image path must be absolute.')

  // Only the two platforms whose kernel guarantee is understood: linux (/proc names the fd) and darwin
  // (O_NOFOLLOW_ANY, proven by the self-test). Anything else is refused outright.
  const platform = deps.platform ?? process.platform
  if (platform !== 'linux' && platform !== 'darwin') return no(501, UNSUPPORTED)
  const c = deps.fs.constants
  let flags = c.O_RDONLY | c.O_NOFOLLOW | c.O_NONBLOCK
  if (platform === 'darwin') {
    flags |= c.O_NOFOLLOW_ANY ?? O_NOFOLLOW_ANY_DARWIN
    if (!(await darwinHonoursNoFollowAny(deps, flags))) return no(501, UNSUPPORTED)
  }

  let real: string
  try {
    real = await deps.fs.realpath(resolve(req.path))
  } catch {
    return no(404, 'That file does not exist.')
  }
  // Denied BEFORE a byte is read: the verdict is about where it really is, every link followed.
  if (deniedImagePath(real, deps)) return no(403, 'That file is in a protected location and cannot be shown in the chat.')

  // Pre-open stat (follows links): a device, FIFO, socket or directory is refused WITHOUT being opened —
  // opening some of them has effects of its own (/dev/ptmx makes a pty, a serial port toggles DTR).
  try {
    const pre = await deps.fs.stat(real)
    if (typeof pre.isFile !== 'function' || !pre.isFile()) return no(400, 'That path is not a regular file.')
  } catch {
    return no(403, 'That file could not be read.')
  }

  // ONE open, by the real path, refusing a link (O_NOFOLLOW; on macOS O_NOFOLLOW_ANY for every component).
  let fh: ChatImageHandle
  try {
    fh = await deps.fs.openReadOnly(real, flags)
  } catch {
    return no(403, 'That file could not be read.')
  }
  let bytes: Uint8Array
  try {
    const st = await fh.stat()
    if (!st.isFile()) return no(400, 'That path is not a regular file.')
    // A hard link leaves no trace in the real path: a file with several names is never an image of the user's own.
    if (Number(st.nlink) > 1) return no(403, 'That file has more than one name (a hard link) and cannot be shown in the chat.')
    // It must be the file the path check judged, not another one put there since.
    // O_NOFOLLOW guards only the LAST component: a PARENT directory swapped for a link after the realpath
    // is followed by the open. So the opened FD is resolved again and judged by the same deny list.
    // Linux: /proc/self/fd/<n> names what the descriptor really is. macOS (no F_GETPATH from node): the
    // kernel refuses the swapped link at the open (O_NOFOLLOW_ANY, proven by the self-test); the fresh
    // realpath and dev/ino checks below are defence in depth by NAME, not the guarantee.
    if (platform === 'linux' && typeof fh.fd === 'number') {
      const viaFd = await deps.fs.realpath(`/proc/self/fd/${fh.fd}`).catch(() => null)
      if (!viaFd || viaFd !== real || deniedImagePath(viaFd, deps)) return no(403, 'That file changed while it was being read.')
    }
    const fresh = await deps.fs.realpath(real).catch(() => null)
    if (!fresh || fresh !== real || deniedImagePath(fresh, deps)) return no(403, 'That file changed while it was being read.')
    const named = await deps.fs.stat(real).catch(() => null)
    if (!named || named.dev !== st.dev || named.ino !== st.ino) return no(403, 'That file changed while it was being read.')
    if (st.size > MAX_CHAT_IMAGE_BYTES) return no(413, TOO_BIG)
    if (st.size === 0) return no(400, 'That file is empty.')
    // Read THROUGH the fd, never more than the ceiling + 1 byte, in case the file grew after the stat.
    const buf = new Uint8Array(MAX_CHAT_IMAGE_BYTES + 1)
    let n = 0
    while (n < buf.length) {
      const { bytesRead } = await fh.read(buf, n, buf.length - n, n)
      if (bytesRead === 0) break
      n += bytesRead
    }
    if (n > MAX_CHAT_IMAGE_BYTES) return no(413, TOO_BIG)
    bytes = buf.subarray(0, n)
  } catch {
    return no(403, 'That file could not be read.')
  } finally {
    await fh.close().catch(() => {})
  }
  const kind = sniffImage(bytes)
  if (!kind) return no(415, 'That file is not a png, jpeg, gif or webp image.')

  // The stored name carries the REAL type, whatever the original extension claimed.
  const stem = basename(real, extname(real)) || 'image'
  const stored = await deps.store('en', { name: `${stem}.${EXT_OF[kind]}`, bytes }, sender)
  if (!stored.ok || !stored.path) return no(500, stored.message ?? 'The image could not be stored.')
  const alt = cleanAlt(req.alt, stem)
  return { ok: true, path: stored.path, markdown: `![${alt}](${stored.path})` }
}
