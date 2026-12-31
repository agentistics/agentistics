# Session checkpoint format — `agentistics-checkpoint/v1`

A **checkpoint** is everything needed to resume a session somewhere else: the canonical journal, the harness's own
transcript, the local commits, the uncommitted changes and the untracked files. It is what a remote runner writes when it
suspends, and what moves a session from one of your machines to another (C13). This page fixes the bytes; the library is
`packages/vault/src/checkpoint/` (import `@agentistics/vault/checkpoint`). Other copies of the library are kept byte-identical in
every file but `index.ts`, and every copy tests against the same `checkpoint-v1-vectors.json`.

The library is **pure**: no network, no files, no clock. The KMS, the HPKE, the randomness and the zstd transforms are
injected; entries arrive as bytes or as functions that stream them.

## Layout

```
"AGXCKPT" 0x01 | uint32-BE header length | header (JCS JSON) | STREAM segments of zstd(tar)
```

**The tar** is a strict, deterministic ustar subset (regular files, mode 0644, uid/gid 0, mtime 0). `manifest.json` comes first,
then the entries in name order: `journal.ndjson`, `harness/<path>`, `repo.bundle` (`git bundle` since `baseCommit`),
`tracked.patch`, `untracked.tar`. No other name is accepted.

**`manifest.json`** is RFC 8785 (JCS): `v`, `checkpointId`, `sessionId`, `seq`, `journalSeq`, `createdAt`, `source`, `harness`,
`harnessSessionRef`, `repo`, `files` (`name`, `size`, `sha256` of every other entry), `excluded`, `env`, `credentialRefs` (vault key
ids, never values) and `artifactManifestSha256`.

**The seal** is AES-256-GCM in 64 KiB STREAM segments under a random per-checkpoint content key (CEK; segment key =
HKDF-SHA256(CEK, info `agx-ckpt/v1/stream`)):

- nonce = 7-byte random prefix ‖ uint32-BE counter ‖ last flag (`0x01` on the last segment only);
- AAD = `agx-ckpt/v1|<sessionId>|<seq>|<sha256(manifest.json) hex>`.

Swapped, reordered, duplicated, foreign or missing segments, a forged last flag and bytes after the end all fail. The header
carries the session, `seq`, the manifest hash, the nonce prefix and one envelope of the CEK:

| Envelope | CEK protected by | For |
|---|---|---|
| `kms-l2` | a managed KMS (the session's data key under the workspace key), bound to the AAD | suspend/resume on a remote runner; a machine sending to a remote runner |
| `device` | HPKE (RFC 9180, X25519) to the destination machine's envelope key, `info` `agx-ckpt/v1/device`, AAD as above | machine → machine (C13); remote runner → machine |

Re-wrapping (`kms-l2` → `device`, "Take to <machine>") swaps the header and leaves every segment as it was.

## Limits and exclusions

- **512 MiB** of tar per checkpoint. The size is known from the declared entries, so sealing refuses **before** reading any entry
  or calling the KMS (the suspension fails with a reason; the run goes on). The streaming sealer and the reader enforce it too.
- Every entry is hashed twice (once for the manifest, again while writing); a file that changed in between fails the seal.
- **`untracked.tar` ≤ 100 MiB.** Left out, and listed in `manifest.excluded`: unsafe paths, any path with a segment starting or ending with
  `.env` (any letter case: `.ENV`, `prod.env`), files of class `secret` (private keys, `*.pem`, `.netrc`, `.npmrc`, credential files, Terraform state…), what the content
  scanner flags (PEM private keys; AWS, GitHub, Anthropic, OpenAI, Slack and Google tokens), and what no longer fits.

Errors are a `CheckpointError` whose `code` is one of `malformed`, `unsupported`, `binding`, `key`, `tampered`, `truncated`,
`trailing`, `too-large`, `entry-changed`, `manifest`, and nothing else: no path, no byte, no key.
