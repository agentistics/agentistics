/**
 * criteria.ts — the ONE validator that decides whether a bug report may be sent (criteria C1–C11).
 *
 * It runs in the app (as a gate, with the redaction applied first) and in the telemetry Worker
 * (where it verifies an already-redacted body and never rewrites it). Same file, mirrored; the
 * mirror test compares the vectors in `__fixtures__/vectors.json`.
 *
 * Refusal CODES are a wire contract between the app, the model-facing tool and the receiver, so they
 * are stable identifiers (`feature_desconhecida`, …); the human text is ours and may change.
 * `CRITERIA_VERSION` is bumped when a criterion changes; the receiver accepts the current and the
 * previous one.
 *
 * PURE: the clock (`ctx.now`) and the published releases (`ctx.releases`) are injected.
 */
import { AREAS, FEATURE_BY_KEY, HARNESSES } from '../telemetry/catalog'
import { canonicalJson, utf8Length } from './canonicalJson'
import { normalizeText, squeezeMarks } from './normalize'
import { redactPersonal } from './redactPersonal'
import { redactReport, redactReportSecrets, type RedactOptions } from './redactReport'
import { deriveSignature, type DerivedSignature } from './signature'

export const CRITERIA_VERSION = 1

// ---------------------------------------------------------------------------------------------
// Vocabularies
// ---------------------------------------------------------------------------------------------

/** General buckets for what the feature catalog cannot name — and is often the most serious. */
export const BUG_BUCKETS: readonly string[] = [
  'geral.instalacao', 'geral.atualizacao', 'geral.inicio', 'geral.login', 'geral.cofre', 'geral.mcp',
  'geral.desempenho', 'geral.outro',
  ...AREAS.map(a => `geral.area.${a[0]}`),
]
const BUCKET_SET: ReadonlySet<string> = new Set(BUG_BUCKETS)
export const isBugBucket = (key: string): boolean => BUCKET_SET.has(key)

export const SEVERITIES = ['bloqueia', 'atrapalha', 'incomoda', 'cosmetico'] as const
export const FREQUENCIES = ['sempre', 'as_vezes', 'uma_vez'] as const
export const OPERATING_SYSTEMS = ['linux', 'darwin', 'win32'] as const

export type Severity = (typeof SEVERITIES)[number]
export type Frequency = (typeof FREQUENCIES)[number]

export type RefusalCode =
  | 'feature_desconhecida' | 'versao_invalida' | 'versao_antiga' | 'ambiente_invalido'
  | 'passos_insuficientes' | 'esperado_obtido_vago' | 'sem_evidencia' | 'evidencia_longa'
  | 'titulo_vago' | 'campo_invalido' | 'contem_segredo' | 'contem_dado_pessoal'
  | 'codigo_demais' | 'grande_demais' | 'binario'

export interface Refusal {
  criterion: `C${number}`
  code: RefusalCode
  /** The field the refusal is about, when there is one. */
  field?: string
  /** What the caller should do, in words a model can act on. */
  message: string
  /** True for content refusals (C4–C7): vague text. Environment/format/redaction refusals are not. */
  content: boolean
}

export interface BugReportBody {
  feature: string
  title: string
  steps: string[]
  expected: string
  actual: string
  evidence: string
  severity: Severity
  impactNegative: string
  impactPositive: string
  frequency?: Frequency
  workaround?: string
  version: string
  os: (typeof OPERATING_SYSTEMS)[number]
  wsl: boolean
  harness: string
}

export interface PublishedRelease { version: string; publishedAt: number }

export interface CriteriaContext {
  /** Epoch milliseconds. Injected: this module never reads a clock. */
  now: number
  /** Releases published on GitHub, any order. */
  releases: readonly PublishedRelease[]
  /**
   * `app`: redact the free text first, then check (the gate in front of a draft).
   * `server`: check the text as received and never rewrite it; a leftover secret or personal datum refuses.
   */
  mode: 'app' | 'server'
  redact?: RedactOptions
  /** Replaces the catalog lookup (tests, or a receiver with its own copy). */
  featureExists?: (key: string) => boolean
}

export interface CriteriaResult {
  ok: boolean
  refusals: Refusal[]
  /** Non-blocking notes, e.g. `versao_nao_confirmada`. */
  flags: string[]
  /** The body as it passed (redacted in `app` mode). Present only when `ok`. */
  body?: BugReportBody
  /** Derived from the evidence, never taken from the caller. Present only when `ok`. */
  signature?: DerivedSignature
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

const DAY_MS = 86_400_000
const MAX_BODY_BYTES = 16 * 1024

/** Scripts written without spaces between words: there, characters are counted instead. */
const SPACELESS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/gu

/** Words in a text; a run with no spaces in such a script counts one word per two characters. */
function wordCount(t: string): number {
  let n = 0
  for (const token of t.trim().split(/\s+/)) {
    if (token === '') continue
    n += Math.max(1, Math.floor((token.match(SPACELESS)?.length ?? 0) / 2))
  }
  return n
}
const isStr = (v: unknown): v is string => typeof v === 'string'

function wordSet(t: string): Set<string> {
  const out = new Set<string>()
  for (const word of t.toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u)) {
    if (word === '') continue
    const chars = word.match(SPACELESS)
    if (chars === null || chars.length < 2) out.add(word)
    else for (let i = 0; i + 1 < chars.length; i++) out.add(chars[i]! + chars[i + 1]!) // bigrams stand in for words
  }
  return out
}

/** Jaccard similarity of the two word sets, 0..1. */
export function similarity(a: string, b: string): number {
  const A = wordSet(a)
  const B = wordSet(b)
  if (A.size === 0 && B.size === 0) return 1
  let inter = 0
  for (const w of A) if (B.has(w)) inter++
  return inter / (A.size + B.size - inter)
}

const SEMVER = /^(\d{1,9})\.(\d{1,9})\.(\d{1,9})(?:-[0-9A-Za-z.-]{1,40})?(?:\+[0-9A-Za-z.-]{1,40})?$/
/** A version that is NOT in the published list may only carry a closed suffix: no free text rides along. */
const UNLISTED_VERSION = /^\d{1,9}\.\d{1,9}\.\d{1,9}(?:-(?:alpha|beta|rc|dev|canary|next|nightly)(?:\.\d{1,6})?)?$/

function semverCore(v: string): [number, number, number] | null {
  const m = SEMVER.exec(v)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

function cmpSemver(a: [number, number, number], b: [number, number, number]): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
}

const GENERIC_PHRASES = [
  'nao funciona', 'nao esta funcionando', 'bug', 'erro', 'error', 'help', 'ajuda', 'socorro', 'problema',
  'problem', 'not working', 'does not work', 'doesnt work', 'broken', 'quebrado', 'falha', 'failure', 'issue',
  'something is wrong', 'algo errado', 'deu erro', 'deu ruim',
]
const GENERIC_WORDS = new Set(GENERIC_PHRASES.flatMap(p => p.split(' ')).concat(['um', 'a', 'the', 'is', 'it', 'isnt']))

function plainTitle(t: string): string {
  return squeezeMarks(t).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

export function isGenericTitle(title: string): boolean {
  const plain = plainTitle(title)
  if (plain === '') return true
  if (GENERIC_PHRASES.includes(plain)) return true
  const ws = [...new Set(plain.split(' '))] // saying it twice does not make it specific
  return ws.length <= 3 && ws.every(w => GENERIC_WORDS.has(w))
}

/** A stack frame names a place: `at … file:line`, an engine frame, or Python's `File "…", line N`. */
const TRACE_LINE = /^\s*(?:at\s.*(?::\d+\)?|\((?:native|<anonymous>|index \d+)\))\s*$|File ".*", line \d+)/

const JSON_STRING = String.raw`"(?:[^"\\\n]|\\.)*"`
const JSON_SCALAR = String.raw`(?:${JSON_STRING}|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)`
const JSON_MEMBER = new RegExp(String.raw`^\s*${JSON_STRING}\s*:\s*(?:${JSON_SCALAR}|\[\]|\{\}|[[{])(?:\s*,)?\s*$`)
const JSON_PUNCT = new RegExp(String.raw`^\s*(?:[[\]{}]|${JSON_SCALAR})(?:\s*,)?\s*$`)

/** The lines of an indented JSON document (an API response is evidence): runs that hold a member. */
function jsonLines(lines: readonly string[]): Set<number> {
  const out = new Set<number>()
  let start = 0
  let hasMember = false
  for (let i = 0; i <= lines.length; i++) {
    const line = lines[i]
    const member = line !== undefined && JSON_MEMBER.test(line)
    if (member || (line !== undefined && JSON_PUNCT.test(line))) { hasMember ||= member; continue }
    if (hasMember) for (let j = start; j < i; j++) out.add(j)
    start = i + 1
    hasMember = false
  }
  return out
}

/** How many lines look like pasted source code. A stack trace or a JSON response is evidence, not code. */
export function countCodeLines(text: string): number {
  const lines = text.split(/\r\n?|\n/)
  const json = jsonLines(lines)
  let count = 0
  let run = 0
  const flush = (): void => { if (run >= 2) count += run; run = 0 }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (json.has(i) || TRACE_LINE.test(line)) { flush(); continue }
    const t = line.trimEnd()
    const indented = /^(?: {4,}|\t)\S/.test(line)
    if (indented) { run++; continue }
    flush()
    if (/[;{}]$/.test(t) || /^\s*(?:import\s|export\s|function\s|class\s+\w|const\s+\w+\s*=)/.test(line)) count++
  }
  flush()
  return count
}

const BASE64_RUN = /[A-Za-z0-9+/_-]{200,}={0,2}/g

/** A 200+ character run that mixes character classes the way encoded bytes do (`xxxx…` is not one). */
function hasBase64Block(text: string): boolean {
  for (const m of text.matchAll(BASE64_RUN)) {
    const r = m[0]
    if ([/[a-z]/, /[A-Z]/, /\d/, /[+/_=-]/].filter(re => re.test(r)).length >= 2) return true
  }
  return false
}
const DATA_URI = /data:[a-z0-9.+-]+\/[a-z0-9.+-]+[;,]|\bdata:(?:;[a-z0-9.+=-]*)*,\S/i

const textFields = (b: BugReportBody): string[] => [
  b.title, ...b.steps, b.expected, b.actual, b.evidence, b.impactNegative, b.impactPositive, b.workaround ?? '',
]

// ---------------------------------------------------------------------------------------------
// The validator
// ---------------------------------------------------------------------------------------------

function refuse(list: Refusal[], criterion: number, code: RefusalCode, message: string, field?: string): void {
  list.push({ criterion: `C${criterion}`, code, message, ...(field ? { field } : {}), content: criterion >= 4 && criterion <= 7 })
}

function coerce(input: unknown): { body: BugReportBody | null; shapeProblems: string[] } {
  const problems: string[] = []
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return { body: null, shapeProblems: ['body'] }
  const o = input as Record<string, unknown>
  const str = (k: string, optional = false): string => {
    const v = o[k]
    if (v === undefined && optional) return ''
    if (!isStr(v)) { problems.push(k); return '' }
    return v
  }
  const steps = Array.isArray(o.steps) && o.steps.every(isStr) ? (o.steps as string[]) : (problems.push('steps'), [])
  const body: BugReportBody = {
    feature: str('feature'), title: str('title'), steps, expected: str('expected'), actual: str('actual'),
    evidence: str('evidence'), severity: str('severity') as Severity, impactNegative: str('impactNegative'),
    impactPositive: str('impactPositive'), version: str('version'), os: str('os') as BugReportBody['os'],
    wsl: o.wsl === true, harness: str('harness'),
  }
  if (typeof o.wsl !== 'boolean') problems.push('wsl')
  if (o.frequency !== undefined) body.frequency = o.frequency as Frequency
  if (o.workaround !== undefined) { if (isStr(o.workaround)) body.workaround = o.workaround; else problems.push('workaround') }
  return { body, shapeProblems: problems }
}

const LINE_BREAK = /\r\n?|[\n\u2028\u2029\u0085]/
const MAX_TITLE = 120
const MAX_STEPS = 10
const MAX_STEP = 300
const MAX_ANSWER = 600
const MAX_EVIDENCE = 2000
const MAX_EVIDENCE_LINES = 40
const MAX_IMPACT = 400
const MAX_WORKAROUND = 300
const MAX_ID = 200

const longTitle = 'Use a specific title of 12 to 120 characters that says what fails.'
const longEvidence = 'Evidence is at most 40 lines and 2000 characters. Keep the part that shows the failure.'
const stepCount = 'Give 2 to 10 steps, each with at least 3 words.'
const tooBig = 'The report is larger than 16 KB. Shorten the text.'

/**
 * Size limits on the text AS RECEIVED, before any redaction runs, in both modes: an oversized body
 * is refused for what it is, and no pattern is ever run over it.
 */
function oversized(b: BugReportBody): Refusal[] {
  const out: Refusal[] = []
  const field = (name: string, value: string, max: number): void => {
    if (value.length > max) refuse(out, 8, 'campo_invalido', `${name} has at most ${max} characters.`, name)
  }
  if (b.steps.length > MAX_STEPS) refuse(out, 4, 'passos_insuficientes', stepCount, 'steps')
  else if (b.steps.some(s => s.length > MAX_STEP)) refuse(out, 8, 'campo_invalido', 'Each step has at most 300 characters.', 'steps')
  field('expected', b.expected, MAX_ANSWER)
  field('actual', b.actual, MAX_ANSWER)
  if (b.evidence.length > MAX_EVIDENCE || b.evidence.split(LINE_BREAK, MAX_EVIDENCE_LINES + 1).length > MAX_EVIDENCE_LINES) {
    refuse(out, 6, 'evidencia_longa', longEvidence, 'evidence')
  }
  const title = b.title.trim()
  if (title.length > MAX_TITLE && Array.from(title).length > MAX_TITLE) refuse(out, 7, 'titulo_vago', longTitle, 'title')
  field('impactNegative', b.impactNegative.trim(), MAX_IMPACT)
  field('impactPositive', b.impactPositive.trim(), MAX_IMPACT)
  field('workaround', b.workaround ?? '', MAX_WORKAROUND)
  for (const k of ['feature', 'version', 'os', 'harness', 'severity'] as const) field(k, b[k], MAX_ID)

  let bytes = 0
  for (const t of [b.feature, b.version, b.os, b.harness, b.severity, ...textFields(b)]) {
    bytes += utf8Length(t)
    if (bytes > MAX_BODY_BYTES) { refuse(out, 11, 'grande_demais', tooBig); break }
  }
  return out.sort((x, y) => Number(x.criterion.slice(1)) - Number(y.criterion.slice(1)))
}

export function validateBugReport(input: unknown, ctx: CriteriaContext): CriteriaResult {
  const refusals: Refusal[] = []
  const flags: string[] = []
  const { body: raw, shapeProblems } = coerce(input)
  if (raw === null) {
    refuse(refusals, 8, 'campo_invalido', 'The report must be an object.', 'body')
    return { ok: false, refusals, flags }
  }
  for (const f of shapeProblems) refuse(refusals, 8, 'campo_invalido', `Field "${f}" is missing or has the wrong type.`, f)
  const size = oversized(raw)
  if (size.length > 0) return { ok: false, refusals: [...refusals, ...size], flags }

  // C9 (app side): redact first, so every other criterion judges the text that would be sent.
  const fix = (t: string): string => (ctx.mode === 'app' ? redactReport(t, ctx.redact) : t)
  const b: BugReportBody = {
    ...raw,
    title: fix(raw.title), steps: raw.steps.map(fix), expected: fix(raw.expected), actual: fix(raw.actual),
    evidence: fix(raw.evidence), impactNegative: fix(raw.impactNegative), impactPositive: fix(raw.impactPositive),
    ...(raw.workaround !== undefined ? { workaround: fix(raw.workaround) } : {}),
  }

  // C1 — the feature exists, or a general bucket
  const exists = ctx.featureExists ?? ((k: string) => FEATURE_BY_KEY.has(k as never))
  if (!exists(b.feature) && !isBugBucket(b.feature)) {
    refuse(refusals, 1, 'feature_desconhecida', 'Unknown feature. Look the id up with agentistics_bugreport_features; if none fits, use a general bucket (geral.*).', 'feature')
  }

  // C2 — a published, recent version
  const core = semverCore(b.version)
  if (core === null) {
    refuse(refusals, 2, 'versao_invalida', 'The version is not a valid semver.', 'version')
  } else {
    const byDate = [...ctx.releases].sort((x, y) => y.publishedAt - x.publishedAt)
    const hit = byDate.findIndex(r => r.version === b.version)
    if (hit !== -1) {
      const recent = byDate[hit]!.publishedAt >= ctx.now - 60 * DAY_MS
      if (!recent && hit >= 3) refuse(refusals, 2, 'versao_antiga', 'This version is old. Update and check whether the bug still happens.', 'version')
    } else {
      const known = byDate.map(r => semverCore(r.version)).filter((v): v is [number, number, number] => v !== null)
      const newest = known.sort(cmpSemver).pop()
      if (UNLISTED_VERSION.test(b.version) && (newest === undefined || cmpSemver(core, newest) > 0)) flags.push('versao_nao_confirmada')
      else refuse(refusals, 2, 'versao_invalida', 'This version is not a published release.', 'version')
    }
  }

  // C3 — environment
  if (!(OPERATING_SYSTEMS as readonly string[]).includes(b.os)) refuse(refusals, 3, 'ambiente_invalido', 'os must be linux, darwin or win32.', 'os')
  if (!HARNESSES.has(b.harness)) refuse(refusals, 3, 'ambiente_invalido', 'Unknown harness.', 'harness')

  // C4 — steps
  if (b.steps.length < 2 || b.steps.length > MAX_STEPS || b.steps.some(s => wordCount(s) < 3)) {
    refuse(refusals, 4, 'passos_insuficientes', stepCount, 'steps')
  } else if (b.steps.some(s => s.length > MAX_STEP)) {
    refuse(refusals, 8, 'campo_invalido', 'Each step has at most 300 characters.', 'steps')
  }

  // C5 — expected vs actual
  const vague = (t: string): boolean => t.trim().length < 10 || wordCount(t) < 3
  if (vague(b.expected) || vague(b.actual) || similarity(b.expected, b.actual) >= 0.8) {
    refuse(refusals, 5, 'esperado_obtido_vago', 'Say what you expected and what happened, in different words (10+ characters, 3+ words each).', 'expected')
  } else if (b.expected.length > MAX_ANSWER || b.actual.length > MAX_ANSWER) {
    refuse(refusals, 8, 'campo_invalido', 'expected and actual have at most 600 characters.', 'expected')
  }

  // C6 — evidence
  if (b.evidence.trim() === '') refuse(refusals, 6, 'sem_evidencia', 'Paste the error, an API response or a short log as evidence.', 'evidence')
  else if (b.evidence.split(LINE_BREAK).length > MAX_EVIDENCE_LINES || b.evidence.length > MAX_EVIDENCE) {
    refuse(refusals, 6, 'evidencia_longa', longEvidence, 'evidence')
  }

  // C7 — title
  const tl = Array.from(b.title.trim()).length
  if (tl < 12 || tl > MAX_TITLE || isGenericTitle(b.title)) {
    refuse(refusals, 7, 'titulo_vago', longTitle, 'title')
  }

  // C8 — closed lists and impact text
  if (!(SEVERITIES as readonly string[]).includes(b.severity)) refuse(refusals, 8, 'campo_invalido', 'severity is not one of the allowed values.', 'severity')
  if (b.frequency !== undefined && !(FREQUENCIES as readonly string[]).includes(b.frequency)) refuse(refusals, 8, 'campo_invalido', 'frequency is not one of the allowed values.', 'frequency')
  for (const k of ['impactNegative', 'impactPositive'] as const) {
    const n = b[k].trim().length
    if (n < 10 || n > 400) refuse(refusals, 8, 'campo_invalido', `${k} must have 10 to 400 characters.`, k)
  }
  if ((b.workaround ?? '').length > 300) refuse(refusals, 8, 'campo_invalido', 'workaround has at most 300 characters.', 'workaround')

  // C9 — nothing secret or personal left
  for (const t of textFields(b)) {
    const n = normalizeText(t)
    if (redactReportSecrets(n) !== n) { refuse(refusals, 9, 'contem_segredo', 'The text still contains a secret. Remove it.'); break }
  }
  for (const t of textFields(b)) {
    const n = normalizeText(t)
    if (redactPersonal(n) !== n) { refuse(refusals, 9, 'contem_dado_pessoal', 'The text still contains personal data (e-mail, IP, internal host, URL credential or path).'); break }
  }

  // C10 — no pasted code
  if (countCodeLines(textFields(b).join('\n')) > 15) refuse(refusals, 10, 'codigo_demais', 'Describe the problem; do not paste the code.')

  // C11 — size and binary
  const all = textFields(b).join('\n')
  if (hasBase64Block(all) || DATA_URI.test(all) || /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(all) || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(all)) {
    refuse(refusals, 11, 'binario', 'Only plain text is accepted: no data: URIs, base64 blocks or control characters.')
  } else {
    let bytes = Infinity
    try { bytes = utf8Length(canonicalJson(b)) } catch { /* a value JSON cannot carry stays "too big" */ }
    if (bytes > MAX_BODY_BYTES) refuse(refusals, 11, 'grande_demais', tooBig)
  }

  if (refusals.length > 0) return { ok: false, refusals, flags }
  return { ok: true, refusals, flags, body: b, signature: deriveSignature(b.evidence) }
}
