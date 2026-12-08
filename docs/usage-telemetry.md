# Anonymous product usage

The existing daily install ping and detailed usage share the telemetry switch. Set
`AGENTISTICS_TELEMETRY=0`, `DO_NOT_TRACK=1`, or turn off **Send anonymous usage signal**
in Preferences. Detailed usage is OFF until the person says yes (`usageApprovedAt`, written only by
`POST /api/telemetry/approve`): the web app asks once, in a modal that waits for any other dialog to
close. "Not now", Escape or × record the refusal (`usageDeclinedAt`): the counts stay off and the daily
ping is unchanged, since only the Preferences switch turns it off. A notice an
older version merely painted does not qualify. CLI-only installations therefore do not collect
detailed usage until the question is answered in the web app.
The first upload is on a later UTC day. CI, test mode, throwaways, source builds and temporary
data directories never collect detailed usage.

`packages/core/src/telemetry/catalog.ts` mirrors the receiver's r2 catalogue: 233 literal keys
in 19 areas. Unknown runtime names and invalid counts are rejected before file creation.
Dynamic route parameters, CLI arguments and MCP arguments never enter telemetry.

`telemetry-usage.json` contains at most seven closed UTC days plus the current day, in readable
JSON with mode 0600. The one writer is `server/server/telemetry.ts` (the module that already writes the ping id); the
folding rules are pure, in `core/src/telemetry/usage.ts`, and the routes receive the store as a dependency. Discarding
(off, an environment switch, rotation, erasure) overwrites the file with no days. A slot is a five-minute UTC window;
human activity is the union of web, CLI, TUI and VS Code windows, never their sum. Agent MCP calls
and CLI verbs without a TTY are separate. A web route view increments its feature once;
subsequent focused, visible interactions only update its activity window. The view is sent as soon
as it is counted, in a batch of about two seconds; it never waits for the page to be left, because
a request made while a page unloads is lost now and then under the PWA's service worker. Activity is
sent every 30 seconds and on route changes; hiding, reloading or closing the page carries only
pending activity. The browser reads `telemetryEnabled` before sending and, with counting off, makes
no `track` request at all (views and actions alike). Hidden or unfocused tabs do not count.

The ping tick (boot and every six hours) captures harness activity from session timestamps and
uploads closed days to `/v1/usage`. Session identities are hashed only for local daily deduplication;
only counts by closed harness/model family leave the machine. Custom or unknown labels become
`outro`. The receiver's ten-field v1 schema and 8192-byte cap are enforced. If all catalogue
counters cannot fit, sorted feature keys are included up to the cap; this is a coverage limit
for unusually broad usage days. Failed uploads remain pending. Successful uploads mark that
closed local batch as sent within the seven-day retention window.

The current UTC day is also sent, as a partial day: at every tick and, between ticks, hourly (what is
already counted; no history rebuild, so harness counts are as of the last six-hour capture). The
receiver replaces `(day, id)` on every resend. One hourly timer drives both (every sixth firing is the
full tick), and a firing that finds a run in progress is skipped. A partial send never marks the day
sent, has no short retry (the retry offers closed days only), and obeys the same gates (including nothing on the day of the approval). Once the day closes it is sent
once as final.

Preferences offers the exact payload preview (pending closed days and today), identity rotation, and deletion of sent
data. Rotation discards pending local usage. Deletion calls the receiver with the existing random
id and rotates only on success; failure keeps the id for retry. Turning off clears pending usage.
Ping sends and privacy controls share an identity lock so an in-flight ping cannot restore an old id.

The current router has more screens than r2's catalogue. `USAGE_ROUTES` gives every route an
explicit alias, without inventing receiver keys. For example, usage subpages map to costs/limits,
leadership to sessions, newer preference subpages to preferences or harnesses. The coverage test
fails for a new route without an explicit mapping. Generic aliases do not identify these newer
screens separately. `/vault` has no alias: opening the page is not unlocking it.

## What is counted, and what is not measured

Web actions are counted at the request that performs them (`web/src/lib/usageActions.ts`, one table over the app's own
`/api` calls; only answered requests, only the catalogue name leaves it; viewer reads at most once a minute) plus three
client-only gestures (`trackWeb`: date preset, opening notifications, PDF export). The TUI counts a screen once when it
is opened, never per keystroke. CLI verbs are counted by name, `check-update` always as agent. The channel is `cli` with a
terminal on stdin and `agente` without one (an assistant's shell). Flags such as `--version` are not catalogued verbs and
are never counted. Verbs Agentistics runs on itself (`journal import --background`, the detached auto-update) are not
counted. A catalogue entry that no
code path counts is marked `measured: false` and the panel shows it as "não medida" (not measured), never as never
used. `usageActions.test.ts` fails when an entry is neither counted nor so marked; the receiver's catalogue mirrors the set.

Local API: `GET /api/telemetry/usage`, `POST /api/telemetry/track`,
`POST /api/telemetry/approve`, `POST /api/telemetry/rotate`, `DELETE /api/telemetry/erase`.
All require `localTranscripts`. MCP exposes preview and tracking. Notice,
rotation and erasure MCP tools direct the owner to Preferences: they are class D, and this
public baseline has no destructive intent implementation. Agents cannot consent for the owner
or directly erase the owner's sent data. The owner-only routes are in
`NEVER_ROUTES`; implementing approved destructive intents is a separate dependency.

Focused tests cover privacy fuzz, UTC rollover, seven-day expiry, switches with no file,
human/agent separation, payload size, preview parity, retries, identity controls and route coverage.
Run the telemetry tests in UTC and America/Sao_Paulo; also run the policy and doors lints.
Successful days remain locally marked as sent within the same seven-day retention window.
Late harness timestamps can update a closed day and trigger a full replacement upload, preserving
its original human counters. A repeated capture with no change does not send again.
