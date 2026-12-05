/**
 * relay-redact.ts — PURE. What a structured relay may RECORD and FORWARD of its child's stdout (HARNESS.CONFIG r9).
 *
 * An OpenCode/Hermes child carries its provider keys in its environment (`relayEnv`). Anything it prints — a tool that
 * reads the env, an error that quotes a header — would otherwise land verbatim in `out.jsonl` (the replay record), in
 * the host's journal and in the transcript forwarded to the screen. So every line is redacted BEFORE any of those:
 *   - the EXACT values of the provider keys the relay was told about (`AGENTOP_REDACT_KEYS`: variable NAMES only,
 *     never values), both as written and in their JSON-escaped form;
 *   - well-known credential shapes (sk-…, ghp_…, github_pat_…, AIza…, xox?-…, AKIA…, gsk_…), as a second net.
 * The replacement contains no quote or backslash, so a JSON line stays valid JSON.
 *
 * r10 (RE-QA r9 b): three shapes a per-line, raw-text match cannot see — and `RelayRedactor` closes them:
 *   (i)   a key SPLIT between two streaming deltas (two protocol lines): the stream of string values is kept across
 *         lines, and a line whose tail could be the start of a secret is HELD (overlap len(secret)-1) until it is
 *         known not to be (or the idle flush);
 *   (ii)  the BASE64 of the value (standard and URL alphabet, any byte alignment);
 *   (iii) a `\uXXXX` JSON escape of any character: lines are matched on their DECODED string values.
 */

export const REDACTED = '[redacted]'
/** The relay's own env variable that names (never holds) the keys to redact; removed before the child starts. */
export const REDACT_KEYS_VAR = 'AGENTOP_REDACT_KEYS'

const SHAPES: readonly RegExp[] = [
  /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{16,}/g,
  /(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{20,}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /AIza[0-9A-Za-z_-]{30,}/g,
  /xox[baprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[A-Z0-9]{16}\b/g,
  /(?<![A-Za-z0-9])gsk_[A-Za-z0-9]{20,}/g,
]

/** PURE. The secret values to redact, from an env and the comma-separated variable names. Short values are ignored. */
export function redactValues(env: Readonly<Record<string, string | undefined>>, names: string | undefined): string[] {
  const out = new Set<string>()
  for (const n of (names ?? '').split(',').map(s => s.trim()).filter(Boolean)) {
    const v = env[n]
    if (typeof v === 'string' && v.length >= 8) {
      out.add(v)
      const escaped = JSON.stringify(v).slice(1, -1)
      if (escaped !== v) out.add(escaped)
      for (const f of base64Forms(v)) out.add(f)
    }
  }
  // Longest first, so a value that contains another is replaced whole.
  return [...out].sort((a, b) => b.length - a.length)
}

/** PURE. One stdout line with every known secret value and credential shape replaced. */
export function redactLine(line: string, values: readonly string[]): string {
  let out = line
  for (const v of values) if (out.includes(v)) out = out.split(v).join(REDACTED)
  for (const re of SHAPES) out = out.replace(re, REDACTED)
  return out
}

/** PURE. The stretches of base64(v) that do not depend on what surrounds v: standard and URL alphabet, 3 alignments. */
export function base64Forms(v: string): string[] {
  const bytes = Buffer.from(v, 'utf8')
  const out = new Set<string>()
  for (let pad = 0; pad < 3; pad++) {
    const enc = Buffer.concat([Buffer.alloc(pad), bytes]).toString('base64').replace(/=+$/, '')
    const part = enc.slice(Math.ceil((8 * pad) / 6), Math.floor((8 * (pad + bytes.length)) / 6))
    if (part.length < 8) continue
    out.add(part)
    out.add(part.replace(/\+/g, '-').replace(/\//g, '_'))
  }
  return [...out]
}

type Leaf = { o: Record<string, unknown> | unknown[]; k: string | number; path: string; line: number }
type Pending = { raw: string; root: { v: unknown } | null; leaves: Leaf[]; changed: boolean }

const MAX_HELD = 64
const leafText = (l: Leaf): string => (l.o as Record<string | number, string>)[l.k] ?? ''

/**
 * STATEFUL. Redacts a stream of protocol lines. Matching is done on the DECODED string values of each JSON line, and the
 * values found at the SAME PATH (`params.update.content.text`) are joined across lines — the constant fields between two
 * deltas (`jsonrpc`, `method`…) are not part of the text — so a key split between two deltas, written with `\uXXXX`
 * escapes or base64-encoded never reaches the record. A line whose tail could still be the start of a secret is held
 * (never beyond `MAX_HELD` lines nor past `flush()`), so output order is preserved. A line that needed no change is
 * emitted byte for byte.
 */
export class RelayRedactor {
  private pending: Pending[] = []
  constructor(private readonly values: readonly string[]) {}

  private parse(raw: string, line: number): Pending {
    const p: Pending = { raw, root: null, leaves: [], changed: false }
    try { p.root = { v: JSON.parse(raw) as unknown } } catch { return p }
    const walk = (o: Record<string, unknown> | unknown[], k: string | number, path: string): void => {
      const x = (o as Record<string | number, unknown>)[k]
      if (typeof x === 'string') {
        // r10 (iii): a JSON document carried INSIDE a string (encoded twice) is opened and matched on its decoded strings
        const opened = this.openNested(x, 0)
        if (opened !== x) { (o as Record<string | number, unknown>)[k] = opened; p.changed = true }
        p.leaves.push({ o, k, path, line })
      }
      else if (Array.isArray(x)) x.forEach((_, i) => walk(x, i, `${path}[]`))
      else if (x && typeof x === 'object') for (const kk of Object.keys(x)) walk(x as Record<string, unknown>, kk, `${path}.${kk}`)
    }
    walk(p.root as unknown as Record<string, unknown>, 'v', '')
    return p
  }

  /** A string that is itself JSON (up to 3 levels): redact its decoded strings; return it re-encoded only if one changed. */
  private openNested(text: string, depth: number): string {
    const t = text.trimStart()
    if (depth >= 3 || text.length > 1_000_000 || !(t.startsWith('{') || t.startsWith('[') || t.startsWith('"'))) return text
    let inner: unknown
    try { inner = JSON.parse(text) } catch { return text }
    let changed = false
    const fix = (v: unknown): unknown => {
      if (typeof v === 'string') {
        let r = this.openNested(v, depth + 1)
        for (const f of this.values) if (f && r.includes(f)) r = r.split(f).join(REDACTED)
        if (r !== v) changed = true
        return r
      }
      if (Array.isArray(v)) return v.map(fix)
      if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([kk, vv]) => [kk, fix(vv)]))
      return v
    }
    const out = fix(inner)
    return changed ? JSON.stringify(out) : text
  }

  /** The leaves of every pending line, grouped by path, in stream order. */
  private streams(): Map<string, Leaf[]> {
    const by = new Map<string, Leaf[]>()
    for (const p of this.pending) for (const l of p.leaves) { const g = by.get(l.path); if (g) g.push(l); else by.set(l.path, [l]) }
    return by
  }

  /** Replace every occurrence of a secret form in each path's joined text, editing the leaves in place. */
  private scrub(): void {
    for (const leaves of this.streams().values()) {
      const all = leaves.map(leafText).join('')
      if (all === '') continue
      const mask = new Uint8Array(all.length)
      const mark = new Uint8Array(all.length)
      for (const v of this.values) {
        if (v === '') continue
        for (let at = all.indexOf(v); at !== -1; at = all.indexOf(v, at + 1)) { mark[at] = 1; mask.fill(1, at, at + v.length) }
      }
      if (!mask.includes(1)) continue
      let pos = 0
      for (const l of leaves) {
        const s = leafText(l)
        let out = ''
        let touched = false
        for (let i = 0; i < s.length; i++) {
          if (mask[pos + i]) { touched = true; if (mark[pos + i]) out += REDACTED } else out += s[i]
        }
        if (touched) { (l.o as Record<string | number, string>)[l.k] = out; this.pending[l.line - this.base]!.changed = true }
        pos += s.length
      }
    }
  }
  private base = 0
  private seq = 0

  private emit(p: Pending): string {
    const text = p.changed && p.root ? JSON.stringify(p.root.v) : p.raw
    return redactLine(text, this.values)
  }

  /** In the joined text of one path: where the longest suffix that is a proper prefix of a secret begins; -1 for none. */
  private partialStart(all: string): number {
    let best = -1
    for (const v of this.values) {
      for (let k = Math.min(v.length - 1, all.length); k >= 1; k--) {
        if (all.endsWith(v.slice(0, k))) { const at = all.length - k; if (best === -1 || at < best) best = at; break }
      }
    }
    return best
  }

  push(raw: string): string[] {
    this.pending.push(this.parse(raw, this.seq++))
    this.scrub()
    // the earliest line that still holds the start of a possible secret, over every path
    let keepFrom = this.pending.length
    if (this.pending.length <= MAX_HELD) {
      for (const leaves of this.streams().values()) {
        const all = leaves.map(leafText).join('')
        const cut = this.partialStart(all)
        if (cut === -1) continue
        let pos = 0
        for (const l of leaves) {
          const len = leafText(l).length
          if (cut < pos + len) { keepFrom = Math.min(keepFrom, l.line - this.base); break }
          pos += len
        }
      }
    }
    const out = this.pending.slice(0, keepFrom).map(p => this.emit(p))
    this.pending = this.pending.slice(keepFrom)
    this.base += keepFrom
    return out
  }

  /** Whatever is still held (idle, or the child ended): a tail that never completed a secret is not one. */
  flush(): string[] {
    const out = this.pending.map(p => this.emit(p))
    this.base += this.pending.length
    this.pending = []
    return out
  }
  get held(): number { return this.pending.length }
}
