/**
 * DOCKER.AMBIENTES slice 0b — read a tar back from disk and say what every file in it hashes to (SPEC r4 §6 D7).
 *
 * The copy of a session's `scratch` is trusted only when the archive ON DISK, read again, holds exactly the files and
 * the hashes the container listed from the volume. Reads as a stream (an archive may be 1 GiB). ustar, GNU long names,
 * pax paths/sizes, base-256 sizes and hard links; anything it does not understand, a bad checksum or a missing
 * end-of-archive THROWS: an archive that cannot be read is not a copy. Names are compared as bytes (latin1).
 */
import { createHash, type Hash } from 'node:crypto'

const str = (b: Buffer) => { const z = b.indexOf(0); return b.toString('latin1', 0, z < 0 ? b.length : z) }

function number(b: Buffer): number {
  if (b[0]! & 0x80) { let n = BigInt(b[0]! & 0x7f); for (const x of b.subarray(1)) n = (n << 8n) | BigInt(x); return Number(n) }
  const s = str(b).trim()
  if (!/^[0-7]*$/.test(s)) throw new Error('tar: bad number in a header')
  return s ? parseInt(s, 8) : 0
}

function checksumOk(h: Buffer): boolean {
  let sum = 0
  for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : h[i]!
  return sum === number(h.subarray(148, 156))
}

function pax(b: Buffer): Record<string, string> {
  const out: Record<string, string> = {}
  for (let i = 0; i < b.length;) {
    const sp = b.indexOf(32, i)
    const len = Number(b.toString('latin1', i, sp))
    if (sp < 0 || !Number.isInteger(len) || len <= 0 || i + len > b.length) throw new Error('tar: bad pax record')
    const rec = b.toString('latin1', sp + 1, i + len - 1)
    const eq = rec.indexOf('=')
    out[rec.slice(0, eq)] = rec.slice(eq + 1)
    i += len
  }
  return out
}

const LONG = new Set(['L', 'K', 'x', 'g'])

/** `path -> sha256` of every regular file (a hard link has its target's), plus the archive's own hash and size. */
export async function tarDigests(chunks: AsyncIterable<Uint8Array>): Promise<{ files: Map<string, string>; bytes: number; sha256: string }> {
  const files = new Map<string, string>()
  const whole = createHash('sha256')
  let bytes = 0, zeros = 0
  let pend = Buffer.alloc(0)
  let left = 0, pad = 0
  let file: { name: string; hash: Hash } | null = null
  let meta: { type: string; chunks: Buffer[] } | null = null
  let next: { path?: string; linkpath?: string; size?: string } = {}
  const closeEntry = () => {
    if (file) { files.set(file.name, file.hash.digest('hex')); file = null }
    if (meta) {
      const b = Buffer.concat(meta.chunks)
      if (meta.type === 'L') next.path = str(b)
      else if (meta.type === 'K') next.linkpath = str(b)
      else if (meta.type === 'x') Object.assign(next, pax(b))
      meta = null
    }
  }
  for await (const part of chunks) {
    const chunk = Buffer.from(part.buffer, part.byteOffset, part.byteLength)
    whole.update(chunk); bytes += chunk.length
    let b = pend.length ? Buffer.concat([pend, chunk]) : chunk
    for (;;) {
      if (left > 0) {
        if (!b.length) break
        const part = b.subarray(0, Math.min(left, b.length))
        if (file) (file as { hash: Hash }).hash.update(part); else if (meta) (meta as { chunks: Buffer[] }).chunks.push(Buffer.from(part))
        left -= part.length; b = b.subarray(part.length)
        if (left > 0) break
        closeEntry()
      }
      if (pad > 0) { const n = Math.min(pad, b.length); pad -= n; b = b.subarray(n); if (pad > 0) break }
      if (b.length < 512) break
      const h = b.subarray(0, 512); b = b.subarray(512)
      if (h.every(x => x === 0)) { zeros++; continue }
      if (zeros) throw new Error('tar: data after the end of the archive')
      if (!checksumOk(h)) throw new Error('tar: a header does not match its checksum')
      const type = String.fromCharCode(h[156]!)
      const ustar = h.toString('latin1', 257, 263) === 'ustar\0'
      const prefix = ustar ? str(h.subarray(345, 500)) : ''
      let size = number(h.subarray(124, 136))
      if (LONG.has(type)) {
        if (size > 1 << 20) throw new Error('tar: a name record over 1 MiB')
        meta = { type, chunks: [] }
      } else {
        const name = next.path ?? (prefix ? `${prefix}/` : '') + str(h.subarray(0, 100))
        const link = next.linkpath ?? str(h.subarray(157, 257))
        if (next.size !== undefined) size = Number(next.size)
        next = {}
        if (type === '0' || type === '\0' || type === '7') file = { name, hash: createHash('sha256') }
        else if (type === '1') {
          const t = files.get(link)
          if (t === undefined) throw new Error(`tar: hard link ${name} to a file that is not in the archive`)
          files.set(name, t); size = 0
        } else if (!/[2-6]/.test(type)) throw new Error(`tar: entry type ${JSON.stringify(type)} is not understood`)
      }
      left = size; pad = (512 - (size % 512)) % 512
      if (left === 0) closeEntry()
    }
    pend = Buffer.from(b)
  }
  if (left > 0 || pad > 0 || zeros < 2 || pend.length) throw new Error('tar: the archive is cut short')
  return { files, bytes, sha256: whole.digest('hex') }
}

/** `sha256sum -z` output: `<64 hex><space><space or *><path>NUL`. */
export function parseManifest(b: Buffer): Map<string, string> {
  const out = new Map<string, string>()
  const recs = b.toString('latin1').split('\0')
  if (recs.pop() !== '') throw new Error('manifest: cut short')
  for (const r of recs) {
    const m = /^([0-9a-f]{64}) [ *]([\s\S]+)$/.exec(r)
    if (!m) throw new Error('manifest: a line that is not a hash and a path')
    out.set(m[2]!, m[1]!)
  }
  return out
}

/** Why the archive is not a faithful copy, or null. PURE. */
export function copyProblem(manifest: ReadonlyMap<string, string>, files: ReadonlyMap<string, string>): string | null {
  for (const [p, h] of manifest) { const g = files.get(p); if (g === undefined) return `${p} is missing from the copy`; if (g !== h) return `${p} differs in the copy` }
  for (const p of files.keys()) if (!manifest.has(p)) return `${p} is in the copy and not in the volume`
  return null
}
