# Remote viewer approval

Remote access defaults to off. Pairing a viewer does not enable it or dial a tunnel.
The local approved-viewer set, sealed with the vault, is the handshake gate; Cloud directory entries
cannot add pins. Instructions from another device require its existing pin and the same person.

`agentop cloud viewers pair <request json>` starts the commitment exchange, `reveal <pairing id>
<nonce>` verifies it, and `confirm <pairing id> <6 digits>` asks for fresh presence before adding a pin.
The vault must have Windows Hello, Touch ID or a passkey enrolled. A silent protector refuses approval
with `no-presence`, on every server door, including vault.sock. An open vault, a grant, a supplied
code or a loopback Origin cannot replace presence. MCP may begin/reveal/cancel and revoke, but cannot
confirm. HTTP and socket confirmation carry the comparison in `digits`; `code` is not a SAS field.

The comparison transcript extends tunnel contract §5's SAS input with UTF-8
`JSON.stringify([kind, id, userId])` after the raw nonces, binding the operation and candidate identity:
`sha256("agentistics-sas-v1" || pubX || pubT || nX || nT || context)`, first uint32 big-endian modulo
1,000,000, zero-padded. Both comparison devices must use this extension; legacy digits fail closed.
This is the r2 security hardening requested after E12 QA; coordinate the matching Cloud/viewer contract
extension before enabling remote access. No comparison/mailbox transport is introduced here.

Sealed `viewer.revoke {viewerId}` accepts the current contract shape: absent `userId` comes from the
authenticated sender pin and absent `at` comes from the envelope's authenticated `createdAt`. Explicit
fields still validate, and the extended form remains accepted. A revoke older than the latest approval
does not remove its pin. Re-approval with the same key still advances the approval generation.

The store keeps 256 explicit tombstones plus a persisted `revokedBefore` floor. Evicting a tombstone
advances that floor monotonically. Sealed approvals at or below it refuse even after a restart; this may
conservatively require a fresh approval of an unrelated viewer. Newer local confirmation remains possible.
Old v1/v2 stores without a floor still load; malformed floors refuse the store rather than resetting it.
