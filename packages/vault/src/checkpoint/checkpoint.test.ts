// RN.1 — agentistics-checkpoint/v1 (docs/checkpoint-format.md). Every copy of the library runs the same cases
// against its own imports; only the imports differ.
import { describe, expect, it } from 'bun:test'
import { createCipheriv, hkdfSync, randomBytes } from 'node:crypto'
import {
  CHECKPOINT_MAX_BYTES, CheckpointError, PAYLOAD_MAX_BYTES, SEALED_SEGMENT_BYTES, SEGMENT_BYTES, STREAM_KEY_INFO, UNTRACKED_MAX_BYTES,
  canonicalJson, checkpointAad, checkpointHpke, decodeHeader, defaultSecretClass, encodeHeader, isEnvPath, localCheckpointKms, looksLikeSecret,
  openCheckpoint, openStream, planUntracked, readTar, rewrapCheckpoint, sealCheckpoint, sealStream, segmentNonce, sha256Hex,
  splitHeader, tarBytes, encodeManifest, wrapCek, verifyCheckpoint, writeTar, zstdCompress, zstdDecompress,
  type Binding, type CheckpointEntry, type CheckpointFailure, type EnvelopeOpener, type EnvelopeTarget,
} from './index.ts'
import {
  VECTOR_BINDING, VECTOR_ENTRIES, VECTOR_MANIFEST, buildVectors, collect, expandBytes, fixedRandom, vectorEntries, x25519FromRaw,
} from './vectors.ts'
import vectors from './checkpoint-v1-vectors.json'

const hex = (s: string) => new Uint8Array(Buffer.from(s, 'hex'))
const toHex = (b: Uint8Array) => Buffer.from(b).toString('hex')
const enc = (s: string) => new TextEncoder().encode(s)

async function failureOf(p: Promise<unknown> | (() => Promise<unknown>)): Promise<CheckpointFailure | 'no error'> {
  try { await (typeof p === 'function' ? p() : p) } catch (e) {
    if (e instanceof CheckpointError) return e.code
    throw e
  }
  return 'no error'
}

const kek = new Uint8Array(randomBytes(32))
const kms = localCheckpointKms(kek, n => new Uint8Array(randomBytes(n)))
const device = x25519FromRaw(new Uint8Array(randomBytes(32)))
const kmsTarget: EnvelopeTarget = { kind: 'kms-l2', kms }
const kmsOpener: EnvelopeOpener = { kind: 'kms-l2', kms }
const deviceTarget: EnvelopeTarget = { kind: 'device', hpke: checkpointHpke, recipient: { keyId: 'mk_1', spkiB64: device.spkiB64 } }
const deviceOpener: EnvelopeOpener = { kind: 'device', hpke: checkpointHpke, key: { keyId: 'mk_1', privateKey: device.privateKey } }

function entry(name: string, bytes: Uint8Array): CheckpointEntry {
  return { name, size: bytes.length, sha256: sha256Hex(bytes), data: bytes }
}

async function sealedBytes(entries: CheckpointEntry[], target: EnvelopeTarget = kmsTarget): Promise<Uint8Array> {
  const s = await sealCheckpoint({ manifest: VECTOR_MANIFEST, entries, envelope: target, compress: zstdCompress })
  return collect(s.stream)
}

async function openAll(bytes: Uint8Array | Uint8Array[], opener: EnvelopeOpener = kmsOpener, expect: Partial<Binding> = {}) {
  const got = new Map<string, Uint8Array[]>()
  const opened = await openCheckpoint({
    source: Array.isArray(bytes) ? bytes : [bytes],
    expect: { sessionId: VECTOR_MANIFEST.sessionId, seq: VECTOR_MANIFEST.seq, ...expect },
    opener,
    decompress: zstdDecompress,
    onEntry: name => {
      const parts: Uint8Array[] = []
      got.set(name, parts)
      return { write: c => { parts.push(new Uint8Array(c)) }, end: () => {} }
    },
  })
  const files = new Map([...got].map(([k, v]) => [k, new Uint8Array(Buffer.concat(v))]))
  return { ...opened, files }
}

// ---------------------------------------------------------------- vectors

describe('shared vectors', () => {
  it('are reproduced exactly (all but the zstd bytes)', async () => {
    const fresh = await buildVectors() as typeof vectors
    const strip = (v: typeof vectors) => ({ ...v, checkpoints: v.checkpoints.map(({ sealedHex: _s, ...rest }) => rest) })
    expect(strip(fresh)).toEqual(strip(vectors))
  })

  it('AAD is agx-ckpt/v1|sessionId|seq|sha256(manifest)', () => {
    expect(Buffer.from(hex(vectors.binding.aadHex)).toString()).toBe(`agx-ckpt/v1|ses_vec-01|7|${VECTOR_BINDING.manifestSha256}`)
  })

  it('every stream vector opens back to its plaintext', async () => {
    for (const v of vectors.streams) {
      const r = fixedRandom(`stream:${v.name}`)
      const k = { cek: r(32), noncePrefix: r(7), aad: checkpointAad(VECTOR_BINDING) }
      const sealed = await collect(sealStream([expandBytes(v.name, v.length)], k))
      expect(sha256Hex(sealed)).toBe(v.sealedSha256)
      expect(sha256Hex(await collect(openStream([sealed], k)))).toBe(v.plaintextSha256)
    }
  })

  it('every sealed checkpoint vector opens and verifies to its entries', async () => {
    const key = x25519FromRaw(hex(vectors.keys.devicePrivateRawHex))
    for (const v of vectors.checkpoints) {
      const opener: EnvelopeOpener = v.name === 'kms-l2'
        ? { kind: 'kms-l2', kms: localCheckpointKms(hex(vectors.keys.kekHex), () => { throw new Error('no wrap') }) }
        : { kind: 'device', hpke: checkpointHpke, key: { keyId: vectors.keys.deviceKeyId, privateKey: key.privateKey } }
      const opened = await openAll(hex(v.sealedHex), opener)
      expect(canonicalJson(opened.header)).toBe(v.header)
      expect(canonicalJson(opened.manifest)).toBe(v.manifest)
      for (const e of VECTOR_ENTRIES) expect(Buffer.from(opened.files.get(e.name)!).toString()).toBe(e.text)
    }
  })
})

// ---------------------------------------------------------------- seal → open

describe('seal → open', () => {
  const big = new Uint8Array(randomBytes(3 * SEGMENT_BYTES + 12345))
  const entries = () => [
    entry('journal.ndjson', enc('{"seq":1}\n')),
    entry('repo.bundle', big),
    entry('harness/abc.jsonl', new Uint8Array(0)),
    entry('untracked.tar', new Uint8Array(randomBytes(1000))),
  ]

  for (const [label, target, opener] of [['kms-l2', kmsTarget, kmsOpener], ['device', deviceTarget, deviceOpener]] as const) {
    it(`is byte for byte (${label})`, async () => {
      const es = entries()
      const sealed = await sealedBytes(es, target)
      // Re-chunk the sealed stream oddly: the reader must not care.
      const pieces: Uint8Array[] = []
      for (let i = 0; i < sealed.length; i += 7777) pieces.push(sealed.subarray(i, i + 7777))
      const { files, manifest } = await openAll(pieces, opener)
      expect(manifest.files.map(f => f.name)).toEqual(['harness/abc.jsonl', 'journal.ndjson', 'repo.bundle', 'untracked.tar'])
      for (const e of es) expect(toHex(files.get(e.name)!)).toBe(toHex(e.data as Uint8Array))
    })
  }

  it('streams entries given as functions, and refuses one that changed since it was measured', async () => {
    const bytes = new Uint8Array(randomBytes(200_000))
    const lazy: CheckpointEntry = { name: 'repo.bundle', size: bytes.length, sha256: sha256Hex(bytes), data: function* () { for (let i = 0; i < bytes.length; i += 4096) yield bytes.subarray(i, i + 4096) } }
    expect(toHex((await openAll(await sealedBytes([lazy]))).files.get('repo.bundle')!)).toBe(toHex(bytes))
    const changed = new Uint8Array(bytes); changed[100]! ^= 1
    const liar: CheckpointEntry = { ...lazy, data: changed }
    expect(await failureOf(sealedBytes([liar]))).toBe('entry-changed')
    expect(await failureOf(sealedBytes([{ ...lazy, data: bytes.subarray(1) }]))).toBe('entry-changed')
  })

  it('verifyCheckpoint checks a stored checkpoint without keeping anything', async () => {
    const sealed = await sealedBytes(vectorEntries())
    const v = await verifyCheckpoint({ source: [sealed], expect: { sessionId: 'ses_vec-01', seq: 7 }, opener: kmsOpener, decompress: zstdDecompress })
    expect(v.manifest.journalSeq).toBe(42)
  })

  it('re-wraps kms-l2 → device leaving every segment as it was', async () => {
    const sealed = await sealedBytes(vectorEntries())
    const r = await rewrapCheckpoint({ source: [sealed], expect: { sessionId: 'ses_vec-01', seq: 7 }, opener: kmsOpener, target: deviceTarget })
    const out = await collect(r.stream)
    const a = await splitHeader([sealed])
    const b = await splitHeader([out])
    expect(toHex(await collect(b.rest))).toBe(toHex(await collect(a.rest)))
    expect(b.header.envelope.kind).toBe('device')
    expect(Buffer.from((await openAll(out, deviceOpener)).files.get('tracked.patch')!).toString()).toBe(VECTOR_ENTRIES[2]!.text)
    expect(await failureOf(openAll(out, kmsOpener))).toBe('binding')
  })
})

// ---------------------------------------------------------------- refusals of the STREAM

describe('STREAM refusals', () => {
  const k = { cek: new Uint8Array(randomBytes(32)), noncePrefix: new Uint8Array(randomBytes(7)), aad: checkpointAad(VECTOR_BINDING) }
  const plain = new Uint8Array(randomBytes(3 * SEGMENT_BYTES + 100)) // 4 segments
  const S = SEALED_SEGMENT_BYTES
  let sealed: Uint8Array
  const open = (bytes: Uint8Array | Uint8Array[], key = k) => failureOf(collect(openStream(Array.isArray(bytes) ? bytes : [bytes], key)))
  const seg = (i: number) => sealed.subarray(i * S, Math.min((i + 1) * S, sealed.length))
  const cat = (...p: Uint8Array[]) => new Uint8Array(Buffer.concat(p))

  // A sealer that can lie about the last flag: what an attacker with the key schedule but not the rules would emit.
  function rawSegment(counter: number, last: boolean, bytes: Uint8Array): Uint8Array {
    const key = Buffer.from(hkdfSync('sha256', k.cek, new Uint8Array(0), STREAM_KEY_INFO, 32))
    const c = createCipheriv('aes-256-gcm', key, segmentNonce(k.noncePrefix, counter, last))
    c.setAAD(k.aad)
    return new Uint8Array(Buffer.concat([c.update(bytes), c.final(), c.getAuthTag()]))
  }

  it('seals to 4 segments, 64 KiB each but the last', async () => {
    sealed = await collect(sealStream([plain], k))
    expect(sealed.length).toBe(3 * S + 100 + 16)
    expect(toHex(await collect(openStream([sealed], k)))).toBe(toHex(plain))
  })

  it('an exact multiple of 64 KiB ends in a FULL last segment; empty is one empty last segment', async () => {
    const two = new Uint8Array(randomBytes(2 * SEGMENT_BYTES))
    const s2 = await collect(sealStream([two], k))
    expect(s2.length).toBe(2 * S)
    expect(toHex(await collect(openStream([s2], k)))).toBe(toHex(two))
    const s0 = await collect(sealStream([], k))
    expect(s0.length).toBe(16)
    expect((await collect(openStream([s0], k))).length).toBe(0)
  })

  it('wrong AAD (session, seq or manifest) → tampered', async () => {
    for (const b of [{ ...VECTOR_BINDING, sessionId: 'ses_other' }, { ...VECTOR_BINDING, seq: 8 }, { ...VECTOR_BINDING, manifestSha256: 'f'.repeat(64) }]) {
      expect(await open(sealed, { ...k, aad: checkpointAad(b) })).toBe('tampered')
    }
  })

  it('a flipped bit, swapped or reordered segments → tampered', async () => {
    const flipped = new Uint8Array(sealed); flipped[S + 5]! ^= 1
    expect(await open(flipped)).toBe('tampered')
    expect(await open(cat(seg(1), seg(0), seg(2), seg(3)))).toBe('tampered')
    expect(await open(cat(seg(0), seg(2), seg(1), seg(3)))).toBe('tampered')
    expect(await open(cat(seg(0), seg(0), seg(2), seg(3)))).toBe('tampered')
  })

  it('a segment from another checkpoint (other nonce prefix) → tampered', async () => {
    const other = await collect(sealStream([plain], { ...k, noncePrefix: new Uint8Array(randomBytes(7)) }))
    expect(await open(cat(seg(0), other.subarray(S, 2 * S), seg(2), seg(3)))).toBe('tampered')
  })

  it('truncated at a segment boundary, mid segment, or to nothing → refused', async () => {
    expect(await open(cat(seg(0), seg(1), seg(2)))).toBe('truncated')
    expect(await open(cat(seg(0)))).toBe('truncated')
    expect(await open(sealed.subarray(0, 2 * S + 1000))).not.toBe('no error')
    expect(await open(sealed.subarray(0, 10))).toBe('truncated')
    expect(await open(new Uint8Array(0))).toBe('truncated')
  })

  it('forged last flag → refused: early "last" then more, or a final segment without the flag', async () => {
    const block = plain.subarray(0, SEGMENT_BYTES)
    // A middle segment claiming to be last, then the stream goes on.
    expect(await open(cat(rawSegment(0, false, block), rawSegment(1, true, block), rawSegment(2, true, plain.subarray(0, 10))))).toBe('trailing')
    // The real end, but sealed without the last flag.
    expect(await open(cat(rawSegment(0, false, block), rawSegment(1, false, plain.subarray(0, 10))))).toBe('tampered')
    expect(await open(cat(rawSegment(0, false, block), rawSegment(1, false, block)))).toBe('truncated')
    // The honest version of the same opens.
    expect(await open(cat(rawSegment(0, false, block), rawSegment(1, true, block)))).toBe('no error')
  })

  it('bytes after the last segment → refused', async () => {
    expect(await open(cat(sealed, new Uint8Array([0])))).not.toBe('no error')
    const s2 = await collect(sealStream([plain.subarray(0, 2 * SEGMENT_BYTES)], k))
    expect(await open(cat(s2, rawSegment(2, true, new Uint8Array(0))))).toBe('trailing')
  })
})

// ---------------------------------------------------------------- header and envelope binding

describe('header and envelope', () => {
  it('a header for another session or seq, or another manifest, → binding', async () => {
    const sealed = await sealedBytes(vectorEntries())
    expect(await failureOf(openAll(sealed, kmsOpener, { sessionId: 'ses_other' }))).toBe('binding')
    expect(await failureOf(openAll(sealed, kmsOpener, { seq: 6 }))).toBe('binding')
    expect(await failureOf(openAll(sealed, kmsOpener, { manifestSha256: 'e'.repeat(64) }))).toBe('binding')
  })

  it('a rewritten header (manifest hash, session) does not open', async () => {
    const sealed = await sealedBytes(vectorEntries())
    const { header, rest } = await splitHeader([sealed])
    const tail = await collect(rest)
    const forged = encodeHeader({ ...header, manifestSha256: 'e'.repeat(64) })
    expect(await failureOf(openAll([forged, tail]))).toBe('key') // the KMS wrap is bound to the AAD
    const moved = encodeHeader({ ...header, sessionId: 'ses_other', envelope: { ...header.envelope, name: 'ses_other/7' } as typeof header.envelope })
    expect(await failureOf(openAll([moved, tail], kmsOpener, { sessionId: 'ses_other' }))).toBe('key')
  })

  it('device: another machine id → binding; another private key → key', async () => {
    const sealed = await sealedBytes(vectorEntries(), deviceTarget)
    expect(await failureOf(openAll(sealed, { ...deviceOpener, key: { keyId: 'mk_2', privateKey: device.privateKey } }))).toBe('binding')
    const other = x25519FromRaw(new Uint8Array(randomBytes(32)))
    expect(await failureOf(openAll(sealed, { ...deviceOpener, key: { keyId: 'mk_1', privateKey: other.privateKey } }))).toBe('key')
  })

  it('only the canonical header encoding is accepted, and unknown versions are unsupported', async () => {
    const sealed = await sealedBytes(vectorEntries())
    const { header } = await splitHeader([sealed])
    const json = JSON.stringify(header, null, 1)
    const len = Buffer.alloc(4); len.writeUInt32BE(Buffer.byteLength(json))
    const loose = Buffer.concat([Buffer.from('AGXCKPT\x01', 'latin1'), len, Buffer.from(json)])
    expect(() => decodeHeader(new Uint8Array(loose))).toThrow('checkpoint: malformed')
    const v2 = new Uint8Array(sealed); v2[7] = 2
    expect(await failureOf(openAll(v2))).toBe('unsupported')
    expect(await failureOf(openAll(new Uint8Array(sealed.subarray(0, 20))))).toBe('truncated')
  })
})

// ---------------------------------------------------------------- manifest ↔ entries

describe('manifest and entries', () => {
  it('the tar must hold exactly the manifest files, in order, with their hashes', async () => {
    // Build a payload by hand that differs from its manifest, sealed with the right key and AAD.
    const es = vectorEntries()
    const good = await sealCheckpoint({ manifest: VECTOR_MANIFEST, entries: es, envelope: kmsTarget, compress: zstdCompress, random: fixedRandom('m') })
    await collect(good.stream)
    async function sealTar(tarEntries: { name: string; data: Uint8Array }[]) {
      const r = fixedRandom('m') // same CEK and prefix as `good`
      const cek = r(32); const noncePrefix = r(7)
      const manifestBytes = enc(canonicalJson(good.manifest))
      const tar = writeTar([{ name: 'manifest.json', size: manifestBytes.length, data: manifestBytes }, ...tarEntries.map(t => ({ name: t.name, size: t.data.length, data: t.data }))])
      const body = await collect(sealStream(zstdCompress(tar), { cek, noncePrefix, aad: checkpointAad(good.header) }))
      return [encodeHeader(good.header), body]
    }
    const byName = new Map(es.map(e => [e.name, e.data as Uint8Array]))
    const names = good.manifest.files.map(f => f.name)
    const ok = await sealTar(names.map(n => ({ name: n, data: byName.get(n)! })))
    expect(await failureOf(openAll(ok))).toBe('no error')
    expect(await failureOf(openAll(await sealTar(names.slice(1).map(n => ({ name: n, data: byName.get(n)! })))))).toBe('manifest')
    expect(await failureOf(openAll(await sealTar([...names].reverse().map(n => ({ name: n, data: byName.get(n)! })))))).toBe('manifest')
    expect(await failureOf(openAll(await sealTar([...names.map(n => ({ name: n, data: byName.get(n)! })), { name: 'repo.bundle', data: enc('x') }])))).toBe('manifest')
    expect(await failureOf(openAll(await sealTar(names.map(n => ({ name: n, data: n === 'tracked.patch' ? enc('diff --git a/README.md b/READMX.md\n') : byName.get(n)! })))))).toBe('manifest')
  })

  it('refuses names outside the format and duplicates', async () => {
    for (const name of ['../x', '/etc/passwd', 'harness/', 'other.txt', 'harness/../x', 'manifest.json']) {
      expect(await failureOf(sealedBytes([entry(name, enc('x'))]))).toBe('manifest')
    }
    expect(await failureOf(sealedBytes([entry('tracked.patch', enc('a')), entry('tracked.patch', enc('b'))]))).toBe('manifest')
  })

  it('the tar is the strict ustar subset, long names included', async () => {
    const long = `harness/${'d'.repeat(120)}/${'f'.repeat(90)}.jsonl`
    const tar = await collect(writeTar([{ name: long, size: 3, data: enc('abc') }]))
    expect(tar.length).toBe(tarBytes([{ size: 3 }]))
    const events = []
    for await (const ev of readTar([tar])) events.push(ev.kind === 'start' ? ev.name : ev.kind)
    expect(events).toEqual([long, 'data', 'end'])
    const bad = new Uint8Array(tar); bad[156] = 0x35 // typeflag '5' (a directory)
    expect(await failureOf(collect((async function* () { for await (const _ of readTar([bad])) yield new Uint8Array(0) })()))).toBe('malformed')
  })
})

// ---------------------------------------------------------------- exclusions

describe('exclusions', () => {
  it('leaves out .env*, class secret, the scanner hits and what passes 100 MiB, and lists them', async () => {
    const v = vectors.untracked
    const plan = await planUntracked(v.candidates, { maxBytes: v.maxBytes, scanner: p => v.scannerFlags.includes(p) })
    expect(plan).toEqual(v.plan as typeof plan)
    const reasons = Object.fromEntries(plan.excluded.map(e => [e.path, e.reason]))
    expect(reasons).toEqual({
      '../escape': 'unsafe-path', '.env': 'env-file', '.envrc': 'env-file', 'apps/web/.env.production': 'env-file',
      'keys/server.pem': 'secret-class', 'notes/token.txt': 'scanner', 'big/second.bin': 'untracked-cap',
    })
    expect(plan.included.map(c => c.path)).toEqual(['big/blob.bin', 'src/new.ts'])
    expect(plan.tarBytes).toBeLessThanOrEqual(v.maxBytes)
  })

  it('defaults to the 100 MiB ceiling', async () => {
    expect(UNTRACKED_MAX_BYTES).toBe(100 * 1024 * 1024)
    const plan = await planUntracked([{ path: 'a.bin', size: 60 * 1024 * 1024 }, { path: 'b.bin', size: 60 * 1024 * 1024 }])
    expect(plan.excluded).toEqual([{ path: 'b.bin', reason: 'untracked-cap' }])
  })

  it('isEnvPath matches any segment; looksLikeSecret finds the usual tokens', () => {
    for (const p of ['.env', '.env.local', 'a/b/.env', 'conf/.env/x.json', '.envrc']) expect(isEnvPath(p)).toBe(true)
    for (const p of ['env', 'src/environment.ts', 'config/.dotenv', 'envrc']) expect(isEnvPath(p)).toBe(false)
    expect(looksLikeSecret(enc('x = "AKIAABCDEFGHIJKLMNOP"'))).toBe(true)
    expect(looksLikeSecret(enc('-----BEGIN OPENSSH PRIVATE KEY-----\n'))).toBe(true)
    expect(looksLikeSecret(enc(`token: ghp_${'a'.repeat(36)}`))).toBe(true)
    expect(looksLikeSecret(enc('nothing to see'))).toBe(false)
  })

  it('isEnvPath ignores letter case and also leaves out a segment that ends in .env', () => {
    for (const p of ['.ENV', '.Env.local', 'sub/.ENV', 'a/.Env/x', '.ENVRC', 'prod.env', 'x.ENV', 'conf/Prod.Env', 'a/staging.env/x']) {
      expect(isEnvPath(p)).toBe(true)
    }
    for (const p of ['env', 'ENV', 'config/.dotenv', 'src/environment.ts', 'dotenv.ts', 'a.env.ts']) expect(isEnvPath(p)).toBe(false)
  })

  it('isEnvPath reads a name as Windows would: trailing dots, spaces and NTFS streams do not hide it', () => {
    for (const p of ['prod.env.', 'prod.env ', 'PROD.ENV.', 'prod.env::$DATA', 'prod.env . ::$DATA', 'a/prod.env./x']) {
      expect(isEnvPath(p)).toBe(true)
    }
    for (const p of ['env.ts', 'env.', 'a.envelope', 'notes.env.md', 'src/env::$DATA']) expect(isEnvPath(p)).toBe(false)
  })

  it('defaultSecretClass reads a name as Windows would, like isEnvPath', () => {
    for (const p of ['key.pem.', 'key.pem ', 'ID_RSA', 'id_rsa::$DATA', 'ID_RSA . ::$DATA', 'a/.npmrc.']) {
      expect(defaultSecretClass(p)).toBe(true)
    }
    for (const p of ['key.pem.md', 'id_rsa.ts', 'src/keys.ts', 'credentials.ts::$DATA']) expect(defaultSecretClass(p)).toBe(false)
  })

  it('a single-colon NTFS stream suffix does not hide a secret, and ":" in a Linux name stays legitimate', () => {
    for (const p of ['prod.env:stream', 'KEY.ENV:stream', '.env:x:$DATA', 'dir/prod.env:s', 'prod.env . :s']) expect(isEnvPath(p)).toBe(true)
    for (const p of ['id_rsa:stream', 'KEY.PEM:stream', 'id_rsa:x:$DATA', 'dir/key.pem. :s']) expect(defaultSecretClass(p)).toBe(true)
    for (const p of ['notes:env.md', 'a:b.ts', 'key.pem.md']) {
      expect(isEnvPath(p)).toBe(false)
      expect(defaultSecretClass(p)).toBe(false)
    }
    // Stricter only: the literal Linux name still counts.
    for (const p of ['a:prod.env', 'a:x.env::$DATA']) expect(isEnvPath(p)).toBe(true)
    expect(defaultSecretClass('a:key.pem')).toBe(true)
  })

  it('the excluded list travels in the sealed manifest', async () => {
    const opened = await openAll(await sealedBytes(vectorEntries()))
    expect(opened.manifest.excluded).toEqual(['.env', '.env.local', 'config/id_rsa'])
  })
})

// ---------------------------------------------------------------- manifest hash, resources

describe('manifest.json hash and resource release', () => {
  // The header (and so the AAD) names the sha256 of manifest.json. A tar whose manifest.json is another, perfectly valid
  // manifest for the same session/seq must be refused with `manifest`, even though every segment authenticates.
  async function sealWithSwappedManifest(): Promise<Uint8Array> {
    const real = await sealCheckpoint({ manifest: VECTOR_MANIFEST, entries: vectorEntries(), envelope: kmsTarget, compress: zstdCompress })
    const other = encodeManifest({ ...real.manifest, createdAt: '2001-01-01T00:00:00.000Z' })
    const entries = vectorEntries()
    const binding: Binding = { sessionId: real.manifest.sessionId, seq: real.manifest.seq, manifestSha256: real.header.manifestSha256 }
    expect(sha256Hex(other)).not.toBe(binding.manifestSha256)
    const cek = new Uint8Array(randomBytes(32))
    const noncePrefix = new Uint8Array(randomBytes(7))
    const envelope = await wrapCek(kmsTarget, binding, cek, n => new Uint8Array(randomBytes(n)))
    const header = encodeHeader({ ...real.header, noncePrefix: Buffer.from(noncePrefix).toString('base64url'), envelope })
    const tar = writeTar([{ name: 'manifest.json', size: other.length, data: other }, ...real.manifest.files.map(f => { const e = entries.find(x => x.name === f.name)!; return { name: e.name, size: e.size, sha256: e.sha256, data: e.data } })])
    const body = await collect(sealStream(zstdCompress(tar), { cek, noncePrefix, aad: checkpointAad(binding), maxBytes: PAYLOAD_MAX_BYTES }))
    return new Uint8Array(Buffer.concat([header, body]))
  }

  it('a manifest.json that does not hash to the header\'s manifestSha256 → manifest', async () => {
    expect(await failureOf(openAll(await sealWithSwappedManifest()))).toBe('manifest')
  })

  it('open destroys the decompressor when it fails midway', async () => {
    let destroyed = 0
    const decompress = (src: AsyncIterable<Uint8Array>) => {
      const inner = zstdDecompress(src)
      // Only an explicit destroy() counts: iterating (and abandoning the iterator) does not reach the spy.
      return { [Symbol.asyncIterator]: () => inner[Symbol.asyncIterator](), destroy: () => { destroyed++ } }
    }
    const bad = await sealWithSwappedManifest()
    const failure = await failureOf(openCheckpoint({
      source: [bad], expect: { sessionId: VECTOR_MANIFEST.sessionId, seq: VECTOR_MANIFEST.seq }, opener: kmsOpener, decompress,
    }))
    expect(failure).toBe('manifest')
    expect(destroyed).toBe(1)
  })

  it('abandoning a sealed stream zeroes the content key and destroys the compressor', async () => {
    let first: Uint8Array | null = null
    let destroyed = 0
    const random = (n: number) => { const b = new Uint8Array(randomBytes(n)); first ??= b; return b }
    const compress = (src: AsyncIterable<Uint8Array>) => {
      const inner = zstdCompress(src)
      // Only an explicit destroy() counts: iterating (and abandoning the iterator) does not reach the spy.
      return { [Symbol.asyncIterator]: () => inner[Symbol.asyncIterator](), destroy: () => { destroyed++ } }
    }
    const big = entry('journal.ndjson', new Uint8Array(randomBytes(600 * 1024)))
    const s = await sealCheckpoint({ manifest: VECTOR_MANIFEST, entries: [big], envelope: kmsTarget, compress, random })
    const it = s.stream[Symbol.asyncIterator]()
    await it.next() // header
    await it.next() // the first segment
    expect(first!.some(b => b !== 0)).toBe(true) // the CEK is live while the stream runs
    await it.return!()
    expect(first!.every(b => b === 0)).toBe(true)
    expect(destroyed).toBe(1)
  })
})

// ---------------------------------------------------------------- the 512 MiB ceiling

describe('512 MiB ceiling', () => {
  it('is 512 MiB of tar, with 1 MiB of zstd slack on the sealed payload', () => {
    expect(CHECKPOINT_MAX_BYTES).toBe(512 * 1024 * 1024)
    expect(PAYLOAD_MAX_BYTES).toBe(CHECKPOINT_MAX_BYTES + 1024 * 1024)
  })

  it('fails before reading an entry or calling the KMS when the tar would pass it', async () => {
    let touched = false
    const huge: CheckpointEntry = { name: 'repo.bundle', size: CHECKPOINT_MAX_BYTES, sha256: '0'.repeat(64), data: () => { touched = true; return [] } }
    const spyKms = { wrap: async () => { touched = true; throw new Error('no') }, unwrap: async () => { throw new Error('no') } }
    expect(await failureOf(sealCheckpoint({ manifest: VECTOR_MANIFEST, entries: [huge], envelope: { kind: 'kms-l2', kms: spyKms }, compress: zstdCompress }))).toBe('too-large')
    expect(touched).toBe(false)
  })

  it('accepts a tar of exactly the ceiling (the check is at the edge, not before it)', async () => {
    const manifestOnly = (await sealCheckpoint({ manifest: VECTOR_MANIFEST, entries: [], envelope: kmsTarget, compress: zstdCompress })).manifest
    const manifestLen = (size: number) => enc(canonicalJson({ ...manifestOnly, files: [{ name: 'repo.bundle', size, sha256: '0'.repeat(64) }] })).length
    // Pick the bundle size that makes the tar land exactly on the ceiling (twice: the size is in the manifest).
    let room = 0
    for (let i = 0; i < 3; i++) room = CHECKPOINT_MAX_BYTES - tarBytes([{ size: manifestLen(room) }]) - 512
    expect(tarBytes([{ size: manifestLen(room) }, { size: room }])).toBe(CHECKPOINT_MAX_BYTES)
    const exact: CheckpointEntry = { name: 'repo.bundle', size: room, sha256: '0'.repeat(64), data: () => [] }
    const s = await sealCheckpoint({ manifest: VECTOR_MANIFEST, entries: [exact], envelope: kmsTarget, compress: zstdCompress })
    expect(s.header.v).toBe(1) // sealed, not refused; the stream is never read
    const over: CheckpointEntry = { ...exact, size: room + 512 }
    expect(await failureOf(sealCheckpoint({ manifest: VECTOR_MANIFEST, entries: [over], envelope: kmsTarget, compress: zstdCompress }))).toBe('too-large')
  })

  it('the sealer stops a payload that grows past the ceiling while streaming (synthetic, nothing kept)', async () => {
    const MiB = new Uint8Array(1024 * 1024) // one buffer, yielded again and again
    let yielded = 0
    // Bounded a little past the ceiling, so a sealer that ignored it would finish (and fail this test) instead of spinning.
    const endless = (function* () { while (yielded < PAYLOAD_MAX_BYTES / MiB.length + 8) { yielded++; yield MiB } })()
    const k = { cek: new Uint8Array(32), noncePrefix: new Uint8Array(7), aad: checkpointAad(VECTOR_BINDING) }
    const run = async () => { for await (const _ of sealStream(endless, k)) { /* discard */ } }
    expect(await failureOf(run)).toBe('too-large')
    expect(yielded).toBe(PAYLOAD_MAX_BYTES / MiB.length + 1)
  }, 60_000)

  it('the opener refuses a payload past its ceiling, and the tar reader past its own', async () => {
    const k = { cek: new Uint8Array(32), noncePrefix: new Uint8Array(7), aad: checkpointAad(VECTOR_BINDING) }
    const sealed = await collect(sealStream([new Uint8Array(5 * SEGMENT_BYTES)], k))
    expect(await failureOf(collect(openStream([sealed], { ...k, maxBytes: 3 * SEGMENT_BYTES })))).toBe('too-large')
    expect(await failureOf(collect(openStream([sealed], { ...k, maxBytes: 5 * SEGMENT_BYTES - 1 })))).toBe('too-large')
    expect(await failureOf(collect(openStream([sealed], { ...k, maxBytes: 5 * SEGMENT_BYTES })))).toBe('no error')
    // It stops as soon as the ceiling is passed, without pulling (or decrypting) the rest of a huge stream.
    let pulled = 0
    const pieces = (function* () { for (let i = 0; i < sealed.length; i += SEALED_SEGMENT_BYTES) { pulled++; yield sealed.subarray(i, i + SEALED_SEGMENT_BYTES) } })()
    expect(await failureOf(collect(openStream(pieces, { ...k, maxBytes: 2 * SEGMENT_BYTES })))).toBe('too-large')
    expect(pulled).toBeLessThan(5)
    const tar = await collect(writeTar([{ name: 'repo.bundle', size: 4096, data: new Uint8Array(4096) }]))
    const drain = (max: number) => failureOf(async () => { for await (const _ of readTar([tar], max)) { /* drain */ } })
    expect(await drain(tar.length - 1)).toBe('too-large')
    expect(await drain(tar.length)).toBe('no error')
    expect(await failureOf(collect(writeTar([{ name: 'repo.bundle', size: 4096, data: new Uint8Array(4096) }], tar.length - 1)))).toBe('too-large')
  })
})
