# Pairing a machine with Agentistics Cloud

`agentop cloud login | status | logout`. Login IS pairing: signing in at the Cloud's login page connects this
machine, with no code to type and no second "approve this machine" screen. A code (the device flow) stays
for machines with no browser of their own.

## Configuration

There is **no default URL** (the service is not deployed yet). Set `AGENTISTICS_CLOUD_URL`, or in
`~/.agentistics/preferences.json`:

```json
{ "cloud": { "url": "https://your-cloud.example" } }
```

The URL must be `https://` (`http://` only for this computer), without credentials, query or
fragment. With none set, every `agentop cloud` command that needs it says so and exits 1 (`logout` and `--help` do not).

## Commands

| Command | What it does |
|---|---|
| `agentop cloud login [--name <name>]` | Opens your browser to sign in; this machine connects when you finish |
| `agentop cloud login --device` | Skips the browser: prints a link and a code to approve on any device, then waits |
| `agentop cloud status` | The machine as the Cloud holds it (os, plan, allowed flows, key fingerprints); exit 1 when not connected |
| `agentop cloud logout` | Revokes the machine at the Cloud and removes the local credential. Local data stays |
| `agentop cloud logout --local` | Removes the local credential without telling the Cloud |
| `agentop cloud --help` | One line per verb, from the same table the command dispatcher reads (exit 0) |

`logout` on a machine that never signed in prints `Not signed in to Agentistics Cloud.` and exits 0, with or
without a URL or a running service. A paired machine can log out with no URL configured: the credential names the Cloud.

When `login` is refused by this computer's vault (for example Windows DPAPI not answering on WSL) it says so, points
to `agentop vault status`, and checks the Cloud on its own (one unsigned `HEAD`), adding `Cloud unreachable` when
that fails too.

The agentop service must be running (`agentop server`).

## Signing in through the browser (contract 1.5)

1. The CLI opens a one-shot listener on `http://127.0.0.1:<ephemeral port>/cb` (the IPv4 loopback literal
   only, never `localhost`; RFC 8252 §7.3) and asks the service to push an authorization request
   (`POST /oauth/par`: PKCE S256, DPoP-bound to the machine key, `redirect_uri` = that listener, a fresh
   `state`, the machine's `os`).
2. It opens the returned `authorization_url` in the system browser, as given. You sign in there.
3. The browser is redirected to the listener with `code` and `state`. The listener checks the state
   (and the `Host`, against DNS rebinding), takes exactly one valid callback, shows a minimal page and
   closes. The code is never printed, logged or put in an error.
4. The service redeems it at `/oauth/token` (`authorization_code`, the PKCE verifier, the same
   `redirect_uri`, a proof by the same key) within 60 seconds and seals the credential exactly as the
   device flow does. The verifier never leaves the service.

The code only redeems with this machine's key and verifier, so a code that leaks from the URL is useless
to anybody else; the listener still tells the browser not to cache it or send it as a referrer.

### When the browser path does not apply — the device flow takes over

| Situation | What happens |
|---|---|
| `--device` | Device flow, nothing else is tried |
| SSH session (`SSH_CONNECTION`, `SSH_CLIENT`, `SSH_TTY`) | Device flow, and it says why |
| Linux with no `DISPLAY` / `WAYLAND_DISPLAY` | Device flow, and it says why |
| The Cloud answers 404 `loopback_disabled` on `/oauth/par` (switched off or older) | Device flow |
| An older running agentop service that does not know the new op | Device flow |
| No local address to listen on, or no browser launcher took the URL | Device flow |
| The browser opened but never called back (20 s) | The code path is shown beside it; whichever finishes first wins and the other is cancelled |
| The person declines in the browser | Exit 1, nothing connected |
| The 10-minute request expires | Exit 1, run login again |

**WSL**: loopback is tried (WSL2 forwards Windows' `localhost` to the distro) and the browser is opened
through `wslview`, then `powershell.exe Start-Process`, then `xdg-open`. If the Windows browser cannot
reach the listener (mirrored networking off, a firewall), the 20-second path offers the code, or use
`agentop cloud login --device`. `os` is declared as `wsl`.

Launchers are argv lists (never a shell string) and only a plain `http(s)` URL of URL characters is handed to
one. The machine's `os` (`linux | macos | windows | wsl | other`) is sent in the pushed request and in the
device grant; the Cloud shows it on the approval and in the "new computer connected" notice.

## After the sign-in: backups

A successful sign-in (loopback or device) also sets up backups to the Cloud: the backup key is made here when the
account has none, the schedule is switched on when it was off, one backup starts, and a persistent notice asks for the
24 words. See [cloud-backup.md](cloud-backup.md#automatic-after-sign-in-pv9c). `agentop cloud logout` says what the
next backups do (GitHub if configured, otherwise the disk) and deletes nothing.

## From the app (web, desktop, terminal)

Settings → Cloud, the button at the foot of the side bar and the chip in the top bar all start the same sign-in
(`/api/cloud/*`, `server/cloud-routes.ts`, over the same service ops as the CLI).

- **On this computer** the page opens the browser (loopback). After 20 s without a callback it offers "Open again" and
  "Use a code". When no tab can be opened (the desktop shell), the server hands the current sign-in's own
  `authorization_url` to the system browser (`POST /api/cloud/login/:id/open`): only that URL, only `https` or `http` on
  this computer, only for a page on this computer. No Tauri opener plugin is involved.
- **From another device** (the peer is not loopback, or the Host does not name this computer) the code flow is used at once:
  that device's `127.0.0.1` is not this machine. Showing the 24 words and typing them to open the key are answered only to
  a page on this computer, behind the vault's confirmation.
- **Signed in**, Settings → Cloud shows the account's e-mail and sign-in methods, the plan and the account-wide usage, and
  the owner's computers (contract 1.6: `/v1/machine/account`, `/computers`). "Remove" opens the Cloud's `manageUrl` in the
  browser: a machine's credential cannot remove another computer. The switches for usage metrics, session titles and
  backup go to `PUT /v1/machine/consent`; session sync and remote access are not shown.
- The "Cloud backup" switch and Settings → Backup's destination are the same value, `backup.toCloud`
  (on = `auto`, off = disk only). Turning it on also switches the backup consent on when the account had it off.
- **Terminal**: the control center's Cloud item runs `agentop cloud login --device`.
- Every non-GET `/api/cloud` request needs `Content-Type: application/json` and same-origin provenance, and the whole
  prefix is host power (`localShell`).

## How it works

- The wire contract is `packages/contract` (`@agentistics/contract`, 1.5.0): the pushed authorization
  with PKCE and the loopback redirect (above), the OAuth device grant
  (RFC 8628), DPoP proofs signed with the machine's Ed25519 key (RFC 9449) and a refresh token bound
  to that key.
- The keys and the credential are sealed by the vault (`cloud-identity.sealed`,
  `cloud-credential.sealed`; docs/security.md §7a). They are not part of a plain backup; a restored
  machine pairs again.
- Only the service holds the vault open, so it does the pairing and every Cloud request
  (`server/cloud/`). The CLI asks it over `vault.sock` (`cloud-*` ops) and receives only what it
  prints: never the device code, a token or a private key. The socket's `seal` op refuses the two
  `cloud-*` purposes, so only the service writes these records.
- The credential records the URL that issued it. The refresh token is only ever sent there, whatever
  the setting says later, and redirects are refused.
- The access token (15 minutes) lives in memory only and is refreshed 60 seconds before it expires.

## Limits

Board sync remains off by default. Once a workspace board is adopted, task surfaces use
`tasks.<workspaceId>.json`, including while sync is paused. The active book is checked against the
sealed pairing credential at startup and by the CLI. Pairing into a different workspace, a revoked
pairing or a denied board returns task surfaces to `tasks.json`; the previous workspace files stay
on disk until that workspace is adopted again. They never seed another workspace's adoption.

The adoption baseline is persisted before its full pull. Local edits during that pull are captured
before each sync write, so they survive a concurrent remote update and enter the outbox. Workspace
books also keep local-only `boardActors` hints from the existing write door's proven principal
(session, owner or system flow). The hints survive a restart and never contain a session title or
credential. An unclassified author is a person without a label. Remote session rows count toward
task rules but cannot take ownership of a conversation already filed by local fleet or history rows.

The existing "not sent" indication has no new actions in this change. A list or retry interaction
requires a prototype before implementation.

- **Known limit (accepted for pairing only):** `vault.sock` is open to any process of the same OS user, so such a process can ask the service to
  start a pairing or to log out. A pairing still needs a person to approve it in a browser, but it
  can be approved into someone else's workspace. Nothing is sent to the Cloud yet. **The upload of
  history and backup (PV.4c) will require its own confirmation by the person**; being paired is not
  consent to upload.
- A vault bundle (the encrypted vault backup, opened only by the 24 recovery words) carries every
  sealed record, these two included.
