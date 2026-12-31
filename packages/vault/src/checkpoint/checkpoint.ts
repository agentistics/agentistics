/**
 * Build, seal, open, verify and re-wrap one agentistics-checkpoint/v1. PURE: the entries are streamed in
 * by the caller, the KMS, the HPKE, the randomness and the zstd transforms are injected; nothing here
 * touches a file, a socket or a clock.
 *
 * Sealed layout: header (`encodeHeader`) ‖ STREAM segments of zstd(tar). The tar holds `manifest.json`
 * first, then the entries in name order, exactly as `manifest.files` lists them.
 */
import { createHash, randomBytes } from 'node:crypto'
import {
  ALG, CHECKPOINT_MAX_BYTES, COMPRESSION, CheckpointError, KEY_BYTES, NONCE_PREFIX_BYTES, PAYLOAD_MAX_BYTES, SEGMENT_BYTES,
  checkpointAad, decodeHeader, encodeHeader, fromB64, headerLength, concat, toB64url,
  type Binding, type Header,
} from './format.ts'
import { unwrapCek, wrapCek, type EnvelopeOpener, type EnvelopeTarget, type Random } from './envelope.ts'
import { MANIFEST_ENTRY, decodeManifest, encodeManifest, sha256Hex, type CheckpointManifest, type ManifestFile } from './manifest.ts'
import { openStream, sealStream } from './stream.ts'
import { readTar, tarBytes, writeTar, type TarEntry } from './tar.ts'

export type Transform = (source: AsyncIterable<Uint8Array>) => AsyncIterable<Uint8Array>

/** Frees a transform's resources (a zstd pipeline) when it has `destroy`; a plain async iterable has nothing to free. */
function destroyStream(s: unknown): void {
  const d = (s as { destroy?: () => void } | null)?.destroy
  if (typeof d === 'function') d.call(s)
}

export const systemRandom: Random = n => new Uint8Array(randomBytes(n))

/** One entry to put in the checkpoint, with the size and sha256 a first pass measured. */
export interface CheckpointEntry {
  name: string
  size: number
  sha256: string
  data: TarEntry['data']
}

export type ManifestBase = Omit<CheckpointManifest, 'files'>

/** The manifest for `base` and `entries`: files sorted by name, validated. */
export function buildManifest(base: ManifestBase, entries: readonly CheckpointEntry[]): CheckpointManifest {
  const files: ManifestFile[] = entries
    .map(e => ({ name: e.name, size: e.size, sha256: e.sha256 }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  const m: CheckpointManifest = { ...base, files }
  encodeManifest(m) // validates
  return m
}

export interface SealInput {
  manifest: ManifestBase
  entries: readonly CheckpointEntry[]
  envelope: EnvelopeTarget
  compress: Transform
  random?: Random
  /** Tar ceiling; CHECKPOINT_MAX_BYTES unless a test asks for less. */
  maxBytes?: number
}

export interface SealedCheckpoint {
  header: Header
  manifest: CheckpointManifest
  /** header bytes, then the segments. Reading it streams the entries in. */
  stream: AsyncIterable<Uint8Array>
}

/**
 * Seals a checkpoint. Fails `too-large` BEFORE reading any entry or calling the KMS when the tar would pass
 * the ceiling, so the suspension can fail with a reason and the run go on.
 */
export async function sealCheckpoint(input: SealInput): Promise<SealedCheckpoint> {
  const random = input.random ?? systemRandom
  const max = input.maxBytes ?? CHECKPOINT_MAX_BYTES
  const manifest = buildManifest(input.manifest, input.entries)
  const manifestBytes = encodeManifest(manifest)
  const tarEntries: TarEntry[] = [
    { name: MANIFEST_ENTRY, size: manifestBytes.length, data: manifestBytes },
    ...manifest.files.map(f => {
      const e = input.entries.find(x => x.name === f.name)!
      return { name: e.name, size: e.size, sha256: e.sha256, data: e.data }
    }),
  ]
  if (tarBytes(tarEntries) > max) throw new CheckpointError('too-large')
  const binding: Binding = { sessionId: manifest.sessionId, seq: manifest.seq, manifestSha256: sha256Hex(manifestBytes) }
  const cek = random(KEY_BYTES)
  const noncePrefix = random(NONCE_PREFIX_BYTES)
  const envelope = await wrapCek(input.envelope, binding, cek, random)
  const header: Header = {
    v: 1, alg: ALG, segment: SEGMENT_BYTES, compression: COMPRESSION, noncePrefix: toB64url(noncePrefix), ...binding, envelope,
  }
  const headerBytes = encodeHeader(header)
  const payloadMax = max + (PAYLOAD_MAX_BYTES - CHECKPOINT_MAX_BYTES)
  const stream = (async function* () {
    let compressed: AsyncIterable<Uint8Array> | null = null
    try {
      yield headerBytes
      compressed = input.compress(writeTar(tarEntries, max))
      yield* sealStream(compressed, { cek, noncePrefix, aad: checkpointAad(binding), maxBytes: payloadMax })
    } finally {
      // Runs when the stream ends, fails or is abandoned by the consumer (return()).
      destroyStream(compressed)
      cek.fill(0)
    }
  })()
  return { header, manifest, stream }
}

/** Splits the header off a sealed stream. The rest is handed on untouched. */
export async function splitHeader(source: AsyncIterable<Uint8Array> | Iterable<Uint8Array>): Promise<{ header: Header; headerBytes: Uint8Array; rest: AsyncIterable<Uint8Array> }> {
  const it = (Symbol.asyncIterator in source ? source[Symbol.asyncIterator]() : (source as Iterable<Uint8Array>)[Symbol.iterator]()) as AsyncIterator<Uint8Array> | Iterator<Uint8Array>
  let all: Uint8Array = new Uint8Array(0)
  let need: number | null = null
  for (;;) {
    if (need === null) need = headerLength(all)
    if (need !== null && all.length >= need) break
    const r = await it.next()
    if (r.done) throw new CheckpointError(all.length === 0 ? 'malformed' : 'truncated')
    all = concat([all, r.value])
  }
  const headerBytes = all.subarray(0, need)
  const header = decodeHeader(headerBytes)
  const tail = all.subarray(need)
  const rest = (async function* () {
    if (tail.length > 0) yield tail
    for (;;) {
      const r = await it.next()
      if (r.done) return
      yield r.value
    }
  })()
  return { header, headerBytes, rest }
}

export interface OpenExpect {
  sessionId: string
  seq: number
  /** From the reader's own record when it has one. */
  manifestSha256?: string
}

/** Receives one entry's bytes. Provisional until `openCheckpoint` resolves: discard everything if it throws. */
export interface EntrySink {
  write(chunk: Uint8Array): void | Promise<void>
  end(): void | Promise<void>
}

export interface OpenInput {
  source: AsyncIterable<Uint8Array> | Iterable<Uint8Array>
  expect: OpenExpect
  opener: EnvelopeOpener
  decompress: Transform
  /** Called for each entry after `manifest.json`; null skips its bytes (they are still hashed). */
  onEntry?: (name: string, size: number) => EntrySink | null | Promise<EntrySink | null>
  maxBytes?: number
}

export interface OpenedCheckpoint {
  header: Header
  manifest: CheckpointManifest
}

/**
 * Opens and verifies a checkpoint end to end: the header names what the reader expects, the envelope
 * opens, every segment authenticates, the tar is well formed, `manifest.json` is first and hashes to the
 * AAD's value, and the entries are exactly the manifest's files with their sizes and sha256.
 */
export async function openCheckpoint(input: OpenInput): Promise<OpenedCheckpoint> {
  const max = input.maxBytes ?? CHECKPOINT_MAX_BYTES
  const { header, rest } = await splitHeader(input.source)
  const e = input.expect
  if (header.sessionId !== e.sessionId || header.seq !== e.seq || (e.manifestSha256 !== undefined && header.manifestSha256 !== e.manifestSha256)) {
    throw new CheckpointError('binding')
  }
  const binding: Binding = { sessionId: e.sessionId, seq: e.seq, manifestSha256: e.manifestSha256 ?? header.manifestSha256 }
  const cek = await unwrapCek(input.opener, header.envelope, binding)
  const payloadMax = max + (PAYLOAD_MAX_BYTES - CHECKPOINT_MAX_BYTES)
  const plain = openStream(rest, { cek, noncePrefix: fromB64(header.noncePrefix, true), aad: checkpointAad(binding), maxBytes: payloadMax })
  let decompressed: AsyncIterable<Uint8Array> | null = null
  try {
    let manifest: CheckpointManifest | null = null
    const manifestParts: Uint8Array[] = []
    let index = -1 // -1 = manifest.json, then the index into manifest.files
    let current: { name: string; size: number; hash: ReturnType<typeof createHash>; sink: EntrySink | null } | null = null
    decompressed = input.decompress(plain)
    for await (const ev of readTar(decompressed, max)) {
      if (ev.kind === 'start') {
        if (index === -1) {
          if (ev.name !== MANIFEST_ENTRY) throw new CheckpointError('manifest')
          current = { name: ev.name, size: ev.size, hash: createHash('sha256'), sink: null }
          continue
        }
        const want = manifest!.files[index]
        if (want === undefined || want.name !== ev.name || want.size !== ev.size) throw new CheckpointError('manifest')
        current = { name: ev.name, size: ev.size, hash: createHash('sha256'), sink: input.onEntry ? await input.onEntry(ev.name, ev.size) : null }
      } else if (ev.kind === 'data') {
        current!.hash.update(ev.chunk)
        if (index === -1) {
          if (manifestParts.reduce((n, p) => n + p.length, 0) + ev.chunk.length > 4 * 1024 * 1024) throw new CheckpointError('manifest')
          manifestParts.push(ev.chunk)
        } else if (current!.sink) await current!.sink.write(ev.chunk)
      } else {
        const digest = current!.hash.digest('hex')
        if (index === -1) {
          if (digest !== binding.manifestSha256) throw new CheckpointError('manifest')
          manifest = decodeManifest(new Uint8Array(Buffer.concat(manifestParts)))
          if (manifest.sessionId !== binding.sessionId || manifest.seq !== binding.seq) throw new CheckpointError('manifest')
        } else {
          if (digest !== manifest!.files[index]!.sha256) throw new CheckpointError('manifest')
          if (current!.sink) await current!.sink.end()
        }
        current = null
        index++
      }
    }
    if (manifest === null || index !== manifest.files.length) throw new CheckpointError('manifest')
    return { header, manifest }
  } finally {
    destroyStream(decompressed)
    cek.fill(0)
  }
}

/** `openCheckpoint` with nothing kept: the check that a stored checkpoint is whole and is the one expected. */
export const verifyCheckpoint = (input: Omit<OpenInput, 'onEntry'>): Promise<OpenedCheckpoint> => openCheckpoint(input)

/**
 * Re-wraps the content key under another envelope ("Take to <machine>": `kms-l2` → `device`).
 * The segments are handed on byte for byte; only the header changes. The caller should still verify the
 * result (or the source) once, since this step does not read the segments.
 */
export async function rewrapCheckpoint(input: {
  source: AsyncIterable<Uint8Array> | Iterable<Uint8Array>
  expect: OpenExpect
  opener: EnvelopeOpener
  target: EnvelopeTarget
  random?: Random
}): Promise<{ header: Header; stream: AsyncIterable<Uint8Array> }> {
  const { header, rest } = await splitHeader(input.source)
  const e = input.expect
  if (header.sessionId !== e.sessionId || header.seq !== e.seq || (e.manifestSha256 !== undefined && header.manifestSha256 !== e.manifestSha256)) {
    throw new CheckpointError('binding')
  }
  const binding: Binding = { sessionId: header.sessionId, seq: header.seq, manifestSha256: header.manifestSha256 }
  const cek = await unwrapCek(input.opener, header.envelope, binding)
  let envelope
  try {
    envelope = await wrapCek(input.target, binding, cek, input.random ?? systemRandom)
  } finally {
    cek.fill(0)
  }
  const next: Header = { ...header, envelope }
  const headerBytes = encodeHeader(next)
  return {
    header: next,
    stream: (async function* () {
      yield headerBytes
      yield* rest
    })(),
  }
}
