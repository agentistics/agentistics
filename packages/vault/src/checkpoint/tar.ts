/**
 * The tar of a checkpoint: a strict, deterministic ustar subset. PURE: entries arrive as bytes or as a
 * function that streams them.
 *
 * Every entry is a regular file (typeflag '0'), mode 0644, uid/gid 0, mtime 0, empty user and group names,
 * so the same entries always give the same bytes. A name of up to 100 bytes goes in `name`; up to 255 is
 * split on a `/` into `prefix` and `name`. The archive ends with two zero blocks and nothing after them.
 * The reader accepts exactly this subset and refuses anything else as `malformed`.
 */
import { createHash } from 'node:crypto'
import { CHECKPOINT_MAX_BYTES, CheckpointError, Rebuffer, toHex, utf8 } from './format.ts'

const BLOCK = 512
export const TAR_TRAILER_BYTES = 2 * BLOCK

/** The bytes one entry takes: header block plus data padded to a whole block. */
export const tarEntryBytes = (size: number): number => BLOCK + Math.ceil(size / BLOCK) * BLOCK

export interface TarEntry {
  name: string
  size: number
  /** When given, the bytes streamed must hash to it, or the write fails `entry-changed`. */
  sha256?: string
  data: Uint8Array | (() => AsyncIterable<Uint8Array> | Iterable<Uint8Array>)
}

export function tarBytes(entries: readonly { size: number }[]): number {
  return entries.reduce((n, e) => n + tarEntryBytes(e.size), TAR_TRAILER_BYTES)
}

function splitName(name: string): { name: Uint8Array; prefix: Uint8Array } {
  const full = utf8(name)
  if (full.length <= 100) return { name: full, prefix: new Uint8Array(0) }
  for (let i = name.length - 1; i > 0; i--) {
    if (name[i] !== '/') continue
    const prefix = utf8(name.slice(0, i))
    const rest = utf8(name.slice(i + 1))
    if (prefix.length <= 155 && rest.length > 0 && rest.length <= 100) return { name: rest, prefix }
  }
  throw new CheckpointError('malformed')
}

function octal(value: number, width: number): string {
  const s = value.toString(8)
  if (s.length > width - 1) throw new CheckpointError('too-large')
  return s.padStart(width - 1, '0') + '\0'
}

export function tarHeader(name: string, size: number): Uint8Array {
  if (!Number.isSafeInteger(size) || size < 0) throw new CheckpointError('malformed')
  const h = Buffer.alloc(BLOCK)
  const n = splitName(name)
  h.set(n.name, 0)
  h.write(octal(0o644, 8), 100, 'ascii')
  h.write(octal(0, 8), 108, 'ascii')
  h.write(octal(0, 8), 116, 'ascii')
  h.write(octal(size, 12), 124, 'ascii')
  h.write(octal(0, 12), 136, 'ascii')
  h.write('        ', 148, 'ascii')
  h.write('0', 156, 'ascii')
  h.write('ustar\u000000', 257, 'ascii')
  h.set(n.prefix, 345)
  let sum = 0
  for (const b of h) sum += b
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii')
  return new Uint8Array(h)
}

/** Streams the tar of `entries`, refusing `too-large` up front when the archive would pass `maxBytes`. */
export async function* writeTar(entries: readonly TarEntry[], maxBytes: number = CHECKPOINT_MAX_BYTES): AsyncGenerator<Uint8Array> {
  if (tarBytes(entries) > maxBytes) throw new CheckpointError('too-large')
  for (const e of entries) {
    yield tarHeader(e.name, e.size)
    const hash = createHash('sha256')
    let seen = 0
    const source = e.data instanceof Uint8Array ? [e.data] : e.data()
    for await (const chunk of source) {
      seen += chunk.length
      if (seen > e.size) throw new CheckpointError('entry-changed')
      hash.update(chunk)
      if (chunk.length > 0) yield chunk
    }
    if (seen !== e.size || (e.sha256 !== undefined && toHex(hash.digest()) !== e.sha256)) throw new CheckpointError('entry-changed')
    const pad = (BLOCK - (e.size % BLOCK)) % BLOCK
    if (pad > 0) yield new Uint8Array(pad)
  }
  yield new Uint8Array(TAR_TRAILER_BYTES)
}

export type TarEvent =
  | { kind: 'start'; name: string; size: number }
  | { kind: 'data'; chunk: Uint8Array }
  | { kind: 'end'; name: string }

function readString(b: Uint8Array, at: number, len: number): string {
  const field = b.subarray(at, at + len)
  const nul = field.indexOf(0)
  const used = nul < 0 ? field : field.subarray(0, nul)
  if (nul >= 0 && field.subarray(nul).some(x => x !== 0)) throw new CheckpointError('malformed')
  return Buffer.from(used).toString('utf8')
}

function parseHeader(h: Uint8Array): { name: string; size: number } {
  const name = readString(h, 0, 100)
  const prefix = readString(h, 345, 155)
  const full = prefix.length > 0 ? `${prefix}/${name}` : name
  const sizeField = Buffer.from(h.subarray(124, 136)).toString('ascii')
  if (!/^[0-7]{11}\0$/.test(sizeField)) throw new CheckpointError('malformed')
  const size = Number.parseInt(sizeField.slice(0, 11), 8)
  // Only the exact header `tarHeader` writes is accepted: rebuild it and compare.
  const again = tarHeader(full, size)
  if (!Buffer.from(again).equals(Buffer.from(h))) throw new CheckpointError('malformed')
  return { name: full, size }
}

/** Parses a tar `writeTar` produced, as start/data/end events. Refuses anything else or past `maxBytes`. */
export async function* readTar(source: AsyncIterable<Uint8Array> | Iterable<Uint8Array>, maxBytes: number = CHECKPOINT_MAX_BYTES): AsyncGenerator<TarEvent> {
  const buf = new Rebuffer()
  let total = 0
  let state: { name: string; left: number; pad: number } | null = null
  let zeros = 0
  const step = function* (): Generator<TarEvent> {
    for (;;) {
      if (zeros === 2) {
        if (buf.length > 0) throw new CheckpointError('malformed')
        return
      }
      if (state === null) {
        if (buf.length < BLOCK) return
        const h = buf.take(BLOCK)
        if (h.every(x => x === 0)) { zeros++; continue }
        if (zeros > 0) throw new CheckpointError('malformed')
        const { name, size } = parseHeader(h)
        state = { name, left: size, pad: (BLOCK - (size % BLOCK)) % BLOCK }
        yield { kind: 'start', name, size }
        continue
      }
      if (state.left > 0) {
        if (buf.length === 0) return
        const chunk = buf.take(Math.min(state.left, buf.length))
        state.left -= chunk.length
        yield { kind: 'data', chunk }
        continue
      }
      if (buf.length < state.pad) return
      const pad = buf.take(state.pad)
      if (pad.some(x => x !== 0)) throw new CheckpointError('malformed')
      const name = state.name
      state = null
      yield { kind: 'end', name }
    }
  }
  for await (const piece of source) {
    total += piece.length
    if (total > maxBytes) throw new CheckpointError('too-large')
    if (zeros === 2 && piece.length > 0) throw new CheckpointError('malformed')
    buf.push(piece)
    yield* step()
  }
  yield* step()
  if (zeros !== 2 || state !== null) throw new CheckpointError('truncated')
}
