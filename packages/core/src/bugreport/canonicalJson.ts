/**
 * canonicalJson.ts — the one byte-for-byte serialisation of a bug-report body.
 *
 * The body is hashed and signed (a ticket binds to its sha256), so the app, the local server and the
 * telemetry Worker must all produce THE SAME bytes from the same value. The rules follow RFC 8785
 * (JSON Canonicalization Scheme) for the value space this product uses:
 *  - object keys sorted by UTF-16 code unit, recursively;
 *  - no whitespace;
 *  - numbers in the ECMAScript shortest form (what `JSON.stringify` already writes); `-0` is `0`;
 *    NaN and the infinities are REFUSED rather than turned into `null`;
 *  - strings escaped exactly as `JSON.stringify` does;
 *  - an `undefined` object member is omitted and an `undefined` array element is `null` (as in JSON);
 *  - bigint, function, symbol and cycles are refused.
 *
 * PURE and runtime-neutral: only language built-ins.
 */

const MAX_DEPTH = 64

export class CanonicalJsonError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CanonicalJsonError'
  }
}

function write(value: unknown, depth: number): string | undefined {
  if (depth > MAX_DEPTH) throw new CanonicalJsonError('too deep (or a cycle)')
  if (value === null) return 'null'
  switch (typeof value) {
    case 'string':
      return JSON.stringify(value)
    case 'boolean':
      return value ? 'true' : 'false'
    case 'number':
      if (!Number.isFinite(value)) throw new CanonicalJsonError('non-finite number')
      return Object.is(value, -0) ? '0' : JSON.stringify(value)
    case 'undefined':
      return undefined
    case 'object': {
      const withToJson = value as { toJSON?: () => unknown }
      if (typeof withToJson.toJSON === 'function') return write(withToJson.toJSON(), depth + 1)
      if (Array.isArray(value)) {
        const parts: string[] = []
        for (const item of value) parts.push(write(item, depth + 1) ?? 'null')
        return `[${parts.join(',')}]`
      }
      const rec = value as Record<string, unknown>
      const keys = Object.keys(rec).sort()
      const parts: string[] = []
      for (const k of keys) {
        const v = write(rec[k], depth + 1)
        if (v !== undefined) parts.push(`${JSON.stringify(k)}:${v}`)
      }
      return `{${parts.join(',')}}`
    }
    default:
      throw new CanonicalJsonError(`cannot serialise a ${typeof value}`)
  }
}

/** The canonical text of a value. Throws `CanonicalJsonError` on a value JSON cannot carry. */
export function canonicalJson(value: unknown): string {
  const out = write(value, 0)
  if (out === undefined) throw new CanonicalJsonError('nothing to serialise')
  return out
}

/** UTF-8 byte length without `Buffer` (Workers and browsers have `TextEncoder`). */
export function utf8Length(text: string): number {
  return new TextEncoder().encode(text).length
}
