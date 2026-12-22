# Recognizing an enrolled browser

The browser stores its credential id in `agentistics.vault.passkeyId`. A device is
shown as registered here only when that id also belongs to the server's passkeys
for this host. Sharing a host with an enrolled phone does not register another
browser. This local value is a display hint, never authorization: the server still
verifies signatures, user verification and PRF output for the corresponding action.

Browsers enrolled before this local hint existed recover it after a successful
vault unlock or phone gesture (including SessionChat's gesture). The id must be in
the server's assertion allow list, and the action must succeed on the server before
the hint is saved. The id is also remembered only when the browser reports
`authenticatorAttachment === 'platform'`: a credential reached through QR / "use a
phone" or a security key (`cross-platform`), or an answer with no attachment
(older browsers), never marks the browser as this device — it stays able to enrol.

For an older browser that never locks, the existing enrolment button first requests
an assertion restricted to the server's `passkeyIds`. A matching credential restores
the local hint (platform authenticators only; the probe asks for
`hints: ['client-device']`, and a cross-platform answer counts as absent so enrolment
continues) and completes the existing UI flow without requesting approval or
creating another passkey. This identification probe does not unlock the vault or
grant access to a secret.

An empty server list, a null credential result or `NotAllowedError` continues normal
enrolment, including the existing computer approval and separate create confirmation.
`NotAllowedError` cannot reliably distinguish cancellation, timeout and no matching
credential. Continuing to the separate creation prompt lets a new Mac enrol after
the phone. Other assertion errors stop the attempt.

The server's registration begin response supplies `excludeCredentials` containing
every stored credential for this relying party, including registrations without a
completed PRF wrap. The browser passes that list to `create()`: an authenticator
that already holds an excluded credential refuses with `InvalidStateError` rather
than creating a duplicate. The existing error area then says the device is already
registered and asks to tap again and confirm with the fingerprint or face, which runs the probe. No registration finish request or local
id write occurs on that refusal. Cancelling the creation prompt likewise registers
nothing; a cancelled initial probe is never itself authorization to register.
