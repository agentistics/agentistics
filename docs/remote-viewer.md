# Remote viewer through the tunnel — what crosses (V1V.8)

Contract 02 §4.3 leaves the route allowlist, the topic names and the shape of `evt.data` to the public app.
This page is that decision. The code is `packages/server/server/cloud/tunnel/routes.ts` (the list),
`box.ts` (framing) and `service.ts` (`loopbackStream`, `parseSseBlock`). Approval of a viewer is
`docs/viewer-approval.md`. Remote access stays OFF by default; none of this runs until the person turns it on.

## Capability sets in `hello`

| set | announced | what it opens |
|---|---|---|
| `http/1` | yes | the fleet's chat half (`GET /api/fleet`, `closed`, `chat`, `chat-search`, `conversation`, `subagents`, `artifacts`, `prs`, `workflows`, `new`), `GET /api/live-sessions`, `GET /api/projects-list`, the board reads (`GET /api/tasks`, `/api/tasks/<one segment>`, `/api/deliveries`, `/calendar`, `/integrity`) and the composer's three verbs (`POST /api/fleet/act` with `prompt`/`approve`/`interrupt`, interact scope) |
| `events/1` | yes | the topics below |
| `run/1` | yes | `session.open` only (`POST /api/remote/session-open`, D3). `/api/fleet/spawn` and `POST /api/fleet/new` stay closed: the Cloud turns "New session" into `session.open` |
| `leaders/1` | yes, READ only | `GET /api/session-groups`, `/api/session-roles`, `/api/checkin`, `/api/checkin/defaults`, `/api/away`, `/api/flows/waits` |
| `usage/1` | yes, READ only | `GET /api/plan-limits`, `/api/hardware-resources`, `/api/resources`, `/api/pricing`, `/api/rates`, `/api/project-disks`, `/api/billing/plan-prices` |
| `settings/1` | yes, READ only | `GET /api/accessibility`, `/api/notifications`, `/api/chat-harnesses`, `/api/experimental`, `/api/fleet/skills` |
| `board/1` | **no** | writing the board or filing a machine session from afar is not offered in 1.x |

A write to a READ-only set's path answers `405 not_allowed`; anything not listed answers `404 not_found`.
The local capability guard still runs on the loopback call, so a profile that denies a route denies it remotely too.

## Write controls in the app

The web app marks controls that create, edit, delete, send, save, approve, start or stop work with
`data-agx-write`. A read-only Cloud viewer can hide `[data-agx-write]` within its read-only areas.
The marker describes intent, including disabled controls and entry points into editing or confirmation.
It does not grant a capability or enforce access: the route allowlist and `405 not_allowed` remain the guarantee.

Shared buttons and mixed selectors expose a `write` prop; navigation and filter controls omit it.
Confirmation buttons and settings switches default to write intent, with `write={false}` for
dismissal, navigation or display filters. Shared session menus classify stable action ids and accept
`MenuEntry.write` for dynamic destinations. Copy actions, ordinary tabs, filters, view switches and
navigation stay unmarked. Composer send/attachment controls and the final confirmation of write
actions carry the marker themselves; a whole menu or dialog is never marked as a substitute.

## Never (whatever the set)

`NEVER` in `routes.ts`: vault, accounts, credentials (`/api/harness-providers`, `/api/provider`, `/api/opencode`,
`/api/billing/detect`), preferences, the Cloud link, **approvals of remote viewers** (`/api/remote-viewers`), the
terminal (`/api/fleet/terminal`, `/api/fleet/stream`, `/api/fleet/input`, `/api/fleet/attach`), files
(`/api/fs`, `/api/fleet/tree`, `/api/fleet/file`, `/api/fleet/attachment`, `/api/fleet/media`, `/api/task-files`,
`/api/memory`, `/api/config`), MCP servers, packs, backups, the browser, the shell, the engine, upgrade, telemetry.
`decide()` checks `NEVER` before the list, so a future list prefix cannot reopen one of them.

**New routes start closed.** `remote-viewer.test.ts` scans every `/api/…` path the server compares a pathname to
and asserts each one not on the list is unreachable by any method and scope; it also pins the exact list, so
adding a route is a reviewed change, and fails on a listed path the server no longer answers.

## Topics (`sub`)

| topic | local stream | filter |
|---|---|---|
| `fleet` | `/api/fleet/events` | none (`snapshot` / `delta`) |
| `chat:<id>` | `/api/fleet/chat-stream?id=<id>` | none |
| `events` | `/api/events` | only `book`, `plan-limits`, `session-groups`, `away`, `flows`, `checkin`, `notification` — content-free nudges (or state a listed read route already serves); never `change`/`data-patch` (the Cloud serves `/api/data` itself) |

Any other topic: `{t:'evt', id, data:{error:'not_allowed'}, end:true}`. At most 8 live subscriptions per channel.

## `evt.data`

Always an object: `{ d: string, e?: string, lid?: string }`.

- `d` — the SSE `data:` payload (several `data:` lines joined with `\n`), usually JSON text.
- `e` — the SSE `event:` name; absent means `message`. The fleet and chat streams NAME their events
  (`snapshot`, `delta`, …), so a plain string would lose them.
- `lid` — the SSE `id:` when the stream sent one.

The end of a stream is `{t:'evt', id, end:true}` with no `data`; a refusal is `data:{error}` plus `end:true`.
A local event that grows past 4 MiB without ending ends the stream (byte ceiling).

## Key schedule

`salt = sha256(d1 ‖ d2)` over the 64 RAW digest bytes, never their hex; `info = "agentistics-tunnel-v1" ‖ ch`.
`channelKeys()` in `channel.ts`, tested against `packages/contract/fixtures/v1/tunnel-kdf.json` including its `notThis`.
