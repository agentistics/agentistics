/**
 * redact.ts — strip credentials out of free text before it leaves the machine.
 *
 * WHY THIS EXISTS: free text a person typed or pasted — a session's opening message, a note, an
 * agent's report — can carry a credential. Pasting `DATABASE_URL=postgres://user:pass@host` as the
 * opening message of a session is enough for a production credential to land, in plaintext, in a
 * notification, an audit line or a push message. That is not hypothetical: it is how this module
 * came to be written.
 *
 * DESIGN CONSTRAINT — precision matters more than reach. `first_prompt` is what labels a session
 * in every list in the product. A redactor that also eats `input_tokens=123` or "the token count
 * was 1500" turns every label into noise, and the first thing anyone does with a noisy redactor
 * is disable it. So every generic rule below is guarded by a value-shape test: a secret is long,
 * mixed-character, and not a plain number or an obvious placeholder. When in doubt, this module
 * leaves the text ALONE — it is a safety net for the accidental paste, never a guarantee.
 *
 * LINEAR TIME, NO LENGTH CAPS. The rules whose regex form is quadratic on hostile text (PEM block,
 * JWT, URI credential, `KEY=value`) are hand-written scans: find the anchor (`-----BEGIN`, `.`,
 * `://`, `=`/`:`) and walk to the edges. A cap on a segment count or a length is a leak, not a fix.
 *
 * ORDER MATTERS. A rule added later runs AFTER the older ones, never before: a mask that eats the
 * word another rule anchors on (`Bearer`, a URI scheme) turns an extra rule into a leak.
 *
 * It cannot promise to catch everything, and nothing here replaces rotating a leaked credential.
 *
 * Pure and dependency-free. No lookbehind: this file is in the web bundle, where an engine without it
 * fails to parse the whole bundle.
 */

export const REDACTION = '[REDACTED]'

/** Obvious non-secrets people type where a secret would go. Never redacted. */
const PLACEHOLDER = /^(\*+|x+|\.+|-+|<[^>]*>|\{[^}]*\}|\$\{?[A-Z_][A-Z0-9_]*\}?|your[-_]?\w*|todo|changeme|none|null|nil|empty|redacted|\[redacted\])$/i

/**
 * Does this value LOOK like a credential rather than prose or a number?
 * Requires real length and at least two character classes — the shape a random secret has and
 * `1500`, `30`, `****` or `<your-key-here>` do not.
 */
function looksSecret(value: string): boolean {
  const v = value.trim().replace(/^["']|["']$/g, '')
  if (v.length < 12) return false
  if (PLACEHOLDER.test(v)) return false
  if (/^\d+$/.test(v)) return false          // 1500, 47291
  if (/\s/.test(v)) return false             // prose, not a token
  const classes = [/[a-z]/.test(v), /[A-Z]/.test(v), /\d/.test(v), /[^A-Za-z0-9]/.test(v)]
    .filter(Boolean).length
  return classes >= 2
}

/** Stricter shape for contexts prose can reach: a digit with a letter, or both letter cases. */
function looksRandom(value: string): boolean {
  return (/\d/.test(value) && /[A-Za-z]/.test(value)) || (/[a-z]/.test(value) && /[A-Z]/.test(value))
}

/** A replacement of `[start, end)` — collected by a scan, applied once. */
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

// --- Private key blocks ---------------------------------------------------------------------

const PEM_BEGIN = /-----BEGIN[^-]*PRIVATE KEY-----/g

function redactPem(text: string): string {
  if (!text.includes('-----BEGIN')) return text
  const ends = [...text.matchAll(/-----END[^-]*PRIVATE KEY-----/g)]
  const spans: Span[] = []
  let e = 0
  let consumed = 0
  for (const m of text.matchAll(PEM_BEGIN)) {
    if (m.index < consumed) continue
    const headerEnd = m.index + m[0].length
    while (e < ends.length && ends[e]!.index < headerEnd) e++
    const end = ends[e]
    if (!end) break
    consumed = end.index + end[0].length
    spans.push([m.index, consumed, REDACTION])
  }
  return splice(text, spans)
}

/** The body of a key that was cut before its END line (flattened or JSON-escaped too). */
const PEM_BODY = /(?:(?:[ \t]*(?:\r?\n|\\r|\\n))+(?:(?:[A-Za-z-]{2,20}:[^\n\\]*(?:\n|\\r|\\n))+(?:[ \t]*(?:\r?\n|\\r|\\n))*)?[ \t]*[A-Za-z0-9+/=]{8,}(?=[ \t]*(?:\r?\n|(?![\s\S]))|\\[rn]|["'])|[ \t]+(?:MII[A-Za-z0-9+/=]*|[A-Za-z0-9+/=]{40,}))(?:(?:\r?\n|\\r|\\n)+[A-Za-z0-9+/=]+(?=\r?\n|\\[rn]|["']|(?![\s\S])))*/y

/** Runs after `redactPem`: a header still standing has no END line. */
function redactTruncatedPem(text: string): string {
  if (!text.includes('-----BEGIN')) return text
  const spans: Span[] = []
  let consumed = 0
  for (const m of text.matchAll(PEM_BEGIN)) {
    if (m.index < consumed) continue
    PEM_BODY.lastIndex = m.index + m[0].length
    if (!PEM_BODY.exec(text)) continue
    consumed = PEM_BODY.lastIndex
    spans.push([m.index, consumed, REDACTION])
  }
  return splice(text, spans)
}

// --- Provider tokens (self-identifying prefixes/shapes) -------------------------------------
// These carry their own namespace, so matching them is unambiguous — no value guard needed.
// Each is `PREFIX[class]{n,}` with nothing after it, which is linear: an attempt that fails, fails
// within `n` characters of the end of its run.
const STRONG: RegExp[] = [
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bsk-ant-[A-Za-z0-9\-_]{16,}/g,
  /\bsk-(?:proj-)?[A-Za-z0-9\-_]{20,}/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/g,
  /\bAIza[A-Za-z0-9\-_]{35}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
]
/** The newer prefixes; they run after the older rules (see ORDER MATTERS above). */
const MORE_STRONG: RegExp[] = [
  /\bgsk_[A-Za-z0-9]{20,}/g,
  /\bglpat-[A-Za-z0-9\-_]{16,}/g,
  /\bnpm_[A-Za-z0-9]{30,}/g,
  /\bhf_[A-Za-z0-9]{24,}/g,
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/g,
  /\bya29\.[A-Za-z0-9\-_]{20,}/g,
]

interface SplitRule { prefix: RegExp; body: RegExp; min: number; exact?: boolean }

/** The same prefixes, for a token broken in two by one line break (a wrapped terminal, a paste). */
const SPLIT_RULES: SplitRule[] = [
  { prefix: /^github_pat_/, body: /^[A-Za-z0-9_]*$/, min: 20 },
  { prefix: /^gh[pousr]_/, body: /^[A-Za-z0-9]*$/, min: 20 },
  { prefix: /^sk-ant-/, body: /^[A-Za-z0-9\-_]*$/, min: 16 },
  { prefix: /^sk-/, body: /^[A-Za-z0-9\-_]*$/, min: 20 },
  { prefix: /^xox[baprs]-/, body: /^[A-Za-z0-9-]*$/, min: 10 },
  { prefix: /^AIza/, body: /^[A-Za-z0-9\-_]*$/, min: 35 },
  { prefix: /^AKIA/, body: /^[0-9A-Z]*$/, min: 16, exact: true },
  { prefix: /^gsk_/, body: /^[A-Za-z0-9]*$/, min: 20 },
  { prefix: /^glpat-/, body: /^[A-Za-z0-9\-_]*$/, min: 16 },
  { prefix: /^npm_/, body: /^[A-Za-z0-9]*$/, min: 30 },
  { prefix: /^hf_/, body: /^[A-Za-z0-9]*$/, min: 24 },
  { prefix: /^(?:sk|rk)_(?:live|test)_/, body: /^[A-Za-z0-9]*$/, min: 16 },
  { prefix: /^ya29\./, body: /^[A-Za-z0-9\-_]*$/, min: 20 },
]
const SPLIT_PREFIX = /\b(?:github_pat_|gh[pousr]_|sk-|xox[baprs]-|AIza|AKIA|gsk_|glpat-|npm_|hf_|(?:sk|rk)_(?:live|test)_|ya29\.)/
const TOKEN_CHAR = /[A-Za-z0-9_.\-]/

const SPACE = /\s/

function redactSplitTokens(text: string): string {
  const spans: Span[] = []
  let consumed = 0
  for (let nl = text.indexOf('\n'); nl !== -1; nl = text.indexOf('\n', nl + 1)) {
    const lineEnd = text[nl - 1] === '\r' ? nl - 1 : nl
    let start = lineEnd
    while (start > consumed && TOKEN_CHAR.test(text[start - 1]!)) start--
    if (start === lineEnd) continue
    const fragment = text.slice(start, lineEnd)
    const hit = SPLIT_PREFIX.exec(fragment)
    if (!hit) continue
    let from = nl + 1
    while (from - nl <= 8 && (text[from] === ' ' || text[from] === '\t')) from++
    let end = from
    while (end < text.length && TOKEN_CHAR.test(text[end]!)) end++
    // a name, a URI scheme or an address on the next line is not the rest of a token
    let after = end
    while (after - end < 8 && SPACE.test(text[after] ?? '')) after++
    const next = text[after]
    if (next !== undefined && /[@/:=\\]/.test(next)) continue
    let tailEnd = end
    while (tailEnd > from && text[tailEnd - 1] === '.') tailEnd--
    const tail = text.slice(from, tailEnd)
    if (tail === '') continue
    const token = fragment.slice(hit.index)
    // nor is anything an older rule anchors on
    if (/bearer|-----/i.test(token + tail)) continue
    const joins = SPLIT_RULES.some(rule => {
      const prefix = rule.prefix.exec(token)?.[0]
      if (prefix === undefined) return false
      const head = token.slice(prefix.length)
      if (!rule.body.test(head) || !rule.body.test(tail)) return false
      const total = head.length + tail.length
      if (rule.exact ? total !== rule.min : total < rule.min) return false
      // a digit in the second half, or the next line's `Bearer` / `password` would be taken for it
      if (!/\d/.test(tail)) return false
      return head.length < rule.min || (tail.length >= 6 && /[A-Za-z]/.test(tail))
    })
    if (!joins) continue
    consumed = from + tail.length
    spans.push([start + hit.index, consumed, REDACTION])
  }
  return splice(text, spans)
}

// --- JWT ------------------------------------------------------------------------------------

/** `eyJ….eyJ….sig`, found inside each dotted run so that a long `eyJ-eyJ-…` run is read once. */
function redactJwt(text: string): string {
  if (!text.includes('eyJ')) return text
  const spans: Span[] = []
  for (const run of text.matchAll(/[A-Za-z0-9\-_]+(?:\.[A-Za-z0-9\-_]+)*/g)) {
    const segs = run[0].split('.')
    if (segs.length < 3) continue
    let at = run.index
    for (let k = 0; k + 2 < segs.length; k++) {
      const head = segs[k]!
      const body = segs[k + 1]!
      const sig = segs[k + 2]!
      if (body.length >= 11 && body.startsWith('eyJ') && sig.length >= 8) {
        let i = head.indexOf('eyJ')
        while (i > 0 && head[i - 1] !== '-') i = head.indexOf('eyJ', i + 1)
        if (i !== -1 && head.length - i >= 11) {
          const end = at + head.length + 1 + body.length + 1 + sig.length
          spans.push([at + i, end, REDACTION])
          at = end + 1
          k += 2
          continue
        }
      }
      at += head.length + 1
    }
  }
  return splice(text, spans)
}

// --- URI credential -------------------------------------------------------------------------

/**
 * The password inside a `scheme://user:password@host` URI.
 *
 * Keeps the scheme, the username and the host: those make the text still say WHICH system the
 * session was about, which is the entire value of a session label. Only the password dies.
 * A password is a secret by position — a short one is still a password. The only thing excluded is
 * an obvious placeholder, so `://user:<pass>@host` in a doc snippet survives.
 */
function redactUriCredentials(text: string): string {
  const spans: Span[] = []
  const SCHEME_CHAR = /[A-Za-z0-9+.\-]/
  const USER_STOP = /[\s:/@"']/
  const PASS_STOP = /[\s@"']/
  let stop = -1 // first PASS_STOP at or after the last password start; only ever moves forward
  let consumed = 0
  for (let at = text.indexOf('://'); at !== -1; at = text.indexOf('://', at + 3)) {
    if (at < consumed) continue
    let start = at
    while (start > consumed && SCHEME_CHAR.test(text[start - 1]!)) start--
    let scheme = false
    for (let p = start; p < at && !scheme; p++) {
      if (/[A-Za-z]/.test(text[p]!)) scheme = p === 0 || !/[A-Za-z0-9_]/.test(text[p - 1]!)
    }
    if (!scheme) continue
    const user = at + 3
    let colon = user
    while (colon < text.length && !USER_STOP.test(text[colon]!)) colon++
    if (colon === user || text[colon] !== ':') continue
    const pass = colon + 1
    if (stop < pass) {
      stop = pass
      while (stop < text.length && !PASS_STOP.test(text[stop]!)) stop++
    }
    if (stop === pass || text[stop] !== '@') continue
    consumed = stop + 1
    if (!PLACEHOLDER.test(text.slice(pass, stop))) spans.push([pass, stop, REDACTION])
  }
  return splice(text, spans)
}

// --- KEY=value ------------------------------------------------------------------------------

/**
 * `KEY=value` / `key: value` for names that mean "this is a secret".
 *
 * The leading segments are load-bearing: `\b` does NOT match between `AWS_` and `SECRET`, because
 * `_` is a word character — so an anchored version silently missed `AWS_SECRET_ACCESS_KEY`, the
 * single most famous secret env var there is. Any number of segments counts.
 */
const KEY_WORD = /(?:pass|pwd|secret|token|auth|credential|api[_-]?key|access[_-]?key|private[_-]?key)/iy

/** A QUOTED key (JSON and friends) must END with the secret word: `"token_type"` is not a secret. */
const QUOTED_KEY = /(?:password|passwd|passphrase|pwd|secret|token|auth|authorization|credentials?|api[_-]?key|access[_-]?key|private[_-]?key|secret[_-]?key|account[_-]?key|cookie)\d{0,2}$/i

const NAME_CHAR = /[A-Za-z0-9_-]/
const VALUE_STOP = /[\s"',;]/

/** Does the name run `[from, to)` hold a secret word at the start of one of its segments? */
function nameIsSecret(text: string, from: number, to: number): boolean {
  let segment = from
  let chained = true // may a secret word start at `segment`?
  for (;;) {
    if (chained) {
      KEY_WORD.lastIndex = segment
      if (KEY_WORD.test(text) && KEY_WORD.lastIndex <= to) return true
    }
    let end = segment
    while (end < to && text[end] !== '_' && text[end] !== '-') end++
    if (end >= to) return false
    chained = text[end] === '-' || (chained && end > segment)
    segment = end + 1
  }
}

/**
 * Two passes. `plain` is `name=value`. `quoted` adds a quoted key (`"apiKey": "…"`) and an escaped
 * quoted value, and runs after the older rules so that it can only mask more.
 */
function redactAssignments(text: string, pass: 'plain' | 'quoted'): string {
  const spans: Span[] = []
  let consumed = 0
  for (const sep of text.matchAll(/[:=]/g)) {
    const at = sep.index
    if (at < consumed) continue
    let end = at
    while (end > 0 && SPACE.test(text[end - 1]!)) end--
    let quotedKey = false
    if (text[end - 1] === '"' || text[end - 1] === "'") {
      quotedKey = true
      end--
      while (end > 0 && text[end - 1] === '\\') end--
    }
    if (quotedKey && pass === 'plain') continue
    let start = end
    while (start > consumed && NAME_CHAR.test(text[start - 1]!)) start--
    // what a previous match consumed is gone, the character before a name included: a name that
    // reaches back into it counts only from one of its own `-` on
    if (!quotedKey && start === consumed && consumed > 0) {
      while (start < end && text[start] !== '-') start++
      start++
    }
    if (start >= end) continue
    if (quotedKey ? !QUOTED_KEY.test(text.slice(Math.max(start, end - 40), end)) : !nameIsSecret(text, start, end)) continue

    let from = at + 1
    while (from < text.length && SPACE.test(text[from]!)) from++

    if (pass === 'quoted') {
      let slashes = from
      while (text[slashes] === '\\') slashes++
      const quote = text[slashes] === '"' || text[slashes] === "'" ? text[slashes]! : ''
      const escaped = slashes > from
      if (quote !== '' && (quotedKey || escaped)) {
        // a quoted string value: up to its closing quote, on this line
        const open = slashes + 1
        let close = open
        while (close < text.length && text[close] !== '\n') {
          if (text[close] === quote) {
            let b = close
            while (b > open && text[b - 1] === '\\') b--
            if (escaped || (close - b) % 2 === 0) break
          }
          close++
        }
        let stop = close
        while (stop > open && text[stop - 1] === '\\') stop--
        if (looksSecret(text.slice(open, stop))) {
          spans.push([open, stop, REDACTION])
          consumed = close
        }
        continue
      }
      if (!quotedKey) continue
    }

    let value = from
    if (text[value] === '"' || text[value] === "'") value++
    let stop = value
    while (stop < text.length && !VALUE_STOP.test(text[stop]!)) stop++
    if (stop === value) continue
    if (text[stop] === '"' || text[stop] === "'") stop++
    consumed = stop
    if (looksSecret(text.slice(from, stop))) spans.push([from, stop, REDACTION])
  }
  return splice(text, spans)
}

// --- Headers, flags and connection strings ----------------------------------------------------

/** `Authorization: Bearer <token>` and bare `Bearer <token>`. */
const BEARER = /\b(Bearer\s+)([A-Za-z0-9\-._~+/]{12,}=*)/g
/** Any other spelling of the word, where the value must look random (`bearer tokens-based` is prose). */
const BEARER_ANY = /\b(bearer[ \t]+)([A-Za-z0-9\-._~+/]{12,}=*)/gi
/** Inside an Authorization header the scheme's argument is a credential, whatever it looks like. */
const AUTH_HEADER = /\b(authorization["'\\]{0,4}[ \t]*[:=][ \t]*["'\\]{0,4}(?:bearer|basic|token|apikey)[ \t]+)([^\s"',;\\]{8,})/gi
/** `--password <value>`; `--token=value` is already a `KEY=value`. */
const CLI_FLAG = /((?:^|[^\w-])--?(?:[A-Za-z0-9]+[-_])*(?:password|passwd|pwd|secret|token|api[-_]?key|access[-_]?key)[ \t]+["']?)(?![-/.~$])([^\s"']+)/gi
/** An Azure storage key; the digit keeps `accountKey=getAccountKey()` in code from matching. */
const ACCOUNT_KEY = /(AccountKey=)([A-Za-z0-9+/]{12,}={0,2})/gi

const COOKIE_HEADER = /\b(?:set-)?cookie["'\\]{0,4}[ \t]*:/gi
const COOKIE_ATTR = /^(?:path|domain|expires|max-age|samesite|secure|httponly|priority|partitioned)$/i

function redactCookies(text: string): string {
  const spans: Span[] = []
  let consumed = 0
  for (const m of text.matchAll(COOKIE_HEADER)) {
    if (m.index < consumed) continue
    const from = m.index + m[0].length
    const nl = text.indexOf('\n', from)
    consumed = nl === -1 ? text.length : nl
    // only a pair that OPENS a `;` segment: `… HttpOnly and id=42` on the same line is prose
    let segment = from
    for (const part of text.slice(from, consumed).split(';')) {
      const pair = /^[ \t"'\\]*([^\s;="'\\]+)=["'\\]*([^\s;"'\\]{8,})/.exec(part)
      if (pair) {
        const [whole, name, value] = pair as unknown as [string, string, string]
        if (!COOKIE_ATTR.test(name) && !PLACEHOLDER.test(value) && (looksRandom(value) || value.length >= 20)) {
          spans.push([segment + whole.length - value.length, segment + whole.length, REDACTION])
        }
      }
      segment += part.length + 1
    }
  }
  return splice(text, spans)
}

/**
 * Redact credentials from free text. Pure; returns the input unchanged when nothing matches
 * (same string identity is not guaranteed, but equality is).
 */
export function redactSecrets(text: string): string {
  if (typeof text !== 'string' || text === '') return ''
  let out = redactPem(text)
  out = redactSplitTokens(out)
  for (const re of STRONG) out = out.replace(re, REDACTION)
  out = redactJwt(out)
  out = redactUriCredentials(out)
  out = redactAssignments(out, 'plain')
  out = out.replace(BEARER, (whole, prefix: string, value: string) => (looksSecret(value) ? `${prefix}${REDACTION}` : whole))
  // everything below only adds to what the rules above remove
  for (const re of MORE_STRONG) out = out.replace(re, REDACTION)
  out = redactAssignments(out, 'quoted')
  out = out.replace(BEARER_ANY, (whole, prefix: string, value: string) => (looksRandom(value) ? `${prefix}${REDACTION}` : whole))
  out = out.replace(AUTH_HEADER, (whole, prefix: string, value: string) => (PLACEHOLDER.test(value) ? whole : `${prefix}${REDACTION}`))
  out = redactCookies(out)
  out = out.replace(CLI_FLAG, (whole, prefix: string, value: string) => (looksSecret(value) ? `${prefix}${REDACTION}` : whole))
  out = out.replace(ACCOUNT_KEY, (whole, prefix: string, value: string) => (/\d/.test(value) ? `${prefix}${REDACTION}` : whole))
  return redactTruncatedPem(out)
}

/** True when `redactSecrets` would change this text. Useful for logging/telemetry counts. */
export function containsSecret(text: string): boolean {
  return typeof text === 'string' && text !== '' && redactSecrets(text) !== text
}

/**
 * A local-only view for composers and other input surfaces that need to warn before delivery.
 * `redacted` is deliberately the only derived text exposed: callers never receive the matched
 * credential, so a warning cannot accidentally echo it into telemetry, a title or the DOM.
 * The redactor remains the single source of truth for provider keys, PEM blocks and assignments.
 */
export interface SecretDetection {
  detected: boolean
  /** Safe replacement text, suitable for the explicit "remove it" action. */
  redacted: string
  /** Number of replacement markers introduced by the scan (zero for a clean value). */
  count: number
}

export function detectSecrets(text: string): SecretDetection {
  if (typeof text !== 'string' || text === '') return { detected: false, redacted: '', count: 0 }
  const redacted = redactSecrets(text)
  if (redacted === text) return { detected: false, redacted: text, count: 0 }
  // A user may already have written [REDACTED]; count only markers introduced by this pass.
  const before = (text.match(/\[REDACTED\]/g) ?? []).length
  const after = (redacted.match(/\[REDACTED\]/g) ?? []).length
  return { detected: true, redacted, count: Math.max(1, after - before) }
}

/** What an installer's output carries beyond `redactSecrets`: signed download URLs, short `sk-` keys. */
export function redactSignedUrls(text: string): string {
  return text
    .replace(/(X-Amz-(?:Signature|Credential|Security-Token)=)[^&\s"']+/gi, '$1[REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{6,}/g, '[REDACTED]')
}

/**
 * Everything an upgrade says, before it reaches disk, wire, log, screen or browser storage:
 * `redactSecrets` plus what an installer's output carries (signed download URLs, short `sk-` keys)
 * and ANY user's home folder. The server also passes its own `home`; the browser has none.
 */
export function sanitizeUpgradeText(text: string, home = ''): string {
  const out = redactSignedUrls(redactSecrets(text))
  return (home.length > 1 ? out.split(home).join('~') : out).replace(/\/(?:Users|home)\/[^/\s"':]+/g, '~')
}
