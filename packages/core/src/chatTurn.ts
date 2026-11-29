/**
 * chatTurn.ts — what ONE turn of a conversation is, whatever harness wrote it.
 *
 * It lived inside `chat-tail.ts`, the CLAUDE transcript reader, for as long as Claude was the only
 * harness whose conversation could be read at all, then in `server/sessions/chat-turn.ts` once every
 * reader in `harness-transcript.ts` produced it. It is in core now (engine-api 1.9, `HarnessChat`)
 * because the ENGINE's chat channel produces it too: the host and the engine must agree on one shape,
 * and a second harness — or a second package — importing the first one's module to learn what a turn
 * is would make that module the thing the others are defined against rather than one of them.
 *
 * Nothing here is Claude-specific. Where a field only ever applies to one harness that is said on
 * the field, not enforced by which module owns it. `@agentistics/engine-api` re-declares it
 * structurally (`EngineChatTurn`); `engine-api-mirrors.test.ts` keeps the two EQUAL.
 */

/** Why a background task is over without a `<task-notification>` (`done` = absent). */
export type ChatTaskEnd = 'done' | 'stopped' | 'never-started' | 'session-ended'

export interface ChatTurn {
  /**
   * When the transcript recorded this turn, ISO.
   *
   * Optional because an older transcript may not carry one, and a turn with no time is shown
   * without one rather than given a made-up "now" — a feed whose ordering is the whole point cannot
   * afford an invented timestamp.
   */
  at?: string
  role: 'user' | 'assistant'
  text: string
  /** The web composer delivered this user turn; unlike an external paste, unwrap it. */
  composer?: boolean
  /**
   * J.7: the Agentiskills (pack ids) the person attached to this user turn as chips. The host strips the one load
   * line it typed in front of the message and states the ids here instead, so the bubble shows read-only chips.
   * Ids only — never a pack's text.
   */
  packs?: string[]
  /**
   * The tools this turn INVOKED, with the first line of each call's own input.
   *
   * The chat view renders these as the actions the assistant took, the way the terminal shows
   * `Running 1 shell command…` with the command under it. Without them a conversation reads as
   * the assistant talking to itself between long silences, when what happened in the silence is
   * most of the work.
   */
  tools?: Array<{
    /**
     * The tool's name AS THE HARNESS CALLED IT — `run_command`, not `Bash`.
     *
     * A conversation is a record of what happened, and agy did not run a tool called `Bash`.
     * Rendering the shared vocabulary here put Claude Code's tool names in an Antigravity session's
     * bubbles, which is a false statement about what that session did — reported exactly that way,
     * and visible in the result itself: `Bash`, `Read` and `Grep` stood next to `manage_task` and
     * `schedule`, agy's own names, which nothing maps. Half a translation reads as a bug even when
     * the reader does not know which half is wrong.
     */
    name: string
    /**
     * The same tool under the SHARED vocabulary (`canonicalTool`), present only where it differs.
     *
     * `harness-activity.ts` maps every harness's names onto Claude's because that is what every
     * chart and filter is written against — a METRIC has to compare harnesses, so it cannot have
     * one of them calling it `Bash` and another `run_command`. Selection is that same question:
     * `sessionArtifacts.ts` picks the file-writing tools out of a turn, and its set is Claude's
     * names.
     *
     * So the two readings are carried apart rather than one being made to serve both. DISPLAY reads
     * `name`; anything SELECTING or COUNTING reads `canonical ?? name`. Absent on every Claude turn,
     * where the harness's own name already is the shared one.
     */
    canonical?: string
    /** The harness explicitly reported that this call failed; absent when unknown. */
    failed?: boolean
    detail?: string
    /**
     * For a SHELL call, the paths that command writes — read by the pure `shell-writes.ts`.
     *
     * `detail` is only the command's first LINE, which is where the artifacts panel went blind: a
     * session that writes through heredocs showed 263 shell calls and no files. The paths are
     * computed here rather than by shipping whole multi-line commands to the browser, which is a
     * chat bubble's worth of shell script per turn.
     */
    writes?: string[]
    /**
     * The command wrote through something that cannot be read off the command line — an interpreter
     * fed a program on stdin. The panel says so rather than claiming nothing was written.
     */
    opaqueWrite?: boolean
    /**
     * The harness's own `tool_use` id for this call — the EXACT key `/api/fleet/step` opens it with.
     *
     * The Live feed's rows expand into the command that ran and what it printed, and the pairing is
     * this id against the `tool_result` that names it — never a position, which is the mistake
     * `workflow-match.ts` exists to have fixed once. A row with no `ref` draws no chevron and does
     * not open, which is the honest half of the same rule.
     *
     * It has been lost once already, and silently: it shipped in #368, and a merge that took the
     * restructured `chat-tail.ts` wholesale dropped it while the route and the UI both survived —
     * so the feature was in production, complete, and unreachable, because nothing on any row could
     * be clicked. Measured on a live session afterwards: 257 tool calls, zero with a ref.
     */
    ref?: string
    /**
     * What the call PRINTED, when the source carries it inline — an ACP `tool_call_update`'s
     * `rawOutput.output` / text `content` (opencode, kimi, gemini, copilot). TRIMMED by the source to
     * its tail (`TOOL_OUTPUT_MAX`) with a leading `…` when cut, so a build log never rides a chat
     * delta whole. The chat row shows it collapsed, opened on demand. Absent = the source said
     * nothing about the output (not "it printed nothing").
     */
    output?: string
  }>
  /**
   * The assistant's extended thinking, when the transcript carries it.
   *
   * Kept apart from `text` rather than concatenated: it is reasoning, not an answer, and the UI
   * shows it collapsed. Merging the two would put paragraphs of deliberation above every reply
   * with nothing marking where one ends.
   */
  thinking?: string
  /**
   * This is not something the assistant SAID — it is a synthesized note that a tool call has been
   * written to the transcript and no text has followed it yet, which is exactly the window where a
   * session is visibly busy and the pane would otherwise show nothing (or a stale turn from before
   * the tool call). Rendered dim, like every other status line in this pane, never in the role
   * colours — it is not a message either side wrote.
   */
  pending?: boolean
  /**
   * A background TASK this turn started, by the label the assistant gave it.
   *
   * Rendered as a status line and never as a message: nobody said it. `running` is true while no
   * `<task-notification>` has come back for it yet — which is what makes a watcher visible WHILE
   * it is the thing you are waiting on, rather than only once it is over.
   */
  task?: { label: string; running: boolean; ended?: ChatTaskEnd }
  /**
   * This entry sat under the `user` role and NO PERSON WROTE IT — a background task reporting
   * back, an injected reminder, a `!` command's stdout. The value is a short phrase naming which,
   * never the body: a `<system-reminder>` can be the whole of CLAUDE.md.
   *
   * It is a turn rather than a drop so the conversation stays legible — an assistant reply with
   * nothing above it reads as the assistant talking to itself — and it is rendered unattributed,
   * like `pending`, because the one thing it may never do is appear over the user's avatar. See
   * `chat-envelope.ts` for the measured list and why two of those envelopes are the person's.
   */
  system?: string
  /**
   * WHICH thing the note is about, where its body named one — a skill's invocation name today.
   *
   * `system` names a KIND, which is all the chip could ever say, so clicking one opened the aside
   * tab and left the reader hunting the list for the row that was actually used. The identity was
   * in the body and was thrown away with it. Absent whenever the body names nothing resolvable:
   * the chip then behaves exactly as it always has, and a guessed reference would match no row.
   */
  systemRef?: string
  /**
   * The real files behind THIS turn's `[Image #N]` markers, in order — resolved on THIS machine,
   * through the harness's own companion entry (`attachment-companion.ts`), Claude only.
   *
   * Present only when the companion accounts for the turn's markers EXACTLY; absent otherwise,
   * which leaves the browser's own chip-vs-thumbnail fallback (`resolveMarkerPaths`) to decide —
   * so an older turn, or one whose companion did not survive a read window, still gets whatever
   * that heuristic can prove. Never partial: a turn this could not resolve for carries no field at
   * all rather than an incomplete list, the same all-or-nothing rule the browser's own rule keeps.
   */
  imagePaths?: string[]
  /**
   * A `!` command the PERSON ran in Claude Code's bash mode, paired with what it printed — see
   * `bash-mode.ts`. `text` is then the `!line` exactly as typed, which is also what the composer's
   * echo holds, so the "delivered — not read yet" bubble reconciles against it. Claude, codex and gemini
   * (P-24); the last two carry one merged stream as `stdout`.
   */
  shell?: ShellRun
}

/** What the chat carries for one executed `!` command. */
export interface ShellRun {
  /** The command line exactly as the person ran it, without the `!`. */
  command: string
  /** One line naming what it did — `commandSummary`'s rule, so a `cd x && y` reads as `y`. */
  summary: string
  /**
   * The output has been written to the transcript. `false` only on the NEWEST entry of the file,
   * where the command is still running; an older input with no output is simply not known to have
   * printed anything, and says nothing either way (`output` absent, `running` false).
   */
  running: boolean
  output?: ShellOutput
}

export interface ShellOutput {
  stdout: string
  stderr: string
  /** Either stream was cut to its last `MAX_SHELL_OUTPUT` characters. */
  truncated?: boolean
}
