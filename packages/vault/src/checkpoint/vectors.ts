/**
 * The shared vectors of agentistics-checkpoint/v1, generated deterministically: every random byte comes
 * from `fixedRandom(seed)`. `bun <this file> --write` rewrites `checkpoint-v1-vectors.json`; every
 * copy of the library keeps that file byte-identical and tests against it.
 *
 * Everything in it is reproduced exactly by each repo's test EXCEPT `checkpoints[].sealedHex`, which holds
 * zstd output: those are opened and verified instead (a zstd build may compress differently; it always
 * decompresses the same).
 */
import { createHash, createPrivateKey, createPublicKey } from 'node:crypto'
import { canonicalJson, checkpointAad, toHex, type Binding } from './format.ts'
import { sealStream } from './stream.ts'
import { localCheckpointKms, type Random } from './envelope.ts'
import { planUntracked } from './exclude.ts'
import { writeTar } from './tar.ts'
import { sealCheckpoint, type CheckpointEntry, type ManifestBase } from './checkpoint.ts'
import { sha256Hex } from './manifest.ts'
import { checkpointHpke, zstdCompress } from './index.ts'

/** SHA-256(seed ‖ uint32-BE(i)) blocks: the vectors' only source of "random" bytes. */
export function fixedRandom(seed: string): Random {
  let i = 0
  let pool = Buffer.alloc(0)
  return n => {
    while (pool.length < n) {
      const c = Buffer.alloc(4)
      c.writeUInt32BE(i++)
      pool = Buffer.concat([pool, createHash('sha256').update(seed).update(c).digest()])
    }
    const out = pool.subarray(0, n)
    pool = pool.subarray(n)
    return new Uint8Array(out)
  }
}

/** Deterministic bytes of any length, for plaintexts too big to store. */
export const expandBytes = (seed: string, length: number): Uint8Array => fixedRandom(`plain:${seed}`)(length)

export async function collect(it: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
  const parts: Uint8Array[] = []
  for await (const p of it) parts.push(p)
  return new Uint8Array(Buffer.concat(parts))
}

const PKCS8_X25519 = Buffer.from('302e020100300506032b656e04220420', 'hex')
export function x25519FromRaw(raw: Uint8Array): { privateKey: ReturnType<typeof createPrivateKey>; spkiB64: string } {
  const privateKey = createPrivateKey({ key: Buffer.concat([PKCS8_X25519, Buffer.from(raw)]), format: 'der', type: 'pkcs8' })
  const spkiB64 = (createPublicKey(privateKey).export({ type: 'spki', format: 'der' }) as Buffer).toString('base64')
  return { privateKey, spkiB64 }
}

export const VECTOR_BINDING: Binding = { sessionId: 'ses_vec-01', seq: 7, manifestSha256: sha256Hex(new TextEncoder().encode('manifest')) }

export const STREAM_CASES = [
  { name: 'empty', length: 0 },
  { name: 'one-byte', length: 1 },
  { name: 'one-segment-exact', length: 65536 },
  { name: 'one-segment-plus-one', length: 65537 },
  { name: 'three-segments', length: 150000 },
] as const

export const VECTOR_MANIFEST: ManifestBase = {
  v: 1,
  checkpointId: 'ckpt_vec-01',
  sessionId: 'ses_vec-01',
  seq: 7,
  journalSeq: 42,
  createdAt: '2026-12-23T12:00:00.000Z',
  source: { kind: 'remote-runner', id: 'exec_vec-01' },
  harness: 'claude-code',
  harnessSessionRef: '3f5f0c1e-0000-4000-8000-000000000001',
  repo: { host: 'github.com', remote: 'https://github.com/example/demo.git', branch: 'agentistics/demo', baseCommit: 'a'.repeat(40) },
  excluded: ['.env', '.env.local', 'config/id_rsa'],
  env: { lockfiles: ['bun.lock'], toolchains: { bun: '1.3.14' } },
  credentialRefs: ['vk_anthropic-01'],
  artifactManifestSha256: null,
}

export const VECTOR_ENTRIES: { name: string; text: string }[] = [
  { name: 'journal.ndjson', text: '{"seq":41,"type":"turn.start"}\n{"seq":42,"type":"turn.end"}\n' },
  { name: 'harness/3f5f0c1e-0000-4000-8000-000000000001.jsonl', text: '{"role":"user","content":"hi"}\n' },
  { name: 'tracked.patch', text: 'diff --git a/README.md b/README.md\n' },
]

export function vectorEntries(): CheckpointEntry[] {
  return VECTOR_ENTRIES.map(e => {
    const bytes = new TextEncoder().encode(e.text)
    return { name: e.name, size: bytes.length, sha256: sha256Hex(bytes), data: bytes }
  })
}

export const UNTRACKED_CASE = {
  maxBytes: 6144,
  candidates: [
    { path: 'src/new.ts', size: 100 },
    { path: '.env', size: 10 },
    { path: 'apps/web/.env.production', size: 10 },
    { path: '.envrc', size: 10 },
    { path: 'keys/server.pem', size: 10 },
    { path: 'notes/token.txt', size: 10 },
    { path: 'big/blob.bin', size: 3000 },
    { path: 'big/second.bin', size: 2000 },
    { path: '../escape', size: 1 },
  ],
  /** The scanner of the case flags this one path. */
  scannerFlags: ['notes/token.txt'],
}

export async function buildVectors(): Promise<Record<string, unknown>> {
  const streams = []
  for (const c of STREAM_CASES) {
    const r = fixedRandom(`stream:${c.name}`)
    const cek = r(32)
    const noncePrefix = r(7)
    const aad = checkpointAad(VECTOR_BINDING)
    const plain = expandBytes(c.name, c.length)
    const sealed = await collect(sealStream([plain], { cek, noncePrefix, aad }))
    streams.push({
      name: c.name, length: c.length, plaintextSha256: sha256Hex(plain), cekHex: toHex(cek), noncePrefixHex: toHex(noncePrefix),
      sealedLength: sealed.length, sealedSha256: sha256Hex(sealed), ...(sealed.length <= 128 ? { sealedHex: toHex(sealed) } : {}),
    })
  }

  const tarBytes = await collect(writeTar(VECTOR_ENTRIES.map(e => ({ name: e.name, size: new TextEncoder().encode(e.text).length, data: new TextEncoder().encode(e.text) }))))

  const untracked = await planUntracked(UNTRACKED_CASE.candidates, {
    maxBytes: UNTRACKED_CASE.maxBytes, scanner: p => UNTRACKED_CASE.scannerFlags.includes(p),
  })

  const kek = fixedRandom('kek')(32)
  const device = x25519FromRaw(fixedRandom('device-key')(32))
  const checkpoints = []
  for (const kind of ['kms-l2', 'device'] as const) {
    const random = fixedRandom(`checkpoint:${kind}`)
    const sealed = await sealCheckpoint({
      manifest: VECTOR_MANIFEST,
      entries: vectorEntries(),
      envelope: kind === 'kms-l2'
        ? { kind, kms: localCheckpointKms(kek, random) }
        : { kind, hpke: checkpointHpke, recipient: { keyId: 'mk_vec-01', spkiB64: device.spkiB64 } },
      compress: zstdCompress,
      random,
    })
    const bytes = await collect(sealed.stream)
    checkpoints.push({ name: kind, randomSeed: `checkpoint:${kind}`, header: canonicalJson(sealed.header), manifest: canonicalJson(sealed.manifest), sealedHex: toHex(bytes) })
  }

  return {
    format: 'agentistics-checkpoint/v1',
    note: 'Generated by vectors.ts (bun vectors.ts --write). Byte-identical in every copy of the library.',
    binding: { ...VECTOR_BINDING, aadHex: toHex(checkpointAad(VECTOR_BINDING)) },
    jcs: [
      { input: { b: [1, 'x', null, true], a: { z: 1, 'é': 2, A: 3 } }, canonical: canonicalJson({ b: [1, 'x', null, true], a: { z: 1, 'é': 2, A: 3 } }) },
    ],
    streams,
    tar: { entries: VECTOR_ENTRIES, tarLength: tarBytes.length, tarSha256: sha256Hex(tarBytes) },
    untracked: { ...UNTRACKED_CASE, plan: untracked },
    keys: { kekHex: toHex(kek), devicePrivateRawHex: toHex(fixedRandom('device-key')(32)), deviceKeyId: 'mk_vec-01', deviceSpkiB64: device.spkiB64 },
    checkpoints,
  }
}

if (import.meta.main && process.argv.includes('--write')) {
  const out = new URL('./checkpoint-v1-vectors.json', import.meta.url)
  await Bun.write(out, `${JSON.stringify(await buildVectors(), null, 2)}\n`)
  process.stdout.write(`wrote ${out.pathname}\n`)
}
