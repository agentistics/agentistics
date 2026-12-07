/**
 * signature.ts — `deriveSignature(evidence)`: the error's identity, computed from the EVIDENCE and
 * never chosen by whoever wrote the report.
 *
 * Two people (or two models) describing the same failure in different words reach the same
 * signature because it comes from the pasted error text, not from the prose around it. The
 * receiver recomputes it and ignores any signature a client sends.
 *
 * How it is derived:
 *  1. redact the evidence (`redactReport`), so a signature can never carry personal data or a
 *     secret, and so raw and already-redacted evidence give the same answer;
 *  2. pick the first line that looks like an error (see `ERROR_LINE`); a bare
 *     `Traceback (most recent call last):` header or a count (`0 errors found`) is passed over when
 *     a more specific line exists;
 *  3. normalise it so machine- and run-specific detail drops out: lower-case, timestamps removed,
 *     quoted text -> `S`, UUIDs and hex of 8+ digits -> `H`, route ids (`/api/x/123`) ->
 *     `/api/x/:id`, paths (and the path mark) -> `P`, numbers (and the other marks) -> `N`,
 *     whitespace collapsed, cut at 120 characters;
 *  4. when no line looks like an error, or what remains says too little to tell one failure from
 *     another (`error`, `status N`, a count), the result is `generic: true` and the receiver never
 *     merges such a report on its own.
 *
 * PURE and runtime-neutral (no locale-dependent calls): the output is identical on every machine.
 */
import { squeezeMarks } from './normalize'
import { redactReport } from './redactReport'
import { ROUTE_ROOTS } from './routes'

export interface DerivedSignature {
  /** The normalised line, at most 120 characters; `''` when the evidence had no usable line. */
  signature: string
  /** True when the signature must NOT be used to group reports. */
  generic: boolean
}

export const SIGNATURE_MAX_LENGTH = 120

const ERROR_LINE_CI = /error|erro\b|exception|panic|traceback|status [45]\d\d|→ [45]\d\d|code[:=]/i
const ERROR_LINE_CS = /\bE[A-Z]{3,}\b/
const BARE_TRACEBACK = /^\s*traceback \(most recent call last\):?\s*$/i
/** A tally says how many errors there were, not which one. */
const TALLY = /^\W*(?:found )?(?:\d+|no) errors?\b|\b0 errors?\b/i

function isRouteRoot(seg: string): boolean {
  return ROUTE_ROOTS.has(seg.toLowerCase()) || /^v\d+$/i.test(seg)
}

function looksLikeError(line: string): boolean {
  return ERROR_LINE_CI.test(line) || ERROR_LINE_CS.test(line)
}

const MARKERS = /:id|[SHNP]\b/g

/** What a line says once the placeholders are gone: at least two words of three letters or more. */
function informative(sig: string): boolean {
  const words = sig.replace(MARKERS, ' ').split(/[^\p{L}]+/u).filter(w => w.length >= 3)
  return words.length >= 2
}

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u

/** `'quoted'` -> `S`. An apostrophe between letters (`can't`, `isn't`) is not a quote. */
function replaceSingleQuoted(s: string): string {
  let out = ''
  let last = 0
  let open = -1
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (c === '\n') open = -1
    if (c !== "'") continue
    const before = LETTER_OR_DIGIT.test(s[i - 1] ?? '')
    const after = LETTER_OR_DIGIT.test(s[i + 1] ?? '')
    if (open !== -1 && !after) {
      out += s.slice(last, open) + 'S'
      last = i + 1
      open = -1
    } else if (!before) open = i
  }
  return out + s.slice(last)
}

function dropTimestamps(s: string): string {
  return s
    .replace(/\b\d{4}-\d{2}-\d{2}(?:[t ]\d{2}:\d{2}(?::\d{2}(?:[.,]\d{1,9})?)?(?:z|[+-]\d{2}:?\d{2})?)?/g, ' ')
    .replace(/\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec) {1,2}\d{1,2} (?=\d{2}:\d{2})/g, ' ')
    .replace(/(?<![\w.:])\d{1,2}:\d{2}:\d{2}(?:[.,]\d{1,9})?z?(?![\w:])/g, ' ')
    .replace(/[[(] +[\])]/g, ' ')
}

export function normalizeSignatureLine(line: string): string {
  let s = squeezeMarks(line).normalize('NFKC').toLowerCase()
  // redaction marks first: they stand for a path or a value, they are not words of the error
  s = s.replace(/\[caminho\](?:\/[^\n:"'`()/]{0,80}?\.[a-z0-9]{1,12}(?![\w.]))?(?::\d+)*/g, 'P')
  s = s.replace(/\[(?:email|ip|host|redacted)\]/g, 'N')
  s = dropTimestamps(s)
  // quoted text next, so what is inside the quotes cannot be mistaken for a path or an id
  s = replaceSingleQuoted(s.replace(/"[^"\n]*"|`[^`\n]*`|“[^”\n]*”/g, 'S'))
  // uuid, then bare hex of 8+ digits (before numbers, or `deadbeef12` would lose its digits)
  s = s.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, 'H')
  s = s.replace(/\b[0-9a-f]{8,}\b/g, 'H')
  // windows paths
  s = s.replace(/(?<![a-z0-9])[a-z]:[\\/][^\s"'`<>|]*|\\\\[^\s\\/"'`<>|]+(?:\\[^\s"'`<>|]*)*/g, 'P')
  // unix paths and routes
  s = s.replace(/(?<![\w/.~:\\@%+-])(~\/|\/)[^\s"'`<>|*?(){}[\],;]+/g, (whole: string, lead: string) => {
    const body = whole.slice(lead.length)
    const segs = body.split('/')
    if (lead === '/' && isRouteRoot(segs[0] ?? '')) {
      return '/' + segs.map((seg, i) => (i > 0 && /^(?:\d+|H|[0-9a-f-]{8,})$/.test(seg) ? ':id' : seg)).join('/')
    }
    return 'P'
  })
  s = s.replace(/\d+(?:\.\d+)*/g, 'N')
  s = s.replace(/\s+/g, ' ').trim()
  return Array.from(s).slice(0, SIGNATURE_MAX_LENGTH).join('').trimEnd()
}

export function deriveSignature(evidence: string): DerivedSignature {
  const lines = redactReport(typeof evidence === 'string' ? evidence : '').split('\n')
  const nonEmpty = lines.filter(l => l.trim() !== '')
  if (nonEmpty.length === 0) return { signature: '', generic: true }

  const matching = nonEmpty.filter(looksLikeError)
  const chosen = matching.find(l => !BARE_TRACEBACK.test(l) && !TALLY.test(l)) ?? matching[0]
  if (chosen === undefined) {
    return { signature: normalizeSignatureLine(nonEmpty[0]!), generic: true }
  }
  const signature = normalizeSignatureLine(chosen)
  return { signature, generic: TALLY.test(chosen) || !informative(signature) }
}
