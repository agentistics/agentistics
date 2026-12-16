# Run on another computer

With this computer connected to Cloud and `cloud.remoteSessions` enabled, use **New session → Run on…**,
or `agentop session codex --on laptop`. An exact computer name or id takes precedence over a unique
prefix. An ambiguous name lists its matches and exits with code 2. The current computer is excluded.

Choose the project and assistant, then continue in Cloud. The local initiator creates an authenticated
request and opens a one-time browser confirmation link. It never starts a local session. The target
computer checks project availability, installed assistants and its permission ceiling during confirmation.
Add the title and first message after opening the remote session.

The CLI accepts `--cwd <path>` and `--mode plan|ask|accept-edits|bypass` with `--on`; its default mode is
`ask`. Other local spawn options are refused. On SSH, CI or Linux without a display, it prints the link
and the ten-minute instruction without opening a browser. A successfully created request exits 0;
unlinked Cloud, an unavailable switch, resolution errors and Cloud failures exit 2.

The initiator caps requests at `ask` until a runner ceiling is available in the directory. A CLI request
for `accept-edits` or `bypass` therefore sends `ask`; the web picker offers only Plan and Ask. Both show
the effective mode before sending and after creating the request. A stricter `plan` request stays Plan.

The project identifier is encrypted locally with a fresh 32-byte AES-GCM key per request. The body sent
through the existing machine DPoP client contains only `intentId`, `machineId`, `harness`, `mode` and `pc`.
`pc` is unpadded base64url of the 12-byte nonce, ciphertext and 16-byte authentication tag. The UTF-8
additional authenticated data is UTF-8 of intent id, NUL, target machine id, NUL, and harness.
Fields containing NUL are rejected before encryption.
Project identifiers use 1–128 ASCII letters, digits, underscores, dots, colons or hyphens; longer
identifiers are refused locally with `project_too_long`.
The browser fragment contains exactly `i` (intent id) and `k` (the 43-character base64url key).
The key stays out of the Cloud API, vault request headers, application logs and persisted wizard state.
The printed link is intended for the owner to open in an approved browser.

The local HTTP entry point is `POST /api/cloud/run-intents`, restricted to the local shell with
same-origin JSON provenance. It accepts only `machine`, `harness`, `projectId` and optional ladder
`mode`. The service independently checks the switch and closed encrypted body before forwarding.
There is no existing MCP session-open tool or `--on` equivalent in this version; the CLI and local
HTTP entry point use the same initiator.
