/**
 * SECRETS.4 §5.2 / §11 S4.1 lint over the vault and its consumers:
 *  - no `Buffer.allocUnsafe` (the shared pool keeps copies of whatever passed through it);
 *  - no module-level variable may hold a secret. Enforced as: EVERY module-level mutable binding in
 *    these files is listed below with the reason it holds no secret (or, for the one that does, why
 *    that is the rule and not a breach). A new one fails here until somebody writes its reason.
 */
import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = join(import.meta.dir, '..', '..', '..', '..')
const pkg = (p: string) => join(ROOT, 'packages', p)

function ts(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? (e.name === '__fixtures__' ? [] : ts(join(dir, e.name))) : /\.ts$/.test(e.name) && !/\.test\.ts$/.test(e.name) ? [join(dir, e.name)] : [])
}

const FILES = [
  ...ts(pkg('vault/src')),
  ...ts(pkg('server/server/vault')),
  pkg('server/server/backup/github-store.ts'),
  pkg('server/server/backup/github-api.ts'),
  pkg('server/server/backup/github-cli.ts'),
  pkg('server/server/preferences.ts'),
]

/** file (relative to packages/) → binding → why it is not a secret held at module level. */
const ALLOWED: Record<string, Record<string, string>> = {
  'vault/src/recovery-words.ts': { INDEX: 'the public BIP-39 word → index table', BY_PREFIX: 'the public 4-letter prefix → index table' },
  'vault/src/protectors/memory.ts': { store: 'the TEST-ONLY in-memory protector; the host never offers it outside `bun test`' },
  'vault/src/protectors/presence.ts': { _gestureListener: 'the service\'s progress callback; it receives no argument, so no key material can pass through it' },
  'server/server/vault/engine-secrets.ts': { ENGINE_CODES: 'refusal codes', VAULT_ACTIONS: 'audit action names' },
  'server/server/vault/cloud-copy.ts': { refusedAt: 'audit pacing: refusal code + caller id (running session id, unknown reason or person route) + intent or item id → when that line was written; no value, secret name or key' },
  'server/server/vault/ops.ts': { _gate: 'the step-up gate function (S4.7)', HUMAN_OPS: 'op names that count as human activity', GH_HEADERS_IN: 'header names', GH_METHODS: 'HTTP methods', _installed: 'a flag' },
  'server/server/vault/service.ts': {
    _lockHooks: 'callbacks run on lock (they DROP key material, they hold none)',
    _pw: 'COFRE.DESBLOQUEIO: a COUNT of consecutive wrong vault passwords and the instant the pause ends — never a password, a hash of one or key material',
    _fresh: 'the SHA-256 of the single-use fresh-unlock proof + the session and action it is bound to + a timestamp (review H2); the token itself goes only to the page that unlocked; no key material',
    fido2Memo: 'a boolean + timestamp: whether the libfido2 tools exist (PERF.WHICH); no key material',
    _unlockWindowAnchorMs: 'a timestamp (ms) of the last gesture+code unlock — the per-day window; no key material',
    _windowIo: 'a promise chain serialising writes/deletes of the window file (a timestamp + a MAC); no key material',
    _vaultDir: 'a path', _role: 'holder|client', _lang: 'a language reader', _io: 'the IO adapter', _fs: 'the fs adapter',
    _scryptForTests: 'KDF cost parameters', _override: 'test protectors', _autoInit: 'test init policy', _soonForTests: 'test presence kinds reported as coming soon',
    _opened: 'THE one place the human DEK lives — in the service process only (role holder), zeroed by lockVault; §5.2 makes this the rule, not a breach',
    _last: 'the last open state; its DEK (if any) is the same buffer as _opened, zeroed with it',
    _lastAttemptMs: 'a time', _inflight: 'a pending open', _lastChecked: 'detection reasons in words', _initFailure: 'a reason in words',
    _hardening: 'the §5.3 hardening report (states and reasons)', _hardeningRun: 'a pending hardening report',
    _lockedBy: 'why it is locked (a word)', _confirmSeenAtLock: 'the "confirm each use" setting at the last lock (a boolean)',_onState: 'the state-change listener (engine-api 1.6 onStateChange; carries a reason word, never a key)', _recoveryTodo: 'the re-enrolment steps owed (words)', _now: 'a clock',
    _autoClock: 'the idle clock (times)', _autoTimer: 'a timer', _onAutoLock: 'a notifier',
    _pending: 'THE DEK between a gesture and its code (§2.2): service-only, at most 120 s, zeroed on a wrong code, on expiry and by lockVault',
    _onInit: 'a reporter', _migrators: 'migrator objects (paths, no values)', _migratedThisOpen: 'a flag', _migrating: 'a pending report', _onUse: 'an activity hook', _beatAt: 'a throttle timestamp', _armAt: 'a throttle timestamp', _heartbeat: 'the tab heartbeat capability stores only its sha256 hash and throttle timestamp, never the token',
  },
  'server/server/vault/grant-requests.ts': { _requests: 'COFRE.M3: pending agent asks — references as typed, a verified session id, a reason; never a value', _now: 'a clock' },
  'server/server/vault/gate.ts': {
    RECOVERY_ALLOWED: 'action names', _mem: 'the step-up counters (integrity, not secret — §2.3)', _now: 'a clock',
    _grantKey: 'the in-memory HMAC key that signs 5-minute read grants (§2.4: minted at start, never on disk); signs, decrypts nothing',
    _enrolSeed: 'a NEW TOTP seed while it is being enrolled (§2.5): ≤ 10 min, served once, zeroed on confirm/expiry/restart',
    _flow: 'a deadline (ms) + the session it belongs to, after which the wizard\'s one verified code stops standing for later steps; no key material', _enrolWrong: 'a wrong-code counter for one enrolment',
    _heldPresence: 'the presence KEK + the NEXT data key between the wizard\'s presence step and its confirmed recovery key (leader decision 2026-10-02): ≤ 10 min, bound to one session, zeroed on lock/expiry/commit',
    _presenceCommitActive: 'a boolean setup-transaction mutex, with no key, words or user data; prevents another request from replacing recovery entropy during an authorized save',
    _heldEpoch: 'a numeric lock/replacement generation, with no key or user data; a failed save may restore its bounded proof only if this generation is unchanged',
    _setupProof: 'a deadline (ms) + the session that already spent the setup code; never the code itself',
    _gestures: 'how many presence prompts of one request were answered (counts only, for the page\'s progress line)',
    _setup: 'the one-time SETUP code a page needs for a FIRST enrolment (review S2): 8 digits, 10 min, single use; authorises, decrypts nothing',
    _recovery: 'NEW recovery entropy while its words are confirmed (§4.2): ≤ 10 min, zeroed on confirm/expiry',
    _localProof: 'a deadline (ms) + the session whose loopback page gave ONE presence gesture (v2.98.1); no key material',
    _recoverPage: 'a deadline (ms) + the session whose loopback page recovered with the 24 words (v2.98.1); never the words',
    _recoverWrong: 'a wrong-words counter and a pause deadline for the page recovery (v2.98.1)',
    _liveDeliveryGrants: 'nonces (random, not derived from any credential) of the unspent single-use `delivery` grants, with their expiry (ms), so a spent or expired one is refused (ENTREGA.GARANTIDA §2.3.1); authorises one move, decrypts nothing',
  },
  'server/server/vault/machine-secrets-host.ts': { cached: 'the one machine-secrets instance for the current vault directory; it holds the wrapping machine key in memory (zeroed on dispose), never a sealed value', cloudCached: 'the one Cloud machine-key instance (the kept-secret-key keyring) for the current vault directory; it holds the wrapping machine key in memory (zeroed on dispose), never a sealed value' },
  'server/server/vault/http.ts': { LOOPBACK_HOSTS: 'host names that mean "this computer"' },
  'server/server/vault/grants.ts': {
    _auditJobs: 'pending promises of the Cloud audit queue (CLOUD.U13b); they resolve to nothing and hold no value',
    _grants: 'per-session grants (VAULT.PERSONAL §8): item ids and reference names, NEVER a value; memory only, dropped on lock',
    _now: 'a clock',
    _markerDir: 'test-only override of the directory for grant markers; a path, no value',
    _scrubCalls: 'call times per session for the scrub rate limit (60/min); no text, no value',
    _scrubbers: 'a compiled scrubber per granted session: holds the granted values\' FORMS so served copies can be scrubbed; dropped with the grant and on lock (the service holds the DEK anyway)',
    _confirmEachUseOverride: 'test-only feature flag override; production reads the persisted vault setting',
    _epoch: 'the in-memory lock generation; never secret material',
    _revocations: 'a count of revokes per session id, read by a grant still being made; no secret material',
    _requests: 'pending use requests and their metadata; values never enter the request',
    _approvals: 'session/reference approval deadlines; no secret material',
    _requestSeq: 'monotonic request id counter',
    _useTtlMs: 'how long a use request waits (a duration); a test seam',
    _revokeListeners: 'engine lifecycle callbacks; session ids only, never secret material',
    _vaultCloud: 'the Cloud client seam (CLOUD.COFRE M.1/M.2): names, use and end; it holds no token, value or key (the machine client keeps its access token in its own memory)',
    _grantSeq: 'how many grants each session has started (BAIXA-B: the last to start stores); counts, no secret material',
    _remote: 'per-session organization/workspace grants (CLOUD.COFRE §6): key ids, names and the Cloud grantId, NEVER a value; memory only',
    _leases: 'THE RULE, not a breach (CLOUD.COFRE §6, SECRETS.4): a delivered organization/workspace value is held in memory for its lease (≤1 h, never past the release expiry) and nowhere else; zeroed and dropped on expiry, vault.revoked, a Cloud refusal, a revoke, sign-out and session end',
    _masks: 'THE RULE, not a breach (CLOUD.COFRE §6): every remote value delivered to a session stays in memory ONLY to mask it in that session\'s output until the session ends (the process still holds it); never served, never on disk',
    _maskScrubbers: 'the compiled scrubber over _masks (value FORMS), per session, until the session ends',
    _refusedRemote: 'grantId+keyId pairs the Cloud refused for good; ids only',
    _refusedGrants: 'Cloud grant ids the Cloud said are over; ids only',
    _held: 'Cloud grant ids asked for per session and not in use yet, closed with the session; ids only',
    _latestGrantId: 'the grant id of each session\'s last grant request; ids only',
    _remoteGen: 'a cut counter per session (a fetch that started before a cut never stores); no secret material',
    _remoteGenAll: 'a cut counter for sign-out; no secret material',
    _pendingEnd: 'Cloud grant ids still to close with POST /v1/vault/grants/:id/end; ids only',
    _endInFlight: 'the POST …/end already on the wire per Cloud grant id, so it is never asked twice; ids and promises only',
    _inflight: 'Cloud grant ids carried by a grant still being made (never closed under it); ids and counts only',
    _sessionLive: 'the session-liveness probe (the fleet hub by default, a test seam); a function, no data',
    _sweepTimer: 'the interval handle of the lease/session-end sweep',
    _sweeping: 'a re-entrancy flag of the sweep',
  },
  'server/server/vault/mobile.ts': {
    _now: 'a clock',
    _markerDir: 'test-only override of the directory for grant markers; a path, no value',
    _challenges: 'WebAuthn challenges (random bytes, public by nature): 60 s, single use, bound to one session',
    _tokens: 'single-use gesture tokens from a verified passkey assertion: 60 s, bound to session + action; authorise, decrypt nothing',
    _windows: 'per-session deadlines (ms) of the opt-in 30-second code reveal window; no key material',
  },
  'server/server/vault/phone.ts': {
    _now: 'a clock',
    _markerDir: 'test-only override of the directory for grant markers; a path, no value',
    _challenges: 'WebAuthn challenges (random, public by nature) + the PRF salt (public input): 60 s, single use, bound to one session',
    _requests: 'phone enrol requests: label, match code, session, status; no key material',
  },
  'server/server/vault/personal.ts': {
    _now: 'a clock',
    _markerDir: 'test-only override of the directory for grant markers; a path, no value',
    _imports: 'a parsed .env import between its preview and its commit (VAULT.PERSONAL): <= 10 min, bound to one session, single use, every value blanked on commit/expiry',
  },
  'server/server/vault/cloud-machine-migrate.ts': {
    NONCE: 'a random id of this process, so a confirmation never runs in the process that staged; no secret',
    _crashAt: 'a test seam: the name of a point to inject a crash at',
    _seen: 'a test seam: the names of the crash points reached',
    _cloudFiles: 'the tail of the in-process queue the migration steps and the Cloud store writes run behind (a promise; no value)',
    _unreadableAudited: '"<kind>:<sha256 of a CIPHERTEXT>" pairs already audited as unopenable — never a plaintext, a key or a path',
  },
  'server/server/vault/cloud-machine-admin.ts': {
    BLOB_PROTECTORS: 'the closed set of protector ids that keep ONE blob per directory (a constant of names; no value)',
    _crashAt: 'a test seam: the name of a point to inject a crash at',
    _seen: 'a test seam: the names of the crash points reached',
  },
  'server/server/vault/rekey.ts': { SKIP_DIRS: 'directory names the rotation scan skips', _crashAt: 'a test seam: the name of a point to inject a crash at' },
  'server/server/vault/sleep-watch.ts': { _proc: 'the gdbus monitor child process handle', _winProc: 'the powershell.exe session-event child process handle (WSL)', _exitHooked: 'a flag: the exit hook that stops both is registered' },
  'server/server/vault/socket.ts': { _handler: 'the op dispatcher', _server: 'the listening socket' },
  'server/server/preferences.ts': {
    _tmpSeq: 'a counter', _testOnlyDisableLock: 'a test flag', _testOnlyForceLockVanished: 'a test flag',
    _testOnlyAcquireTimeoutMsOverride: 'a test number', _writeChain: 'a promise chain',
    rawPrefsMemo: 'the file\'s raw JSON keyed by its stat (PERF.SLOW) — the preferences file holds no secret',
  },
}

const DECL = /^(?:export\s+)?(?:let|var)\s+([A-Za-z_$][\w$]*)|^(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:new\s+(?:Map|Set|WeakMap|Array)\b|\[\s*\])/

describe('secret hygiene in the vault and its consumers', () => {
  test('no Buffer.allocUnsafe', () => {
    const offenders = FILES.filter(f => /allocUnsafe/.test(readFileSync(f, 'utf8'))).map(f => relative(ROOT, f))
    expect(offenders).toEqual([])
  })

  test('every module-level mutable binding has a stated reason (no module-level secret)', () => {
    const unexplained: string[] = []
    for (const f of FILES) {
      const rel = relative(join(ROOT, 'packages'), f)
      for (const line of readFileSync(f, 'utf8').split('\n')) {
        const m = DECL.exec(line)
        if (!m) continue
        const name = (m[1] ?? m[2])!
        if (!ALLOWED[rel]?.[name]) unexplained.push(`${rel}: ${name}`)
      }
    }
    expect(unexplained).toEqual([])
  })

  // VAULT.V4 §3.6: the only functions that hand a personal VALUE to a caller are the human reveal and the
  // agent gate (and `useRef`, a one-line wrapper over it). Anything else that returns `value: string` from the
  // personal/grant surface is a door around the confirmation, and fails here until it is removed or argued.
  test('only authorizeUse / revealField (and useRef, its wrapper) return a personal value', () => {
    const ALLOWED_VALUE_RETURNS = new Set(['authorizeUse', 'useRef', 'revealField'])
    const offenders: string[] = []
    for (const f of ['grants.ts', 'personal.ts', 'personal-http.ts', 'ops.ts'].map(n => pkg(`server/server/vault/${n}`))) {
      for (const line of readFileSync(f, 'utf8').split('\n')) {
        const m = /^export\s+(?:async\s+)?function\s+(\w+)\b.*(?:\bvalue\??:\s*string|Record<string,\s*string>)/.exec(line)
        if (m && !ALLOWED_VALUE_RETURNS.has(m[1]!)) offenders.push(`${relative(ROOT, f)}: ${m[1]}`)
      }
    }
    expect(offenders).toEqual([])
    expect(readFileSync(pkg('server/server/vault/grants.ts'), 'utf8')).not.toMatch(/export\s+(?:async\s+)?function\s+(?:grantEnv|resolveGrant)\b/)
  })

  // §3.6 by import: only these modules may call `revealField` (the human reveal route, the agent gate, the scrubber,
  // and the filtered legacy env). Anything else importing it is a new door around the confirmation.
  test('only the allow-listed modules import revealField', () => {
    const ALLOWED_IMPORTERS = new Set(['personal.ts', 'personal-http.ts', 'grants.ts'])
    const dir = pkg('server/server/vault')
    const offenders: string[] = []
    const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)])
    for (const f of walk(pkg('server/server')).filter(x => /\.tsx?$/.test(x) && !/\.test\.tsx?$/.test(x))) {
      const text = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
      if (!/\brevealField\b/.test(text)) continue
      const rel = relative(dir, f)
      if (!ALLOWED_IMPORTERS.has(rel)) offenders.push(relative(ROOT, f))
    }
    expect(offenders).toEqual([])
  })
})
