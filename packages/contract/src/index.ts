/**
 * @agentistics/contract — the wire contract between a machine running agentistics and Agentistics
 * Cloud (E9/E15). The source of truth is `openapi/machine-v1.yaml`; this module is its typed mirror
 * for TypeScript callers (agentop's cloud client), and `contract.test.ts` holds the two together.
 *
 * The files under `openapi/`, `fixtures/` and `CONTRACT.lock` are byte-identical copies of the
 * Cloud's `docs/specs/contract/`; their digest is locked per version and checked on both sides.
 * Change them only by applying the Cloud leader's patch, never by hand here.
 *
 * Tolerant reader: ignore response fields you do not know; treat an unknown `error` by its HTTP
 * status class. Response types below list what v1.5.0 sends; a MINOR may add fields.
 */

export const CONTRACT_VERSION = '1.37.0'

/** (1.37) The only `repo` the cloud form of a run intent takes: `owner/name`, github.com implied (`RunIntentRepo`). */
export const RUN_INTENT_REPO = /^[A-Za-z0-9]([A-Za-z0-9-]{0,37}[A-Za-z0-9])?\/(?!\.{1,2}$)(?!.*\.[Gg][Ii][Tt]$)[A-Za-z0-9._-]{1,100}$/

// ── pairing and tokens ──────────────────────────────────────────────────────────────────────

export const MACHINE_CLIENT_ID = 'agentop'
export const DEVICE_CODE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code'
export const AUTHORIZATION_CODE_GRANT = 'authorization_code'

/** (1.5) Login = pairing: PAR + PKCE S256 + a one-shot loopback redirect (RFC 8252 §7.3). */
export const PUSHED_AUTHORIZATION = {
  requestUriPrefix: 'urn:ietf:params:oauth:request_uri:',
  expiresInS: 600,
  codeExpiresInS: 60,
  codeGrant: 'authorization_code',
  codeChallengeMethod: 'S256',
  codeChallengePattern: '^[A-Za-z0-9_-]{43}$',
  codeVerifierPattern: '^[A-Za-z0-9._~-]{43,128}$',
  codePattern: '^[A-Za-z0-9_-]{43,128}$',
  redirectUriPattern: '^http://127\\.0\\.0\\.1:([0-9]{4,5})/cb$',
  redirectPortRange: { min: 1024, max: 65535 },
  statePattern: '^[A-Za-z0-9._~-]{1,128}$',
  maxStateLength: 128,
  callbackPath: '/cb',
  callbackErrors: ['access_denied', 'server_error'],
} as const

export const OS_VALUES = ['linux', 'macos', 'windows', 'wsl', 'other'] as const
export type MachineOs = (typeof OS_VALUES)[number]
export const PAIRING_MODES = ['device', 'loopback'] as const
export type PairingMode = (typeof PAIRING_MODES)[number]

/** (1.5) What a plan keeps; the copy promises "up to N days or the quota, whichever comes first". */
export const PLANS = {
  free: { name: 'Go', perSeat: false, minSeats: 1, runnerSlots: 0, storageAddon: false, backupQuotaBytes: 2147483648, backupActiveDays: 15, backupRecoverableDays: 15 },
  pro: { name: 'Pro', perSeat: false, minSeats: 1, runnerSlots: 2, storageAddon: true, backupQuotaBytes: 21474836480, backupDaily: 30, backupMonthly: 12 },
  max: { name: 'Max', perSeat: false, minSeats: 1, runnerSlots: 6, storageAddon: true, backupQuotaBytes: 107374182400, backupDaily: 30, backupMonthly: 12 },
  plus: { name: 'Plus', perSeat: true, minSeats: 3, runnerSlots: 2, storageAddon: true, backupQuotaBytes: 21474836480, backupDaily: 30, backupMonthly: 12 },
  enterprise: { name: 'Enterprise', perSeat: true, minSeats: 1, runnerSlots: 2, storageAddon: true, backupQuotaBytes: 21474836480, backupDaily: 30, backupMonthly: 12 },
} as const

/** RFC 9449 proofs signed with the machine's Ed25519 key. `htu` = the Cloud's public URL + path. */
export const DPOP = {
  header: 'DPoP',
  typ: 'dpop+jwt',
  alg: 'EdDSA',
  crv: 'Ed25519',
  proofSkewS: 60,
  maxProofBytes: 2048,
  jtiPattern: '^[A-Za-z0-9_-]{16,64}$',
} as const

export const PATHS = {
  deviceAuthorization: '/oauth/device_authorization',
  pushedAuthorization: '/oauth/par',
  token: '/oauth/token',
  machine: '/v1/machine',
  account: '/v1/machine/account',
  computers: '/v1/machine/computers',
  consent: '/v1/machine/consent',
  disconnect: '/v1/machine/disconnect',
  metrics: '/v1/machine/metrics',
  sharing: '/v1/machine/metrics/sharing',
  backupKey: '/v1/machine/keys/backup',
  prfSessions: '/v1/machine/keys/backup/prf-sessions',
  prfSession: '/v1/machine/keys/backup/prf-sessions/{sessionId}',
  prfSessionDone: '/v1/machine/keys/backup/prf-sessions/{sessionId}/done',
  prfWrap: '/v1/machine/keys/backup/prf-wraps/{credentialId}',
  prfRelay: '/v1/prf-relay/{sessionId}',
  recoveryWrap: '/v1/machine/keys/backup/recovery-wrap',
  senderCerts: '/v1/machine/keys/backup/sender-certs',
  backups: '/v1/machine/backups',
  backup: '/v1/machine/backups/{snapshotId}',
  backupCommit: '/v1/machine/backups/{snapshotId}/commit',
  backupNotices: '/v1/machine/backups/notices',
  backupNoticeRead: '/v1/machine/backups/notices/{noticeId}/read',
  /** (1.23) The board sync of the workspace (05-board-sync.md). */
  board: '/v1/machine/board',
  boardChanges: '/v1/machine/board/changes',
  boardOps: '/v1/machine/board/ops',
  /** (1.9) The machine leg of the tunnel. */
  tunnel: '/v1/machine/tunnel',
  /** (1.12) */
  attention: '/v1/machine/attention',
  /** (1.13) The synced session history. */
  syncUploads: '/v1/machine/sync/uploads',
  syncSessions: '/v1/machine/sync/sessions',
  syncSession: '/v1/machine/sync/sessions/{syncId}',
  syncSessionDek: '/v1/machine/sync/sessions/{syncId}/dek',
  syncSessionHead: '/v1/machine/sync/sessions/{syncId}/head',
  syncSessionDownloads: '/v1/machine/sync/sessions/{syncId}/downloads',
  syncSessionVersions: '/v1/machine/sync/sessions/{syncId}/versions',
  /** (1.31) The plain text of a Nuvem session's history, for its owner's own machines (03-session-sync.md §12). */
  syncSessionTranscript: '/v1/machine/sync/sessions/{syncId}/transcript',
  syncMachine: '/v1/machine/sync/machines/{machineId}',
  /** (1.17 – 1.19) The shared vault. */
  vaultUse: '/v1/vault/use',
  vaultNames: '/v1/vault/names',
  vaultGrantEnd: '/v1/vault/grants/{grantId}/end',
  /** (1.20) The machine's person token. */
  personToken: '/v1/machine/person-token',
  /** (1.21) The shared keys this machine refused itself, for the organization's Audit. */
  machineAudit: '/v1/machine/audit',
  /** (1.24) Viewer approval (02-tunnel.md §5.1–§5.2): the comparison's carriage and the sealed mailbox. */
  machineViewers: '/v1/machine/viewers',
  viewerPairingOffer: '/v1/machine/viewers/{viewerId}/pairing/offer',
  viewerPairing: '/v1/machine/viewers/{viewerId}/pairing',
  mailbox: '/v1/machine/mailbox',
  mailboxAck: '/v1/machine/mailbox/ack',
  /** (1.27) "Rodar em": hand a session to another machine of the same person, or to the Nuvem. */
  runIntents: '/v1/machine/run-intents',
  /** (1.33) "Take to a machine": the sessions this machine's own person offered to it. */
  handoffs: '/v1/machine/handoffs',
  handoffCheckpoint: '/v1/machine/handoffs/{handoffId}/checkpoint',
  handoffDone: '/v1/machine/handoffs/{handoffId}/done',
  /** (1.34) "Send to the Nuvem". Declared for the spec; nothing here calls them yet. */
  importIntent: '/v1/machine/imports/{intentId}',
  importKey: '/v1/machine/imports/{intentId}/key',
  importCheckpoint: '/v1/machine/imports/{intentId}/checkpoint',
  importCommitted: '/v1/machine/imports/{intentId}/committed',
  /** (1.35) "Copy to my workspace": one key of the personal vault, sealed for the Cloud and confirmed in the browser. */
  vaultCopy: '/v1/machine/vault/copy-intents',
  vaultCopyIntent: '/v1/machine/vault/copy-intents/{intentId}',
  vaultCopyValue: '/v1/machine/vault/copy-intents/{intentId}/value',
} as const

/** (1.35) The copy of a personal key (`x-agentistics-constants.vaultCopy`); the HPKE code is `@agentistics/vault` hpke.ts. */
export const VAULT_COPY = {
  path: PATHS.vaultCopy,
  ttlS: 600,
  resultS: 3600,
  maxValueBytes: 65536,
  hpke: { kem: 32, kdf: 1, aead: 1, info: 'agentistics-vault-copy-v1' },
  /** Field ORDER is the wire contract; a missing provider is the empty string. */
  aadFields: ['intentId', 'workspaceId', 'machineId', 'name', 'kind', 'provider'],
  kinds: ['api-key', 'password', 'login', 'env', 'note', 'model-api'],
  providers: ['anthropic', 'gemini', 'openai', 'moonshot', 'groq', 'mistral', 'xai'],
  confirmPath: '/app/copiar',
  disclosure: 'a Cloud decifra quando uma sessão autorizada usa',
} as const

/** (1.33) "Take to a machine": how long an offer waits, what may be promised to continue, how often an open screen asks. */
export const HANDOFF = { ttlDays: 7, resumableHarnesses: ['claude'], recipientKeyId: 'envelopeFingerprint', pollIntervalS: 60 } as const

/** One session offered to this machine (`GET /v1/machine/handoffs`). */
export interface MachineHandoff {
  id: string
  sessionId: string
  seq: number
  size: number
  harness: string
  repo?: string
  branch?: string
  /** false: code and conversation come, with no promise that the harness goes on. */
  resumable: boolean
  expiresAt: string
}

/** (1.17 – 1.19) The shared vault's constants; the HPKE and AAD code is `@agentistics/vault` hpke.ts. */
export const VAULT = {
  usePath: PATHS.vaultUse,
  namesPath: PATHS.vaultNames,
  endPath: PATHS.vaultGrantEnd,
  leaseS: 3600,
  hpke: { kem: 32, kdf: 1, aead: 1, info: 'agentistics-vault-use-v1' },
  aadFields: ['workspaceId', 'machineId', 'sessionId', 'grantId', 'keyId', 'version', 'expiresAt'],
  revokeReasons: ['grant_revoked', 'access_lost', 'machine_gone', 'not_released', 'key_deleted', 'release_changed', 'value_changed'],
} as const

/**
 * (1.20) A short token that acts as the machine's OWNER on the Cloud's own screens (07-person-token.md): asked for as the
 * machine (DPoP) and bound to the same key. `routes` is the closed list it opens; `stepUp.operations` answer 401
 * `stepup_required` (always, or `when` said), because a person token never has a step-up. Only 401 `invalid_token` means the
 * machine itself was refused; the `excludedPrefixes` answer 401 `unauthenticated` (they never read the token).
 */
export const PERSON_TOKEN = {
  path: PATHS.personToken,
  scope: 'person:owner',
  tokenType: 'DPoP',
  expiresInS: 300,
  perMinute: 5,
  perHour: 60,
  routes: [
    { method: 'GET', path: '/v1/me' },
    { method: 'GET', path: '/v1/me/prefs' },
    { method: 'PUT', path: '/v1/me/prefs' },
    { method: 'GET', path: '/v1/me/runners' },
    { method: 'GET', path: '/v1/runner/usage' },
    { method: 'GET', path: '/v1/runner/vault-keys' },
    { method: 'GET', path: '/v1/runner/sessions' },
    { method: 'POST', path: '/v1/runner/sessions' },
    { method: 'DELETE', path: '/v1/runner/sessions/{id}' },
    { method: 'POST', path: '/v1/runner/sessions/{id}/resume' },
    { method: 'POST', path: '/v1/runner/sessions/{id}/suspend' },
    { method: 'POST', path: '/v1/runner/sessions/{id}/cancel' },
    { method: 'POST', path: '/v1/runner/sessions/{id}/handoff' },
    { method: 'DELETE', path: '/v1/runner/sessions/{id}/handoff' },
    { method: 'GET', path: '/v1/org' },
    { method: 'PATCH', path: '/v1/org' },
    { method: 'GET', path: '/v1/org/invitations' },
    { method: 'POST', path: '/v1/org/invitations' },
    { method: 'DELETE', path: '/v1/org/invitations/{invitationId}' },
    { method: 'GET', path: '/v1/org/grants' },
    { method: 'PUT', path: '/v1/org/grants/{kind}/{resourceId}' },
    { method: 'DELETE', path: '/v1/org/grants/{kind}/{resourceId}' },
    { method: 'GET', path: '/v1/org/members' },
    { method: 'PATCH', path: '/v1/org/members/{userId}' },
    { method: 'DELETE', path: '/v1/org/members/{userId}' },
    { method: 'GET', path: '/v1/org/workspaces' },
    { method: 'POST', path: '/v1/org/workspaces' },
    { method: 'PATCH', path: '/v1/org/workspaces/{wsId}' },
    { method: 'GET', path: '/v1/org/workspaces/{wsId}/members' },
    { method: 'PUT', path: '/v1/org/workspaces/{wsId}/members/{userId}' },
    { method: 'DELETE', path: '/v1/org/workspaces/{wsId}/members/{userId}' },
    { method: 'POST', path: '/v1/org/transfer' },
    { method: 'POST', path: '/v1/org/transfer/accept' },
    { method: 'GET', path: '/v1/org/machines' },
    { method: 'GET', path: '/v1/org/history' },
    { method: 'GET', path: '/v1/org/backup' },
    { method: 'GET', path: '/v1/org/audit' },
    { method: 'GET', path: '/v1/org/audit/export' },
    { method: 'GET', path: '/v1/org/audit/stats' },
    { method: 'GET', path: '/v1/org/audit/events' },
    { method: 'GET', path: '/v1/org/audit/events/export' },
    { method: 'GET', path: '/v1/org/audit/events/{eventId}' },
    { method: 'GET', path: '/v1/org/billing' },
    { method: 'GET', path: '/v1/org/budgets' },
    { method: 'GET', path: '/v1/org/budgets/alerts' },
    { method: 'PUT', path: '/v1/org/budgets/{unit}' },
    { method: 'DELETE', path: '/v1/org/budgets/{unit}' },
    { method: 'PUT', path: '/v1/org/budgets/people/{unit}' },
    { method: 'DELETE', path: '/v1/org/budgets/people/{unit}' },
    { method: 'GET', path: '/v1/org/workspaces/{wsId}/budgets' },
    { method: 'PUT', path: '/v1/org/workspaces/{wsId}/budgets/{unit}' },
    { method: 'DELETE', path: '/v1/org/workspaces/{wsId}/budgets/{unit}' },
    { method: 'PUT', path: '/v1/org/workspaces/{wsId}/budgets/people/{userId}/{unit}' },
    { method: 'DELETE', path: '/v1/org/workspaces/{wsId}/budgets/people/{userId}/{unit}' },
    { method: 'GET', path: '/v1/org/domains' },
    { method: 'POST', path: '/v1/org/domains' },
    { method: 'POST', path: '/v1/org/domains/{domainId}/verify' },
    { method: 'DELETE', path: '/v1/org/domains/{domainId}' },
  ],
  excludedPrefixes: ['/v1/org/vault', '/v1/org/billing/checkout', '/v1/org/billing/portal'],
  stepUp: {
    status: 401,
    error: 'stepup_required',
    operations: [
      { method: 'POST', path: '/v1/runner/sessions', when: 'the body asks for shared keys (keyIds)' },
      { method: 'PUT', path: '/v1/org/grants/{kind}/{resourceId}', when: 'always' },
      { method: 'DELETE', path: '/v1/org/grants/{kind}/{resourceId}', when: 'always' },
      { method: 'POST', path: '/v1/org/transfer', when: 'always' },
      { method: 'POST', path: '/v1/org/transfer/accept', when: 'always' },
      { method: 'POST', path: '/v1/org/domains', when: 'always' },
      { method: 'DELETE', path: '/v1/org/domains/{domainId}', when: 'always' },
      { method: 'POST', path: '/v1/org/domains/{domainId}/verify', when: 'the claim is not verified yet' },
      { method: 'GET', path: '/v1/org/audit/export', when: 'always' },
      { method: 'GET', path: '/v1/org/audit/events/export', when: 'always' },
      { method: 'POST', path: '/v1/org/invitations', when: 'the invitation grants an organization or workspace role above Member' },
      { method: 'PATCH', path: '/v1/org/members/{userId}', when: 'the old or the new organization role is above Member' },
      { method: 'DELETE', path: '/v1/org/members/{userId}', when: 'removing someone else, or leaving with a role above Member' },
      { method: 'PUT', path: '/v1/org/workspaces/{wsId}/members/{userId}', when: 'the old or the new workspace role is above Member' },
      { method: 'DELETE', path: '/v1/org/workspaces/{wsId}/members/{userId}', when: 'the role removed is above Member' },
      { method: 'PUT', path: '/v1/org/budgets/{unit}', when: 'the change raises or removes a hard limit' },
      { method: 'DELETE', path: '/v1/org/budgets/{unit}', when: 'removing it raises or removes a hard limit' },
      { method: 'PUT', path: '/v1/org/budgets/people/{unit}', when: 'the change raises or removes a hard limit' },
      { method: 'DELETE', path: '/v1/org/budgets/people/{unit}', when: 'removing it raises or removes a hard limit' },
      { method: 'PUT', path: '/v1/org/workspaces/{wsId}/budgets/{unit}', when: 'the change raises or removes a hard limit' },
      { method: 'DELETE', path: '/v1/org/workspaces/{wsId}/budgets/{unit}', when: 'removing it raises or removes a hard limit' },
      { method: 'PUT', path: '/v1/org/workspaces/{wsId}/budgets/people/{userId}/{unit}', when: 'the change raises or removes a hard limit' },
      { method: 'DELETE', path: '/v1/org/workspaces/{wsId}/budgets/people/{userId}/{unit}', when: 'removing it raises or removes a hard limit' },
    ],
  },
} as const

/**
 * (1.21) What only the machine knows, for the organization's Audit (06-machine-audit.md 0.1.0): a shared key
 * (`vault://org.*` / `vault://ws.*`) it refused itself, without asking the Cloud. Ids only — never a value, a key name or
 * reference, or anything of the personal vault. A batch holds 1–`maxBatch` events in at most `maxBodyBytes` bytes of
 * uncompressed JSON, at most one batch per `minIntervalS`; one event per (session, key, reason) per `coalesceS`; the
 * backlog keeps `backlogMaxEvents` events for `backlogMaxAgeDays` days, the age past which an event is `too_old`.
 */
export const AUDIT = {
  path: PATHS.machineAudit,
  maxBatch: 100,
  maxBodyBytes: 65536,
  minIntervalS: 60,
  coalesceS: 3600,
  backlogMaxEvents: 500,
  backlogMaxAgeDays: 7,
  eventTypes: ['vault.use_denied'],
  denyReasons: ['not_granted', 'confirm_refused', 'offline'],
} as const

/**
 * (1.23) The board sync, mirror of `x-agentistics-constants.board`: limits, enums and field lists. The wire shapes are the
 * spec's schemas (`BoardState`, `BoardChanges`, `BoardOpsRequest`, `BoardOpsResult`); `fixtures/v1/board-*.json` are the
 * examples a client is held to. From a machine, `boardSync` is switched on only in the personal workspace.
 */
export const BOARD = {
  statePath: PATHS.board,
  changesPath: PATHS.boardChanges,
  opsPath: PATHS.boardOps,
  flow: 'boardSync',
  idPatterns: {
    entity: '^[a-z]{1,8}-[A-Za-z0-9_-]{4,64}$',
    status: '^[a-z0-9_]{1,64}$',
    type: '^[A-Za-z0-9_.-]{1,64}$',
    sessionLink: '^(reg|hist|native):[A-Za-z0-9_.:-]{1,128}$',
  },
  batchIdPattern: '^[A-Za-z0-9_-]{16,64}$',
  kinds: ['task', 'subtask', 'link', 'attempt', 'comment', 'thread', 'file', 'criterion', 'sessionLink', 'event', 'status', 'type'],
  revivableKinds: ['status', 'type', 'sessionLink'],
  ops: ['create', 'patch', 'append', 'delete', 'restore', 'claim', 'release'],
  resultStatuses: ['applied', 'merged', 'stale', 'duplicate', 'gone', 'refused'],
  goneReasons: ['deleted', 'unknown', 'parent_deleted'],
  refusedReasons: ['forbidden', 'others_content', 'claim_held', 'unknown_status', 'invalid_status', 'invalid_parent', 'invalid_id', 'invalid_op', 'invalid_field', 'too_large', 'content_refused', 'limit_reached', 'not_restorable', 'protected', 'in_use', 'changed_since'],
  errors: ['invalid_json', 'invalid_body', 'invalid_cursor', 'flow_disabled', 'board_denied', 'board_read_only', 'adoption_pending', 'adoption_required', 'browser_required', 'cursor_expired', 'body_too_large', 'unsupported_media_type'],
  threadKinds: ['topic', 'handback', 'block', 'notice'],
  statusStages: ['queue', 'blocked', 'running', 'qa', 'adjust', 'leader', 'merge', 'ci', 'completed', 'published', 'none'],
  deniedReasons: ['seat', 'role', 'removed'],
  adoptionModes: ['merge', 'fresh'],
  actorKinds: ['person', 'session', 'system'],
  textFromValues: ['request'],
  contentFields: ['ownerRequest', 'stagedSession', 'prompt', 'cwd', 'path', 'deliveries', 'mutedSessions', 'conversation', 'turns', 'overdueNotice', 'restoredBy', 'repoFromSession'],
  setFields: ['labels', 'blockedBy'],
  unionFields: ['participants'],
  localOnlyFields: ['textHeld', 'dueReason.requested', 'updatedAt'],
  protectedStatuses: ['todo', 'in_progress', 'blocked', 'done'],
  defaultStatuses: ['todo', 'in_progress', 'in_review', 'blocked', 'done'],
  defaultTypes: ['core'],
  removedUserId: 'removed',
  maxOps: 500,
  maxBodyBytes: 1048576,
  maxOpBytes: 131072,
  pageSize: 200,
  maxPageSize: 500,
  maxTitle: 500,
  maxDetailBytes: 65536,
  maxBodyTextBytes: 32768,
  maxLabels: 32,
  maxLabelChars: 64,
  maxBlockedBy: 64,
  maxLinksPerTask: 64,
  maxCriteriaPerTask: 200,
  maxTasks: 50000,
  maxLiveEntities: 500000,
  maxEventsPerTask: 5000,
  maxLeaseMs: 86400000,
  clockToleranceMs: 300000,
  pullIntervalS: 60,
  batchIdempotencyDays: 30,
  restoreDays: 30,
  tombstoneDays: 400,
  conflictKeepDays: 30,
  rateLimits: { opsPerMinute: 60, pullsPerMinute: 120 },
} as const

/**
 * (1.24, tunnel 1.3.0) Viewer approval, mirror of `x-agentistics-constants.viewerApproval` (02-tunnel.md §5). The Cloud
 * carries the comparison's public values and relays sealed instructions; it never opens an envelope and never adds a
 * viewer. A machine adds one only from an envelope it opens against a key it already pins.
 */
export const VIEWER_APPROVAL = {
  viewersPath: PATHS.machineViewers,
  offerPath: PATHS.viewerPairingOffer,
  pairingPath: PATHS.viewerPairing,
  mailboxPath: PATHS.mailbox,
  mailboxAckPath: PATHS.mailboxAck,
  sasLabel: 'agentistics-sas-v1',
  /** (1.25, tunnel 1.4.0, §5.5) The code back's label and how many times the person may type it on the candidate. */
  confirmLabel: 'agentistics-sas-confirm-v1',
  confirmEntries: 3,
  commitmentPattern: '^[0-9a-f]{64}$',
  noncePattern: '^[A-Za-z0-9+/]{21}[AQgw]==$',
  attemptPattern: '^[A-Za-z0-9_-]{16,64}$',
  deviceIdPattern: '^[A-Za-z0-9_-]{1,64}$',
  pairingTtlS: 600,
  mailboxTypes: ['viewer.approve', 'viewer.revoke', 'viewer.pins'],
  reservedTypes: ['backupkey.share'],
  mailboxTtlS: 604800,
  maxItemsPerPost: 8,
  maxEnvelopeBytes: 16384,
  maxBodyBytes: 196608,
  maxHeldPerRecipient: 256,
  pageSize: 100,
  maxAckIds: 100,
  envelopeVersion: 2,
  instanceIdPrefix: 'agentistics-cloud:',
  errors: ['viewer_not_found', 'recipient_not_found', 'no_pairing', 'attempt_changed', 'pairing_taken', 'self_pairing', 'pairing_incomplete', 'viewer_revoked', 'envelope_mismatch', 'unsupported_type', 'mailbox_full', 'flow_disabled'],
  rateLimits: { perPersonPer15Min: 600 },
} as const

export type MailboxType = (typeof VIEWER_APPROVAL.mailboxTypes)[number]
export type DeviceKind = 'machine' | 'viewer'
export interface DeviceRef { kind: DeviceKind; id: string }

/** (1.24) envelope-crypto v2 as sealed; the Cloud reads the clear header only. */
export interface SealedEnvelopeWire {
  v: 2
  senderMachineId: string
  recipientMachineId: string
  senderPublicKey: string
  ephemeralPublicKey: string
  instanceId: string
  iv: string
  ciphertext: string
  tag: string
  createdAt: string
}

/** (1.24) `ViewerPairing`: the live attempt for one pending viewer. */
export interface ViewerPairingWire {
  viewerId: string
  attempt: string
  commitment: string
  approver: { kind: DeviceKind; id: string; publicKey: string; label: string | null } | null
  nonceT: string | null
  nonceV: string | null
  startedAt: string
  expiresAt: string
}

/** (1.24) `GET /v1/machine/viewers`. */
export interface MachineViewersResponse {
  userId: string
  viewers: { viewerId: string; label: string; publicKey: string; fingerprint: string; status: 'pending' | 'approved'; createdAt: string; pairing: ViewerPairingWire | null }[]
  machines: { machineId: string; name: string; envelopeKey: string; envelopeFingerprint: string; remoteAccess: boolean }[]
}

export interface PairingOfferRequest { attempt: string; nonce: string }
export interface MailboxPostItem { to: DeviceRef; t: MailboxType; subject: string; envelope: SealedEnvelopeWire }
export interface MailboxPostRequest { items: MailboxPostItem[] }
export interface MailboxPostResponse { accepted: number; duplicates: number }
export interface MailboxItem { id: string; from: DeviceRef; t: MailboxType; subject: string; envelope: SealedEnvelopeWire; createdAt: string }
export interface MailboxPage { items: MailboxItem[]; more: boolean }
export interface MailboxAckRequest { ids: string[] }
export interface MailboxAckResponse { removed: number }

/** (1.23, tunnel 1.2.0) Frames of the tunnel a machine receives beyond the relay's own. */
export const TUNNEL_FRAMES = {
  'board.changed': { direction: 'cloud-to-machine', since: 'tunnel 1.2.0', body: { rev: 'integer' } },
  'hello.runnerCert': { direction: 'machine-to-cloud', since: 'tunnel 1.5.0', body: { runnerCert: 'RunnerCert' } },
  'presence.runnerCert': { direction: 'cloud-to-viewer', since: 'tunnel 1.5.0', body: { runnerCert: 'RunnerCert' } },
  'open.admit': { direction: 'cloud-to-machine', since: 'tunnel 1.6.0', body: { admit: { publicKey: 'string', fingerprint: 'string', label: 'string' } } },
} as const

/**
 * (1.26, tunnel 1.5.0, RN.5) The per-execution certificate of the Nuvem (Cloud `rn5-identidade.md` §2). The verifier is
 * `@agentistics/contract/runner-cert` (isomorphic, WebCrypto); the vectors are `fixtures/v1/runner-cert.json`.
 */
export const RUNNER_CERT = {
  version: 1,
  alg: 'Ed25519',
  domain: 'agentistics-runner-cert/v1.',
  bodyFields: ['personId', 'workspaceId', 'runnerSessionId', 'executionId', 'machineId', 'x25519Pub', 'notBefore', 'notAfter'],
  maxValidityS: 86400,
  skewS: 60,
  refusals: ['malformed', 'unpinned', 'bad_signature', 'wrong_person', 'too_long', 'not_yet_valid', 'expired', 'wrong_machine'],
} as const

/** (1.26) Only on the ephemeral machine of one Nuvem execution; absent on every paired machine. */
export interface CloudRunner {
  runnerSessionId: string
  executionId: string
  certFingerprint: string
  expiresAt: string
}

/** (1.23) Who may read and write the board, by role. */
export const PERMISSIONS = {
  workspace: {
    'board.read': ['viewer', 'member', 'admin'],
    'board.write': ['member', 'admin'],
    'board.manage': ['admin'],
  },
  organization: { 'board.org.read': ['owner', 'admin'] },
} as const

export const PAIRING = {
  deviceCodeExpiresInS: 600,
  pollIntervalS: 5,
  /** RFC 8628 §3.5: add this to the interval after each `slow_down` (and after a 429). */
  slowDownIncrementS: 5,
  accessTokenExpiresInS: 900,
  /** A machine that has not refreshed for this long must pair again. */
  refreshIdleDays: 90,
  userCodeAlphabet: 'BCDFGHJKLMNPQRSTVWXZ',
  maxFormBytes: 4096,
} as const

export const MACHINE_KINDS = ['device', 'server', 'onprem'] as const
export type MachineKind = (typeof MACHINE_KINDS)[number]

/** The C15 switches shown at pairing, each its own consent. */
export const FLOW_NAMES = ['metrics', 'sessionTitles', 'sessionSync', 'remoteAccess', 'backup', 'boardSync'] as const
export type PairingFlows = Record<(typeof FLOW_NAMES)[number], boolean>
export const DEFAULT_FLOWS: PairingFlows = { metrics: true, sessionTitles: true, sessionSync: true, remoteAccess: true, backup: true, boardSync: false }
/** (1.6) What a machine may switch ON for itself (`PUT /v1/machine/consent`); switching any flow off is always allowed. */
export const MACHINE_ENABLEABLE_FLOWS = ['metrics', 'sessionTitles', 'backup'] as const

/** (1.6) GET /v1/machine/account: the account of this machine's owner. */
export interface MachineAccount {
  email: string | null
  emailMasked: string | null
  /** Open set. */
  plan: string
  usage: { bytes: number; quotaBytes: number } | null
  /** Open set (`github`, `google`, `email`, …). */
  signInMethods: string[]
  /** Optional, open set of what the server offers. Absent = an older server: behave as before. */
  capabilities?: string[]
  /** Optional ISO time a pending account-recovery wait ends. Absent or null = none pending. */
  recoveryPendingUntil?: string | null
}

/** (1.6) GET /v1/machine/computers. Read-only: a computer is removed in the browser at `manageUrl`. */
export interface MachineComputer {
  id: string
  name: string
  os: MachineOs | null
  lastSeenAt: string
  lastBackupAt: string | null
  thisMachine: boolean
  /** (1.26) The Nuvem's ephemeral machine only. */
  cloudRunner?: CloudRunner
}
export interface MachineComputers {
  computers: MachineComputer[]
  manageUrl: string
}

/** (1.6) GET /v1/machine/consent and the answer to PUT. */
export interface MachineConsent {
  machineId: string
  flows: PairingFlows
}
export interface MachineConsentChange extends MachineConsent {
  changed: (typeof FLOW_NAMES)[number][]
  purged: { titles: number; samples: number }
}

export interface DeviceAuthorizationForm {
  client_id: typeof MACHINE_CLIENT_ID
  /** X25519 envelope public key, standard base64 SPKI DER (the envelope-crypto.ts format). */
  envelope_key: string
  name: string
  kind?: MachineKind
  /** (1.5) Open set: any 1-32 char token; an unknown one is stored as `other`. */
  os?: string
}

/** (1.5) POST /oauth/par — the same fields plus the PKCE challenge and the loopback redirect. */
export interface PushedAuthorizationForm extends DeviceAuthorizationForm {
  redirect_uri: string
  code_challenge: string
  code_challenge_method: 'S256'
  state: string
}

export interface PushedAuthorizationResponse {
  request_uri: string
  expires_in: number
  /** Open it in the system browser AS IS. */
  authorization_url: string
}

/** (1.5) POST /oauth/token, grant `authorization_code`. */
export interface AuthorizationCodeTokenForm {
  client_id: typeof MACHINE_CLIENT_ID
  grant_type: typeof AUTHORIZATION_CODE_GRANT
  code: string
  code_verifier: string
  redirect_uri: string
}

export interface DeviceAuthorizationResponse {
  device_code: string
  user_code: string
  verification_uri: string
  verification_uri_complete: string
  expires_in: number
  interval: number
}

export interface PairedTokenResponse {
  access_token: string
  token_type: 'DPoP'
  expires_in: number
  /** Bound to the machine key; not rotated. Returned once, at pairing. */
  refresh_token: string
  machine_id: string
  workspace_id: string
  flows: PairingFlows
}

export type RefreshedTokenResponse = Omit<PairedTokenResponse, 'refresh_token'>

export type OAuthErrorCode =
  | 'invalid_request'
  | 'invalid_client'
  | 'invalid_grant'
  | 'invalid_dpop_proof'
  | 'unsupported_grant_type'
  | 'authorization_pending'
  | 'slow_down'
  | 'expired_token'
  | 'access_denied'
  | 'invalid_redirect_uri'
  | 'loopback_disabled'

/** (1.5) The workspace's plan; `id` is an open set. `backup` is null where the Cloud serves none. */
export interface MachinePlan {
  id: string
  backup: { quotaBytes: number; usedBytes: number } | null
}

export interface MachineSelf {
  id: string
  name: string
  kind: MachineKind
  /** (1.5) Null when the machine did not say (or paired before 1.5). */
  os: MachineOs | null
  plan: MachinePlan
  ownerUserId: string
  signingFingerprint: string
  envelopeFingerprint: string
  flows: PairingFlows
  pairedAt: string
  lastRefreshAt: string
  revokedAt: null
  workspaceId: string
  /** (1.36) `workspaceId` is the owner's own personal workspace. ABSENT: the server does not say, never false. */
  personalOwn?: boolean
  /** (1.26) The Nuvem's ephemeral machine only. */
  cloudRunner?: CloudRunner
}

// ── encrypted backup (1.1) ──────────────────────────────────────────────────────────────────
// Everything is sealed on the device; the Cloud stores and returns these values and opens none.

export const BACKUP = {
  maxChunks: 6000,
  chunkBytes: 4 * 1024 * 1024,
  tagBytes: 16,
  maxPartBytes: 4 * 1024 * 1024 + 16,
  maxWrapBytes: 4096,
  maxSenders: 100,
  maxBodyBytes: 8192,
  maxCommitBodyBytes: 1024 * 1024,
  urlExpiresInS: 900,
  pendingUploadExpiresInH: 6,
  purgeWithinDays: 30,
  manifestPart: 'manifest',
  snapshotIdPattern: '^[A-Za-z0-9_-]{16,64}$',
  recoveryWindowDays: 15,
  noticesPageSize: 50,
  noticesMaxPageSize: 100,
  prf: {
    maxWraps: 5,
    pendingExpiresInH: 24,
    sessionExpiresInS: 600,
    pollMaxWaitS: 25,
    maxRelaySealBytes: 512,
    maxRelayBodyBytes: 1024,
    maxLabel: 64,
    credentialIdBytes: { min: 16, max: 64 },
    userHandleBytes: 16,
    sessionIdPattern: '^[A-Za-z0-9_-]{22}$',
    relayInfo: 'agentistics/bk/prf-relay/v1',
    wrapInfo: 'agentistics/bk/prf-wrap/v1',
  },
  rotationWindowMin: 15,
  maxRetiredKeys: 10,
} as const

/** A snapshot's data key wrapped to the backup key. All byte fields are standard base64. */
export interface DekWrap {
  v: 1
  senderPublicKey: string
  ephemeralPublicKey: string
  nonce: string
  ct: string
}

/** The backup private key wrapped under the recovery words. */
export interface RecoveryWrap {
  v: 1
  nonce: string
  ct: string
}

export interface SenderCert {
  v: 1
  senderPublicKey: string
  cert: string
}

export interface SenderCertRequest {
  senderCert: SenderCert
}

export interface BackupKeyRequest {
  publicKey: string
  fingerprint: string
  recoveryWrap: RecoveryWrap
}

/** (1.3) A published sender certificate; `revokedAt` set = its machine was revoked then. */
export interface HeldSenderCert extends SenderCert {
  revokedAt: string | null
}

/** (1.3) What a machine needs to restore. Nothing in it opens without the recovery words. */
export interface BackupKey {
  publicKey: string
  fingerprint: string
  recoveryWrap: RecoveryWrap
  wrapVersion: number
  senderCerts: HeldSenderCert[]
}

export interface BackupKeySet {
  fingerprint: string
  wrapVersion: 1
}

export interface RecoveryWrapRequest {
  recoveryWrap: RecoveryWrap
  expectedVersion: number
}

export interface RecoveryWrapSet {
  wrapVersion: number
}

export interface BackupStart {
  snapshotId: string
  chunks: number
  /** PLAINTEXT size of the object. */
  totalBytes: number
  manifestBytes: number
}

export interface SignedPart {
  /** Chunk index ("0", "1", …) or "manifest". */
  part: string
  url: string
  /** Send these with the request, exactly. */
  headers: Record<string, string>
  expiresIn: number
}

export interface BackupUpload {
  snapshotId: string
  upload: SignedPart[]
}

export interface BackupCommit {
  dekWrap: DekWrap
  chunkDigests: string[]
}

export interface BackupCommitted {
  id: string
  state: 'committed'
  committedAt: string
}

export interface BackupSummary {
  id: string
  machineId: string
  state: 'committed'
  chunks: number
  totalBytes: number
  manifestBytes: number
  createdAt: string
  committedAt: string
}

/** (1.2) A snapshot that left the Free plan's active window: unreadable until Pro, destroyed at `recoverableUntil`. */
export interface BackupRecoverable extends Omit<BackupSummary, 'state'> {
  state: 'recoverable'
  recoverableUntil: string
}

export interface BackupList {
  backups: BackupSummary[]
  recoverable: BackupRecoverable[]
  overQuota: boolean
}

/** (1.2) A warning before a backup leaves the active window (`recovery`) or is destroyed (`deletion`). */
export interface BackupNotice {
  id: string
  snapshotId: string
  machineId: string
  step: 'recovery' | 'deletion'
  daysBefore: number
  dueAt: string
  createdAt: string
}

/** (1.5, `include=machine_paired`) A computer was connected to the person's account. */
export interface MachinePairedNotice {
  id: string
  snapshotId: null
  machineId: string
  step: 'machine_paired'
  daysBefore: null
  dueAt: string
  createdAt: string
  machineName: string
  os: MachineOs | null
  mode: PairingMode
}

export interface BackupNotices {
  notices: (BackupNotice | MachinePairedNotice)[]
  nextCursor: string | null
}

export interface BackupDetail extends BackupSummary {
  dekWrap: DekWrap
  chunkDigests: string[]
  download: SignedPart[]
}

// ── metrics ingest ──────────────────────────────────────────────────────────────────────────

export const METRICS = {
  bodyVersion: 1,
  maxBodyBytes: 2 * 1024 * 1024,
  maxDecodedBytes: 8 * 1024 * 1024,
  maxRulesBytes: 256 * 1024,
  maxBatch: 50,
  minPushIntervalS: 60,
  clockSkewFlagMs: 5 * 60_000,
  maxSamples: 120,
  maxText: 1024,
  maxLabel: 500,
  maxSources: 1000,
} as const

export const SAMPLE_METRICS = ['cpu', 'ram', 'gpu', 'vram', 'disk', 'net_rx', 'net_tx'] as const
export const T2_FIELDS = ['title', 'first_prompt', 'user_label', 'user_note'] as const
/** CLOSED: every status is durable progress — advance the cursor past each session in `results`. */
export const SESSION_STATUSES = ['applied', 'unchanged', 'stale', 'not_shared'] as const
export type SessionStatus = (typeof SESSION_STATUSES)[number]

/** A key with one of these names on a session, on the body or on `operational` refuses the push (422). Never send content. */
export const CONTENT_FIELDS = [
  'content', 'contents', 'message', 'messages', 'transcript', 'prompt', 'prompts', 'response', 'responses', 'completion',
  'code', 'output', 'outputs', 'tool_input', 'tool_inputs', 'tool_result', 'tool_results', 'diff', 'patch', 'attachments',
  'events', 'journal', 'agentMetrics',
] as const

type Counts = Record<string, number>
type Tree = Record<string, Record<string, number | Record<string, number>>>

/** One session: identity, T1 usage metadata, T2 labels. `null` on an optional field = absent. */
export interface SessionMetrics {
  session_id: string
  harness: string
  /** The journal position the metrics were computed at; the highest wins. */
  seq: number
  project_path: string
  start_time: string
  git_remote?: string | null
  model?: string | null
  end_time?: string | null
  duration_minutes?: number | null
  active_minutes?: number | null
  user_message_count?: number | null
  assistant_message_count?: number | null
  user_chars?: number | null
  user_char_messages?: number | null
  assistant_chars?: number | null
  assistant_char_messages?: number | null
  input_tokens?: number | null
  output_tokens?: number | null
  cache_read_input_tokens?: number | null
  cache_creation_input_tokens?: number | null
  cache_creation_1h_input_tokens?: number | null
  cache_creation_5m_input_tokens?: number | null
  context_tokens?: number | null
  context_window?: number | null
  compact_count?: number | null
  compact_ms?: number | null
  compact_dropped_tokens?: number | null
  cost_usd?: number | null
  tool_counts?: Counts | null
  tool_output_tokens?: Counts | null
  tool_errors?: number | null
  tool_error_categories?: Counts | null
  skill_uses?: Counts | null
  mcp_tool_call_count?: number | null
  mcp_tool_names?: string[] | null
  languages?: string[] | null
  git_commits?: number | null
  git_pushes?: number | null
  lines_added?: number | null
  lines_removed?: number | null
  files_modified?: number | null
  user_interruptions?: number | null
  user_response_times?: number[] | null
  message_hours?: number[] | null
  user_message_timestamps?: string[] | null
  uses_task_agent?: boolean | null
  uses_mcp?: boolean | null
  uses_web_search?: boolean | null
  uses_web_fetch?: boolean | null
  daily?: Tree | null
  model_usage?: Tree | null
  title?: string | null
  first_prompt?: string | null
  user_label?: string | null
  user_note?: string | null
}

export type MinAvgMax = { min: number; avg: number; max: number }
export type HardwareSample = { minute: string } & Partial<Record<(typeof SAMPLE_METRICS)[number], MinAvgMax>>

export interface OperationalReport {
  agent_version?: string | null
  platform?: string | null
  arch?: string | null
  counts?: Counts | null
  samples?: HardwareSample[] | null
}

export interface IngestRequest {
  v: typeof METRICS.bodyVersion
  sent_at: string
  operational?: OperationalReport | null
  sessions?: SessionMetrics[]
}

export interface IngestResult {
  results: { session_id: string; harness: string; seq: number; status: SessionStatus }[]
  t0: 'full' | 'online_only'
  titles: 'kept' | 'stripped'
  redacted: number
  droppedFields: number
  clockSkewMs: number
  clockSkewFlagged: boolean
  cadence: { minIntervalS: number; maxBatch: number }
}

export interface ShareSource {
  type: 'repo' | 'project' | 'none'
  value: string
}

export interface SharingRules {
  mode: 'denylist' | 'allowlist'
  sources: ShareSource[]
}

export interface ContractError {
  error: string
  field?: string
  index?: number
  maxBatch?: number
  flow?: string
  reason?: string
  retryAfterSec?: number
  requestId?: string
  missing?: string[]
  quotaBytes?: number
  usedBytes?: number
  fingerprint?: string
  wrapVersion?: number
  /** (1.23) `body_too_large` on board ops. */
  maxOps?: number
  maxBodyBytes?: number
  /** (1.23) `cursor_expired` on board changes. */
  forgottenThrough?: number
}
