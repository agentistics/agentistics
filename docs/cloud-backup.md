# Backing up to Agentistics Cloud

The Cloud is a third backup destination beside the local disk and a private GitHub repository. It
holds **ciphertext only**: everything is sealed on this machine before a byte leaves it.

```
agentop cloud login                      # pair this machine (docs/cloud-pairing.md)
agentop cloud keys setup                 # once per person: the key of your backups + 24 recovery words
agentop backup --to cloud                # back up, also sending it to the Cloud (asks to confirm the first time)
agentop backup --to disk                 # stop sending backups to the Cloud
agentop restore cloud [--list]           # list the snapshots of all your machines, restore one
agentop backup restore --from cloud      # the same command, from the backup side
agentop cloud keys recover               # a machine that lost the others: open your key with the 24 words
```

## Automatic after sign-in (PV.9c)

Signing in (`agentop cloud login`, browser or code) sets backups up by itself. Nothing here needs a second
command and nothing asks for the vault's gesture for the *first* destination of a key born on this machine
(the sign-in is the consent).

- **First computer (the account has no backup key).** The service makes the key here with its 24 words, uploads
  the recovery wrap, publishes this device's certificate and records the destination as confirmed. The words
  stay **sealed** in `cloud-backup.sealed` until you type three back (`agentop cloud keys words`, which does ask the
  vault's gesture, because the words are the key). Then they are deleted from this machine; the key stays. The
  schedule becomes **daily at 10:00** if it was `off` (a schedule you chose is kept) and one backup starts in the
  background. Until the words are confirmed: a line in `agentop backup status`, `agentop cloud keys status` and a
  notification in the web app (at once, then weekly; monthly when a tested recovery passkey is active).
- **Second computer (the account already has a key this machine lacks).** "Waiting for your key": scheduled
  backups go to the disk only; run `agentop cloud keys recover` (words; the gesture is asked in that same step, an
  external key being a new destination) to unlock it. GitHub does *not* come back meanwhile, so the destination
  never alternates by itself.
- **Where a backup goes** is `backup.toCloud`, three-state: `auto` (the default, also when absent) = Cloud while
  there is a live credential, the `backup` flow is on and this machine holds the key; `on` and `off` are
  `agentop backup --to cloud` / `--to disk`; `agentop backup --to auto` goes back to the default. The rule is the pure
  `cloud/backup-mode.ts`.
- **GitHub** is only a destination of *scheduled* backups when the Cloud is not active. It resumes by itself, with a
  notice, after logout, a machine removed from the web, or a refresh `invalid_grant`. Nothing is ever deleted on
  GitHub, its config and token stay sealed, and `agentop restore github` is unchanged; `agentop restore cloud --list`
  points at the GitHub repository as the other origin. Someone with GitHub configured sees a **one-time** migration
  notice at sign-in.
- **Quota (413 `quota_exceeded`).** The client deletes this machine's oldest snapshot (`DELETE /v1/machine/backups/{id}`),
  keeping at least three of its own, retries **once**, and otherwise leaves the backup on the disk and says so
  (Free keeps up to 15 days *or* 2 GB, whichever comes first).

## The keys

- **Backup key (BK)** — an X25519 pair, one per person. Its private half exists only on your machines
  (sealed by the vault, `cloud-backup.sealed`, never in a backup) and, wrapped under your 24 recovery
  words, in the Cloud. The Cloud never sees the words or the private key.
- **The 24 words** — shown once by `keys setup`; you confirm by typing three of them back. **Without the
  words nobody can recover your backups if every machine is lost — not even us.**
- **Sender key** — one per device. Each device publishes a certificate of its sender key (an HMAC under
  BK). A machine that opens BK with the words trusts only the senders whose certificate verifies: the
  Cloud cannot add a sender of its own. A device that was revoked stays valid for snapshots older than its
  revocation (with a warning) and never for newer ones.

## What is uploaded

Per backup: the archive (the same tar and manifest the other destinations get) as one snapshot, and the
vault's sealed bundle as a second snapshot of its own (`vault-bundle.json`, as on GitHub). Each snapshot:

- is cut in 4 MiB chunks, each AES-256-GCM sealed under a key derived from a **fresh data key per
  snapshot** (a retry is a new snapshot under a new key);
- has its sealed manifest uploaded as a separate part (the first thing a restore reads);
- has its data key wrapped to BK with this device as the sender, stored beside the snapshot.

## Confirmation

(PV.9c: a key born on this machine at sign-in is confirmed for its first destination by the sign-in itself; what
follows is the rule for every other case.) Opening the vault socket is not consent to send your data anywhere. The **first** upload, and the first
one after the destination (Cloud, workspace or backup key) changes, needs the vault's own step-up
(`cloud-backup-confirm`: the same gesture the vault asks for a rekey). After that, scheduled backups run
under your standing choice and refuse in words — instead of asking — if the destination moved.
`agentop backup --to cloud --confirm` asks again at any time.

## Restoring

`agentop restore cloud` downloads each part, checks it against the digest the Cloud listed, opens the
chunks into a temporary file and renames it into place only after the whole stream verified and the size
and sha256 match the sealed manifest. Then the ordinary restore takes over (verify, staging, merge).
On the Free plan, snapshots that left the active window are listed as *recoverable* and need an upgrade.
Retention warnings the Cloud keeps for you show up in `agentop backup status` and with the other backup
warnings.

See `docs/backup.md` for the backup itself and `docs/cloud-pairing.md` for pairing.
