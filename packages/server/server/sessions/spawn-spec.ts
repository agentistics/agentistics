/**
 * spawn-spec.ts — PURE. What argv each harness needs to start an interactive session.
 *
 * A `Record<HarnessId, …>`, never an array: TypeScript accepts an array literal with a member
 * missing, and CLAUDE.md records five surfaces that silently lost a harness exactly that way. A
 * harness whose entry is `null` is not spawnable by us yet, and every caller must therefore refuse
 * it by name rather than offering a verb that fails.
 *
 * EVERY flag below was read from that tool's own `--help` — claude, codex and kimi on 2026-08-12,
 * gemini, copilot and antigravity on 2026-08-13. A flag that could not be verified is absent, not
 * guessed.
 *
 * MODELS follow the same rule, and it took a second pass to get right. The suggestions used to be
 * "the ids this machine has actually run", read from the local session store — which is not the
 * same question. What a harness REPORTS a conversation ran under and what its `--model` flag
 * ACCEPTS are different strings, and shipping the first as the second is how the picker came to
 * offer values the CLI refuses. Measured 2026-09-02, on the versions named below: of copilot's
 * three shipped ids only `auto` was accepted (`claude-sonnet-4.6` and `gpt-5.3-codex` both came
 * back `Model "…" from --model flag is not available.`, and so did `gpt-5.4`, copilot's OWN help
 * example); of gemini's three, `gemini-2.5-pro` is refused by the API outright; and agy's single
 * `gemini-3.6-flash` — the technical id `antigravity-protobuf.ts` decodes out of the conversation
 * DB — is not a value `--model` takes at all, its own `agy models` listing only ever naming the
 * effort-suffixed `gemini-3.6-flash-high|medium|low`.
 *
 * So: A VALUE APPEARS HERE ONLY IF THE CLI ITSELF NAMES IT — in `--help`, in a listing subcommand,
 * or by answering with it when driven. A harness whose CLI publishes no list gets an EMPTY list and
 * a sentence saying why, which makes the picker ABSENT rather than wrong; a plausible id sourced
 * from anywhere else is a guess, and a guess here fails after the session has already started.
 * The lists stay a convenience and never a validation set (`planSpawn` does not check membership):
 * every one of these CLIs also accepts a full model name, and several of them scope what is
 * available to the signed-in account, so refusing an unlisted value would reject valid input.
 *
 * DEFAULTS (`defaultModel` / `defaultEffort`) FOLLOW THE SAME RULE AND ARE, TODAY, ALL ABSENT.
 *
 * A wizard that says "the assistant's default" names a thing without saying what it is, so the
 * fields exist to say "Default (sonnet)" wherever the CLI publishes the answer. Measured
 * 2026-09-04 on the versions below, NONE of the six does — and in four of the six the absence is
 * EVIDENCE rather than an omission, because those help formatters print a default wherever one
 * exists and print none here:
 *
 * - claude 2.1.261 — `claude --help`. `--model` documents the aliases and a full name; `--effort`
 *   documents `(low, medium, high, xhigh, max)`. Commander prints `(default: …)` on eight other
 *   options in the same output and on neither of these two.
 * - codex-cli 0.113.0 — `codex --help`, `codex exec --help`. `-m, --model <MODEL>` names no value.
 *   This help prints no `[default …]` anywhere, so its silence proves nothing either way; it
 *   simply does not publish one.
 * - gemini 0.55.1 — `gemini --help`. yargs prints `[default: false]` on six other options;
 *   `-m, --model  Model  [string]` carries none.
 * - copilot 1.0.82 — `copilot --help`, `copilot help config`. That config page writes "defaults
 *   to …" 37 times; the `model` key is not one of them. `--help` names `auto` as something you MAY
 *   pass, which is not the same as what happens when you pass nothing.
 * - antigravity 1.1.25 — `agy --help`, `agy models`. The help prints `(default …)` on three other
 *   flags and none on `--model` or `--effort`; `agy models` marks no row as current.
 * - kimi 0.38.0 — `kimi --help`. `--model` says "Defaults to default_model in config.toml", which
 *   names a KEY, not a value. `kimi provider list` does print a resolved default, but it is THIS
 *   MACHINE's configuration rather than the CLI's — a per-machine answer cannot live in a pure
 *   static table, and it is the user's own setting, not something the tool publishes.
 *
 * So every entry below omits both fields, and the wizard keeps its honest wording. The day one of
 * these CLIs prints its default, add it HERE with the command in a comment — never anywhere else.
 */

import { isCanonicalMode, type CanonicalMode, type HarnessId } from '@agentistics/core'
import { HARNESS_PROCESS_TRANSCRIPTS, HARNESS_SESSION_SOURCES } from './harness-session-file'
import { prependContext } from './agentistics-context'
import { ISOLATION_ENV } from '../account-isolation'
import { isManagedAccountRoot } from '../default-claude-root'
import { AGENTISTICS_DATA_DIR } from '../config'
import type { InitialPrompt, SpawnRequest, SpawnPlanResult, SpawnSpec } from './types'

/** A canonical UUID. Local so this module stays free of the server's git helpers. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const SPAWN_SPECS: Record<HarnessId, SpawnSpec | null> = {
  // `Usage: claude [options] [command] [prompt]` / `Arguments: prompt  Your prompt`
  claude: {
    bin: 'claude',
    prompt: { kind: 'positional' },
    modelFlag: '--model',
    // `--help`: "Provide an alias for the latest model (e.g. 'fable', 'opus', or 'sonnet') or a
    // model's full name (e.g. 'claude-fable-5')" — an "e.g.", so the three it prints are examples
    // and NOT the set. VERIFIED 2026-09-02 against claude 2.1.259 by driving the CLI: `claude
    // --model <alias> -p ok` is accepted for fable / opus / sonnet / HAIKU, and `claude -p "/model
    // <alias>"` answers `Set model to \`Fable 5.1\` | \`Opus 5\` | \`Sonnet 5\` | \`Haiku 4.5\``
    // for the same four. `haiku` was missing here purely because `--help` did not happen to name
    // it in its example.
    //
    // `mythos` is deliberately ABSENT although the binary's own ANTHROPIC_TIER_NAMES lists it:
    // both front doors reject it on this version (`[claude-code:unrecognized_model] {"model":
    // "mythos"}` / `Model 'mythos' not found`). That regex is a "does this look Anthropic" test,
    // not the catalog — the catalog is what answers, so the catalog is what was asked.
    // 2026-12-04, claude 2.1.332: the aliases plus every full id `initialize` announces.
    modelSuggestions: [
      'fable', 'opus', 'sonnet', 'haiku',
      'claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5',
      'claude-fable-5-1', 'claude-haiku-4-5-20251001', 'claude-sonnet-5', 'claude-opus-5',
      'claude-fable-5', 'claude-opus-4-8', 'claude-opus-4-7', 'claude-opus-4-6',
      'claude-sonnet-4-6',
    ],
    effortFlag: '--effort',
    // "Effort level for the current session (low, medium, high, xhigh, max)"
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    // MODE.EVERYWHERE — `claude --help` 2.1.296: `--permission-mode <mode>  (choices: "acceptEdits", "auto",
    // "bypassPermissions", "manual", "dontAsk", "plan")` and `--dangerously-skip-permissions  Bypass all
    // permission checks`.
    // MODE.NOQ (claude 2.1.310, 2026-10-24) — `--allow-dangerously-skip-permissions  Enable bypassing all
    // permission checks as an option, without it being enabled by default`. It turns NOTHING on: it only puts
    // "bypass permissions" into the shift+tab cycle, which is the one way the chip's menu can reach "no
    // questions" after the start. `mode-spec.ts` now names that mode, so the chip never cycles into one it
    // cannot read.
    startupArgs: ['--allow-dangerously-skip-permissions'],
    modeArgs: {
      'accept-edits': ['--permission-mode', 'acceptEdits'],
      plan: ['--permission-mode', 'plan'],
      'no-questions': ['--dangerously-skip-permissions'],
    },
    // `-r, --resume [value]  Resume a conversation by session ID`
    resume: id => ['--resume', id],
    // `--session-id <uuid>  Use a specific session ID for the conversation (must be a valid UUID)`.
    // VERIFIED 2026-08-14 against claude 2.1.x: `claude --session-id <uuid> -p …` in `/tmp/sid-probe`
    // wrote `~/.claude/projects/-tmp-sid-probe/<uuid>.jsonl` — the same id the adapter reads back as
    // `SessionMeta.session_id`, which is the only thing that makes the record worth keeping.
    assignId: id => ['--session-id', id],
    // `--append-system-prompt <prompt>  Append a system prompt to the default system prompt` (claude
    // 2.1.293). VERIFIED LIVE 2026-10-07: `claude -p --append-system-prompt "secret word is X"` answered X.
    context: { kind: 'args', args: text => ['--append-system-prompt', text] },
  },

  // `Usage: codex [OPTIONS] [PROMPT]` / `[PROMPT]  Optional user prompt to start the session`
  // 0.161.0: app-server ThreadStartParams.config.model_reasoning_effort / TurnStartParams.effort.
  // `model/list` publishes the supported values below (2026-10-09); low verified by a real turn.
  codex: {
    bin: 'codex',
    // `codex --help` (0.161.0): `--no-daemon Run without the shared background server`. This
    // avoids the daemon feature-settings negotiation that blocks every first message; it is scoped
    // to this managed process and does not alter ~/.codex/config.toml or other Codex clients.
    // codex-cli 0.155.1 has no such flag: pass it only when the installed binary's help confirms it.
    startupArgs: ['--no-daemon'],
    prompt: { kind: 'positional' },
    modelFlag: '--model', // `-m, --model <MODEL>`
    // EMPTY, checked 2026-09-02 against codex-cli 0.113.0: `--help` prints "Model the agent should
    // use" and no values, and no subcommand lists any (`codex --help` has no `models`; `debug` only
    // has `app-server`). The binary does carry a bundled catalog, and it is exactly the wrong thing
    // to copy: each row is gated by an `available_in_plans` array, and the account here answers
    // `{"detail":"The '…' model is not supported when using Codex with a ChatGPT account."}` — so a
    // list lifted from it would offer models this user cannot run. Nothing to name honestly.
    // `model/list` (codex-cli 0.161.0), the visible rows.
    modelSuggestions: [
      'gpt-6.1-terra', 'gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-sol',
      'gpt-6-luna', 'gpt-5.6-luna',
    ],
    effortArgs: effort => ['-c', `model_reasoning_effort=${JSON.stringify(effort)}`],
    efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
    // MODE.EVERYWHERE — `codex --help` 0.161.0: `-s, --sandbox <read-only|workspace-write|danger-full-access>`,
    // `-a, --ask-for-approval <untrusted|on-request|never>`, `--dangerously-bypass-approvals-and-sandbox  Skip all
    // confirmation prompts and execute commands without sandboxing`. NO plan: the TUI has no flag for its
    // collaboration mode — only the app-server protocol sets it (`thread/settings/update`), so plan runs structured.
    modeArgs: {
      'accept-edits': ['--sandbox', 'workspace-write', '--ask-for-approval', 'on-request'],
      'no-questions': ['--dangerously-bypass-approvals-and-sandbox'],
    },
    // A SUBCOMMAND, not a flag: `codex resume [OPTIONS] [SESSION_ID] [PROMPT]`, whose argument is
    // documented as "Conversation/session id (UUID) or thread name".
    resume: id => ['resume', id],
    // `-c, --config <key=value>` overrides config.toml; `developer_instructions` is a key of codex
    // 0.160.1's own config schema (present in the binary) that ADDS a developer message without
    // replacing the base instructions. The value is TOML, and JSON.stringify yields a valid TOML
    // basic string. Flag accepted and request sent on 2026-10-07; the answer could not be observed
    // (this machine's codex auth returns 401), so the live proof is still owed.
    context: { kind: 'args', args: text => ['-c', `developer_instructions=${JSON.stringify(text)}`] },
  },

  // Kimi's only prompt flag is `-p, --prompt <prompt>  Run one prompt non-interactively and print
  // the response.` — that exits, leaving nothing to attach to. So the prompt is TYPED IN instead.
  kimi: {
    bin: 'kimi',
    prompt: { kind: 'send-keys' },
    modelFlag: '--model', // `-m, --model <model>`
    // MODE.EVERYWHERE — `kimi --help` 2.1.1: `-y, --yolo  Start in Ask When Needed mode: routine edits and commands
    // run automatically; risky actions, questions, and plans still ask`, `--auto  Start in Never Ask mode`,
    // `--plan  Start in plan mode`. kimi's own names cross over: its ACP `auto` is this `--yolo`, its ACP `yolo`
    // this `--auto` (the descriptions are what match, see acp-structured.ts in the engine).
    modeArgs: {
      'accept-edits': ['--yolo'],
      plan: ['--plan'],
      'no-questions': ['--auto'],
    },
    // EMPTY, and this one could not be otherwise. kimi 0.38.0's `--help` says "LLM model ALIAS to
    // use for this invocation. Defaults to default_model in config.toml" — the accepted values are
    // aliases the USER defined, in their own provider registry, so they are a property of the
    // machine and not of the CLI. `kimi provider list` prints them for whoever is asking (here:
    // one provider, `Default model: ollama-local/qwen2.5-3b-instruct`); there is no list to ship.
    modelSuggestions: [],
    // `-S, --session [id]  Resume a session. With ID: resume that session.` kimi 2.1.1 takes the id AS ITS DIRECTORY
    // NAMES IT — `session_<uuid>`: `-S <bare-uuid>` answers `Session "…" not found` (measured 2026-10-09, the
    // same conversation resumed with the prefix). The store and this product key on the bare uuid
    // (`adapters/kimi.ts`), so the prefix is added here, once, and an id that already has it is left alone.
    resume: id => ['-S', id.startsWith('session_') ? id : `session_${id}`],
    // NO invisible channel on kimi 2.1.1 (RE-VERIFIED 2026-10-09; it was `--agent-file` on 0.38–0.41, and that
    // flag is GONE from the interactive TUI): `kimi --agent-file <f>` still parses the file and `kimi --agent-file
    // <f> -p "…"` still selects it (wire `profile.bind` → profileName from the file, the marker reaches the
    // model's system prompt), but the INTERACTIVE session — which creates itself lazily on the first message —
    // binds the default profile (`profileName: "agent"`) and the file's text never reaches the model. Measured
    // twice in a trusted folder, same file, same throwaway KIMI_CODE_HOME, against a mock model that logged the
    // request. Keeping the flag would deliver NOTHING and report `contextVia: 'files'`, which is the worst
    // answer, so kimi takes the fenced first message with the header (the gemini/antigravity route). `--agent`
    // only names profiles discovered from the USER's agents dir, which this product must not write. Under
    // `kimi acp` there is no channel either (`structured/acp-structured.ts` cites the measurement).
  },

  // `-i, --prompt-interactive  Execute the provided prompt and continue in interactive mode`.
  // Preferred over the positional `query` (which also stays interactive) because it says so in its
  // own name — a positional that silently becomes headless on a future release is a trap, and this
  // flag cannot.
  gemini: {
    bin: 'gemini',
    prompt: { kind: 'flag', flag: '--prompt-interactive' },
    // NO invisible channel (checked against gemini 0.55, 2026-10-08, live): no system-prompt flag; `GEMINI_SYSTEM_MD`
    // would REPLACE the whole system prompt; `GEMINI_CLI_SYSTEM_SETTINGS_PATH` is refused unless the file's directory
    // is root-owned ("Parent directory is insecure"); `--include-directories` loads no GEMINI.md unless the setting
    // `loadMemoryFromIncludeDirectories` (default false) is on, and the only places that setting can live are the
    // user's ~/.gemini or the project. So the fenced block rides the first message.
    modelFlag: '--model', // `-m, --model  Model  [string]`
    // MODE.EVERYWHERE — `gemini --help` 0.63.0: `--approval-mode  default (prompt for approval), auto_edit
    // (auto-approve edit tools), yolo (auto-approve all tools), plan (read-only mode)`.
    modeArgs: {
      'accept-edits': ['--approval-mode', 'auto_edit'],
      plan: ['--approval-mode', 'plan'],
      'no-questions': ['--approval-mode', 'yolo'],
    },
    // EMPTY as of 2026-09-02, checked against gemini 0.55.1. `--help` prints "Model  [string]" and
    // no values; the CLI has `--list-extensions` and `--list-sessions` but nothing that lists
    // models, and no `models` subcommand. The string is forwarded VERBATIM to the Google API, which
    // is the only thing that validates it — `gemini -m zzz-nope -p ok` fails with a 404
    // `ModelNotFoundError: models/zzz-nope is not found`, from the API and not from gemini.
    //
    // The three ids that used to sit here came from this machine's session store, and one of them
    // had already died: `gemini -m gemini-2.5-pro -p ok` answers "This model models/gemini-2.5-pro
    // is no longer available to new users." A list nothing local can check goes stale silently, so
    // there is none — the picker is absent instead of confidently wrong.
    modelSuggestions: [],
    // No effort flag exists.
    //
    // `--session-id  Start a new session with a manually provided UUID` — VERIFIED LIVE 2026-10-09
    // (gemini 0.63.0, throwaway HOME): `gemini --session-id <uuid> -p …` wrote
    // `tmp/<project>/chats/session-<ts>-<uuid8>.jsonl` whose header line is `{"sessionId":"<uuid>",…}`
    // — the very uuid passed, and its first eight characters are the file name's suffix. The adapter
    // still keys the STORE by the synthetic `${project}/${file}` (the files had no id of their own
    // when it was written, and re-keying would duplicate every stored session), so the assigned UUID
    // is bridged to it by `SessionMeta.native_session_id` (the header's `sessionId`), not by changing
    // either key — see `conversations.ts`'s `findConversation` and `harness-transcript.ts`'s
    // `resolveGeminiTranscript`.
    assignId: id => ['--session-id', id],
    // `-r, --resume` is documented as "latest | index", but the CLI's own refusal text says
    // "use --resume {number}, --resume {uuid}, or --resume latest", and that was VERIFIED the same
    // day: `--resume <uuid>` reopened the conversation (the model recalled the earlier turn, one chat
    // file, no new session), while an unknown uuid answered `Error resuming session: Invalid session
    // identifier` and wrote nothing. The uuid form is used rather than mapping the id to the index
    // `--list-sessions` prints, because that index is relative to the project and SHIFTS whenever
    // another session is born between the listing and the launch — it would reopen a neighbour.
    // Only a UUID is acceptable (`resumeIdOk`): an old synthetic `${project}/${file}` id names no
    // conversation the CLI can open, and passing it would fall through to the CLI's own error on a
    // pane nobody is watching.
    resume: id => ['--resume', id],
    resumeIdOk: id => UUID_RE.test(id),
  },

  // `-p, --prompt <text>  Execute a prompt in non-interactive mode (exits after completion)` — the
  // same trap kimi has, so the prompt is TYPED IN instead of passed. There is no interactive prompt
  // flag to use in its place.
  copilot: {
    bin: 'copilot',
    prompt: { kind: 'send-keys' },
    modelFlag: '--model', // `--model <model>  Set the AI model to use (use 'auto' to let Copilot pick)`
    // MODE.EVERYWHERE — `copilot --help` 1.0.95: `--allow-tool [<tools>...]  will not prompt for permission` with
    // the example "Allow all file editing: --allow-tool='write'", `--plan  Start in plan mode`, `--autopilot  Start
    // in autopilot mode` (its ACP mode "Autonomous … without user interaction" — the same one structured uses).
    // Autopilot alone is a MODE, not a permission grant (its help says nothing of prompts), so "no questions" also
    // carries `--allow-all` ("Enable all permissions", = --allow-all-tools --allow-all-paths --allow-all-urls).
    modeArgs: {
      'accept-edits': ['--allow-tool=write'],
      plan: ['--plan'],
      'no-questions': ['--autopilot', '--allow-all'],
    },
    // `auto` and nothing else, and copilot 1.0.80 is the case that proves the rule. It is the one
    // value its own `--model` help NAMES, and running it works: `copilot --model auto -p … ` ran
    // the turn. Every other id was REFUSED on this account, instantly and locally, by the CLI's own
    // check — `claude-sonnet-4.6` and `gpt-5.3-codex` (both previously shipped here) and, tellingly,
    // `gpt-5.4`, the model copilot's OWN `--help` examples tell you to start with:
    //   Error: Model "gpt-5.4" from --model flag is not available.
    // So the real list is served by GitHub per ACCOUNT and is printed by no command (`copilot
    // --help` has no `models`; the completion script enumerates flags, not values; nothing under
    // ~/.copilot caches it). Its own documentation is not a safe source for it — only `auto` is.
    modelSuggestions: ['auto'],
    // `--session-id <id>  Resume an existing session or task by id` — used in preference to
    // `-r, --resume[=value]`, whose `[=value]` form requires the `=` and silently degrades to
    // "resume the most recent" when the id is passed as a separate argument.
    resume: id => ['--session-id', id],
    // The SAME flag: `--session-id <id>  Resume an existing session or task by ID, **or set the
    // UUID for a new session**`. VERIFIED 2026-08-14: `copilot --session-id <uuid> -p …` printed
    // back `Resume  copilot --resume=<that uuid>` and created
    // `~/.copilot/session-state/<uuid>/events.jsonl` — and that directory name IS the id the
    // adapter keys sessions by.
    assignId: id => ['--session-id', id],
    // `COPILOT_CUSTOM_INSTRUCTIONS_DIRS` (`copilot help environment`): "comma-separated list of
    // additional directories to search for custom instructions files". VERIFIED 2026-10-07 with
    // `copilot instruction list --json`: setting it adds the `nested-agents` source for an AGENTS.md
    // in that dir (absent without it). The model answer could not be observed (monthly quota).
    context: { kind: 'env-dir', env: 'COPILOT_CUSTOM_INSTRUCTIONS_DIRS', file: 'AGENTS.md' },
  },

  // `--prompt-interactive  Run an initial prompt interactively and continue the session`, plus a
  // real closed effort enum — the only harness besides claude that documents one.
  antigravity: {
    bin: 'agy',
    logFileFlag: '--log-file', // agy 1.3.2 --help, probed 2026-10-09
    prompt: { kind: 'flag', flag: '--prompt-interactive' },
    modelFlag: '--model', // `--model  Model for the current CLI session`
    // MODE.EVERYWHERE — `agy --help` 1.3.3: `--mode  Set the agent execution mode for this session (accept-edits,
    // plan)` and `--dangerously-skip-permissions  Auto-approve all tool permission requests without prompting`.
    modeArgs: {
      'accept-edits': ['--mode', 'accept-edits'],
      plan: ['--mode', 'plan'],
      'no-questions': ['--dangerously-skip-permissions'],
    },
    // The only harness here with a real listing command: `agy models` ("List available models",
    // its own `--help`). Printed verbatim by agy 1.1.22 on 2026-09-02, in the order it gave them.
    //
    // The single `gemini-3.6-flash` that used to sit here was never a `--model` value at all — it
    // is the technical model id `antigravity-protobuf.ts` decodes out of field `1.19` of the
    // conversation DB, i.e. what agy REPORTS having run, which is the exact confusion the header
    // describes. agy names the effort in the model id (`-high|-medium|-low`) and ALSO takes the
    // `--effort` flag below; both are the CLI's own, so both stay. Measured: `agy --model
    // gemini-3.6-flash-high -p "say ok"` answers `ok`, while the bare `gemini-3.6-flash` never
    // reaches a turn.
    //
    // Caveat kept honest: `agy models` FETCHES ("Fetching available models…"), so this is a
    // snapshot of what one account was offered, not a constant. It is still the CLI's own answer,
    // which is the bar; the day it drifts, re-run the command rather than editing from memory.
    modelSuggestions: [
      'gemini-3.8-flash-high', 'gemini-3.8-flash-medium', 'gemini-3.8-flash-low',
      'gemini-3.7-flash-high', 'gemini-3.7-flash-medium', 'gemini-3.7-flash-low',
      'gemini-3.6-flash-high', 'gemini-3.6-flash-medium', 'gemini-3.6-flash-low',
      'gemini-3.5-flash-high', 'gemini-3.5-flash-medium', 'gemini-3.5-flash-low',
      'gemini-3.1-pro-low', 'gemini-3.1-pro-high',
    ],
    effortFlag: '--effort',
    // `--effort  Reasoning effort for the current CLI session (low|medium|high|xhigh|max)` — printed
    // by the CLI itself (agy 1.3.2 `--help`, 2026-10-09; it was `low|medium|high` on 1.1.x, P-23), so
    // unlike codex's `-c` override this one IS verifiable and IS validated.
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    resume: id => ['--conversation', id], // `--conversation  Resume a previous conversation by ID`
  },
  // Hermes Agent 0.21.5's machine-facing entry point is `hermes acp`. The structured engine owns
  // the ACP handshake and session/load resume; this host entry makes the binary discoverable by
  // the launcher, CLI and shared New-session picker. No terminal UI flags are claimed because the
  // recorded Hermes evidence covers ACP only.
  hermes: {
    bin: 'hermes',
    startupArgs: ['acp'],
    prompt: { kind: 'send-keys' },
    modelSuggestions: [],
    // ACP session/load is the only measured resume path; the engine consumes the id, while the
    // fallback argv remains `hermes acp` because no terminal resume flag was verified.
    resume: _id => [],
  },
  // `opencode [project]  start opencode tui` — flags read from `opencode --help` 1.17.9 (V-OPENCODE.2, 2026-10-30):
  // `-m, --model  model to use in the format of provider/model`, `-s, --session  session id to continue`,
  // `--prompt  prompt to use`, `--agent  agent to use`, `--fork  fork the session when continuing`. The structured
  // route (`acp-opencode` in the engine) is the primary way a web-born session runs; this entry is what the wizard
  // offers (`harnessSpawnability`: the binary on PATH) and the TUI the same conversation falls back to.
  opencode: {
    bin: 'opencode',
    prompt: { kind: 'flag', flag: '--prompt' },
    modelFlag: '--model',
    // `opencode models [provider]` lists them, but per signed-in account and fetched — a snapshot of one machine, not a
    // constant (the copilot/agy rule). An empty list makes the picker absent rather than wrong; any `provider/model` works.
    modelSuggestions: [],
    // MODE.EVERYWHERE — `--agent <name>` with the built-in `plan` agent ("Plan mode. Disallows all edit tools", the
    // description `opencode acp` states for its `plan` mode, 1.17.9). `accept-edits` and `no-questions` have no flag: the
    // permission rules live in the user's opencode.json, and the TUI cannot carry them (the sentence says so).
    modeArgs: { plan: ['--agent', 'plan'] },
    // OPENCODE.V2 — the effort is the protocol's `effort` select (low | medium | high; `default` = nothing chosen), stated by
    // `session/new` from opencode 2.2.5 on (measured 2026-11-05 by the engine's `acp-opencode`; 1.x states none). The TUI has no
    // such flag (`opencode --help`: only `run --variant`), so the argv adds nothing and the effort rides the structured route.
    // `effortSince` hides the picker on a build that would ignore it.
    efforts: ['low', 'medium', 'high'],
    effortArgs: () => [],
    effortSince: '2.2.5',
    // OPENCODE.PAPÉIS — the briefing reaches the model from the first moment, prompt or not: a file in the session's
    // context dir named by `instructions` inside `OPENCODE_CONFIG_CONTENT` (opencode's inline config, the
    // highest-precedence layer). MEASURED 2026-10-31 on opencode 1.19.5 against a mock OpenAI-compatible
    // provider that logged each request: the file's text arrives in the system prompt, and an `instructions`
    // list in the person's own opencode.json is KEPT beside it (the arrays merge). Before this a TUI started with
    // no first prompt had no briefing until someone typed into the app (`pendingContext`), and a person typing in
    // the terminal never got one. Stated limit: an `OPENCODE_CONFIG_CONTENT` already in agentop's own environment
    // is replaced for that session, not merged.
    context: {
      kind: 'files',
      files: (_dir, text) => [{ name: 'AGENTS.md', text }],
      env: dir => ({ OPENCODE_CONFIG_CONTENT: JSON.stringify({ instructions: [`${dir}/AGENTS.md`] }) }),
    },
    // `-s, --session` continues that session; the id is the `ses_…` the ACP server states and `opencode.db` keys by.
    resume: id => ['--session', id],
    resumeIdOk: id => /^ses_[A-Za-z0-9]+$/.test(id),
  },
}

/**
 * Can agentop ever know EXACTLY which conversation a fresh session of this harness is writing?
 *
 * THREE ways exist and this is all of them:
 *
 *  1. we told the CLI which id to use (`assignId` — claude, copilot);
 *  2. the harness keeps a record of its own live sessions that can be matched back to our row
 *     (`HARNESS_SESSION_SOURCES` — Claude's `~/.claude/sessions/<pid>.json`, which carries the tmux
 *     session name we started it under);
 *  3. the harness's own process holds a FILE open that names the conversation
 *     (`HARNESS_PROCESS_TRANSCRIPTS`, reached through the tmux pane pid: antigravity's per-process
 *     log, read by content — `agy-conversation.ts`; codex's rollout and thread lock and kimi's
 *     session directory, read by name — `process-transcript.ts`).
 *
 * The third was added for agy, which has neither of the first two and whose store record carries no
 * `project_path` for a session agentop started, so even the harness-and-directory guess had nothing
 * to match on. It was widened to codex and kimi (P-17) because their only link was a first-sighting
 * claim that waits for the data rebuild and refuses whenever two rows share a folder.
 *
 * `false` is the answer for a harness with none of the three, and it must be SAID rather
 * than papered over: everything downstream then falls back to `conversationForProcess`, which matches by harness
 * and directory and therefore gives every session of one repository the same conversation. That
 * guess is good enough to OFFER a reopen a person confirms by title, and not good enough to be
 * presented as the conversation this row is in. The same rule `HARNESS_CAPABILITIES` applies to a
 * metric, applied to a link.
 *
 * STATED LIMIT: route 3 is a `/proc` read, so it answers nothing off Linux. That degrades to no
 * link, which `chat-web.ts` reports as "this session has no linked conversation yet" — true, and
 * the one thing this may never do is claim a conversation it cannot name.
 */
export function conversationLinkable(harness: HarnessId): boolean {
  return SPAWN_SPECS[harness]?.assignId !== undefined
    || HARNESS_SESSION_SOURCES[harness] !== null
    || HARNESS_PROCESS_TRANSCRIPTS[harness] !== null
}

/** A process-only route is lost after exit unless its exclusive managed log can still be read. */
export function conversationLinkGoneForever(harness: HarnessId): boolean {
  return SPAWN_SPECS[harness]?.assignId === undefined
    && HARNESS_SESSION_SOURCES[harness] === null
    // Only where route 3 is the ONLY route: a codex or kimi conversation that ended unlinked is
    // still claimed by first sighting once the store has it, so it is not gone.
    && HARNESS_PROCESS_TRANSCRIPTS[harness]?.onlyRoute === true
    && !HARNESS_PROCESS_TRANSCRIPTS[harness]?.managedLog
}

/** Decide the exact argv (and any text to type in); unconfirmed capabilities default to absent. */
export function planSpawn(req: SpawnRequest, capabilities: { codexNoDaemon?: boolean } = {}): SpawnPlanResult {
  // Hermes is structured-only, but that is refused where a plan would become a TERMINAL launch
  // (`withStructured.spawn`), never here: every structured door plans first.
  const spec = SPAWN_SPECS[req.harness]
  if (!spec) return { ok: false, error: { code: 'unsupported-harness', harness: req.harness } }

  if (req.model && !spec.modelFlag) {
    return { ok: false, error: { code: 'model-unsupported', harness: req.harness } }
  }
  if (req.effort && ((!spec.effortFlag && !spec.effortArgs) || !spec.efforts)) {
    return { ok: false, error: { code: 'effort-unsupported', harness: req.harness } }
  }
  if (req.effort && spec.efforts && !spec.efforts.includes(req.effort)) {
    return {
      ok: false,
      error: { code: 'unknown-effort', harness: req.harness, value: req.effort, accepted: spec.efforts },
    }
  }

  if (req.mode !== undefined && !isCanonicalMode(req.mode)) {
    return { ok: false, error: { code: 'unknown-mode', harness: req.harness, value: String(req.mode) } }
  }

  if (req.resumeId && !spec.resume) {
    return { ok: false, error: { code: 'resume-unsupported', harness: req.harness } }
  }

  if (req.resumeId && spec.resumeIdOk && !spec.resumeIdOk(req.resumeId)) {
    return { ok: false, error: { code: 'resume-id-unusable', harness: req.harness, id: req.resumeId } }
  }

  // PLAN.ACCOUNTS D3 — an account root is one environment variable; a harness without one cannot
  // keep a second login apart, and starting it in the default root would be a different account.
  const isolation = req.account ? ISOLATION_ENV[req.harness] : null
  if (req.account?.root != null && !isolation) return { ok: false, error: { code: 'account-unsupported', harness: req.harness } }

  const startupArgs = req.harness === 'codex' && !capabilities.codexNoDaemon ? [] : spec.startupArgs ?? []
  const argv: string[] = [spec.bin, ...startupArgs]
  // The resume argv goes FIRST because one of these is a subcommand (`codex resume <id>`), and a
  // subcommand that follows a flag is not a subcommand any more.
  if (req.resumeId && spec.resume) argv.push(...spec.resume(req.resumeId))
  // A FRESH session may be told which conversation id to write under, where the CLI accepts one.
  // Never alongside a resume: the conversation already exists and already has an id.
  const assigned = !req.resumeId && req.conversationId && spec.assignId ? req.conversationId : undefined
  if (assigned && spec.assignId) argv.push(...spec.assignId(assigned))
  if (req.logFile && spec.logFileFlag) argv.push(spec.logFileFlag, req.logFile)
  if (req.model && spec.modelFlag) argv.push(spec.modelFlag, req.model)
  if (req.effort && spec.effortArgs) argv.push(...spec.effortArgs(req.effort))
  else if (req.effort && spec.effortFlag) argv.push(spec.effortFlag, req.effort)
  // MODE.EVERYWHERE — the TUI's own flag where its CLI has one. A mode it has none for is NOT dropped: the
  // plan says so (`modeNeedsProtocol`), and only a structured start may then run it.
  const wantMode = req.mode && req.mode !== 'default' ? req.mode : undefined
  const modeArgs = wantMode ? spec.modeArgs?.[wantMode] : undefined
  if (modeArgs) argv.push(...modeArgs)
  const modeNeedsProtocol = wantMode && !modeArgs ? wantMode : undefined

  // THE AGENTISTICS CONTEXT — fresh sessions only (a reopened conversation already has its history).
  // Official channel first; a harness with none gets the fenced block ahead of its first message.
  let env: Record<string, string> | undefined
  let contextFile: { dir: string; name: string; text: string } | undefined
  let contextExtraFiles: { name: string; text: string }[] | undefined
  let contextVia: 'args' | 'env-dir' | 'files' | 'first-message' | 'none' = 'none'
  let prompt = req.prompt
  if (req.context && !req.resumeId) {
    if (spec.context?.kind === 'args') {
      argv.push(...spec.context.args(req.context.text))
      contextVia = 'args'
    } else if (spec.context?.kind === 'env-dir') {
      env = { [spec.context.env]: req.context.dir }
      contextFile = { dir: req.context.dir, name: spec.context.file, text: req.context.text }
      contextVia = 'env-dir'
    } else if (spec.context?.kind === 'files') {
      const [first, ...rest] = spec.context.files(req.context.dir, req.context.text)
      if (first) contextFile = { dir: req.context.dir, name: first.name, text: first.text }
      if (rest.length) contextExtraFiles = rest
      if (spec.context.env) env = spec.context.env(req.context.dir)
      if (spec.context.args) argv.push(...spec.context.args(req.context.dir))
      contextVia = 'files'
    } else if (prompt) {
      prompt = prependContext(req.context.block, prompt)
      contextVia = 'first-message'
    }
  }

  // An explicitly selected default account must not inherit another login from its parent.
  if (req.account?.root && isolation) env = { ...(env ?? {}), [isolation]: req.account.root }

  // How the initial prompt will be DELIVERED once the session is up — see `initial-prompt.ts`. A
  // `positional` prompt is in argv but may not have been auto-submitted (`submit`); a `send-keys`
  // harness needs it typed (`type`); a `flag` harness runs it itself and needs no delivery.
  let initialPrompt: InitialPrompt | undefined
  if (prompt) {
    if (spec.prompt.kind === 'positional') {
      // `--` ends the options (measured claude 2.1.337 and codex 0.161.0: `-- --version` is read as the prompt), so a text opening with `-` is never a flag.
      // claude still dispatches a bare word as a SUBCOMMAND after `--` (measured 2.1.337: `-- mcp`, `-- doctor`; `update`/`purge`/`ultrareview` exist), so a one-word prompt gets ONE leading space (` mcp` is a prompt). Generic, no subcommand list to go stale.
      argv.push('--', req.harness === 'claude' && /^[A-Za-z][A-Za-z0-9_-]*$/.test(prompt) ? ` ${prompt}` : prompt)
      initialPrompt = { mode: 'submit' }
    } else if (spec.prompt.kind === 'flag') {
      argv.push(spec.prompt.flag, prompt)
    } else {
      initialPrompt = { mode: 'type', text: prompt }
    }
  }

  // The conversation this spawn is KNOWN to drive: the one we asked to reopen, or the one we just
  // named. Absent for a fresh session on a CLI that will invent its own id and never report it —
  // and absent is what makes the UI say so instead of showing a guess.
  const conversationId = req.resumeId ?? assigned

  return {
    ok: true,
    plan: {
      argv,
      ...(env ? { env } : {}),
      ...(req.account && req.account.root === null && isolation ? { unsetEnv: [isolation] }
        // No account named: the child inherits the server's env, and a leaked managed-account root there would run it on ANOTHER login than the default one.
        : !req.account && req.harness === 'claude' && isManagedAccountRoot(process.env.CLAUDE_CONFIG_DIR, AGENTISTICS_DATA_DIR) ? { unsetEnv: ['CLAUDE_CONFIG_DIR'] } : {}),
      ...(contextFile ? { contextFile } : {}),
      ...(contextExtraFiles ? { contextExtraFiles } : {}),
      ...(req.context && !req.resumeId ? { contextVia } : {}),
      ...(initialPrompt ? { initialPrompt } : {}),
      ...(conversationId ? { conversationId } : {}),
      ...(modeNeedsProtocol ? { modeNeedsProtocol } : {}),
    },
  }
}

/**
 * PURE (MODE.EVERYWHERE). The canonical modes a harness can START in as a TUI — `default` always, the rest
 * where its CLI has a flag. The New session field offers these plus what a structured start can take.
 */
export function tuiStartModes(harness: HarnessId): CanonicalMode[] {
  const spec = SPAWN_SPECS[harness]
  if (!spec) return []
  return ['default', ...(['accept-edits', 'plan', 'no-questions'] as const).filter(m => !!spec.modeArgs?.[m])]
}
