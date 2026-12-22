# The Sessions workspace (web)

`/sessions` — the browser front door onto the fleet. The aside on the left lists the sessions; the
centre holds either the **overview** (`FleetOverview`) or the open session's **chat**, **terminal**
and **right aside**.

The names of the four surfaces are in [docs/surfaces.md](surfaces.md); what a session IS, how it is
started and what its states mean is [docs/session-manager.md](session-manager.md). This page is
about the web one specifically.

The top bar on metric pages scopes metrics only. Its period, harness, project, model and billing
choices do not narrow the Sessions list, collapsed session rail or floating chat session picker.
The desktop filter panel and mobile filter sheet continue to edit metric scope, including the
overview's heatmap; they do not filter the session list. Session lists retain their own search,
quick filters and arrangement controls. Their default active-session scope is independent of the
metric header's Active only switch. Changing metric filters preserves the current session selection.

The pack pill reads the same live-state selector as the session list's status icon, without another
poll. Its border, logo and stage track animate only during writing, commands, background tasks,
the heavy-work queue or waiting on workers. A turn waiting for a person or an approval shows
“esperando você” / “waiting for you” with a static stage track; quiet idle sessions also stay calm.
Notice, ended and fallen states use their session words. A completed pack (`done: true`) renders
no live pill: the delivery already recorded in the transcript stays at its original position, without
another note or a full progress bar following subsequent turns. Reloads derive this from pack data;
a new run (`done: false`), of the same or another pack, brings the live pill back.

- Components: `packages/web/src/pages/SessionsPage.tsx`, `packages/web/src/components/sessions/`
- Terminal side: [terminal-channel.md](terminal-channel.md),
  [terminal-interactive.md](terminal-interactive.md),
  [terminal-write-channel.md](terminal-write-channel.md)

The aside's **N leaders** toggle counts only sessions in the fleet's active states that match the
current search and harness/project/repository/model filters. When enabled, it displays those
leaders in one flat list, including leaders filed in hidden folders. Pinned and Sleeping stay
above that list regardless of quick filters, and pinned leaders are not repeated in the flat list.
Folder, ended and summary-filter sections are suspended until the toggle is turned off; their
settings are preserved. The toggle stays visible at zero while enabled so it can be turned off.
The summary filter does not narrow this flat list; its selection is restored in the normal view.
When no active leaders match, the list says **No active leaders** (**Nenhum líder ativo**), even
when workers or ended leaders are pinned.

On desktop, the open-session strip has its own background band. The active tab shares the
session header's card surface and overlaps it by 2px so their join has no divider. Tabs needing
attention use their orange status dot and bold title without an underline. The title, state and
header actions are vertically centred. The phone strip keeps its existing layout and styling.

With the `sessionTabs` flag enabled, pinned sessions in `exited`, `closed`, `lost` or `unknown`
state sleep in the strip's menu instead of occupying a tab. Unpinned ended tabs stay visible.
The menu button stays at the left of the scrolling track, counts the visible tabs, and shows a
moon when any pinned session sleeps. Clicking or tapping the button again closes the menu; its
expanded state is exposed to assistive technology. The list is 380px wide, capped to the viewport
with an 8px gutter on each side. Session menus use a frosted card tint when backdrop blur is
supported, with the opaque card surface as fallback. Its **Sleeping** entries reopen through the fleet's existing
`resume` action and focus the resulting conversation in the current pane.
Unknown action names are refused with a sentence asking the client to refresh. Internal action
failures, including reopen failures, return a localized sentence and log the diagnostic on the
server; JavaScript exceptions are not shown in the session controls. Account refusals keep their
specific sentence and code, and a successful reopen returns the replacement session id.

In the aside's **Ended** tab, **Sleeping** contains only explicitly pinned ended sessions.
An unpinned ended leader goes under today's or older finished sessions, just like a worker.
Ending a session never removes its pin. The collapsed rail and the tabs menu use the same rule.

In the folder view, those same pinned ended sessions appear under **Sleeping** at the end of **Pinned**.
This row starts collapsed and remembers expansion with the existing ended-section preferences.
The Pinned header counts both live and sleeping pins. Pins load their deferred ended sessions even
with Active only enabled; status/value filters leave them visible, while search narrows them. Sleeping cards can still be opened for reading,
reopened, or unpinned; sleeping never removes the pin. Leader names omit the role prefix and keep
an explicit Líder/Leader badge in cards and the tabs menu. Titles wrap without ellipses; the menu
keeps its compact width within the viewport gutter. On phones each tab fits the scrolling track, with mandatory scroll
snapping and the active tab scrolled into view. Arrow keys, Home and End move the tab's focus;
Enter or Space opens the focused tab. Row pin/open/reopen controls are separate buttons. Reopen
uses an icon with an explicit label and foreground contrast. Disabled reopen icons expose the same
localized refusal reason as the row menu in their tooltip and accessible label. At the minimum aside width its two
action icons stack in the trailing slot so the last word and role badge still fit together.

The notification panel keeps its title, Clear all action and Mute active workers switch together
in one sticky header while notifications scroll below. Aside action feedback reserves space and uses
session names in place of managed-id fragments. Long diagnostics live in a Details disclosure;
the compact notice can be dismissed. Expanded diagnostics have a visibly bordered, keyboard-scrollable
region capped to the viewport height. Card and rail metadata wrap as spaced facts without dot
separators at line boundaries. Tab action feedback occupies its own row below the session
header, including on mobile and in split panes.

Folders with no `working`, `waiting` or `waiting-approval` session in their visible subtree move
under **Ended** (**Encerradas**) at the end of their parent. The same section also holds that
parent's ended sessions, with separate folder and session counts. Entire idle root groups move to
one Ended section at the bottom of the list. These sections start collapsed and remember their
expansion in `expandedEndedGroups`; folder structure, membership and drag order stay intact.
When activity returns, the folder and its parents return to their normal positions. Search and
filters narrow what a folder shows without reclassifying its activity. Archived trees show their
ended sessions directly as compact rows, without repeating Ended under every folder.

The crash-group reopen banner keeps its count in a single-line label (**Reabrir N que caíram** /
**Reopen N that fell**). The title and accessible label keep the full sentence naming the sessions.
In **Ended**, the notice and fallen rows share one bordered block, with a visible **fell** label
on each row. The adjacent dismiss control keeps its own width: 30px on desktop and 44px on mobile.
Dismissing hides the notice across devices until a new fallen session id appears; the rows remain
available to read or reopen, and reopening one does not show the notice again.

The check-in details modal uses one column on desktop and mobile: headline, needs, delivered,
in progress, next steps, health, then earlier rounds. Text wraps throughout. Health is a list of
status dots, labels and full explanations; below 480px explanations move under their labels.
Earlier rounds expand downward in place to show their complete items.

---

## The conversation

Read through `harness-transcript.ts` — five of the six harnesses have a reader, and the sixth's
absence is a **finding, not a gap** (see session-manager.md). A harness with no reader is refused
**in words that name it**, never with a blank pane.

**Every message says when it was sent.** **A selection offers `copy` beside `reply`** — quoting a
fragment back at the session is the common case, and copying it was a right-click away from being
impossible. One control per selection: the excerpt menu and the message menu used to both draw a
`reply`.

**Each message has ONE menu, `⋯`** — revealed on hover on a desktop, always visible on touch, and
also opened by a right click or a LONG PRESS on a phone: **Reply** (the old corner reply button moved
in here), **Forward**, **Select** and **Copy**. A long press ends in the browser's compatibility
`mousedown`, which is exactly what closes the menu, so the `touchend` of a press that opened it is
`preventDefault`ed. The menu opens UPWARDS when the room above the composer cannot hold it
(`lib/bubbleMenu.ts`) — on the last message it went behind the composer, and scrolling it into view
closed it.

**Select is WhatsApp's model.** Selection mode draws a checkbox on every message, a tap anywhere on a
bubble toggles it, and the workspace's own header (desktop strip in `App.tsx`, the phone bar in
`SessionsPage`) turns into `N selected · Forward · Copy · Cancel` — laid OVER the header by
`ChatSelectionOverlay`, from the small store `lib/chatSelection.ts`, because the header is not the
chat's DOM. `Esc` leaves the mode, and the composer checks it BEFORE the stop verb, so leaving the
mode never interrupts a turn. The selection is keyed on the turn (`turnKey`), not its index: the
conversation is a sliding window, and an index would forward a message nobody ticked.

**A reply can quote SEVERAL messages.** A long answer often asks several questions, so the reply is a
LIST (`replyQuote.ts`: `addReply` / `orderReplies` / `quoteAll`): the message menu's Reply ADDS to it
(never twice, never replacing), and selection mode's `Reply (N)` adds every ticked message — offered
only where the session can take a message. The composer shows one removable strip per quote, in
CONVERSATION order (keyed on `turnKey`, not click order), and the message sends each quote with its
usual cap, a blank line apart, then a blank line before the typed text — the `composeReply` rule, so
the answer never falls into the last blockquote. The stored draft reads the old single-quote shape.

**Forward carries CONTENT; a mention (below) only POINTS.** It reuses the fleet picker
(`SessionPickModal`, `kind: 'forward'`): pick one or several sessions (searched by title, folder,
harness, state or task), then an optional comment, then where it lands. What travels is a short
quoted block that names its origin and nothing else (`lib/chatForward.ts`):

    > forwarded from «Session title» (Claude Code):
    > the message

— several messages in conversation order, a quoted blank line apart, and a speaker label ONLY when
the selection mixes both sides. It is not capped: it was picked, like an excerpt. **The default is the
target's DRAFT** (`sessionScratch`, appended, never replacing what was typed) because a forward is
usually context for an instruction still to be written; with one destination the page opens it.
**Send now** is the explicit alternative and goes through the existing `broadcast` verb, so the
server's cap, its reopen-if-reopenable rule and its report of what it skipped all apply unchanged. A
draft forwarded into a session that is not running is said on its hidden composer ("a draft is
waiting here"), and survives Reopen because the draft is keyed on the conversation. The **Your messages** panel (`RecentPromptsPanel`) offers Forward on each row too, into the same
modal.

**Coming back to the tab re-reads the conversation.** A backgrounded tab's poll is throttled by the
browser, so returning to a session that had answered showed the last message you sent for several
seconds before catching up. `visibilitychange` now forces a read.

**Coming back to the CHAT is a different thing, and it has its own answer** (`lib/chatFeed.ts`). The
poll used to live inside the view, so the cached conversation was only ever written while that view
was mounted — and mounting is what returning to a session IS. The first frame was therefore exactly
as old as the time spent elsewhere: leave mid-turn, come back two minutes later, see your own last
message, and then watch every reply since arrive in one jump. Not a slow fetch — the read answers in
66-143 ms on every session on this machine — but a first frame that was two minutes old.

The read is now a shared feed that **keeps reading the conversation you just left**, and every half
of that is bounded, because a background poll nobody asked for is how a machine quietly gets slower:
only the two most recently left conversations, only while the document is visible, only for five
minutes, at a tenth of the foreground cadence, and never for a session that has ENDED — its
transcript is final. When the frame IS stale anyway (the tab was hidden, or you were away longer
than that), the view SAYS it is updating rather than presenting old content as current, and waits
400 ms first so the label is not itself a flicker.

**Nothing in that feed may pin a conversation the cache has released.** `sessionScratch` caps itself
at ten parsed conversations precisely because a conversation is hundreds of turns; a reference held
in the feed would defeat that cap from outside. So the feed keeps the last answer's BYTES (to tell a
changed read from an unchanged one, and hand back the same instance when nothing moved — React then
renders nothing) and reads the object back from the cache, never holding one. Entries exist only for
what is actually polled; what outlives them is a read STAMP, a number, in its own capped map.

---

## Answering a dialog

**Most dialogs are not yes/no.** Claude's permission prompt is `1. Yes / 2. Yes, always / 3. No`,
and an `AskUserQuestion` can offer five answers that do different work. A key that "approves" takes
whichever row is **highlighted**, which on such a dialog is choosing for the user.

So the card:

- **shows the QUESTION**, not only the answers — `approvalTail` cuts at the blank line above the
  question rather than at the last rule, which cut the question away;
- **lists the options read off the screen** (`parseDialogOptions`), and refuses unless they come out
  exactly `1..n` — half-read options are worse than none, because they get offered;
- **re-reads the frame immediately before sending** (a poll is 5s old) and refuses when the options
  changed;
- marks which row the dialog currently has **highlighted** — a fact about the screen, never a
  recommendation.

**Writing your own answer.** An option whose label is "Type something" (`isFreeTextOption`) opens a
field instead of sending a digit: the digit selects the option, the host **waits for the pane to
move**, and only then types the text and submits. Sending both as one burst put the answer through
as `3jabuticaba` — and the API said `ok`, because a keystroke that lands is not a keystroke that was
understood.

A numbered dialog is only ever driven where `ApprovalSpec.choice` was **verified against a live
session** (claude alone). Everywhere else it is refused in a sentence naming what does work
(attach), because falling back to the bare confirm key is the defect.

---

## Switching the harness mode

The chip left of the recent-message button says which mode the session is in and advances to the
next one. `mode-spec.ts` (pure, server-side) holds the whole rule, **measured by driving a live
session** — claude 2.1.263: `shift+tab` (`BTab`) cycles `manual → accept edits → plan → auto`, and
each mode is matched on its **own name** because `manual`'s footer is the one that does not
advertise the cycle key.

- **It cycles, it does not pick.** No keystroke jumps to a named mode, so a menu of four would reach
  three of them by luck. The verb is "next mode", the chip says which one it is now, and both are
  true.
- **The mode is read from the FOOTER only** (`MODE_FOOTER_LINES`), for the same reason
  `attention-rules.ts` reads its markers there: this product is developed with this product, so a
  transcript quoting "plan mode on" is a certainty, not a risk.
- **The chip wears the mode's colour** (`modeStyle.ts`), on an **autonomy** gradient — manual
  neutral, plan blue, accept-edits orange, auto green. **None of them is the fault colour**: `auto`
  is how this product is normally used, and painting the ordinary state red is the cry-wolf that
  `withheldStyle.ts` and the connection pill's `stale` case both exist to avoid. An unknown id is
  neutral, never another mode's colour.
- **Every other harness is `null`** — a finding, not a gap. Nobody has driven one to see whether it
  has modes, what its footer says or which key moves it, and a guessed key sent into a live
  assistant is a keystroke nobody asked for.

---

## The composer

The model and mode labels shrink with ellipsis when a side panel narrows the composer, including
on desktop. The character count keeps its own space beside them.

User labels take precedence over automatic protocol titles (including Hermes); unnamed sessions
can still use the protocol title. Account switching in both the session menu and Metrics is absent
for harnesses without isolated login roots. OpenCode continues to report its usage limit without
offering a switch.

Messages delivered by the web composer keep their ordinary chat rendering even when the harness
wraps a long message in `pasted_content`. The server stores only SHA-256 fingerprints under
`<AGENTISTICS_DATA_DIR>/composer-messages/`, included in backups. These records have no ten-minute
expiry or fifty-send cap, survive server restarts, and follow the conversation when it is linked
or reopened. Matching compares the prose and image count because Claude may replace attachment
paths with `[Image #N]` markers. Unmatched harness pastes keep the expandable pasted-text block;
explicit pasted-text file attachments keep their attachment rendering. This changes display
metadata only; it does not change bracketed paste or any other harness input behavior. Older
messages whose in-memory fingerprints were already lost cannot be identified retroactively.

- **One voice control.** One microphone beside Send (dictation and audio are no longer two buttons).
  While recording, a "Vira: Texto / Áudio" switch says what the recording becomes and can be changed
  at any moment; the browser's live transcription is shown where there is one. **"+"** puts it in the
  draft (text joins the field; audio becomes a block) and **Send** sends it at once. The draft's audio
  blocks keep an order (drag, or ↑/↓), and the composer's Send sends all of them, the files and the
  text as one message (`voiceBlocks.ts`). Outside the origin chat a strip on top shows time and wave,
  with pause, stop (keeps it in that chat's draft) and "back"; the session row shows ● and the time,
  and other chats' microphones are off with the reason — one recording at a time.
  Pausing stops both the audio recorder and speech recognizer; queued results from that recognizer
  are ignored even after resume. Resume starts a fresh recognizer and preserves the captured words.
  Dialog answers keep **Send** and **+** visible, with the Text/Audio switch locked to Text and an
  explanation. Send uses the dialog's answer route with the transcribed words; + adds them to the field.
- **Voice recordings belong to the page, not the mounted composer.** `voiceController.ts` owns
  the microphone and writes one-second chunks to IndexedDB (`agentistics-voice`). Navigation keeps
  recording; returning to the origin restores its controls. A reload recovers interrupted recordings
  as unsent drafts. Ended sessions retain access to the clip, and recovery offers a known successor
  or a download when the origin disappears. Audio leaves the browser only after Send; local data is
  removed only on confirmed delivery or explicit discard. If browser storage fails, the warning
  explains that only the in-memory copy remains and must be sent before reload.
  Every recording owns its stream, recognizer, chunk sequence, writes and Web Lock through the
  final native `dataavailable`/`stop` events. Starting another clip during that flush cannot overwrite
  the previous clip or stop the new microphone. Leaving during the initial 250 ms arming gesture
  cancels that pending gesture and releases its microphone.
  Web Locks protect live recordings from recovery by another tab; browsers without them use a
  15-second heartbeat timeout. The 15-minute cap stops into a draft. The recording's trash button
  and Escape discard it, asking for confirmation after three seconds.
  Pure presentation contracts live in `voiceTypes.ts`; shared wave, tooltip and player UI live in
  `VoicePresentation.tsx`. `VoiceMessage.tsx` binds the app-wide indicators to the singleton
  controller, keeping the new voice views free of storage capability.
- **The SERVER may not deny the microphone to its own page.** The baseline security header said
  `Permissions-Policy: microphone=()`, which denies the document itself and not merely a third
  party, so dictation was dead on `localhost` too — where the secure context it needs is satisfied.
  Measured on `http://localhost:47292`: `isSecureContext` true, `allowsFeature('microphone')`
  FALSE, `SpeechRecognition.start()` answering `onerror: not-allowed`, which `dictationError` then
  reported as the browser having refused a permission the user was never asked for. It is
  `microphone=(self)`: same-origin only, and the browser's own prompt is still the consent gate.
  `dictationSupport` has a `blocked` state for it, because a reverse proxy in front of the server can
  send the same header and the button must name what is actually refusing.
- **A stale service worker carries stale HEADERS.** The PWA precache serves the whole document, and
  a cached response brings its `Permissions-Policy` with it — so the fix above appears not to work
  until the shell is replaced. `Ctrl+Shift+R`, or unregister the worker.
- **It does not lose focus mid-sentence.** The poll re-rendered the view under the field.
- **`Enter` sends on a hardware keyboard and BREAKS THE LINE on a phone.** `shift+enter` needs a
  shift key a software keyboard does not have, so on a touch layout the return key is the only way
  to write a second line; sending is the button beside the field. `TtyChat` already split this way.
- **`#` mentions another session** (`lib/sessionMention.ts`). `/` is the harness's command table
  and `@` an MCP server, so a third trigger got its own character. The picker lists the fleet minus
  this session, title matches first, and a pick writes a CHIP, `#«Title · 3f5f21a8»`, painted by the
  same mirror as the MCP references. The chip is self-contained — it carries its own short id, so it
  survives a reload or a paste with no side table — and a query may hold spaces (`#PROBE li`: a
  one-word query closed at the space and the next Enter sent the raw text). A query with a space is
  offered only while it matches, and one starting with a space (`# Title`) is a heading, not a
  search. **On send every chip becomes `«Title» (session 3f5f21a8)`**: a message STARTING with `#`
  is a memory note in Claude Code, so the harness must never see a raw `#` from a chip. It is a
  pointer only; context travels by Forward.
- **A prompt is refused while a dialog is open**, in words: a line typed into a permission prompt
  goes into that dialog's filter and the submit takes the highlighted option.
- The skills list is gone from the composer's overflow menu — the aside has a Skills tab of its own,
  and one list in two places is one list that drifts.

---

## The right aside

Files, Docs, Live, Gallery, Skills, Agents, Workflows, MCPs and PRs (`TabId` in
`ArtifactsAside.tsx`). Its bar **keeps what fits** and a grid holds the rest, rather than
overflowing.

**Workflows shows Dynamic Workflow runs as something HAPPENING.** They were readable before, but
only as history on the repo page, because the reader turned "has not reported back yet" into
`completed` — so a run in flight claimed to be over and there was nothing live to show. The state
is the pure `workflow-live.ts`, which ranks its evidence: the run's OWN end-of-run record (the only
source that can say `killed`), then the completion counts, then whether the session is alive
(three-valued — a caller that cannot see processes must not call a live run dead), then movement.
A launched run that stopped moving is `abandoned`, said in words. Measured across 17 real runs on
one machine, 4 had carried the wrong status. It polls only while a run is live.

**A run opens into its PHASES, and each agent into what it ran.** The agents are grouped under the
phase each ran in, in the run's own recorded order — a flat list is the run's shape flattened away,
and which agent ran in which phase is what somebody opens a run to see. The placement comes from
the run's own `workflowProgress` (`workflow-progress.ts`), which names each `agentId`'s label and
phase outright: **340 of 340 agent transcripts on one machine**. `workflow-match.ts` stays as the
fallback for a run that has not written a record yet, and `labelSource` says which of the two a
label came from, because a guess and a record look identical on screen. Opening an agent asks a
SECOND request for its prompt and every command it ran — the list reads every agent of every run
on each poll, and one 72-agent run is megabytes of shell.

**It does not reload from zero when it is closed and reopened.** Tabs seed from `asideCache`, so
skills, PRs and skill bodies survive a close — reopening used to re-fetch everything and stall.

**The Live feed's rows open again**: the step id had been dropped, so a row had nothing to resolve.
On mobile the open-file shortcut is a **17px icon in the action colour** — the touch target had
grown to 44px while the glyph stayed 11px in tertiary grey, which on a phone is an empty square. It
only appears when the file is still in the Files list: offering to open a deleted file is a button
whose only outcome is a refusal.

---

## On a phone

Full parity, not a subset — the aside, the metrics screen and the filters are all there.

- **`+ Filter`** replaces the config icon, the same control the desktop has, opening the filter
  sheet.
- **A `Sessions | Metrics` segmented control** puts `FleetOverview` on the phone: the cards two up,
  the activity calendar and the trend chart. (The per-assistant rows stack there — the desktop's
  fixed widths left 20px for the bar in a 300px pane.)
- **The aside slides**, mounted and translated rather than conditionally rendered, and wears the
  desktop's `FileText` icon with **no count**.
- **The magnifier button lives in the bar**, not floating over the conversation.

### Reaching it from a phone, and what that costs

The dashboard is served over plain HTTP by default, and on a phone that decides more than it looks
like it does. **Notifications, the service worker and installability all require a SECURE CONTEXT.**
Reached as `http://100.109.247.39:47292` — a Tailscale address, which is the usual way — the origin
is not one: `navigator.serviceWorker` is undefined, the app cannot really install, and the
notification permission can never be granted however many times it is asked for. That is a browser
rule, not a setting, and nothing in this product can substitute for it.

`tailscale serve` is the fix, because it hands out a real certificate for the machine's own name:

```bash
tailscale serve --bg 47292      # then open https://<machine>.<tailnet>.ts.net
```

**And on iOS the browser matters after that.** Every iOS browser is WebKit underneath, but only a web
app added to the Home Screen **from Safari** actually runs standalone — and only a standalone one is
given the Notification API at all. A shortcut added from Chrome opens inside Chrome and never will
be. So the order is: HTTPS first, then add it from Safari. Doing the second first lands in the same
place.

Settings → Notifications states whichever of these is in the way, one sentence each
(`supportFrom` in `lib/sessionNotifications.ts`), and withholds the permission button wherever
pressing it could not do anything — including when the permission is already `denied`, which the
browser will never re-prompt for.

### The document must not bounce here, and the keyboard must not strand it

The workspace is a fixed-height column whose conversation, list and aside each scroll inside
themselves — so a flick that runs off the end of one of them has nowhere to chain but the document,
which bounces the whole page (the header dragged out from under the status bar). And iOS scrolls
the page to bring the caret into view when the keyboard opens, which is the part that WORKS — the
composer riding up with it — but does not always undo it, so the composer and the fixed bar both
come back a little higher than they went. Both were reported together.

Both fixes are **non-structural**, and that is the point:

- `overscroll-behavior: none` on the document in this workspace (`html.ag-viewport-locked`), plus
  `contain` on every inner scroller. Paint-only: no box, no containing block, no unit changes.
- The scroll is **put back when the keyboard closes**. iOS keeps doing the caret scroll.

**Preventing the scroll structurally was tried twice and reverted.** `position: fixed` on the body
is the usual iOS scroll-lock recipe, and it also moves the initial containing block onto the SMALL
viewport — so every viewport unit and every `position: fixed` descendant in the tree starts
measuring against a different box. `100dvh` then overflowed the locked box and `#root`'s clip took
the foot of the column off the screen; sizing the shell to `visualViewport.height` instead ended it
above the floor with the bottom bar anchored to that edge. Three position reports in an hour, from
two different numbers and one wrong idea: **a layout that is correct must not be re-anchored to fix
a scroll.** `mobileViewport.ts` now measures one thing — is the keyboard up — and sizes nothing.

Every other page keeps the window as its scroller, deliberately: they are columns of cards that grow
past the fold.

---

## What the workspace shares with the cockpit

**One poller, many readers.** The cockpit and the web used to run separate polls and disagree about
how many sessions existed — four in one, three in the other. `GET /api/fleet/snapshot` serves the
RAW `SessionSnapshot` (`shared-snapshot.ts`), and `agentop session ls`, `agentop hooks context` and
the cockpit all read it when a server is up. A one-shot command never stamps the heartbeat.

Every `enabled` flag, verb label and refusal sentence arrives already decided from the server, which
resolves them through the same `sessionActions` the cockpit resolves every keypress against — the
web holds no rule of its own about what a session may take.

## Leader check-ins

Settings → Sessions → **Leader check-ins** saves the enabled state, interval and checklist used when each new leader’s agenda is created, including after handoffs. Existing agendas keep their per-session choices; autonomous mode and quiet-round rules still apply.

Scheduled rounds skip unchanged enabled inputs and retain their delivery fingerprint across
restarts and configuration edits. Session messages record their resolved recipient and
handback/block/question kind in the mirrored `comment` event; ordinary comments are ignored.
Board activity (including status, assignment and blocking events) also changes the fingerprint;
check-in reports are ignored to prevent feedback. Limits use budget and pace decision bands from
the reader, together with window reset and renewal identity, so usage changes within a band skip
while time-driven band changes remain visible. Manual and scheduled rounds share a per-leader
guard; manual requests wait for an active round before reading state and always run.
MCP configuration includes the leader's project directory and enabled harnesses. Only successful prompt delivery advances the
fingerprint and delivery time. While explicitly assigned workers remain live, the next round is
bounded by two hours after delivery, including after late reports; closed, exited and lost workers
do not sustain heartbeats.

### Injected notices and ended folder members

Role changes use the same collapsed system row as away and check-in notices. The producer prefixes
new notes with `[from agentistics · role]`; the classifier also recognizes the complete historical
role-change text, including a whole-message `pasted_content` wrapper. Merely mentioning
`[agentistics]` in a person's message does not make it a system event.

Session handbacks, blocks and questions show localized event labels and a muted sender title,
without the sidebar's leader prefix. Unknown senders show no raw id. Both chat surfaces resolve full
or unique short ids against the shared fleet and load its history for ended senders. Expanded notices
render the same Markdown as assistant messages, stripping nested `pasted_content` wrappers. Session
messages include a sender link and transcript time when available; the event kind appears once in
the collapsed line. Queued notices use the same collapsed system row. Only the person's queued
messages offer **Send now** and contribute to its count; sending still submits the whole harness queue.
Long unbroken links wrap inside an expanded notice.

The aside's view-options menu starts with a collapsed **Hidden folders** section and its count.
Expanding it reveals the existing Show controls. Expanded **Ended (N)** folder members use the rail
folder list's single-line identity (harness mark and title), while keeping opening, pinning, and the
session action menu, including reopening when the server offers it.

The pending vault-use card follows the shared vault watcher: it polls use requests only while the
vault is open. A 401/403 clears the card and parks polling until a lock-state transition restarts it;
the shared watcher continues checking vault state, so unlocking resumes requests. Unmounting or
locking cancels the timer and ignores any older in-flight result.

Active folder header totals count saved membership, including pinned members drawn in Pinned and
ended sessions whose history page has not loaded yet. Under filters, `shown/total` counts matching
resolved members over saved members (including nested folders). Folders inside Ended omit this
counter: the section already states how many it holds, and the folder name gets that space.

If the server is unreachable at first start, the retry screen explains that the first opening
after an update reads the whole history and can take a few minutes. The existing loader stays
visible while automatic retries continue.

Billing keeps each window’s percentage and renewal time on one line. A renewed window’s longer
explanation spans the full usage cell below its meter. On mobile, Settings sections snap one
complete tab at a time and the selected section scrolls into view. The statistics pull-tab stays
out of Settings so it cannot overlap the card.

The aside's crash-reopen banner uses its own available width to choose between a full label and
`Reopen N` (`Reabrir N`). The full sentence remains its title and accessible label. Closed-folder
headers reserve space for the complete leading icon and omit totals. Summary filters wrap as
indivisible units separated by spacing, so no punctuation is stranded at a line boundary.

The session row menu on desktop and mobile offers **Remove from list** (**Remover da lista**)
for terminal sessions, including external processes with a deleted working directory or a missing
conversation. Confirmation hides that row persistently in this machine's web list; it preserves
the transcript and leaves a running process running. **End session** (**Encerrar sessão**) is
also available for external rows with an observed PID. It ends only that PID and its descendants,
checks process identities before signalling, and escalates surviving processes through the existing
kill confirmation logic. Neither operation needs the working directory or conversation to exist.

The header leader meter reserves space for its reading so polling between numbers and no reading does not move adjacent actions. Attention uses a darker mix of existing theme tokens in light mode. Without a context reading, its details explain that estimates are pending and hide the comparison; handoff and reminder actions stay disabled until a reading arrives. The composer warning keeps the full current/cut count, while the meter shows the current count and its popover focuses on reply costs.

Ending a session keeps “Encerrando…” / “Ending…”, its title and the aside status visible for at
least 800 ms and until the fleet confirms it has left Active, whichever takes longer. Navigation
waits for both, and the ending view remains visible until the route change commits. The conversation
stays mounted with its composer hidden; a refused kill restores the draft immediately and each
refused attempt reports a toast, including repeated identical refusals.
