/**
 * strictSecrets.ts — a stricter secret pass, only for text that LEAVES the machine (a bug report).
 * redact.ts is the whole app's: its rules are tuned never to touch ordinary text, and so they skip a
 * short or all-lowercase password. A report can afford to be stricter: a missed secret leaves the
 * machine, a masked word does not. Linear: it walks from each `:`/`=` to the edges by hand.
 * Covers: short passwords, quoted/escaped JSON, `--password x`, `curl -u user:pass`, Basic auth,
 * chat webhooks, Telegram bot tokens and a few more token prefixes.
 */
import { REDACTION } from '../redact'
const PASSWORD = /(?:password|passwd|passphrase|passcode|senha|(?:^|[_.-])(?:pass|pwd|pin))\d{0,2}$/i
const SECRET = /(?:password|passwd|passphrase|passcode|senha|secret|token|credentials?|api[_-]?key|access[_-]?key|private[_-]?key|secret[_-]?key|account[_-]?key|(?:^|[_.-])(?:pass|pwd|pin))\d{0,2}$/i
// what an error message says ABOUT a secret: not its value
const STATUS = /^(?:true|false|null|none|nil|undefined|empty|required|missing|invalid|incorrect|wrong|expired|revoked|denied|failed|failure|error|ok|set|unset|not|is|was|the|a|an|no|yes|string|number|boolean|object|bearer|basic|obrigat[oó]ri[ao]|inv[aá]lid[ao]|incorret[ao]|errad[ao]|expirad[ao]|ausente|vazi[ao]|n[aã]o|sim)$/i
const PLACE = /^(?:\*+|x+|\.+|-+|<.*|\{.*|\$.*|\[(?:REDACTED|EMAIL|IP|HOST|CAMINHO)\].*)$/i
const secretValue = (v: string, password: boolean, strong: boolean): boolean => {
  if (v === '' || PLACE.test(v) || STATUS.test(v)) return false
  if (password) return strong || /\d/.test(v) || v.length >= 6
  return v.length >= 6 && (/\d/.test(v) && /[A-Za-z]/.test(v) || (strong && v.length >= 12))
}
const NAME = /[A-Za-z0-9_.-]/
export function redactStrictSecrets(text: string): string {
  let out = '', last = 0
  const put = (a: number, b: number) => { out += text.slice(last, a) + REDACTION; last = b }
  for (const sep of text.matchAll(/[:=]/g)) {
    const at = sep.index
    if (at < last) continue
    let e = at, n = 0
    while (e > last && n++ < 8 && /[ \t]/.test(text[e - 1]!)) e--
    const q = text[e - 1] === '"' || text[e - 1] === "'"
    if (q) { e--; while (e > last && text[e - 1] === '\\') e-- }
    let s = e
    while (s > last && e - s < 64 && NAME.test(text[s - 1]!)) s--
    const name = text.slice(s, e).replace(/([a-z0-9])([A-Z])/g, '$1_$2') // dbPass -> db_Pass
    if (!SECRET.test(name)) continue
    const tally = name.toLowerCase() === 'pass' && text[at] === ':' && !q // `tests pass: 895`
    let f = at + 1
    while (f - at <= 8 && /[ \t]/.test(text[f] ?? '')) f++
    let o = f
    while (text[o] === '\\') o++
    const quote = text[o] === '"' || text[o] === "'" ? text[o]! : ''
    let end: number
    if (quote) {
      f = end = o + 1
      while (end < text.length && text[end] !== quote && text[end] !== '\n') end++
      while (end > f && text[end - 1] === '\\') end--
    } else { end = f; while (end < text.length && !/[\s"',;&}<]/.test(text[end]!)) end++ }
    if (!(tally && /^\d+$/.test(text.slice(f, end))) && secretValue(text.slice(f, end), PASSWORD.test(name), quote !== '' || text[at] === '=')) put(f, end)
  }
  out += text.slice(last)
  return out
    .replace(/((?:^|\s)--?(?:[A-Za-z0-9]{1,20}[-_]){0,4}(?:password|passwd|pwd|secret|token|api[-_]?key)[ \t]{1,8}["']?)(?![-/.~$<[])([^\s"']{4,})/gim, (w, p: string, v: string) => secretValue(v, /pass|pwd/i.test(p), false) ? p + REDACTION : w)
    .replace(/(\bcurl\b[^\n]{0,200}?\s(?:-u|--user)[ \t]{0,4}["']?[^\s:"']{1,64}:)(?!\[REDACTED\])[^\s"']+/g, `$1${REDACTION}`)
    .replace(/(\bauthorization["'\\]{0,4}[ \t]{0,8}[:=][ \t]{0,8}["'\\]{0,4}(?:bearer|basic)[ \t]{1,8})(?!\[REDACTED\]|[<$])[^\s"',;\\]+/gi, `$1${REDACTION}`)
    .replace(/(hooks\.slack\.com\/(?:services|workflows|triggers)\/)(?!\[REDACTED\])[^\s"'<>]+/gi, `$1${REDACTION}`)
    .replace(/(discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/)(?!\[REDACTED\])[^\s"'<>]+/gi, `$1${REDACTION}`)
    .replace(/(\/bot)\d{6,12}:[A-Za-z0-9_-]{30,}/g, `$1${REDACTION}`)
    .replace(/\b(?:ASIA[0-9A-Z]{16}\b|whsec_[A-Za-z0-9+/=]{16,}|dckr_pat_[A-Za-z0-9_-]{16,}|xapp-[A-Za-z0-9-]{10,})/g, REDACTION)
}
