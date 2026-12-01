/**
 * Regenerates `envelope-v2-vectors.json`:
 *   bun packages/contract/src/envelope/generate-envelope-vectors.ts > vectors.tmp
 *   (then move it over `envelope-v2-vectors.json`; it prints rather than writes, so it is not one
 *   more raw writer in the guard's inventory)
 *
 * Every key, ephemeral key and IV is SHA-256("agentistics/test-vectors/envelope-v2/<label>"), so a
 * re-run reproduces the file byte for byte. The positive cases are sealed with the node backend in
 * `deterministic` mode; the test then requires BOTH backends to reproduce them exactly and to open
 * them. The `legacy` case is an envelope sealed by the ORIGINAL node-only `envelope-crypto.ts`
 * (random ephemeral and IV — it had no deterministic mode; sealed once on 2026-12-01 from
 * `packages/server/server/envelope-crypto.ts` at 418fae359^), carried over verbatim from the
 * file: it is the proof that the isomorphic code still opens what was already sealed.
 */
import { createHash } from 'node:crypto'
import { createNodeBackend } from './backend-node.ts'
import { cloudInstanceId, seal, toB64 } from './envelope-crypto.ts'
import current from './envelope-v2-vectors.json'

const PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex')
const label = (l: string) => createHash('sha256').update(`agentistics/test-vectors/envelope-v2/${l}`).digest()

const backend = createNodeBackend()
async function key(l: string) {
  const privateKey = toB64(new Uint8Array(Buffer.concat([PKCS8_PREFIX, label(l)])))
  return { privateKey, publicKey: toB64(await backend.publicSpkiOf(privateKey)) }
}

const keys = { sender: await key('sender'), recipient: await key('recipient'), third: await key('third') }
const NOW = '2026-12-01T12:00:00.000Z'

const positives = [
  { name: 'basic', plaintext: 'hello', instanceId: 'inst-1' },
  { name: 'cloud-instance', plaintext: '{"t":"hs","ch":7}', instanceId: cloudInstanceId('ws_0123456789') },
  { name: 'unicode', plaintext: 'Atualização — ✓ 日本語 🔐', instanceId: 'inst-1' },
  { name: 'empty-plaintext', plaintext: '', instanceId: 'inst-1' },
]

const cases = []
for (const p of positives) {
  const ephemeralPrivateKey = toB64(new Uint8Array(Buffer.concat([PKCS8_PREFIX, label(`${p.name}/ephemeral`)])))
  const iv = toB64(new Uint8Array(label(`${p.name}/iv`).subarray(0, 12)))
  const input = {
    plaintext: p.plaintext,
    senderMachineId: 'machine-a',
    recipientMachineId: 'viewer-b',
    instanceId: p.instanceId,
    createdAt: NOW,
    ephemeralPrivateKey,
    iv,
  }
  const envelope = await seal(backend, {
    plaintext: input.plaintext,
    senderMachineId: input.senderMachineId,
    senderPrivateKey: keys.sender.privateKey,
    senderPublicKey: keys.sender.publicKey,
    recipientMachineId: input.recipientMachineId,
    recipientPublicKey: keys.recipient.publicKey,
    instanceId: input.instanceId,
    createdAt: input.createdAt,
    deterministic: { ephemeralPrivateKey, iv },
  })
  cases.push({ name: p.name, input, expected: envelope })
}

// The original module no longer exists, so this block can never be re-sealed: it is carried over.
const legacy = current.legacy

const negatives = [
  { name: 'pin-wrong', base: 'basic', open: { pinnedSenderPublicKey: keys.third.publicKey }, reason: 'sender_key_changed' },
  { name: 'instance-different', base: 'cloud-instance', open: { expectedInstanceId: cloudInstanceId('ws_other') }, reason: 'instance_mismatch' },
  { name: 'instance-rewritten', base: 'cloud-instance', mutate: { instanceId: cloudInstanceId('ws_other') }, open: { expectedInstanceId: cloudInstanceId('ws_other') }, reason: 'undecryptable' },
  { name: 'aad-sender-rewritten', base: 'basic', mutate: { senderMachineId: 'machine-x' }, open: { expectedSenderMachineId: 'machine-x' }, reason: 'undecryptable' },
  { name: 'aad-createdAt-rewritten', base: 'basic', mutate: { createdAt: '2026-12-01T11:00:00.000Z' }, reason: 'undecryptable' },
  { name: 'aad-recipient-rewritten', base: 'basic', mutate: { recipientMachineId: 'viewer-x' }, open: { expectedRecipientMachineId: 'viewer-x' }, reason: 'undecryptable' },
  { name: 'tag-flipped', base: 'basic', mutate: { tag: 'flip' }, reason: 'undecryptable' },
  { name: 'ciphertext-flipped', base: 'unicode', mutate: { ciphertext: 'flip' }, reason: 'undecryptable' },
  { name: 'wrong-recipient-key', base: 'basic', open: { recipient: 'third' }, reason: 'undecryptable' },
  { name: 'sender-claimed-differently', base: 'basic', open: { expectedSenderMachineId: 'machine-x' }, reason: 'sender_mismatch' },
  { name: 'recipient-claimed-differently', base: 'basic', open: { expectedRecipientMachineId: 'viewer-x' }, reason: 'recipient_mismatch' },
  { name: 'stale', base: 'basic', open: { now: '2026-12-09T12:00:00.001Z' }, reason: 'stale' },
  { name: 'from-the-future', base: 'basic', open: { now: '2026-12-01T10:59:59.999Z' }, reason: 'stale' },
  { name: 'version-1', base: 'basic', mutate: { v: 1 }, reason: 'version_mismatch' },
  { name: 'malformed-missing-iv', base: 'basic', mutate: { iv: null }, reason: 'malformed' },
]

const out = {
  name: 'agentistics envelope v2 test vectors',
  spec: 'agentistics-cloud docs/specs/contract/02-tunnel.md §1 (T1: X25519 only)',
  producer: 'packages/contract/src/envelope/generate-envelope-vectors.ts',
  notation: {
    keys: 'base64 DER — public SPKI (44 B), private PKCS#8 (48 B)',
    inputs: 'every key, ephemeral key and IV is SHA-256("agentistics/test-vectors/envelope-v2/<label>"); IV = first 12 bytes',
    open: 'defaults: recipient = keys.recipient, pinnedSenderPublicKey = keys.sender.publicKey, expectedSenderMachineId = machine-a, expectedRecipientMachineId = viewer-b, expectedInstanceId = the case input.instanceId, now = ' + NOW,
    mutate: 'field replaced on the expected envelope before opening; "flip" flips the first byte of that base64 field; null deletes it',
  },
  algorithm: {
    dh1: 'X25519(ephemeral.priv, recipient.pub)',
    dh2: 'X25519(sender.priv, recipient.pub)',
    aad: 'utf8(JSON.stringify(["agentistics-envelope-v1", v, senderMachineId, recipientMachineId, senderPublicKey, ephemeralPublicKey, instanceId, createdAt]))',
    key: 'HKDF-SHA256(ikm = dh1 ‖ dh2, salt = ephemeralSpki ‖ recipientSpki, info = aad, L = 32)',
    cipher: 'AES-256-GCM(key, iv 12 B, aad) → ciphertext, tag 16 B (base64 each)',
    instanceId: 'on the Cloud tunnel: "agentistics-cloud:" + workspaceId',
  },
  now: NOW,
  keys,
  cases,
  legacy,
  negatives,
}
process.stdout.write(JSON.stringify(out, null, 2) + '\n')
