# Remote viewer approval

Remote access defaults to off. Pairing a viewer does not enable it or dial a tunnel.
The local approved-viewer set, sealed with the vault, is the handshake gate; Cloud directory entries
cannot add pins. Instructions from another device require its existing pin and the same person.
Normative text: tunnel contract 02 §5 (tunnel 1.3.0), machine HTTP contract 1.24.0
(`packages/contract/openapi/machine-v1.yaml`, `x-agentistics-constants.viewerApproval`), vector and
examples in `packages/contract/fixtures/v1/viewer-approval.json`.

## The comparison (§5 steps 1–4)

A new viewer V commits to a random 16-byte nonce (`cV = sha256(nV)`), this machine T answers with its
key and a fresh `nT`, V reveals `nV`, and T checks the commitment itself before showing anything. Both
sides derive `SAS = uint32be(sha256("agentistics-sas-v1" ‖ pubV ‖ pubT ‖ nV ‖ nT ‖ context)[0..4]) mod
10⁶`, six zero-padded digits, where `context` is the UTF-8 `JSON.stringify([kind, id, userId])` of the
candidate. The context is part of the contract (tunnel 1.3): the digits bind the type, the id and the
person, so a code shown for one candidate cannot confirm another.

The person TYPES the six digits V shows on T; T never shows its own. `confirm` needs the person's
enrolled presence (Windows Hello, Touch ID or a passkey) at every door — REST, CLI and vault.sock. A
vault with no presence enrolled refuses approval with `no-presence`; an open vault, a grant, a supplied
code or a loopback Origin cannot replace it. MCP may list, begin, offer, reveal, cancel and revoke but has
no confirm. HTTP and socket confirmation carry the comparison in `digits`; `code` is not a SAS field.

## Through the Cloud (§5.1–§5.2)

The Cloud carries the public values and enforces their order; it decides nothing.

- `agentop cloud viewers pending` — `GET /v1/machine/viewers`: the owner's devices waiting for approval
  (fingerprints and states; no key, nonce or commitment is printed). Needs remote access on in the Cloud.
- `agentop cloud viewers offer <viewer id>` — begins the comparison with the key and commitment the Cloud
  carries (a swapped key fails the digits), posts `…/pairing/offer {attempt, nonce}`, then re-reads the
  attempt until it carries `nonceV` and checks it against the commitment here. A mismatch ends the attempt
  (`DELETE …/pairing?attempt=`, audited by the Cloud).
- `agentop cloud viewers confirm <pairing id> <6 digits>` — presence, then the pin. A wrong code ends the
  attempt in the Cloud as well. A right one seals `viewer.approve` to each trusted machine this computer
  PINS and `viewer.pins` (itself plus those machines) to V, and posts them to `POST /v1/machine/mailbox`.
- `agentop cloud viewers revoke <viewer id>` seals `viewer.revoke {viewerId, userId, at}` to each trusted
  machine and posts it the same way.
- Every paired machine reads `GET /v1/machine/mailbox` once a minute (and on `agentop cloud viewers
  sync`), applies each item through the pin checks below and acknowledges it with
  `POST /v1/machine/mailbox/ack {ids}`, applied or refused alike. This runs with remote access off (a
  revocation must land). An unpaired machine makes no request and writes no file. A failed read doubles
  the wait up to 15 minutes. An item that could not be decided because the machine's owner was not known
  yet is kept for the next read instead of acknowledged.

## Applying a sealed instruction (§5.3)

`viewer.approve {viewerId, userId, envelopeKey, at, label?}` and `viewer.revoke {viewerId, userId, at}`
open only against the pin of a trusted machine or an approved viewer of the same person, addressed to
this machine under this workspace's instance id, inside envelope-crypto's 7-day window. The legacy revoke
`{viewerId}` is still accepted on receipt (`userId` from the sender's pin, `at` from the envelope's
authenticated `createdAt`); nobody emits it. Explicit fields still validate.

A revoke older than the latest approval does not remove its pin and answers `superseded` (never
`already_removed`). Re-approval with the same key still advances the approval generation.
`viewer.pins` is addressed to a viewer and `backupkey.share` is not carried in 1.x: a machine answers both
`unsupported_type` and acknowledges them. V opens `viewer.pins` against the key the six digits
confirmed; a newer `at` replaces the set it pins, an older one changes nothing.

The store keeps 256 explicit tombstones plus a persisted `revokedBefore` floor. Evicting a tombstone
advances that floor monotonically. Sealed approvals at or below it refuse even after a restart; this may
conservatively require a fresh approval of an unrelated viewer. Newer local confirmation remains possible.
Old v1/v2 stores without a floor still load; malformed floors refuse the store rather than resetting it.
