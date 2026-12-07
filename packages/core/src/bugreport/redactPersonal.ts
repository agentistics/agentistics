/**
 * redactPersonal.ts — layer 4 of the bug-report redaction: personal and third-party data that is
 * not a credential. E-mail, IP addresses, internal hosts, URLs carrying credentials or a query
 * string, query strings on relative routes, and absolute file paths.
 *
 *   e-mail                         -> [EMAIL]
 *   IPv4 / IPv6 (with its zone)    -> [IP]
 *   internal host (`*.local`, `*.internal`, `*.lan`, a name with no dot, a private-IP host) -> [HOST]
 *   URL with `user:pass@` or `?…`  -> scheme + public host + path, no credential, no query, no port
 *   `/route?name=value`            -> `/route`
 *   absolute path                  -> [CAMINHO]/name.ext   (the file name and extension survive)
 *
 * A public URL with nothing to strip is left exactly as it is, whatever its path says.
 *
 * It is a SAFETY NET, NEVER A GUARANTEE: names of people, customers and repositories cannot be
 * detected reliably, which is why the card shows the whole text and asks the person to check it.
 *
 * LINEAR TIME: e-mails, IPv6 and paths are hand-written scans (find the anchor, walk to the edge,
 * never walk the same stretch twice); no pattern ends in an unanchored `x+$`.
 *
 * Expects text already passed through `normalizeText` (the pipeline does it first).
 *
 * PURE and runtime-neutral (Bun, browsers, Workers): lookbehind, sticky and `\p{…}` only.
 */
import { ROUTE_ROOTS } from './routes'

export const EMAIL_MARK = '[EMAIL]'
export const IP_MARK = '[IP]'
export const HOST_MARK = '[HOST]'
export const PATH_MARK = '[CAMINHO]'

export interface PersonalOptions {
  /** The machine's own home folder, when it is not under `/home` or `/Users`. */
  home?: string
}

type Span = [start: number, end: number, to: string]

function splice(text: string, spans: Span[]): string {
  if (spans.length === 0) return text
  let out = ''
  let last = 0
  for (const [start, end, to] of spans) {
    out += text.slice(last, start) + to
    last = end
  }
  return out + text.slice(last)
}

function trimEndChars(s: string, chars: string): string {
  let end = s.length
  while (end > 0 && chars.includes(s[end - 1]!)) end--
  return s.slice(0, end)
}

const CLOSERS: Record<string, string> = { ')': '(', ']': '[', '}': '{' }

/** The sentence punctuation at the end of a token. A closer that has its opener stays with the token. */
function trailingPunct(s: string): string {
  const count = (ch: string): number => {
    let n = 0
    for (let i = 0; i < s.length; i++) if (s[i] === ch) n++
    return n
  }
  const unmatched: Record<string, number> = {}
  let end = s.length
  while (end > 0) {
    const c = s[end - 1]!
    if (!'.,;:!'.includes(c)) {
      const opener = CLOSERS[c]
      if (opener === undefined) break
      unmatched[c] ??= count(c) - count(opener)
      if (unmatched[c]! <= 0) break
      unmatched[c]!--
    }
    end--
  }
  return s.slice(end)
}

// --- IP addresses ---------------------------------------------------------------------------

function parseV4(s: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s)
  if (!m) return null
  const oct = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])]
  return oct.every(n => n <= 255) ? oct : null
}

function isPrivateV4(o: number[]): boolean {
  const [a, b] = o as [number, number, number, number]
  return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127)
}

const MAX_V6_LENGTH = 45 // the longest textual form there is

function isValidV6(tok: string): boolean {
  if (tok.length < 2 || tok.length > MAX_V6_LENGTH || tok.includes(':::')) return false
  const dbl = tok.indexOf('::')
  if (dbl !== tok.lastIndexOf('::')) return false
  const halves = dbl === -1 ? [tok] : [tok.slice(0, dbl), tok.slice(dbl + 2)]
  let groups = 0
  for (let h = 0; h < halves.length; h++) {
    const half = halves[h]!
    if (half === '') continue
    const parts = half.split(':')
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i]!
      if (p.includes('.')) {
        if (h !== halves.length - 1 || i !== parts.length - 1 || parseV4(p) === null) return false
        groups += 2
      } else if (/^[0-9A-Fa-f]{1,4}$/.test(p)) groups += 1
      else return false
    }
  }
  return dbl === -1 ? groups === 8 : groups <= 7
}

function redactIPv6(text: string): string {
  const spans: Span[] = []
  const zone = /%[0-9A-Za-z._~-]{1,64}/y
  for (const m of text.matchAll(/[0-9A-Fa-f:.]{2,}/g)) {
    const run = m[0]
    if (run.indexOf(':') === run.lastIndexOf(':')) continue
    if (/[A-Za-z_]/.test(text[m.index + run.length] ?? '')) continue
    // glued to a word: only `ip:2001:db8::1`, where one colon separates the label from the address
    if (/[A-Za-z_]/.test(text[m.index - 1] ?? '') && !(run[0] === ':' && run[1] !== ':')) continue
    let start = 0
    while (run[start] === '.' || (run[start] === ':' && run[start + 1] !== ':')) start++
    let end = run.length
    while (end > start && run[end - 1] === '.') end--
    if (!isValidV6(run.slice(start, end))) {
      let k = end
      while (k > start && (run[k - 1] === '.' || run[k - 1] === ':')) k--
      if (run.startsWith('::', k) && isValidV6(run.slice(start, k + 2))) end = k + 2
      else if (isValidV6(run.slice(start, k))) end = k
      else continue
    }
    const address = run.slice(start, end)
    if (!/\d/.test(address)) {
      // `A::B` and `Add::add` are code; `dead:beef::` is an address
      const groups = address.split(':').filter(Boolean)
      if (groups.length < 2 || !groups.every(g => g.length === 4)) continue
    }
    let to = m.index + end
    zone.lastIndex = to
    if (zone.test(text)) to = zone.lastIndex
    spans.push([m.index + start, to, IP_MARK])
  }
  return splice(text, spans)
}

function redactIPv4(text: string): string {
  return text
    .replace(/(?<=\d)\[\.\](?=\d)/g, '.')
    .replace(/(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?!\d|\.\d)/g, (tok: string) => (parseV4(tok) ? IP_MARK : tok))
}

// --- Hosts, URLs and routes -----------------------------------------------------------------

const PRIVATE_SUFFIX = /\.(?:local|internal|lan|localdomain|intranet|corp|home|private|localhost)$/i

function hostMark(rawHost: string): string {
  const host = rawHost.toLowerCase().replace(/\.$/, '')
  if (host.startsWith('[')) return host.includes(':') ? IP_MARK : rawHost // `[HOST]` / `[IP]` are our own marks
  const v4 = parseV4(host)
  if (v4) return isPrivateV4(v4) ? HOST_MARK : IP_MARK
  if (!host.includes('.') || PRIVATE_SUFFIX.test(host)) return HOST_MARK
  return host
}

const HOME_FILE = /^(?:\/(?:home|users)\/|[A-Za-z]:[\\/]+users[\\/]|\/(?:mnt\/)?[a-z]\/users\/)/i
const HOME_IN_URL = /\/(?:@fs\/|(?:home|Users)\/[^/])/

function redactUrls(text: string): string {
  return text.replace(
    /\b([a-z][a-z0-9+.-]{1,20}):\/\/([^\s/?#"'<>`)]*)([^\s?#"'<>`]*)(\?[^\s#"'<>`]*)?(#[^\s"'<>`]*)?/gi,
    (whole: string, scheme: string, authority: string, path: string, query: string | undefined, frag: string | undefined, at0: number) => {
      // `\nfile:///…` in a JSON-escaped log: the `n` is a line break, the scheme starts after it
      if (/^[nrt]/.test(scheme) && text[at0 - 1] === '\\') return whole[0]! + redactUrls(whole.slice(1))
      const tail = trailingPunct(frag ?? query ?? path)
      // a URL that names a local file (`file:`, `webpack:///…`, `vscode://file/…`) is a path
      if (scheme.toLowerCase() === 'file' || (authority === '' && path !== '') || (authority === 'file' && path !== '')) {
        // under a home folder the name may hold spaces the URL stops at: hand the plain path to `redactPaths`
        const plain = `${authority}${path}`.replace(/^\/(?=[A-Za-z]:[\\/])/, '')
        if (HOME_FILE.test(plain) && !/[\w.\\/~]/.test(text[at0 - 1] ?? '')) return plain
        return pathMark(`${authority}${path}`) + tail
      }
      if (authority === '' && path === '') return whole
      const at = authority.lastIndexOf('@')
      const hostPort = at === -1 ? authority : authority.slice(at + 1)
      const host = hostPort.startsWith('[') ? hostPort.slice(0, hostPort.indexOf(']') + 1 || hostPort.length) : hostPort.replace(/:\d*$/, '')
      const mark = hostMark(host)
      const isPublic = !mark.startsWith('[') && mark === host.toLowerCase().replace(/\.$/, '')
      if (isPublic && at === -1 && !query && !frag && !/:\d+$/.test(hostPort)) return whole
      let cleanPath = frag || query ? path : path.slice(0, path.length - tail.length)
      if (!isPublic && HOME_IN_URL.test(cleanPath)) cleanPath = `/${pathMark(cleanPath)}`
      return `${scheme}://${mark}${cleanPath}${tail}`
    },
  )
}

/** `GET /cb?code=…` has no scheme, but its query string leaves the machine all the same. */
function redactRouteQueries(text: string): string {
  return text.replace(/[^\s"'<>`]+/g, (tok: string) => {
    const q = tok.indexOf('?')
    if (q <= 0) return tok
    const head = tok.slice(0, q)
    const query = tok.slice(q + 1)
    if (!head.includes('/') || head.includes('://') || !query.includes('=')) return tok
    return head + trailingPunct(query)
  })
}

const PRIVATE_HOST_RE = /(?<![\w.-])(?:[A-Za-z0-9-]+\.)+(?:local|internal|lan|localdomain|intranet|corp|home|private)(?![\w-])(?!\.[A-Za-z0-9])/gi

// --- E-mail ---------------------------------------------------------------------------------

const LOCAL_CHAR = /[\p{L}\p{N}._%+\-]/u
const DOMAIN_CHAR = /[\p{L}\p{N}.\-]/u

function validDomain(d: string): boolean {
  if (d.length < 4) return false
  const labels = d.split(/[.。]/)
  if (labels.length < 2 || labels.some(l => l === '' || l.startsWith('-') || l.endsWith('-'))) return false
  const tld = labels[labels.length - 1]!
  return /^\p{L}{2,}$/u.test(tld) || /^xn--[a-z0-9-]+$/i.test(tld)
}

function domainEnd(text: string, from: number): number {
  let end = from
  // U+3002 is a label separator too, but only before ASCII: after an address it ends a sentence
  while (end < text.length && (DOMAIN_CHAR.test(text[end]!) || (text[end] === '。' && /[A-Za-z]/.test(text[end + 1] ?? '')))) end++
  return end
}

const isBlank = (c: string | undefined): boolean => c === ' ' || c === '\t'

function redactEmails(text: string): string {
  const spans: Span[] = []
  let last = 0
  for (let at = text.indexOf('@'); at !== -1; at = text.indexOf('@', at + 1)) {
    if (at < last) continue
    // the local part may sit on the previous line
    let localEnd = at
    let k = at
    while (k > last && at - k < 8 && isBlank(text[k - 1])) k--
    if (k > last && text[k - 1] === '\n') {
      localEnd = k - 1
      while (localEnd > last && k - 1 - localEnd < 8 && isBlank(text[localEnd - 1])) localEnd--
    }
    let start = localEnd
    while (start > last) {
      const c = text[start - 1]!
      if (LOCAL_CHAR.test(c)) start--
      else if ((c === "'" || c === '’') && start - 2 >= last && /\p{L}/u.test(text[start - 2]!)) start--
      else break
    }
    if (start === localEnd) continue
    let from = at + 1
    const gap = /^[ \t]*\n?[ \t]*/.exec(text.slice(from, from + 8))![0]
    if (gap.length > 0 && !DOMAIN_CHAR.test(text[from] ?? '')) from += gap.length
    let end = domainEnd(text, from)
    let domain = text.slice(from, end)
    if (!validDomain(trimEndChars(domain, '.-')) && text[end] === '\n') {
      // a domain broken in two by one line break
      let next = end + 1
      while (next - end <= 8 && isBlank(text[next])) next++
      const nextEnd = domainEnd(text, next)
      const joined = domain + text.slice(next, nextEnd)
      if (nextEnd > next && validDomain(trimEndChars(joined, '.-'))) { domain = joined; end = nextEnd }
    }
    const trimmed = trimEndChars(domain, '.-')
    if (!validDomain(trimmed)) continue
    end -= domain.length - trimmed.length
    spans.push([start, end, EMAIL_MARK])
    last = end
  }
  return splice(text, spans)
}

// --- Absolute paths -------------------------------------------------------------------------

const UNIX_ROOTS = new Set([
  'home', 'users', 'root', 'mnt', 'tmp', 'var', 'etc', 'opt', 'usr', 'volumes', 'private', 'srv', 'media',
  'run', 'proc', 'sys', 'dev', 'library', 'applications', 'workspace', 'workspaces', 'app', 'snap', 'nix',
  'boot', 'bin', 'sbin', 'lib', 'lib64', 'work', 'projects', 'repo', 'repos', 'code', 'github', 'git',
])

/** Roots that are also the name of a command or a route: a path only with more than the root and one name. */
const WEAK_ROOTS = new Set(['code', 'git', 'run', 'work', 'repo', 'app'])

function isUnixAbsolutePath(body: string, weakOk = false): boolean {
  const segs = trimEndChars(body, '.,;:!').split('/').filter(s => s !== '')
  if (segs.length === 0) return false
  const first = segs[0]!
  const root = first.toLowerCase()
  // `/run the tests`, `/code review`, `/git status`, `page /repo/abc` are commands and routes of ours
  if (UNIX_ROOTS.has(root)) {
    return weakOk || !WEAK_ROOTS.has(root) || segs.length >= 3 || (segs.length === 2 && HAS_EXT.test(segs[1]!))
  }
  if (segs.length < 2) return false
  if (ROUTE_ROOTS.has(first.toLowerCase()) || /^v\d+$/i.test(first)) return false
  return /\.[A-Za-z0-9]{1,8}(?::\d+(?::\d+)?)?$/.test(segs[segs.length - 1]!)
}

function basenameOf(path: string): string {
  const segs = path.startsWith('/') || path.startsWith('~') ? path.split(/\/+/) : path.split(/[\\/]+/)
  return segs[segs.length - 1] ?? ''
}

function pathMark(path: string): string {
  const suffix = /(:\d+(?::\d+)?)$/.exec(path)?.[1] ?? ''
  const base = trimEndChars(basenameOf(suffix ? path.slice(0, -suffix.length) : path), '.,;:!)]}')
  if (base.length > 80 || !/^[^\n]+\.[A-Za-z0-9]{1,12}$/.test(base)) return PATH_MARK + suffix
  return `${PATH_MARK}/${base}${suffix}`
}

const isSep = (c: string | undefined): boolean => c === '/' || c === '\\'
const isLetter = (c: string | undefined): boolean => c !== undefined && /\p{L}/u.test(c)
const HAS_EXT = /\.[A-Za-z0-9]{1,8}$/
const OWN_MARK = /\[(?:CAMINHO|EMAIL|IP|HOST|REDACTED)\]/y
/** Words that start a sentence after a path, never the second word of a folder name. */
const PROSE = new Set([
  'and', 'or', 'the', 'to', 'run', 'see', 'in', 'at', 'with', 'is', 'are', 'was', 'failed', 'error', 'from', 'for',
  'on', 'not', 'but', 'then', 'when', 'it', 'now', 'open', 'read', 'ou', 'em', 'para', 'com', 'que', 'foi',
])
/** Words that may sit inside a folder name (`Projeto para Acme`) when the segment closes like the path does. */
const LINK_WORDS = new Set(['para', 'com', 'em', 'ou', 'que', 'for', 'with', 'and', 'in', 'or'])
const ERROR_WORDS = /^(?:error|exception|warning|failed|erro|falha)$/i
const CONNECTORS = new Set(['de', 'da', 'do', 'das', 'dos', 'of', 'e', '&', '-'])
const MAX_SPACED_SEGMENT = 128
/** How far a refused command-like root may look ahead; a longer unclear path is masked, never left. */
const WEAK_PROBE = 96

/** Where a segment with no spaces ends. */
function bareEnd(text: string, from: number, unix: boolean): number {
  let i = from
  while (i < text.length) {
    const c = text[i]!
    if (c === '[') {
      OWN_MARK.lastIndex = i
      if (OWN_MARK.test(text)) { i = OWN_MARK.lastIndex; continue }
    }
    if (c === "'" && isLetter(text[i - 1]) && isLetter(text[i + 1])) { i++; continue }
    if (unix && c === '\\' && text[i + 1] === ' ') { i += 2; continue }
    if (isSep(c) || /[\s"'`<>|*?(){}[\],;:]/.test(c)) break
    i++
  }
  return i
}

/** Is `Ana Maria Souza` (between two separators) one folder, and not the prose between two paths? */
function isSpacedName(segment: string, isUser: boolean, loose: boolean): boolean {
  if (segment.startsWith(' ') || segment.endsWith(' ')) return false
  const words = segment.split(' ')
  if (words.length > (isUser ? 5 : 6) || words.some(w => w === '' || /^-{1,2}\w/.test(w))) return false
  if (words.slice(0, -1).some(w => /[.,;:]$/.test(w) || HAS_EXT.test(w))) return false
  const rest = words.slice(1)
  if (rest.some(w => PROSE.has(w.toLowerCase()) && !(loose && LINK_WORDS.has(w.toLowerCase())))) return false
  if (isUser || rest.every(w => /^[\p{Lu}\p{N}([&{-]/u.test(w) || CONNECTORS.has(w) || (loose && (LINK_WORDS.has(w) || /^[oa]s?$/.test(w))))) return true
  return words.length <= 3
}

/** The separator closing a segment that holds spaces, or -1. */
function spacedSegmentEnd(text: string, from: number, scanFrom: number, isUser: boolean, pathSep: string): number {
  for (let i = scanFrom; i < text.length && i - from <= MAX_SPACED_SEGMENT; i++) {
    const c = text[i]!
    if (isSep(c)) return isSpacedName(text.slice(from, i), isUser, pathSep === '\\' || c === '/') ? i : -1
    if (/[\n\r"`<>|*?:]/.test(c)) return -1
  }
  return -1
}

/** A LAST segment with spaces (`C:\Users\Ana Maria`, `My Plan.txt`): capitalised words belong to it. */
function absorbWords(text: string, end: number, last: string, isUser: boolean): number {
  const next = / ([^\s"'`<>|*?(){}[\],;:/\\]+(?:'\p{L}[^\s"'`<>|*?(){}[\],;:/\\]*)*)/uy
  let piece = last
  for (let n = 0; n < 4 && !HAS_EXT.test(piece); n++) {
    next.lastIndex = end
    const m = next.exec(text)
    if (!m) break
    const word = trimEndChars(m[1]!, '.!')
    const after = text[next.lastIndex]
    if (isSep(after)) break
    // `ls: /Users/Ana Maria: No such file`: in a user's own folder a colon after the word is the
    // message's, unless the word itself starts the message
    if (after === ':' && !(isUser && !ERROR_WORDS.test(word))) break
    // `PS C:\Users\ana maria> dir`: a prompt sign right after the word closes a user's folder name
    if (isUser && (after === '>' || /[$#]$/.test(word)) && !PROSE.has(word.toLowerCase().replace(/[$#]$/, ''))) { end = next.lastIndex; break }
    if (CONNECTORS.has(word.toLowerCase())) {
      // `Ana de Souza`: a connector joins a capitalised word that follows it
      const stop = next.lastIndex
      next.lastIndex = stop
      const second = next.exec(text)
      if (!second || !/^\p{Lu}/u.test(second[1]!) || isSep(text[next.lastIndex])) break
      end = next.lastIndex
      piece = trimEndChars(second[1]!, '.!')
      continue
    }
    if (PROSE.has(word.toLowerCase()) || !(/^\p{Lu}/u.test(word) || HAS_EXT.test(word))) break
    end = next.lastIndex
    piece = word
  }
  return end
}

/** Where the path that has a segment starting at `from` ends. */
function pathEnd(text: string, from: number, quote: string, rooted: boolean, parent: string, unix: boolean, pathSep: string, max = Infinity): number {
  if (quote !== '') {
    for (let i = from; i < text.length && i - from <= 512 && text[i] !== '\n'; i++) {
      if (text[i] === quote && !(quote === "'" && isLetter(text[i + 1]))) {
        let end = i
        while (end > from && text[end - 1] === '\\') end--
        return end
      }
    }
  }
  let pos = from
  let prev = parent
  for (;;) {
    if (pos - from > max) return pos
    const isUser = prev === 'users' || prev === 'home'
    let end = bareEnd(text, pos, unix)
    let sep = isSep(text[end]) ? end : -1
    if (sep === -1 && end > pos && (text[end] === ' ' || text[end] === '(')) sep = spacedSegmentEnd(text, pos, end, isUser, pathSep)
    if (sep !== -1) {
      prev = text.slice(pos, sep).toLowerCase()
      pos = sep
      while (isSep(text[pos])) pos++
      continue
    }
    if ((rooted || prev === 'volumes') && end > pos) end = absorbWords(text, end, text.slice(pos, end), isUser || prev === 'volumes')
    const position = /(?::\d+){1,2}/y
    position.lastIndex = end
    return position.test(text) ? position.lastIndex : end
  }
}

const PATH_ANCHOR = /\b[a-z][a-z0-9+.-]{1,20}:\/\/|(?:(?<![A-Za-z0-9])|(?<=\\[nrt]))[A-Za-z]:[\\/]+|~[A-Za-z0-9_.-]{0,32}\/|(?<!\\)\\{2,}(?=[^\s\\/:*?"<>|])|\\(?=(?:Users|home)\\)|\/\/(?=wsl[.$])|\//gi
const HOME_ROOT = /\/(?:(?:home|users)\/|(?:mnt\/)?[a-z]\/users\/)/iy

function redactPaths(text: string, ownHome: string): string {
  const spans: Span[] = []
  const anchor = new RegExp(PATH_ANCHOR)
  const home = trimEndChars(ownHome, '/')
  const lowerHome = home.toLowerCase()
  for (let m = anchor.exec(text); m !== null; m = anchor.exec(text)) {
    const at = m.index
    const found = m[0]
    // in a JSON-escaped log `\n` is a line break, not a letter glued to the path
    const before = /\\[nrt]$/.test(text.slice(Math.max(0, at - 2), at)) ? '\n' : text[at - 1] ?? ''
    let from = at + found.length
    let goesUpHere = false
    let weakRoot = false
    let weakLength = 0
    // the machine's own home folder is known whole, spaces and all: walk on from the end of it
    const ownHere = home.length > 1 && text.slice(at, at + home.length).toLowerCase() === lowerHome &&
      !/^[\p{L}\p{N}_-]/u.test(text.slice(at + home.length, at + home.length + 2))
    let rooted = true
    if (found.endsWith('://')) {
      // a URL that survived `redactUrls` is public or already clean: its path is not a file
      const rest = /[^\s"'<>`]*/y
      rest.lastIndex = from
      rest.exec(text)
      anchor.lastIndex = rest.lastIndex
      continue
    }
    if (found.startsWith('~')) {
      if (/[\w/.~\\%+-]/.test(before)) continue
    } else if (found.startsWith('\\\\')) {
      if (/[:\w]/.test(before)) continue
    } else if (found === '\\') {
      if (/[\w.:\\]/.test(before)) continue
    } else if (found === '/') {
      if (text.startsWith(PATH_MARK, at - PATH_MARK.length)) continue
      HOME_ROOT.lastIndex = at
      if (HOME_ROOT.test(text) || ownHere) {
        // `src/home/page.tsx` is relative; `-I/home/…`, `cwd:/home/…` and `@/home/…` are not,
        // and neither is `../../home/ana`: going up lands in a folder of somebody's
        const shortFlag = /(?:^|\s)-[A-Za-z]$/.test(text.slice(Math.max(0, at - 3), at))
        const goesUp = text.slice(at - 2, at) === '..' && (at === 2 || !/[\w.]/.test(text[at - 3]!))
        if (/[\w.\\/~]/.test(before) && !shortFlag && !goesUp) continue
        goesUpHere = goesUp && /[\w.\\/~]/.test(before)
      } else {
        if (/[\w/.~:\\@%+\-\]]/.test(before)) continue
        const body = /[^\s"'`<>|*?(){}[\],;\\]*/y
        body.lastIndex = from
        const tok = body.exec(text)![0]
        if (!isUnixAbsolutePath(tok, true)) { anchor.lastIndex = from + tok.length; continue }
        rooted = false
        weakRoot = WEAK_ROOTS.has(tok.split('/')[0]!.toLowerCase())
        weakLength = tok.length
      }
    }
    const quote = before === '"' || before === '`' || (before === "'" && !isLetter(text[at - 2])) ? before : ''
    const parent = /(?:users|home)[\\/]+$/i.exec(found)?.[0].replace(/[\\/]+$/, '').toLowerCase() ?? ''
    if (ownHere) from = at + home.length
    const unixLike = found[0] === '/' || found[0] === '~'
    const sepChar = found.includes('\\') ? '\\' : '/'
    // a root that is also a command is judged on the whole path, folders with spaces included. A
    // refusal leaves the rest of the text to be read again, so the walk that decides it is capped:
    // `\n/run x\n/run x…` would otherwise walk to the end of the text from every anchor
    if (weakRoot) {
      const probeEnd = pathEnd(text, from, quote, rooted, parent, unixLike, sepChar, WEAK_PROBE)
      const probe = text.slice(at, probeEnd)
      if (probeEnd - from <= WEAK_PROBE && !isUnixAbsolutePath(trimEndChars(probe, '.,;:!').slice(1))) { anchor.lastIndex = from + weakLength; continue }
    }
    const end = pathEnd(text, from, quote, rooted, parent, unixLike, sepChar)
    const whole = text.slice(at, end)
    const core = trimEndChars(whole, '.,;:!')
    spans.push([goesUpHere ? at + 1 : at, at + core.length, pathMark(core)])
    anchor.lastIndex = Math.max(end, from)
  }
  return splice(text, spans)
}

/** Claude Code names a project's folder after its path: `-home-ana-clients-acme`, `C--Users-ana-proj`. */
function redactDashedFolders(text: string): string {
  return text.replace(/(?:(?<![\w-])|(?<=\\[nrt]))(?:-(?:home|Users|root|mnt-[a-z]-Users)-|[A-Za-z]--Users-)[\w.-]+/g, PATH_MARK)
}

/** Spelled-out `[at]` / `(dot)` and encoded `%40` forms people use to dodge e-mail detection. */
function undoObfuscation(text: string): string {
  return text
    .replace(/ ?[[({] ?at ?[\])}] ?/gi, '@')
    .replace(/(?<=[\p{L}\p{N}-]) ?[[({] ?dot ?[\])}] ?(?=[\p{L}\p{N}-])/giu, '.')
    .replace(/(?<=[\p{L}\p{N}._+'-])(?:%40|\\u0040|&#64;|&#x40;|&commat;)(?=[\p{L}\p{N}-])/giu, '@')
}

export function redactPersonal(text: string, opts: PersonalOptions = {}): string {
  if (typeof text !== 'string' || text === '') return ''
  let out = undoObfuscation(text)
  out = redactUrls(out)
  out = redactRouteQueries(out)
  out = redactEmails(out)
  out = out.replace(PRIVATE_HOST_RE, HOST_MARK)
  out = redactIPv6(out)
  out = redactIPv4(out)
  return redactPaths(redactDashedFolders(out), opts.home ?? '')
}

/** True when `redactPersonal` would change this text: something personal is still in it. */
export function containsPersonal(text: string): boolean {
  return typeof text === 'string' && text !== '' && redactPersonal(text) !== text
}
