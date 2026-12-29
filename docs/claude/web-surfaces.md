# What each surface is called, idle sessions, accessibility magnifiers

> Moved verbatim from the former monolithic `CLAUDE.md` (index: `CLAUDE.md`). Read when: Touching the Sessions workspace, split view, `#` mentions, idle-session card, or `components/a11y/`.

## What each surface is CALLED

Four front doors, and a person saying "the sessions screen" has to land on exactly one of them.
These are the names to use in conversation, in commits and in comments; they are not
interchangeable.

- **the Sessions workspace** (the **Sessões area**) — the WEB one: `/sessions`, the aside with the fleet on the left and
  the centre holding either the overview (`FleetOverview`) or the open session's chat and terminal.
  When someone says "a interface de sessões", "a tela de sessões" or "the sessions view",
  this is it. **Desktop, it is a VS-Code-style floating-panel workspace** (the "floating panels"
  design, owner-approved 2026-09-27): the sessions list, the conversation, the bottom band (Claude Code /
  Shell / Studio / Contents) and the artifacts aside are each their OWN bordered, 10px-radius panel
  on the frame background — never one nested inside another. The 6px gap between two panels IS the
  resize handle for that boundary (`lib/panelLayout.ts`'s pure geometry, `PanelGap`/`PanelGapDots`
  in `components/sessions/PanelGap.tsx`, three dots at rest and an accent line on hover/drag),
  reusing each axis's EXISTING clamp/persistence exactly (`asideWidth.ts` for the list,
  `shellBand.ts`'s `resolveBandDrag`/`resolveBandHeight` for the band) — only the hit area and the
  visual moved into the gap. Where a horizontal gap meets a vertical one (the band's foot meeting
  the left list or the artifacts aside), a T-junction square hot zone drags both boundaries at once,
  each on its own axis. `Ctrl/Cmd+B` toggles the left list, `Ctrl/Cmd+Shift+B` the artifacts aside,
  `Ctrl/Cmd+'`/`` Ctrl/Cmd+` `` the bottom band (`lib/panelShortcuts.ts`) — mobile is untouched.
- **The app's navigation is AREAS, and `lib/appAreas.ts` is its single registry** (APP.AREAS,
  spec `docs/superpowers/specs/2026-10-17-app-areas.md`). `APP_AREAS` lists each area (Sessões,
  Agentask, Liderança, Uso, Métricas, Repositórios, Cofre, Ajustes) and its pages; `areaOfPath` is
  the one answer to "where am I", read by the desktop `AreaTree`, the Sessões `AreaRail` (60px of
  area icons beside the sessions list, with a "show tree" panel), `PageHeader` and the phone's
  `MobileAreaBar`. There is no Painel/Sessões switch any more: in the Sessões area the rail replaces
  it and the sessions list itself (`SessionsAside` + its collapsed `SessionsRail`) is unchanged.
- **the cockpit** — the TERMINAL one: `agentop`'s control center (`packages/tui/src/control`), whose
  own `sessions` tab draws the fleet. Never call the web one a cockpit; the ambiguity is the whole
  reason this list exists.
- **the VS Code extension** — `packages/vscode`, a client of `agentop server` and nothing more.
- **`agentop session …`** — the CLI verbs.

**The Sessions workspace can SPLIT: two sessions side by side, desktop only, never more**
(docs/superpowers/specs/2026-09-29-sessions-split-view-design.md). The second session is `?split=<id>`
(`lib/splitRoute.ts`, pure: every gesture's landing place), each side is a whole `SessionsPageBody`
wrapped in a `PaneFrame`, and **every store that assumed one open session keeps one state PER PANE**
(`lib/paneScope.ts`): `panelSlots`, `floatingPanels`, `artifactsStore`'s focus request, the shell-band
prefs and the `ag-gap-*` DOM ids. Hooks read the pane from context; an imperative call outside React
uses the ACTIVE pane, marked in each frame's capture phase. The main pane keeps every historical key
and id, so a browser that never splits sees nothing change. **A new store or DOM id that assumes "the
open session" must be pane-scoped the same way**, or the two sides will fight over it. One of each
global thing: the leave guard (on main, with both sessions' keys), the idle watch, the pressure
notification, and the right-edge report (rightmost pane).

The FLEET is what all four show: the live sessions plus the conversations that can be reopened. A
"session" is one conversation; the "fleet" is the set.

### Mentioning and forwarding in the conversation — see docs/sessions-web.md

- **`#` mentions a session, `@` is MCP, `/` is the harness's commands** — never overload one. A chip
  is `#«Title · shortId»` and carries its own id (`lib/sessionMention.ts`); **`expandSessionMentions`
  runs in `send()` so the harness never receives a raw `#` from a chip** (Claude Code reads a message
  opening with `#` as a memory note). A mention is a POINTER; content travels only by Forward.
- **Forward defaults to the target's DRAFT** (appended through `sessionScratch` under the target's
  `scratchKey`, never replacing), and "send now" is the existing `broadcast` verb — no second write
  path. The block carries the origin and nothing else (`lib/chatForward.ts`).
- **Selection mode is published to the header through `lib/chatSelection.ts`**, not threaded as
  props, and is keyed on `turnKey`, never on a turn's index (the conversation is a sliding window).
  `Esc` is checked before the composer's stop verb.
- **A reply is a LIST of quotes** (`replyQuote.ts`'s `addReply`/`orderReplies`/`quoteAll`): Reply
  ADDS, selection's `Reply (N)` adds all, and they go out in conversation order through
  `composeReply`'s blank-line rule. `sessionScratch.readReply` returns an array and still reads the
  old single-object shape.

### Idle sessions — the Sessions workspace's bell, review card and review modal

The idle RULE is pure and lives in `packages/core/src/idleSessions.ts` (`idleCandidates` /
`suggestGroup` / `defaultGroupFor` / `idleNotifyStep` / `freedBytes`) — a session is a candidate only when it is
`waiting` AND the user's own last message is older than `preferences.idleSessions.thresholdMin`
(a lower `pressureThresholdMin` under RAM pressure). `lastUserMessageAt` reaches a fleet row from
the EXACT conversation link only (`session-view.ts`'s `metricsOf`, reading the consolidate store's
`user_message_timestamps`) — never the harness-and-directory guess `claimResume` falls back to —
so a row with no exact link is never a candidate rather than one judged on a stranger's clock.
**The watch is off without host power** — `useIdleSessions`'s `enabled` is
`!pollUnsupported && !loading`. The `sessions.idle`
notification's `meta` is deliberately LANGUAGE-NEUTRAL (`count`, `names`, a plain `more` count and a
pre-formatted `freed` amount, never composed English/Portuguese) so a notification raised in one
language still reads correctly after the language toggle flips; `idleMoreSuffix` /
`idleFreedSentence` compose the two wording placeholders at render time.

**The offer is a CARD inside the sessions list, not a full-width banner.** The old
`IdleSessionsBanner` sat above the whole workspace body, where the header's own hanging tabs
("Filtros", the metrics percentage tab) covered its right end — the very edge its buttons were on.
`IdleReviewCard.tsx` renders instead as the first element of `SessionsAside.tsx` (right under the aside's tabs) —
which is mounted in TWO places (the desktop sidebar, from `App.tsx`, and the mobile "Sessions" tab,
from `SessionsPage.tsx` itself) that are the SAME component, so putting the card there covers both
surfaces with one change. `useIdleSessions` still runs exactly ONCE, in `SessionsPage`, which is the
one place that owns the fleet the feature judges; the card reads the small external store
`lib/idleReviewStore.ts` (a `useSyncExternalStore` module like `lib/notifications.ts`) that
`SessionsPage` publishes `{count, freedBytes, candidateKeys}` into on every candidates/modal change,
so the two mounts of `SessionsAside` never disagree despite each holding its own `useFleet()` poll.
Snooze and dismiss live in that store too, not as `SessionsPage` state — the card's own buttons
trigger them, and the desktop card is not a descendant of `SessionsPage` in `App.tsx`'s tree.
`bannerVisible` (`lib/idleExecution.ts`) gained an optional `candidateKeys`/`dismissedKeys` pair for
this: dismissing the card hides the CURRENT batch only, and a session outside the dismissed set
(one that was not part of the batch just dismissed) makes it visible again — never "silence idle
sessions forever" from one click. `dismissedKeys` persists in `sessionStorage` exactly like
`snoozedUntil` does (try/catch on every read and write; a corrupt or missing value reads as empty),
so a reload no longer brings the card back for the very batch just dismissed — it is pruned on every
publish to drop a key that has fallen out of the current candidate set, which keeps storage bounded
without changing `bannerVisible`'s answer. The review MODAL's two native `<select>`s (action, group) are now
the project's own `Select` (`pages/settings/primitives.tsx`), matching `DeliveryDetail.tsx`'s usage;
its popover is a `position: fixed; z-index: 1200` DESCENDANT of the modal's own `zIndex: 640`
overlay. The overlay DOES set `backdropFilter: 'blur(3px)'`, which — like `transform`/`filter` —
establishes a containing block for a `position: fixed` descendant, so the popover's coordinates
resolve against the OVERLAY's box rather than the true viewport; it still paints in the right place
only because the overlay is `inset: 0`, i.e. the full viewport, so the two boxes coincide. Shrinking
the overlay to less than full-viewport would break the popover's positioning (it measures
`window.innerHeight`/`innerWidth`), and 1200 already outranks everything else inside that one
stacking context regardless. The modal also
now shows a candidate's CURRENT user group inline (`groupOfSession`, `@agentistics/core`), and
`defaultGroupFor` (same module) prefers that group for the "File & end" suggestion ahead of
`suggestGroup`'s task/date rules — a session already filed by hand must not be re-suggested
somewhere else because its task happens to match a busier group.

## Accessibility magnifiers (`packages/web/src/components/a11y/`)

Lenses a low-vision user places over the dashboard. Full write-up in
[docs/accessibility-magnifiers.md](docs/accessibility-magnifiers.md); these are the invariants a
harness must not break.

- **The lens layer is a SIBLING of `#root`.** Each lens mirrors `#root`, so a layer inside it would
  clone itself forever. The recursion is structurally impossible, not guarded against — never move
  the container into the React tree.
- **The mirror is a PICTURE**: a `cloneNode` of `#root`, `inert` + `aria-hidden` +
  `pointer-events: none`, ids and names stripped. A live second copy would duplicate ids, focus and
  side effects, and a screen reader would hear the page twice. `cloneNode` drops scroll positions,
  form state and canvas pixels, so `reconcile` walks both trees in step and copies them. **A canvas
  that cannot be copied is CLEARED, never left stale** — an empty region the settings screen warned
  about is recoverable, a stale one that looks live is not.
- **The clone is offset by `-scroll` and stays `position: relative`.** The offset makes stage-local
  coordinates equal viewport coordinates, which all the geometry assumes; `relative` is the one
  position value that does NOT become a containing block for `position: fixed` descendants, so the
  cloned sidebar and modals still resolve against the stage.
- **`position: sticky` is moved with `transform`, NEVER with `position`.** Sticky is IN FLOW;
  changing it to `fixed`/`absolute` removes it and everything around it collapses. That shipped
  once and corrupted the mirror on every page, because this app's header is sticky everywhere. A
  transform is paint-only and cannot affect layout. Only WINDOW-scrolled stickies are moved at all —
  one inside an `overflow: auto` panel already reproduces correctly and is left alone.
- **A sticky copy's transform is MEASURED every scroll frame, never extrapolated** (`stickyOffset`,
  pure). The copy never engages inside the clone, so it paints at `flow − scroll` and the correction
  is `live − (flow − scroll)`. Carrying the last sync's correction forward by the scroll delta
  instead holds the copy still on screen: right while the element is STUCK, wrong the whole time it
  is not — an unstuck sticky flows with the page and its copy froze where the last sync left it. The
  live reads are shared across every lens by one cache `applyScroll` passes into each
  `setScroll`, or N lenses cost N forced layouts per frame instead of one.
- **Left click, wheel and hover go to the PAGE; right click goes to the LENS.** That is why a pinned
  lens is still reachable: right click opens its menu in every pin state, which is where unpin and
  remove live. Pinned means immovable, not unreachable.
- **A pinned lens is revealed by the KEYBOARD and never by the pointer** (`lensInteractive`, pure).
  Every pointer path selects, so revealing on SELECTION meant the one gesture a mouse has for
  reaching a pinned lens's menu also gave back its drag handle — the next drag moved a lens pinned
  precisely so it would stop moving. `Tab`/`Ctrl+Shift+M` keep their reveal, because keyboard is the
  only way a pinned lens is reachable at all. The reveal follows the SOURCE of the selection
  (`A11yState.selectedVia`), never the selection itself.
- **Interaction is forwarded by COORDINATE** (`lensPointToPage`, the exact inverse of the rendering
  geometry), never by making the clone live. The probe that finds the target must make the WHOLE
  magnifier layer transparent to hit-testing first — with two lenses stacked, hiding only the top
  one hands the click to the one beneath it.
- **`sourceRect` has two anchors and they are not interchangeable.** `'pan'` for a PLACED lens: the
  region pans proportionally to the lens's position, which is what makes the page's outer band
  reachable (a centred region plus an on-screen-clamped lens leaves a ~150px dead band at 4×); it
  agrees exactly with the old centred rule at the viewport's centre. `'cursor'` for the FOLLOW lens:
  centred on the pointer and NOT clamped, because its position IS the pointer and a pointer must
  show what is under it or aiming becomes impossible. The clamp is gone on purpose: this lens is
  never kept on screen, so sliding the region back inside the viewport while its frame stayed
  half-off painted the page's outer band where nobody can see it — the same dead band `'pan'`
  removes, reached by a different route.
- **There is no cap on the number of lenses** — the cost is bounded by `mirrorSchedule.ts` instead:
  two re-clones per frame, least-recently-synced first, off-screen never, with a backoff when a
  measured cycle overruns. Twenty lenses cost ten frames, not one frame of twenty clones.
- **The magnifier settings live in the machine's own preferences file** (`a11y-prefs.ts` is the single place that reads and writes them).
- **A PUT replaces the whole `accessibility` value** so the last lens of a page can be deleted, and
  that rests on `writePreferences` staying a shallow merge across preference KEYS. Pinned by
  `a11y-persistence.test.ts`.
- **Saving is armed only by a genuinely successful load.** Treating a refused load as an empty document once armed a save that replaced the stored lenses with defaults.
- The border is always `var(--anthropic-orange)`, in every state and both themes. There is no colour
  option, and the settings screen says so rather than leaving a missing picker to read as an
  oversight.
