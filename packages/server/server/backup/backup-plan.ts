/**
 * backup-plan.ts — PURE. What a backup carries, and what it refuses to carry.
 *
 * Two things live here and nowhere else.
 *
 * **The layer model.** A backup is up to four layers, each independently selectable and each
 * recorded in the manifest, so a restore knows what it is holding rather than inferring it from
 * what it happens to find. `metrics` is not optional: a backup without it restores nothing.
 *
 * **The exclusion table, with a reason per row.** Three reasons, and they are not
 * interchangeable:
 *
 *  - `secret` — a live credential. Excluded by decision: a tarball holding these is a master key
 *    to the user's accounts, and it travels on a pendrive. The cost (five minutes of re-login) is
 *    paid deliberately, and `omittedSecrets()` is what lets the restore NAME each one and the
 *    command that re-establishes it. Nothing here goes missing in silence.
 *  - `regenerable` — a cache or a log. It rebuilds itself and costs megabytes.
 *  - `runtime` — true on the old machine and false on the new one (a live socket, a pid file).
 *    `managed-sessions.json` is NOT one: its tmux names die, but the row also holds the label, note,
 *    task, account and conversation id a `lost` session is reopened from — 3.8 MB lost in the
 *    2026-11 disk fault with no copy anywhere.
 *
 * `backup-plan.test.ts` greps this file and re-probes every credential path, so a rule deleted in
 * a refactor fails the build rather than shipping a leak.
 */
import { HARNESS_ORDER, type HarnessId } from '@agentistics/core'
import { cloudBackupPrefix } from '../data-dir'

export type BackupLayer = 'metrics' | 'repos' | 'archive' | 'raw'

/** Every layer, metrics first because it is the one that is never optional. */
export const BACKUP_LAYERS: BackupLayer[] = ['metrics', 'repos', 'archive', 'raw']

/**
 * `metrics` is never optional — every writer of `backup.layers` / `backup.scheduleLayers` runs its
 * input through this before it reaches `writePreferences`, so a surface (the cockpit's layer
 * editor, the web format picker, `agentop backup config`) cannot silently drop it by sending a list
 * that omits it. Also normalizes ORDER to `BACKUP_LAYERS`, so a preference written by any of the
 * three always reads back in the one order every surface already expects.
 */
export function withMetrics(layers: BackupLayer[]): BackupLayer[] {
  const set = new Set(layers)
  set.add('metrics')
  return BACKUP_LAYERS.filter(l => set.has(l))
}

export type ExcludeReason = 'secret' | 'regenerable' | 'runtime'

export interface ExcludeRule {
  /** Matched against a $HOME-relative path with no leading slash. */
  pattern: string
  /**
   * `prefix` — the path STARTS WITH `pattern`. A string prefix, deliberately, not a directory
   * boundary: three rules depend on it matching a filename STEM rather than a directory
   * — `.agentistics/cache.db` must catch `cache.db-wal` and `cache.db-shm`, `.agentistics/git-stats.db`
   * the same, and `.agentistics/server.lock` must be caught. A boundary check would let
   * all of those through.
   *
   * The cost is that a path merely sharing a string prefix is excluded too (a hypothetical
   * `.claude/statsigmoid.json` would match the `.claude/statsig` rule). That direction is
   * over-exclusion, never a credential leak, which is the trade this filter must make: a file
   * wrongly kept out of a backup is recoverable, a credential wrongly let in is not.
   *
   * `contains` — `pattern` appears anywhere in the path.
   */
  match: 'prefix' | 'contains'
  reason: ExcludeReason
  /** For `secret` only: the command that re-establishes it. Required, and tested for. */
  restoreWith?: string
  /** Why this row exists. Rendered by `agentop backup --explain`. */
  why: string
}

/**
 * Credential paths, per harness.
 *
 * A Record, so a new harness cannot be added without a decision about its secrets — the same rule
 * `HARNESS_SORT` enforces for display order, applied to the one table where forgetting a harness
 * puts a key in a tarball. An empty array is a legitimate entry and means "this harness stores no
 * credential under its own directory"; it is a claim, so state the evidence in a comment.
 */
export const HARNESS_SECRETS: Record<HarnessId, ExcludeRule[]> = {
  claude: [
    {
      pattern: '.claude/.credentials.json', match: 'prefix', reason: 'secret',
      restoreWith: 'claude login',
      why: 'Claude Code OAuth credentials — a live session token.',
    },
    {
      pattern: '.claude/agentistics-preferences.json', match: 'prefix', reason: 'secret',
      restoreWith: 'nothing — `.agentistics/preferences.json` is the authoritative copy',
      why: 'A legacy copy of the agentistics preferences that sits under the Claude directory and may still hold a legacy `team.token` bearer token written by an older version. The staged `.agentistics/preferences.json` travels instead (see ALWAYS); this copy is not staged, so it would carry the token verbatim.',
    },
  ],
  codex: [
    {
      pattern: '.codex/auth.json', match: 'prefix', reason: 'secret',
      restoreWith: 'codex login',
      why: 'Codex credentials, including the id token whose payload carries the tier.',
    },
  ],
  gemini: [
    {
      pattern: '.gemini/oauth_creds.json', match: 'prefix', reason: 'secret',
      restoreWith: 'gemini  (sign in on first run)',
      why: 'Gemini CLI OAuth credentials.',
    },
    {
      pattern: '.gemini/gemini-credentials.json', match: 'prefix', reason: 'secret',
      restoreWith: 'gemini  (sign in on first run)',
      why: 'A second Gemini CLI credential file the oauth_creds rule does not reach — verified present on a real machine.',
    },
    {
      pattern: '.gemini/google_accounts.json', match: 'prefix', reason: 'secret',
      restoreWith: 'gemini  (sign in on first run)',
      why: 'The signed-in Google account identifiers.',
    },
  ],
  copilot: [
    {
      pattern: '.copilot/token', match: 'contains', reason: 'secret',
      restoreWith: 'copilot  (sign in on first run)',
      why: 'Copilot token files.',
    },
    {
      pattern: '.copilot/mcp-oauth-config', match: 'prefix', reason: 'secret',
      restoreWith: 're-authorise each MCP server from inside copilot',
      why: 'Per-MCP-server OAuth tokens. The `.copilot/token` rule does not reach `mcp-oauth-config/<x>.tokens.json`.',
    },
    {
      pattern: '.copilot/config.json', match: 'prefix', reason: 'secret',
      restoreWith: 'copilot  (sign in on first run)',
      why: 'Holds `copilotTokens` (a credential) alongside ordinary settings. The whole file is excluded: over-excluding costs the user their Copilot settings, which are recoverable, while under-excluding costs them a token, which is not. Neither `.copilot/token` nor `.copilot/mcp-oauth-config` reaches it.',
    },
  ],
  antigravity: [
    {
      pattern: '.gemini/antigravity-cli/antigravity-oauth-token', match: 'prefix', reason: 'secret',
      restoreWith: 'agy  (sign in on first run)',
      why: 'Antigravity OAuth token. It lives under the Gemini directory, so no Gemini rule reaches it.',
    },
  ],
  kimi: [
    {
      pattern: '.kimi-code/config.toml', match: 'prefix', reason: 'secret',
      restoreWith: 'restore your api_key in ~/.kimi-code/config.toml',
      why: 'Holds `api_key` alongside ordinary settings. The whole file is excluded: over-excluding costs the user their Kimi settings, which are recoverable, while under-excluding costs them a key, which is not.',
    },
  ],
  // opencode's OWN store (`opencode.db`, under RAW_DIR below) has `account`/`control_account`/
  // `credential` tables with `access_token`/`refresh_token`/`value` columns — a live OAuth token,
  // in the SAME file as the conversation history this backup exists to carry. Both real
  // sessions/tables measured for this integration were 0 rows, so there is nothing to redact on
  // THIS machine, but the exclusion model here is per-FILE (a path pattern) and a single SQLite
  // file mixing valuable history with a credential table cannot be split by one — so, following
  // this module's own stated bias ("a file wrongly kept out of a backup is recoverable, a
  // credential wrongly let in is not"), the WHOLE file is excluded rather than guessed at, exactly
  // as the whole of kimi's config.toml is excluded above for the same reason. This costs the
  // opencode conversation history a backup captures for every other harness — a real product
  // trade-off, stated here for a human owner to revisit once/if this is worth a finer-grained
  // (row-level) redaction step.
  opencode: [
    {
      pattern: '.local/share/opencode/opencode.db', match: 'prefix', reason: 'secret',
      restoreWith: 'opencode auth login (re-authenticate any provider you had connected)',
      why: 'The whole session-history database, because its account/credential tables carry OAuth tokens and this exclusion model cannot split one file into a safe part and a secret part. Over-excluding costs the user their opencode conversation history, which is recoverable by using opencode again; under-excluding costs them a live token, which is not.',
    },
  ],
  // Hermes keeps provider keys in `~/.hermes/.env` and OAuth state in `auth.json` (derived from its
  // source, NOT yet confirmed on a live install): both are credentials, never shared.
  hermes: [
    { pattern: '.hermes/.env', match: 'prefix', reason: 'secret', restoreWith: 'hermes setup (re-enter your provider key)', why: 'Hermes stores provider API keys in this file.' },
    { pattern: '.hermes/auth.json', match: 'prefix', reason: 'secret', restoreWith: 'hermes login (re-authenticate)', why: 'Hermes stores OAuth credentials in this file.' },
  ],
}

/** Secrets that are not scoped to one harness. */
const CROSS_HARNESS_SECRETS: ExcludeRule[] = [
  {
    pattern: '.agentistics/mobile-push-vapid.sealed', match: 'prefix', reason: 'secret',
    restoreWith: 'agentop vault init (then re-enable mobile push)',
    why: 'The VAPID private signing key is sealed by the vault. It is excluded as key material because '
      + 'a backup must not carry a credential that can authenticate push messages; a new machine generates '
      + 'a fresh key and devices re-register.',
  },
  {
    // The trailing dot is deliberate: it covers the sealed file (`github-backup.sealed`), the legacy
    // plaintext one (`github-backup.json`) and either one's crash leftovers, and nothing else.
    pattern: '.agentistics/github-backup.', match: 'prefix', reason: 'secret',
    restoreWith: 'agentop backup github setup <url>',
    why: 'The GitHub PAT used to upload versioned backups (github-store.ts, sealed by the vault). A backup-'
      + 'configuration file holding a key and living where the backups live is exactly what this '
      + 'table exists to keep out of an archive.',
  },
  {
    pattern: cloudBackupPrefix('identity'), match: 'prefix', reason: 'secret',
    restoreWith: 'agentop cloud login',
    // The trailing dot covers BOTH formats: `cloud-identity.sealed` (the vault's data key, legacy) and
    // `cloud-identity.machine.sealed` (the Cloud machine key), plus `.machine.sealed.tmp` leftovers.
    why: 'The machine keys paired with Agentistics Cloud (cloud/identity.ts), sealed by the vault or, once '
      + 'migrated, by this computer\'s own machine key (`.machine.sealed`). Tied to THIS computer: a copy '
      + 'would let a second machine answer as this one, and a file sealed by another computer\'s key '
      + 'cannot be opened here anyway. A restore elsewhere says to run `agentop cloud login` instead of failing '
      + 'silently; the new machine generates its own keys and pairs again.',
  },
  {
    pattern: cloudBackupPrefix('credential'), match: 'prefix', reason: 'secret',
    restoreWith: 'agentop cloud login',
    why: 'The Cloud refresh token (cloud/identity.ts), sealed by the vault or, once migrated, by this '
      + 'computer\'s machine key (`.machine.sealed`, and its `.tmp` leftovers). Tied to THIS computer: it '
      + 'is never carried, and a restore elsewhere says to run `agentop cloud login` so the person pairs again.',
  },
  {
    // `<vault>/cloud-machine/`: `meta.json` (key id + protector), `migrate.json` (the migration journal),
    // `opt-out`, and the protector's own blob (`dek.dpapi`). It sits under `.agentistics/vault`, which is
    // already a secret prefix; this row exists so the decision is NAMED, and ahead of the vault row so
    // that the sentence a restore prints is this one. It never travels: the machine key is the very
    // thing that binds the Cloud files to this computer, and the vault bundle carries only the DEK.
    pattern: '.agentistics/vault/cloud-machine/', match: 'prefix', reason: 'secret',
    restoreWith: 'agentop cloud login',
    why: 'The Cloud machine key\'s own files (key id, migration journal, opt-out, protector blob). The key '
      + 'is bound to THIS computer by its protector (keychain, DPAPI or systemd-creds), so a copy opens '
      + 'nothing elsewhere; a restore on another computer creates a new key and says to run `agentop cloud login`.',
  },
  {
    pattern: cloudBackupPrefix('backup'), match: 'prefix', reason: 'secret',
    restoreWith: 'agentop cloud keys recover',
    why: 'The backup private key and this device\'s sender key (cloud/backup-keys.ts, sealed by the vault). '
      + 'A new machine opens the key again with the 24 recovery words and makes a sender key of its own.',
  },
  {
    pattern: cloudBackupPrefix('audit'), match: 'prefix', reason: 'secret',
    restoreWith: 'agentop cloud login',
    why: 'Refusals waiting to reach the Cloud\'s audit (cloud/audit-outbox.ts), sealed by the vault or, once '
      + 'migrated, by this computer\'s machine key (`.machine.sealed`). Tied to THIS computer and this '
      + 'pairing: another machine must never send them under its own; it pairs again (`agentop cloud login`).',
  },
  {
    pattern: cloudBackupPrefix('viewers'), match: 'prefix', reason: 'secret',
    restoreWith: 'agentop cloud login',
    why: 'The browsers and phones this machine accepts for remote access (cloud/tunnel/viewers.ts, sealed by the vault). '
      + 'A copy on another machine would carry trust that only a device you hold may grant, so each machine approves its own.',
  },
  {
    // The TRAILING SLASH matters: `.agentistics/accounts.json` (the registry, in ALWAYS) must not match.
    pattern: '.agentistics/accounts/', match: 'prefix', reason: 'secret',
    restoreWith: 'Billing → Add account (sign in again)',
    why: 'Per-account harness config roots (account-roots.ts). Each holds that account\'s own login '
      + '(OAuth credentials) next to symlinks to the default root\'s settings; a backup must carry neither.',
  },
  {
    pattern: '.agentistics/provider-keys', match: 'prefix', reason: 'secret',
    restoreWith: 'agentop provider key set anthropic',
    why: 'Provider API keys entered for the native runtime (credentials.ts, 0600, never logged).',
  },
  {
    pattern: '.agentistics/mcp-credentials', match: 'prefix', reason: 'secret',
    restoreWith: 'agentop code mcp credential set <id> --origin <url>',
    why: 'Tokens sent to remote MCP servers (B8.8, mcp-credentials.ts in the engine): sealed by the vault, '
      + '0600, each bound to one origin. A credential is the archive\'s business never.',
  },
  {
    pattern: '.agentistics/content', match: 'prefix', reason: 'secret',
    restoreWith: 'nothing — the captures are evidence of calls made on this machine and expire with it',
    why: 'The content store (context-manager spec §8.1/§8.3): raw provider responses captured per '
      + 'attempt by @agentistics/runtime (provider/capture.ts), 0600. Raw model output can echo anything the model read — a '
      + 'token printed by a tool included — so it is excluded by default like a credential, not '
      + 'carried and hoped clean.',
  },
  // `.claude/sessions/<pid>.<hash>.key` (141 files on the reference machine) and
  // `.claude/daemon/control.key` are local control-socket tokens for the session manager and the
  // daemon dispatch socket. Both the `secret` and `runtime` reasons apply — they are credential-
  // shaped AND tied to pids that will not exist on the new machine either way — and the table's own
  // trade (over-exclusion is cheap, a leaked token is not) says they go out. `.key` alone is enough:
  // it is a `contains` match, and nothing else this walk ever produces carries that extension.
  // ── Everything else agentop writes under ~/.agentistics ─────────────────────────────────────
  // Each of these was UNDECIDED — neither carried nor excluded — which is a silent omission: the
  // file is not in the archive, nothing says so, and the loss is found on the machine that no
  // longer has the original. `backup-coverage.lint.test.ts` now fails on any new one.
  {
    pattern: '.agentistics/vault', match: 'prefix', reason: 'secret',
    restoreWith: 'agentop vault init (runs on first use)',
    why: 'The wrapped data key that opens every sealed secret on this machine (vault/service.ts). '
      + 'Useless off this machine except the passphrase wrapper, which is an offline brute-force '
      + 'target beside the files it opens — so the DIRECTORY never travels. The vault goes instead as '
      + 'ONE sealed bundle beside the archive (vault-bundle.json, VAULT.PERSONAL): every record still '
      + 'sealed, the key only under the 24-word recovery wrapper, no machine-bound wrapper. A restore '
      + 'stages it and the 24 words open it; without a bundle, a new vault is created on first use.',
  },
  {
    pattern: '.agentistics/run', match: 'prefix', reason: 'runtime',
    restoreWith: 'nothing — the running service recreates it',
    why: 'The vault\'s unlock socket (`run/vault.sock`), live only while an agentop service runs.',
  },
  {
    pattern: '.agentistics/browser', match: 'prefix', reason: 'runtime',
    restoreWith: 'nothing — the browser host recreates it on first use',
    why: 'Throwaway Chromium profiles (`browser/sessions/<id>`, `browser/personal`) and `pids.json`, which '
      + 'names processes of THIS machine. A profile can hold logged-in cookies, so it never travels; '
      + 'the folders are deleted when each browser stops and swept on boot (NAVEGADOR S1).',
  },
  {
    pattern: '.agentistics/backups', match: 'prefix', reason: 'runtime',
    restoreWith: 'nothing — these ARE the backups',
    why: 'The archives themselves, and `backups.jsonl`, whose records name local paths that will '
      + 'not exist on the machine being restored. A backup carrying every previous backup grows by '
      + 'its own history until it cannot be uploaded.',
  },
  {
    pattern: '.agentistics/events.jsonl', match: 'prefix', reason: 'runtime',
    restoreWith: 'nothing — the producer fills a fresh inbox',
    why: 'The event inbox (0600) and its rotations. Every record is about a session on THIS '
      + 'machine, named by ids the new machine will not have.',
  },
  {
    pattern: '.agentistics/pending-prompts.json', match: 'prefix', reason: 'regenerable',
    why: 'Pending prompt echoes are a bounded display queue. They expire or retire when the transcript accounts for them; prompt text may contain user content, so it is not carried in a machine backup.',
  },
  {
    pattern: '.agentistics/perf', match: 'prefix', reason: 'regenerable',
    restoreWith: 'nothing — `vigia-desempenho` takes a fresh profile the next time a budget stays broken',
    why: 'The CPU profiles `vigia-desempenho` keeps (the newest ten) as evidence of one slow moment on '
      + 'THIS machine. Megabytes each, meaningful only next to that machine\'s own incident, and a new '
      + 'one is taken when it happens again.',
  },
  {
    pattern: '.agentistics/restore-state.json', match: 'prefix', reason: 'runtime',
    restoreWith: 'nothing — `agentop restore --repos` writes its own',
    why: 'The resumable plan of a restore in progress. Carrying one INTO an archive would have a '
      + 'restore resume a plan belonging to a different machine.',
  },
  {
    pattern: '.agentistics/briefing-state.json', match: 'prefix', reason: 'regenerable',
    restoreWith: 'nothing — the server reinstalls the managed briefing on its next start',
    why: 'Which managed briefing version was installed into THIS machine\'s harness dirs. A restored '
      + 'machine has none installed yet, so starting without the record is exactly right.',
  },
  {
    pattern: '.agentistics/upgrade.lock', match: 'prefix', reason: 'runtime',
    restoreWith: 'nothing',
    why: 'A lock held by a process on this machine.',
  },
  {
    pattern: '.agentistics/conversation-resumes', match: 'prefix', reason: 'runtime',
    restoreWith: 'nothing',
    why: 'Per-conversation locks held while a reopen or write resumes it on this machine.',
  },
  {
    pattern: '.agentistics/session-context', match: 'prefix', reason: 'regenerable',
    restoreWith: 'nothing — every spawn writes its own file',
    why: 'The per-session instructions file an env-dir harness (copilot) reads, written by '
      + 'sessions/spawn-context.ts from the session id at spawn. It names a session that will not exist on '
      + 'another machine.',
  },
  {
    pattern: '.agentistics/login-env.json', match: 'prefix', reason: 'regenerable',
    restoreWith: 'nothing — the next session spawn re-resolves it from the login shell',
    why: 'The last good login-shell PATH and toolchain locations (sessions/login-env.ts). They '
      + 'describe THIS machine\'s directories, so restoring them onto another one would be wrong.',
  },
  {
    pattern: '.agentistics/nay-chat', match: 'prefix', reason: 'regenerable',
    restoreWith: 'nothing — the server rewrites it on every start',
    why: 'A scratch working directory for the chat feature. `nay-chat.ts` writes its CLAUDE.md and '
      + '.claude/ on EVERY server start, so a restored copy would be overwritten within seconds.',
  },
  {
    pattern: '.agentistics/claude-chat', match: 'prefix', reason: 'regenerable',
    restoreWith: 'nothing — nothing reads it any more',
    why: 'LEGACY: the scratch directory of the removed /api/claude-chat route. The server no longer '
      + 'creates it, but machines that ran an older build still have one, so it stays decided.',
  },
  {
    pattern: '.agentistics/version-cache.json', match: 'prefix', reason: 'regenerable',
    restoreWith: 'nothing — refreshed by the next update check',
    why: 'A cache of the latest published version.',
  },
  {
    pattern: '.agentistics/forecast-anchors.json', match: 'prefix', reason: 'regenerable',
    restoreWith: 'nothing — the estimator derives the same hourly boundary from the real start',
    why: 'Only overrun bucket anchors, persisted by the delivery tick. Forecasts and immutable '
      + 'dispatch predictions are not stored here. Losing this cache does not shift a bucket.',
  },
  {
    pattern: '.agentistics/upgrade-progress.json', match: 'prefix', reason: 'runtime',
    restoreWith: 'nothing',
    why: 'What an upgrade running on THIS machine says about itself, read by the page that started '
      + 'it. It describes a process and a binary the new machine does not have.',
  },
  {
    pattern: '.agentistics/upgrade-failure.json', match: 'prefix', reason: 'regenerable',
    restoreWith: 'nothing',
    why: 'Why the last upgrade on THIS machine failed. It describes a binary the new machine does '
      + 'not have.',
  },
  {
    pattern: '.agentistics/telemetry.json', match: 'prefix', reason: 'regenerable',
    restoreWith: 'nothing',
    why: 'The anonymous install id of THIS machine. Restoring it elsewhere would make two machines '
      + 'count as one; a new machine gets its own id.',
  },
  {
    pattern: '.agentistics/journal.db.stamps.json', match: 'prefix', reason: 'regenerable',
    restoreWith: 'nothing — the shadow writer re-derives it by re-reading its sources',
    why: 'Which source versions the shadow writer already folded into the journal. Restored beside a '
      + 'journal that is not the one it describes, it would make the writer SKIP sources it never '
      + 'ingested there; absent, it re-reads and the journal dedupes.',
  },
  {
    pattern: '.agentistics/journal.db.backfill.json', match: 'prefix', reason: 'regenerable',
    restoreWith: 'nothing — the automatic first import writes it again as it runs',
    why: "The automatic first import's progress (state, counts, when it completed), bound to the "
      + 'identity of the journal file it describes. Restored beside a different journal it is ignored, '
      + 'and the import runs again; the journal dedupes.',
  },
  {
    pattern: '.agentistics/journal.db.import.json', match: 'prefix', reason: 'regenerable',
    restoreWith: 'nothing — `agentop journal import` re-derives it by re-reading its sources',
    why: "`agentop journal import`'s resume state: a cursor per replayed source and the store entries "
      + 'already imported, bound to the identity of the journal file it describes. Restored beside a '
      + 'different journal it is ignored; absent, the import re-reads and the journal dedupes.',
  },
  {
    pattern: '.agentistics/projections.db', match: 'prefix', reason: 'regenerable',
    restoreWith: 'nothing — the next catch-up pass rebuilds every projection from the journal',
    why: 'The materialised projections (P3): fold states, finished rows and cursors DERIVED from '
      + '`journal.db`, which IS carried. Its cursors are rowids of THIS machine\'s journal, so restored '
      + 'beside another they would describe events that are not there; absent, a rebuild re-derives it. '
      + 'The prefix also catches its `-wal` / `-shm`.',
  },
  {
    pattern: '.agentistics/harness-install.log', match: 'prefix', reason: 'regenerable',
    restoreWith: 'nothing',
    why: 'A log.',
  },
  {
    pattern: '.agentistics/auto-upgrade.log', match: 'prefix', reason: 'regenerable',
    restoreWith: 'nothing',
    why: 'A log.',
  },
  {
    pattern: '.key', match: 'contains', reason: 'secret',
    restoreWith: 'nothing — a live session or the daemon issues a fresh one',
    why: 'Local control-socket tokens: .claude/sessions/<pid>.<hash>.key and .claude/daemon/control.key.',
  },
]

const REGENERABLE: ExcludeRule[] = [
  {
    pattern: '.agentistics/pricing/cache', match: 'prefix', reason: 'regenerable',
    why: 'The last valid snapshot of the official price feeds, its index and its write lock. Rebuilt by the next '
      + 'refresh (or by the bundled table, offline). Dropping it never touches `pricing/adjustments.v1.json` or `pricing/pinned/`.',
  },
  {
    pattern: '.agentistics/cache.db', match: 'prefix', reason: 'regenerable',
    why: 'Parse cache. Rebuilt on the next build; 2.3 MB on the reference machine.',
  },
  {
    pattern: '.agentistics/git-stats.db', match: 'prefix', reason: 'regenerable',
    why: 'Git stats cache, keyed on commit. Rebuilt by walking git again.',
  },
  {
    pattern: '.agentistics/agentop-server.log', match: 'prefix', reason: 'regenerable',
    why: 'Server log. 6.2 MB on the reference machine and true of a machine that no longer exists.',
  },
  {
    pattern: '.corrupt-', match: 'contains', reason: 'regenerable',
    why: 'Quarantined copies the registry wrote when it could not parse a file.',
  },
  {
    pattern: '.json.bak', match: 'contains', reason: 'regenerable',
    why: 'The rotated last-good copy a state file keeps next to itself; the backup holds the live file.',
  },
  {
    pattern: '.tmp.', match: 'contains', reason: 'regenerable',
    why: 'Half-written temp files (`<file>.tmp.<pid>.<n>`) from an interrupted durable write.',
  },
  {
    pattern: '.tmp-', match: 'contains', reason: 'regenerable',
    why: 'Half-written temp files from an interrupted atomic write.',
  },
  {
    pattern: '.claude/shell-snapshots', match: 'prefix', reason: 'regenerable',
    why: 'Shell snapshots, recreated per session.',
  },
  {
    pattern: '.claude/paste-cache', match: 'prefix', reason: 'regenerable',
    why: 'Paste cache.',
  },
  {
    pattern: '.claude/plugins/cache', match: 'prefix', reason: 'regenerable',
    why: 'Plugin cache, re-fetched from the marketplace.',
  },
  {
    pattern: '.claude/statsig', match: 'prefix', reason: 'regenerable',
    why: 'Feature-flag cache.',
  },
]

const RUNTIME: ExcludeRule[] = [
  // RES.1 — the process governor's state. Both name PIDS on this machine.
  {
    pattern: '.agentistics/helpers.json', match: 'prefix', reason: 'runtime',
    why: 'Registered helper processes, by pid. Those processes do not exist on the new machine.',
  },
  {
    pattern: '.agentistics/heavy', match: 'prefix', reason: 'runtime',
    why: 'The heavy-job queue: one file per waiting or running job, by pid. Nothing in it outlives its process.',
  },
  {
    pattern: '.agentistics/structured', match: 'prefix', reason: 'runtime',
    why: 'One directory per running structured session: the relay holding its child (by pid, with a socket) '
      + 'and that session\'s protocol record, kept only so a restarted server can re-attach. The process '
      + 'does not exist on the new machine; the conversation itself is in the harness\'s own store.',
  },
  {
    pattern: '.agentistics/handoff-quota-rates.json', match: 'prefix', reason: 'regenerable',
    why: 'Account-specific handoff quota calibration, recomputed from local usage and plan meters.',
  },
  {
    pattern: '.agentistics/plan-limits.json', match: 'prefix', reason: 'regenerable',
    why: 'The last 5-hour / weekly plan-limit reading per harness and which threshold notices were already '
      + 'given. Each harness reports its windows again on its next turn, and the readings belong to THIS '
      + 'machine\'s accounts at the moment they were taken.',
  },
  {
    pattern: '.agentistics/plan-history.json', match: 'prefix', reason: 'regenerable',
    why: 'The 14-day, 5-minute plan-meter history behind Usage > History. Built from the same readings as '
      + '`plan-limits.json`, it refills from the next readings; the points belong to THIS machine\'s accounts '
      + 'and their reset windows at the moment they were taken.',
  },
  // Written by the ENGINE, not by this tree, so `backup-coverage.lint.test.ts` (a grep over the
  // server's own source) cannot see it — `backup-plan.test.ts` pins this row instead.
  // Written by the ENGINE (A5.1 live-ingestion hooks), like `.agentistics/runtime` below — pinned by
  // `backup-plan.test.ts`, since the coverage grep reads only this tree.
  {
    pattern: '.agentistics/ingest', match: 'prefix', reason: 'runtime',
    why: 'The hook spool (`ingest/hooks.jsonl`, 0600, and its one rotation): ids of sessions on THIS '
      + 'machine that just ended a turn, consumed by the live feeder within seconds. Restored elsewhere '
      + 'it would wake nothing; the transcripts themselves are what a backup carries.',
  },
  {
    pattern: '.agentistics/runtime', match: 'prefix', reason: 'runtime',
    why: 'The native session store (`runtime/sessions.db` and its -wal/-shm). Not `secret`: a session '
      + 'names its credential by ID, never by key, and a message row is only a sha256 + byte count '
      + 'referring into `.agentistics/content`. Not carried either: that content is itself a `secret` '
      + 'row and never travels, so every restored message would point at nothing, and each `leases` '
      + 'row names a pid (and its token) on THIS machine. Session approvals ("allow for this session") '
      + 'are not stored here at all — they live in a policy object and end with the process.',
  },
  {
    pattern: '.agentistics/journal.db.status.json', match: 'prefix', reason: 'runtime',
    why: 'A live process\'s counters since its boot, read by `agentop journal status` from another '
      + 'process. Meaningless on a machine whose writer never ran.',
  },
  {
    pattern: '.agentistics/server.lock', match: 'prefix', reason: 'runtime',
    why: 'The instance claim, held by a process on the old machine. Restoring it would make a fresh machine believe a server it does not have is already running.',
  },
  {
    pattern: '.agentistics/events-producer.json', match: 'prefix', reason: 'runtime',
    why: 'The producer heartbeat — a pid on a machine that is gone.',
  },
  {
    pattern: '.agentistics/prompt-outbox', match: 'prefix', reason: 'runtime',
    why: 'Delivery receipts for prompts typed into sessions running on THIS machine, pruned within '
      + 'days. Restored elsewhere, a pending receipt would re-send a stale prompt to a session that '
      + 'does not exist there.',
  },
  {
    pattern: '.agentistics/diagnostics', match: 'prefix', reason: 'runtime',
    why: 'Rolling per-minute resource samples (memory, disk, pids) of the local server, capped at '
      + '256 KB. They describe a machine, not the person\'s work, and mean nothing on another one.',
  },
  {
    pattern: '.claude/daemon', match: 'prefix', reason: 'runtime',
    why: 'The daemon dispatch queue, roster and attach journal — all keyed to pids and sockets on '
      + 'THIS machine. `control.key` under this same directory is additionally caught by the `.key` '
      + 'secret rule above, which runs first.',
  },
]

export const EXCLUDE_RULES: ExcludeRule[] = [
  ...HARNESS_ORDER.flatMap(h => HARNESS_SECRETS[h]),
  ...CROSS_HARNESS_SECRETS,
  ...REGENERABLE,
  ...RUNTIME,
]

/**
 * The raw directory each harness owns, $HOME-relative.
 *
 * A Record so the compiler requires an entry per HarnessId. Note that antigravity's dir is INSIDE
 * gemini's — `planSources` drops the nested one when both are selected, or tar would walk the same
 * bytes twice and the size accounting would double-count them.
 */
const RAW_DIR: Record<HarnessId, string> = {
  claude: '.claude',
  codex: '.codex',
  gemini: '.gemini',
  copilot: '.copilot',
  antigravity: '.gemini/antigravity-cli',
  kimi: '.kimi-code',
  // Its DATA lives here; the CLI's own binary install (~/.opencode/bin) is a separate directory
  // this backup has no reason to carry (a binary is reinstallable; the auth.json beside it there is
  // also outside this dir, so this raw dir does not reach it either).
  opencode: '.local/share/opencode',
  hermes: '.hermes',
}

/** Cross-harness data. Always included: a backup without these restores metrics that no filter,
 *  tag, layout or billing basis can interpret. */
const TASK_BOARD_SOURCE = '.agentistics/tasks.json'
const ALWAYS: string[] = [
  '.agentistics/tags.json',
  '.agentistics/workflows',
  // NOT here, deliberately. `preferences.json` travels STAGED (without its retired `team` block),
  // because an older version may have left a bearer token in it. Walking it would put that in the
  // archive verbatim — in the 4 MB default backup the design says is safe to schedule and carry on
  // a pendrive.
  '.agentistics/notifications.json',
  // The local security-event log (`audit.ts`): a record of what happened on this machine.
  '.agentistics/audit.jsonl',
  // NOQ.TRAVA: every answer the no-questions runner typed into a session for the person, with its
  // reason (`sessions/noq-runner.ts`). A record of decisions made on their behalf; nothing regenerates it.
  '.agentistics/noq-answers.jsonl',
  // The event channel's subscriptions: which task, which transitions, who is notified, the note a
  // person wrote on each. That is CONFIGURATION somebody sat down and made — it exists in no other
  // file and nothing regenerates it — and it was missing from the backup until
  // `backup-coverage.lint.test.ts` was written to make an undecided path impossible.
  '.agentistics/event-subscriptions.json',
  // Mobile device endpoints and public subscription keys are user configuration needed to restore push
  // delivery. The VAPID private signing key is separate and excluded above as sealed credential material.
  '.agentistics/mobile-push-subscriptions.json',
  // Known harness accounts and the per-account "available to agents" switch. Identity fields only
  // (account id, label, plan), never credentials; the switch is a choice a person made.
  '.agentistics/accounts.json',
  // Images and files attached to sessions from the web (`sessions/attachment-web.ts`). User
  // content, referenced by sessions that DO travel, and reproducible from nowhere: 97 files / 12 MB
  // on the reference machine. It grows, which is an argument for watching it, not for dropping it —
  // the layer's own size accounting reports it like everything else.
  '.agentistics/attachments',
  // The task BOARD. Titles, descriptions, comments, subtasks, blockers, links, priorities, the
  // claim state and the activity log — every word of it typed by a person or written by an agent
  // working for one, and reproducible from nothing: the sessions it measures survive, but which
  // work they were FOR does not exist anywhere else. Tens of KB.
  TASK_BOARD_SOURCE,
  // The session REGISTRY: label, note, task, account and conversation id of every managed session —
  // what a `lost` row is reopened from. Its tmux names die with the machine; the rest does not.
  '.agentistics/managed-sessions.json',
  // The files attached to those tasks — specs, plans, screenshots pasted into a comment. Same
  // argument as `attachments` above: user content, referenced by records that DO travel, and gone
  // for good if the machine is. It grows, which is an argument for watching it in the size
  // accounting rather than for leaving it behind.
  '.agentistics/task-files',
  // ART.2: what native agents produced into the artifact store (documents, diagrams, tables, review
  // findings, screenshots) — content-addressed blobs the journal's artifact.* events reference.
  // Nothing regenerates them; the journal that names them travels too.
  '.agentistics/artifacts',
  // The index that makes those attachments findable again: which session each was typed
  // into, and when (`attachment-web.ts`'s ATTACHMENT_LOG). It travels WITH them for the
  // obvious reason — restoring the images and losing the record would put every
  // `[Image #N]` back to a chip on the restored machine, which is the defect the record
  // exists to fix. Kilobytes: one line per file.
  '.agentistics/attachment-sends.jsonl',
  // Hash-only composer provenance must survive alongside the conversation it describes.
  '.agentistics/composer-messages',
  // The durable event journal (P1 §6, decision D2). `metrics`, included: its whole point is
  // surviving the harness's own 30-day cleanup, so once a transcript is gone the journal is the
  // ONLY copy of those events — nothing regenerates it. STATED LIMITS, both for a follow-up rather
  // than A1.3: (1) `walkSources` copies a file source as exactly that file, so events committed to
  // `journal.db-wal` and not yet checkpointed into the main file (SQLite checkpoints every ~1000
  // pages) are NOT in the archive; (2) it is a file copy of a live WAL database, not an SQLite
  // online backup, so a copy racing a checkpoint can be torn. A consistent snapshot (`VACUUM INTO`
  // staged like `preferences.json`) answers both. A journal moved by `AGENTISTICS_JOURNAL_DIR`
  // outside the data dir is not under this path and does not travel.
  '.agentistics/journal.db',
  // PRECOS: what the person decided about prices on THIS machine. `adjustments.v1.json` (their discounts
  // and own tariffs, with revision and history — S3) and `pinned/` (the immutable price snapshots that a
  // persisted Benchmark report refers to: without them the report can no longer be reproduced) exist
  // nowhere else and nothing regenerates them. `pricing/cache/` is the opposite and is excluded below.
  '.agentistics/pricing/adjustments.v1.json',
  '.agentistics/pricing/pinned',
  // Claude's deep aggregate. It is the only surviving source of pre-30-day totals once Claude
  // Code's own cleanup has run, and it is 24 KB.
  '.claude/stats-cache.json',
]

export interface PlanInput {
  layers: BackupLayer[]
  harnesses: HarnessId[]
}

export interface SourceEntry {
  /** $HOME-relative, no leading slash. */
  rel: string
  layer: BackupLayer
  /** null when the entry is cross-harness. */
  harness: HarnessId | null
  /** The existing task-board source also carries its workspace siblings (§6.3, §11.1). */
  family?: 'workspace-books'
}

/** Workspace files are siblings of the already-admitted task source, never a directory walk. */
export function sourceMatches(source: SourceEntry, rel: string): boolean {
  if (source.rel === rel) return true
  if (source.family !== 'workspace-books') return false
  const slash = rel.lastIndexOf('/')
  if (rel.slice(0, slash) !== source.rel.slice(0, source.rel.lastIndexOf('/'))) return false
  return /^tasks\.[A-Za-z0-9_-]{1,64}(?:\.sync|\.local-[A-Za-z0-9-]+)?\.json$/.test(rel.slice(slash + 1))
}

/** The exclusion rule that covers `rel`, or null. First match wins. */
export function excludeFor(rel: string): ExcludeRule | null {
  for (const r of EXCLUDE_RULES) {
    if (r.match === 'contains') {
      if (rel.includes(r.pattern)) return r
    } else if (rel.startsWith(r.pattern)) {
      return r
    }
  }
  return null
}

/** Every secret rule, for the sentence the restore prints. */
export function omittedSecrets(): ExcludeRule[] {
  return EXCLUDE_RULES.filter(r => r.reason === 'secret')
}

/** Is `rel` inside `parent` (or equal to it)? */
function within(rel: string, parent: string): boolean {
  return rel === parent || rel.startsWith(parent + '/')
}

/**
 * The sources a backup walks, deduplicated.
 *
 * `metrics` is added whatever the caller asked for. The harness selection scopes two things — the
 * consolidate dir and the raw dir — and nothing else: the cross-harness files are the vocabulary
 * the metrics are read in. The `repos` layer contributes no source here; its content is produced
 * during the backup and lives nowhere in $HOME — a later task carries it into the archive through
 * a separate route.
 */
export function planSources(input: PlanInput): SourceEntry[] {
  const layers = new Set<BackupLayer>([...input.layers, 'metrics'])
  // Order by HARNESS_ORDER so the walk, the sizes and the manifest all list harnesses the same way.
  const harnesses = HARNESS_ORDER.filter(h => input.harnesses.includes(h))
  const out: SourceEntry[] = []

  if (layers.has('metrics')) {
    for (const h of harnesses) out.push({ rel: `.agentistics/sessions/${h}`, layer: 'metrics', harness: h })
    for (const rel of ALWAYS) out.push({ rel, layer: 'metrics', harness: null, ...(rel === TASK_BOARD_SOURCE ? { family: 'workspace-books' as const } : {}) })
  }
  if (layers.has('archive')) out.push({ rel: '.agentistics/archive', layer: 'archive', harness: null })
  if (layers.has('raw')) {
    for (const h of harnesses) out.push({ rel: RAW_DIR[h], layer: 'raw', harness: h })
  }

  // Drop an entry that lives inside another entry of the SAME layer. Cross-layer nesting does not
  // occur (metrics and raw never overlap), and collapsing across layers would lose the layer label.
  const kept = out.filter((e, i) => !out.some((o, j) =>
    j !== i && o.layer === e.layer && o.rel !== e.rel && within(e.rel, o.rel)))

  const seen = new Set<string>()
  return kept.filter(e => {
    const key = `${e.layer}:${e.rel}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
