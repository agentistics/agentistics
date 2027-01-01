/**
 * remote-runner/main.ts — `agentop cloud-runner`: the headless mode a remote execution runs.
 *
 * HIDDEN on purpose: it is in no `--help`, no release note, no screen. Everything it needs arrives in the environment of the
 * launcher (names below) except the one secret, the lease, which is a FILE.
 *
 *   AGX_LEASE_FILE   path of the lease (default /run/secrets/lease) — bare token or JSON {leaseToken, workspaceId, executionId, personId, hubUrl}
 *   AGX_HUB_URL · AGX_WORKSPACE_ID · AGX_EXECUTION_ID · AGX_SESSION_ID   (the file may carry the first three)
 *   (no NO_PROXY / HTTP(S)_PROXY / ALL_PROXY: refused)
 *   AGX_PROXY_URL · AGX_PROXY_CA          REQUIRED (no direct road to the hub): the outbound proxy (https, mTLS; plain http only on loopback) and the runner CA (public;
 *                                         NODE_EXTRA_CA_CERTS also names it)
 *   the lease file may also carry tlsCert/tlsKey (PEM): the execution's mTLS client certificate, held in memory for the local relay
 *   AGX_REPO (owner/name) · AGX_BRANCH    what to clone     AGX_WORK_ROOT (/work) · AGX_HOME (/home/runner)
 *   AGX_HARNESS (claude) · AGX_MODE · AGX_MODEL · AGX_PROMPT_FILE   an initial session to open by itself (absent: wait for the viewer)
 *   AGX_RESUME=1                          resume from the last checkpoint instead of starting
 *   AGX_LOCAL_PORT (47291)                the host's port INSIDE the sandbox
 *
 * DEPLOYMENT (RN.4b): a Kubernetes Secret volume is READ-ONLY, so the file cannot be removed there and `takeLeaseFile` refuses
 * (closed, as designed). The launcher therefore COPIES the Secret to an emptyDir (tmpfs, 0400, this uid) and points `AGX_LEASE_FILE`
 * at the copy. Not done here; it is the launcher's job and is exercised by the RN.4b end-to-end.
 * KNOWN, for the RN.4b E2E: resuming a Gemini session in `plan`/`accept-edits` is refused (the harness has no mode table in
 * `mode-spec.ts`, so `setMode` fails: closed); and right after a Claude reopen the footer may not be drawn yet. Neither is promised.
 *
 * Exit codes: 0 suspended or lease over (clean) · 1 refused · 2 usage · 86 the harness was killed for memory (oom.ts) · 87 the checkpoint's base
 * commit no longer exists (`base_gone`: the hub stops the session and counts no loss).
 *
 * What it does, in order (the design notes live here, not in a public document):
 *   1. takes the lease into memory and REMOVES its file before any child exists (children share the uid); trades it for an
 *      ephemeral machine credential + certificate (`POST /v1/runner/{ws}/executions/{id}/identity`; 410 ends the run cleanly);
 *      the Ed25519 (DPoP) and X25519 (envelope) keys are generated here and never written;
 *   Every call of THIS process to the hub (identity, heartbeat, checkpoints, tunnel) leaves through the proxy (hub-net.ts);
 *   the runner refuses to start with `NO_PROXY`/`*_PROXY` set.
 *   2. starts the local mTLS relay on 127.0.0.1 (relay.ts) and the ordinary host with a scrubbed environment (env.ts: the dummy key
 *      and the relay URL, nothing else inherited), clones through the relay, or restores the last checkpoint on a resume;
 *   3. opens the tunnel (tunnel 1.6.0: `hello.runnerCert`, `open.admit`), one slot, one project; opens (or reopens, with the mode put back) the
 *      harness session through the host's own door — plan, ask and accept-edits only, bypass is refused, not clamped;
 *   4. loop: renew the lease, checkpoint at the end of every turn, suspend when idle (idle.ts: 5 quiet minutes — harness waiting,
 *      tree CPU < 0.02 / total < 0.05 vCPU, no child beyond the harness and the MCPs IT declares; or 60 minutes with the harness
 *      waiting, a background process alive, no event and no viewer, which lists the processes lost), and on SIGTERM.
 *      A suspension or SIGTERM mid-turn interrupts the harness and waits up to 10 s for it before the checkpoint; a turn that
 *      does not stop leaves the last committed one. Each turn's request is told to the hub (`open-turn`, turn-prompt.ts) so a
 *      lost turn is redone once by the execution that resumes (or restarts) it.
 *   Checkpoint = `agentistics-checkpoint/v1` (kms-l2): `committed` is told only after the bytes landed; the lost processes ride
 *   with it as an entry. Hub routes: identity, heartbeat, checkpoints/key, checkpoints/{seq} (PUT), checkpoints/latest,
 *   checkpoints/{seq}/committed (cloud-http.ts). A harness's base URL: Claude `ANTHROPIC_BASE_URL`, Gemini
 *   `GOOGLE_GEMINI_BASE_URL` (HTTPS, or plain HTTP to localhost only — hence the relay).
 */
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { join } from 'node:path'
import type { ChatTurn } from '@agentistics/core'
import { PATHS } from '@agentistics/contract'
import { createNodeBackend } from '../../../contract/src/envelope/backend-node'
import { TunnelClient } from '../cloud/tunnel/client'
import { createRemoteOpener } from '../cloud/tunnel/remote-open'
import { loopbackApi, loopbackStream } from '../cloud/tunnel/service'
import { ViewerStore } from '../cloud/tunnel/viewers'
import type { SealedStore } from '../cloud/identity'
import { TUNNEL_CONTRACT, TUNNEL_VERSION_HEADER } from '../cloud/tunnel/wire'
import { readCappedJson } from '../cloud/capped-body'
import { takeCheckpoint, restoreCheckpoint, type CheckpointPorts, type TakeResult } from './checkpoint-io'
import { cloudHistory, cloudKms, cloudTransport, heartbeat } from './cloud-http'
import { inheritedProxyVars, startHubNet, type HubNet } from './hub-net'
import { childEnv } from './env'
import { bunExec, text, type Exec } from './exec'
import { cloneThroughProxy } from './git'
import { capacityOf, encodeProjectDir, guardOpener, singleProjectApi } from './guard'
import { harnessFilesFor } from './harness-files'
import { createHistoryReporter, type HistoryFacts, type HistoryPorts } from './history'
import { createCloudSession, exchangeLease, generateRunnerKeys, LeaseEndedError, readLeaseFile, takeLeaseFile, type LeaseFile } from './lease'
import { DEFAULT_ROLES, harnessRunning, linuxProcFs, measure, readProcs, type ProcInfo } from './proc-tree'
import { readDeclaredMcpSplit } from './declared-mcp'
import { startConnectRelay, type ConnectRelay } from './connect-relay'
import { startRelay, type Relay } from './relay'
import { resumeThroughFleet } from './resume'
import { runRemote, type FleetView, type RunnerConfig, type RunnerExit, type RunnerPorts } from './runner'
import { createOomWatch, OOM_EXIT_CODE, readOomKills } from './oom'
import { tailOf } from './transcript-tail'
import { lastRequest } from './turn-prompt'
export { TRANSCRIPT_TAIL_BYTES } from './transcript-tail'
import type { RemoteMode } from './mode'

export interface MainEnv {
  leaseFile: string; hubUrl: string; workspaceId: string; executionId: string; sessionId: string
  proxyUrl: string; proxyCa?: string; repo: string; branch?: string; workRoot: string; home: string
  harness: string; mode?: string; model?: string; promptFile?: string; resume: boolean; localPort: number
}

/**
 * The only proxy addresses accepted: `https://…`, or plain `http://` to a LOOPBACK literal (127.0.0.0/8, `[::1]`, `localhost`),
 * which is development and tests. No variable widens this. The whole RAW string is matched, never a prefix and never a normalised
 * URL: `new URL` turns `2130706433` or `0x7f.1` into 127.0.0.1, and git or a harness may split userinfo and backslashes another way.
 */
export function isAllowedProxyUrl(url: string): boolean {
  if (url.startsWith('https://')) return true
  const m = /^http:\/\/(?:\[::1\]|[Ll][Oo][Cc][Aa][Ll][Hh][Oo][Ss][Tt]|127(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3})(?::(\d{1,5}))?(?:\/[A-Za-z0-9._~\/-]*)?$/.exec(url)
  return m !== null && Number(m[1] ?? 0) <= 65535
}

/** Set on the host this mode starts, and only there: it lets `/api/fleet/chat?all=1` answer the whole conversation. */
export const RUNNER_HOST_ENV = 'AGX_RUNNER_HOST'
/** The most read of the host's whole conversation: past this it is not sent. */
const CONVERSATION_MAX_BYTES = 64 * 1024 * 1024

export type EnvParse = { ok: true; env: MainEnv; lease: LeaseFile } | { ok: false; error: string }

/**
 * Turns the launcher's variables into one validated config. The lease is read into memory and its FILE IS REMOVED here, before
 * anything is spawned (the IO is injected so the tests can watch it).
 */
export function parseEnv(e: Record<string, string | undefined>, take: (path: string) => ReturnType<typeof takeLeaseFile> = takeLeaseFile, peek: (path: string) => LeaseFile | null = p => readLeaseFile(p)): EnvParse {
  const leaseFile = e.AGX_LEASE_FILE ?? '/run/secrets/lease'
  // The WHOLE environment is validated BEFORE the lease file is taken: a launcher that is misconfigured must not burn the lease
  // (taking it removes the file, and it is single-use) on an attempt that was never going to run. The file is only PEEKED at first,
  // because the hub, workspace and execution may come from it.
  const need = (v: string | undefined, name: string) => (v ? null : name)
  const missingOf = (l: LeaseFile | null) => [
    need(l?.hubUrl ?? e.AGX_HUB_URL, 'AGX_HUB_URL'), need(l?.workspaceId ?? e.AGX_WORKSPACE_ID, 'AGX_WORKSPACE_ID'), need(l?.executionId ?? e.AGX_EXECUTION_ID, 'AGX_EXECUTION_ID'),
    need(e.AGX_SESSION_ID, 'AGX_SESSION_ID'), need(e.AGX_PROXY_URL, 'AGX_PROXY_URL'), need(e.AGX_REPO, 'AGX_REPO'),
  ].filter(Boolean)
  const peeked = peek(leaseFile)
  const before = missingOf(peeked).filter(n => peeked || /SESSION_ID|PROXY_URL|REPO/.test(n as string))
  if (before.length) return { ok: false, error: `missing: ${before.join(', ')}` }
  // Without https there is no relay, so no model-call signal: a working turn nobody watches would be cut at 60 minutes. Fail closed,
  // before the single-use lease is taken.
  if (!isAllowedProxyUrl(e.AGX_PROXY_URL!)) return { ok: false, error: 'AGX_PROXY_URL must be an https:// address (mTLS); plain http is accepted only for a loopback host (127.0.0.0/8, [::1], localhost)' }
  const taken = take(leaseFile)
  if (!taken.ok) return { ok: false, error: taken.error }
  const lease = taken.lease
  const hubUrl = lease.hubUrl ?? e.AGX_HUB_URL, workspaceId = lease.workspaceId ?? e.AGX_WORKSPACE_ID, executionId = lease.executionId ?? e.AGX_EXECUTION_ID
  const missing = missingOf(lease)
  if (missing.length) return { ok: false, error: `missing: ${missing.join(', ')}` }
  return {
    ok: true, lease,
    env: {
      leaseFile, hubUrl: hubUrl!, workspaceId: workspaceId!, executionId: executionId!, sessionId: e.AGX_SESSION_ID!, proxyUrl: e.AGX_PROXY_URL!,
      ...(e.AGX_PROXY_CA ? { proxyCa: e.AGX_PROXY_CA } : {}), repo: e.AGX_REPO!, ...(e.AGX_BRANCH ? { branch: e.AGX_BRANCH } : {}),
      workRoot: e.AGX_WORK_ROOT ?? '/work', home: e.AGX_HOME ?? '/home/runner', harness: e.AGX_HARNESS ?? 'claude',
      ...(e.AGX_MODE ? { mode: e.AGX_MODE } : {}), ...(e.AGX_MODEL ? { model: e.AGX_MODEL } : {}), ...(e.AGX_PROMPT_FILE ? { promptFile: e.AGX_PROMPT_FILE } : {}),
      resume: e.AGX_RESUME === '1', localPort: Number(e.AGX_LOCAL_PORT ?? 47291),
    },
  }
}

/** `host:port` of the hub, as a `CONNECT` names it. */
function hubAuthority(hubUrl: string): string {
  const u = new URL(hubUrl)
  return `${u.hostname.toLowerCase()}:${u.port || 443}`
}

/** A sealed store that is only memory: the runner's viewers and keys never touch a disk. */
function memoryStore(): SealedStore {
  const m = new Map<string, Uint8Array>()
  return { dir: 'memory', read: async f => m.get(f) ?? null, write: async (f, _p, b) => { m.set(f, b) }, remove: async f => { m.delete(f) } }
}

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))

/**
 * The whole conversation of the runner's session, as its own host shows it (scrubbed), never the chat view's last window: the
 * history numbers turns from the conversation's start. null: no session yet, or nothing to read.
 */
export async function readConversation(localBase: string, sessionId: string | null, fetchImpl: typeof fetch = fetch, signal?: AbortSignal): Promise<{ turns: ChatTurn[]; model?: string } | null> {
  if (!sessionId) return null
  const r = await fetchImpl(`${localBase}/api/fleet/chat?id=${encodeURIComponent(sessionId)}&all=1`, signal ? { signal } : {})
  if (!r.ok) return null
  const chat = ((await readCappedJson(r, CONVERSATION_MAX_BYTES)) ?? {}) as { turns?: ChatTurn[]; unavailable?: string; model?: string; older?: string }
  // A capped read would number the turns from the wrong place: send nothing rather than that.
  if (chat.unavailable || chat.older || !Array.isArray(chat.turns)) return null
  return { turns: chat.turns, ...(chat.model ? { model: chat.model } : {}) }
}

/** The runner's history, wired: what `runRemote` calls at every turn end, and the cursor that rides with the checkpoint. */
export function runnerHistory(o: {
  facts: HistoryFacts
  localBase: string
  /** The harness session as the host names it now. */
  sessionId: () => string | null
  post: HistoryPorts['post']
  log: (line: string) => void
  resume: boolean
  fetch?: typeof fetch
}) {
  const reporter = createHistoryReporter(o.facts, {
    read: signal => readConversation(o.localBase, o.sessionId(), o.fetch, signal),
    post: o.post, sleep, now: Date.now, log: o.log,
  }, { resume: o.resume })
  return { ports: { history: (o?: Parameters<typeof reporter.report>[0]) => reporter.report(o) }, cursor: () => reporter.snapshot(), restore: (kept: unknown) => reporter.restore(kept) }
}

export async function runCloudRunner(argv: readonly string[], processEnv: Record<string, string | undefined> = process.env): Promise<number> {
  void argv
  // Before the single-use lease is taken: Bun obeys these over an explicit proxy, so the hub would be tried directly.
  const inherited = inheritedProxyVars(processEnv)
  if (inherited.length) { console.error(`cloud-runner: unset ${inherited.join(', ')} (the runner's way out is AGX_PROXY_URL only)`); return 2 }
  const parsed = parseEnv(processEnv)
  if (!parsed.ok) { console.error(`cloud-runner: ${parsed.error}`); return 2 }
  const { env, lease } = parsed
  const log = (l: string) => console.error(`[remote-runner] ${l}`)

  // The runner CA is the PROXY's (public). With an https proxy nothing runs without the execution's certificate.
  const caPath = processEnv.NODE_EXTRA_CA_CERTS ?? env.proxyCa
  let ca: string | undefined
  if (env.proxyUrl.startsWith('https://')) {
    if (!lease.tlsCert || !lease.tlsKey) { log('the execution has no mTLS client certificate; refusing to run without it'); return 1 }
    try { ca = caPath ? readFileSync(caPath, 'utf8') : undefined } catch { log('the runner CA could not be read'); return 1 }
  }
  // Every call of this process to the hub goes through the proxy, with the lease on that hop (hub-net.ts).
  let hub: HubNet
  try {
    hub = await startHubNet({ hubUrl: env.hubUrl, proxyUrl: env.proxyUrl, ...(ca ? { proxyCa: ca } : {}), ...(lease.tlsCert ? { cert: lease.tlsCert } : {}), ...(lease.tlsKey ? { key: lease.tlsKey } : {}), leaseToken: lease.leaseToken, log })
  } catch (e) { log((e as Error).message); return 2 }

  const keys = generateRunnerKeys()
  const exchange = () => exchangeLease({ fetch: hub.fetch, hubUrl: env.hubUrl, workspaceId: env.workspaceId, executionId: env.executionId, leaseToken: lease.leaseToken, keys, ...(lease.personId ? { personId: lease.personId } : {}) })
  const first = await exchange()
  if (!first.ok) {
    hub.stop()
    if (first.kind === 'lease_over') { log('the lease is over; nothing to do'); return 0 }
    log(`identity refused: ${first.reason}`)
    return 1
  }
  const session = createCloudSession({ exchange, keys, hubUrl: env.hubUrl })
  await session.identity()
  const identity = first.identity

  const workDir = join(env.workRoot, env.repo.split('/')[1]!)
  const projectId = encodeProjectDir(workDir)

  // The local relay: the one mTLS client. Children (and git) talk plain HTTP to 127.0.0.1 and never see the certificate or the proxy.
  let relay: Relay | null = null
  let connectRelay: ConnectRelay | null = null
  // The idle rule's activity signal from outside the sandbox: the last token-spending model call the relay saw answered 2xx (idle.ts).
  let lastModelCall: number | null = null
  if (env.proxyUrl.startsWith('https://') && lease.tlsCert && lease.tlsKey) {
    relay = startRelay({ upstream: env.proxyUrl, tls: { cert: lease.tlsCert, key: lease.tlsKey, ...(ca ? { ca } : {}) }, leaseToken: lease.leaseToken, log, onModelCall: () => { lastModelCall = Date.now() } })
    connectRelay = await startConnectRelay({ upstream: env.proxyUrl, tls: { cert: lease.tlsCert, key: lease.tlsKey, ...(ca ? { ca } : {}) }, leaseToken: lease.leaseToken, relayPort: relay.port, deny: hubAuthority(env.hubUrl), log })
  }
  const childProxy = relay?.url ?? env.proxyUrl
  const base = childEnv(processEnv, { proxyUrl: childProxy, ...(connectRelay ? { connectUrl: connectRelay.url } : {}), home: env.home, ...(env.proxyCa && !relay ? { caFile: env.proxyCa } : {}) })
  const exec: Exec = (argv, o) => bunExec(argv, { ...o, env: o?.env ?? base })

  // The host this mode talks to: the ordinary agentop server, started with the scrubbed environment so the sessions it spawns inherit it.
  const serverEnv = { ...base, PORT: String(env.localPort), SERVE_STATIC: '0', [RUNNER_HOST_ENV]: '1' }
  // In the compiled binary `process.execPath` IS agentop; under bun (dev, tests) it is `bun`, and the entry script comes after it.
  const self = basename(process.execPath).startsWith('bun') ? [process.execPath, process.argv[1]!, 'server'] : [process.execPath, 'server']
  const server = Bun.spawn(self, { env: serverEnv, stdout: 'ignore', stderr: 'ignore', stdin: 'ignore' })
  const localBase = `http://127.0.0.1:${env.localPort}`
  const local = singleProjectApi(loopbackApi(localBase), { projectId, path: workDir })
  for (let i = 0; i < 100; i++) { try { if ((await fetch(`${localBase}/api/health`)).ok) break } catch { /* not yet */ } await sleep(300) }

  const stop = stopSignals()
  const kms = cloudKms({ fetch: hub.fetch, hubUrl: env.hubUrl, workspaceId: env.workspaceId, executionId: env.executionId, session, stop })
  const transport = cloudTransport({ fetch: hub.fetch, hubUrl: env.hubUrl, workspaceId: env.workspaceId, executionId: env.executionId, session, stop })
  let conversationId: string | null = null
  let baseCommit = ''
  const files = harnessFilesFor(env.harness, env.home, workDir)
  if (!files) { log(`harness ${env.harness} has no transcript reader here`); server.kill(); relay?.stop(); connectRelay?.stop(); hub.stop(); return 1 }
  const ckPorts: CheckpointPorts = {
    exec, workDir, harness: env.harness, harnessSessionRef: () => conversationId, harnessFiles: files, kms, repo: env.repo, netEnv: base,
    journal: async () => ({ bytes: new Uint8Array(0), seq: 0 }),
  }

  const openLocal = guardOpener(createRemoteOpener({ local, ceiling: () => 'accept-edits', log }), log)
  let fleetRow: FleetView | null = null
  let prev: { at: number; procs: ProcInfo[] } | null = null
  let roles = DEFAULT_ROLES
  let mcpAt = 0

  const viewers = new ViewerStore(memoryStore())
  let tunnel: TunnelClient | null = null
  const prompt = env.promptFile ? readFileSync(env.promptFile, 'utf8') : undefined

  const history = runnerHistory({
    facts: { harness: env.harness, projectLabel: env.repo, machineLabel: 'Nuvem', ...(env.model ? { model: env.model } : {}), ...(env.branch ? { branch: env.branch } : {}) },
    localBase,
    sessionId: () => fleetRow?.sessionId ?? null,
    post: cloudHistory({ fetch: hub.fetch, hubUrl: env.hubUrl, workspaceId: env.workspaceId, executionId: env.executionId, session }),
    log, resume: env.resume,
  })

  const ports: RunnerPorts = {
    now: Date.now, sleep, alive: () => !stop.asked(), signalled: stop.asked, untilSignal: stop.signal, log,
    ...history.ports,
    ...(relay ? { lastModelCallAt: () => lastModelCall } : {}),
    async prepareWorkspace(resume) {
      // A resume takes its branch from the manifest: `--branch` of one deleted on the remote would fail the clone for good.
      const cloned = await cloneThroughProxy(exec, { repo: env.repo, ...(env.branch && !resume ? { branch: env.branch } : {}), workDir, proxyUrl: childProxy, env: base })
      if (!cloned.ok) throw new Error(`clone: ${cloned.reason}`)
      baseCommit = cloned.baseCommit
      if (!resume) return { baseCommit, resumeRef: null, nextSeq: 1 }
      const latest = await transport.latest()
      if (!latest) return { baseCommit, resumeRef: null, nextSeq: 1 }
      const r = await restoreCheckpoint(ckPorts, { sessionId: env.sessionId, executionId: env.executionId, seq: latest.seq }, latest.stream)
      baseCommit = r.baseCommit ?? baseCommit
      conversationId = r.harnessSessionRef
      history.restore(r.history)
      if (r.lost.length) log(`the previous run was suspended with these processes lost: ${r.lost.join(' | ')}`)
      return { baseCommit, resumeRef: r.harnessSessionRef, nextSeq: latest.seq + 1 }
    },
    async startTunnel() {
      tunnel = new TunnelClient({
        cloudUrl: env.hubUrl, identity: { machineId: identity.machineId, workspaceId: env.workspaceId, envelopePublicKey: keys.envelopePublic, envelopePrivateKey: keys.envelopePrivatePkcs8 },
        ownerUserId: identity.certBody.personId, backend: createNodeBackend(), viewers, connect: hub.connect, admitViewer: v => viewers.admit({ ...v, scope: 'interact', approvedAt: new Date().toISOString(), source: 'sealed' }),
        upgradeHeaders: () => session.signedHeaders(PATHS.tunnel),
        probe: async () => { const r = await hub.fetch(`${env.hubUrl}${PATHS.tunnel}`, { headers: { ...(await session.signedHeaders(PATHS.tunnel)), [TUNNEL_VERSION_HEADER]: TUNNEL_CONTRACT } }); return { status: r.status, body: {} } },
        ports: { local, stream: loopbackStream(localBase), log, remoteSessions: () => true, openSession: openLocal },
        capacity: () => capacityOf({ projectId, harness: env.harness, openSessions: fleetRow ? 1 : 0, now: new Date() }),
        agent: 'agentop/cloud-runner', runnerCert: () => session.currentCert(), onUnauthorized: retryUnauthorized,
      })
      tunnel.start()
      return { stop: () => tunnel?.stop(), viewers: () => tunnel?.status().viewers ?? 0 }
    },
    async openSession(i) {
      const r = await openLocal({ idempotencyKey: crypto.randomUUID(), projectId, harness: i.harness, permissionMode: i.mode as 'plan' | 'ask' | 'accept-edits', ...(i.model ?? env.model ? { model: i.model ?? env.model } : {}), ...(i.prompt ? { prompt: i.prompt } : {}) }, { viewerId: 'runner', label: 'runner' })
      return r.ok ? { ok: true, sessionId: r.sessionId } : { ok: false }
    },
    async resumeSession(ref, mode) {
      const r = await resumeThroughFleet(local, { conversationId: ref, harness: env.harness, mode, log })
      return r.ok ? { ok: true, sessionId: r.sessionId } : { ok: false }
    },
    async fleet() {
      try {
        const r = await local.fetch('GET', '/api/fleet', {}, undefined)
        fleetRow = fleetViewOf(text(r.body), env.harness)
        if (fleetRow?.conversationId) conversationId = fleetRow.conversationId
      } catch { /* keep the last view */ }
      return fleetRow
    },
    async measure() {
      const procs = readProcs(linuxProcFs())
      const now = Date.now()
      // The MCP servers the harness itself declares are not activity: read from its config, refreshed at most every 30 s. One the REPOSITORY declares that burns more than MCP_CPU_MAX (0.10 vCPU) is.
      if (now - mcpAt > 30_000) { mcpAt = now; const d = readDeclaredMcpSplit(env.home, workDir); roles = { ...DEFAULT_ROLES, declaredMcp: d.all, repoMcp: d.repo } }
      const m = prev ? measure(prev.procs, procs, now - prev.at, { selfPid: process.pid, roles }) : { treeCpu: 0, totalCpu: 0, active: [], children: measure(procs, procs, 1, { selfPid: process.pid, roles }).children }
      prev = { at: now, procs }
      return m
    },
    async heartbeat() {
      try {
        const id = await session.identity()
        void id
        return await heartbeat({ fetch: hub.fetch, hubUrl: env.hubUrl, workspaceId: env.workspaceId, executionId: env.executionId, leaseToken: lease.leaseToken })
      } catch (e) { return e instanceof LeaseEndedError && e.why === 'lease_over' ? 'lease_over' : 'ok' }
    },
    checkpoint: (seq, lost) => takeCheckpoint(ckPorts, { sessionId: env.sessionId, executionId: env.executionId, seq, baseCommit, ...(lost ? { lost } : {}), history: history.cursor() }, (s, stream) => transport.put(s, stream)),
    committed: (r: TakeResult, o?: { final?: boolean; mode?: string; resent?: boolean }) => transport.committed(r, o),
    interrupt: id => act(local, { action: 'interrupt', id }),
    sendPrompt: (id, prompt) => act(local, { action: 'prompt', id, text: prompt }),
    openTurn: { put: t => transport.putOpenTurn(t), get: () => transport.getOpenTurn() },
    async turnPrompt() {
      // Only Claude's transcript is read: any other harness's turn is told as "cannot be redone".
      if (env.harness !== 'claude') return lastModelCall === null ? null : { id: String(lastModelCall), prompt: null }
      const conv = conversationId
      if (!conv) return null
      const tail = await readTail(join(env.home, '.claude', 'projects', encodeProjectDir(workDir), `${conv}.jsonl`))
      return tail === null ? null : lastRequest(tail)
    },
    oomKilled: createOomWatch(() => readOomKills(p => readFileSync(p, 'utf8')), () => harnessRunning(readProcs(linuxProcFs()), DEFAULT_ROLES)),
  }

  const cfg: RunnerConfig = {
    sessionId: env.sessionId, executionId: env.executionId, workspaceId: env.workspaceId, projectId, harness: env.harness, resume: env.resume,
    ...(env.resume ? { resumeMode: env.mode ?? 'ask' } : {}),
    ...(env.resume || !(env.mode || env.promptFile) ? {} : { initial: { harness: env.harness, ...(env.mode ? { mode: env.mode } : {}), ...(env.model ? { model: env.model } : {}), ...(prompt ? { prompt } : {}) } }),
  }
  let exit: RunnerExit
  try { exit = await runRemote(cfg, ports) } finally { server.kill(); relay?.stop(); connectRelay?.stop(); hub.stop() }
  log(`exit: ${exit.kind}${exit.kind === 'suspend_failed' ? ` (${exit.reason})` : ''}${exit.kind === 'suspended' && exit.lost.length ? ` (lost: ${exit.lost.join(' | ')})` : ''}`)
  return exitCode(exit)
}

/** This execution's row of `/api/fleet`, stamped with the instant of the snapshot it came from. Throws on a body that is not JSON. */
export function fleetViewOf(body: string, harness: string): FleetView | null {
  const o = JSON.parse(body) as { polledAtMs?: number; sessions?: { id: string; state: string; harness: string; conversationId?: string; actionable?: boolean; mode?: { id?: string } }[] }
  const row = (o.sessions ?? []).find(x => x.harness === harness && x.actionable !== false && x.state !== 'closed' && x.state !== 'exited')
  if (!row) return null
  const mode = remoteModeOf(row.mode)
  return { sessionId: row.id, state: row.state, conversationId: row.conversationId ?? null, ...(mode ? { mode } : {}), ...(o.polledAtMs ? { polledAtMs: o.polledAtMs } : {}) }
}

/** SIGTERM/SIGINT as the runner reads them: whether one arrived, and a promise of the first. */
export function stopSignals(on: (sig: 'SIGTERM' | 'SIGINT', f: () => void) => unknown = (s, f) => process.on(s, f)): { asked(): boolean; signal(): Promise<void> } {
  let asked = false
  let told = () => {}
  const first = new Promise<void>(r => { told = r })
  for (const sig of ['SIGTERM', 'SIGINT'] as const) on(sig, () => { asked = true; told() })
  return { asked: () => asked, signal: () => first }
}

/** The tunnel's 401: dial again with its own backoff. The runner cannot pair, and the heartbeat is what ends the run. */
export const retryUnauthorized = async (): Promise<boolean> => true

/** The one refusal the hub acts on by its own code: there is nothing to resume from, so it must not spend the second attempt. */
export const BASE_GONE_EXIT_CODE = 87

/** The file is opened here: the module that cuts its end holds no door of its own. */
export const readTail = (path: string, max?: number): Promise<string | null> => tailOf(Bun.file(path), max)

export function exitCode(exit: RunnerExit): number {
  if (exit.kind === 'oom') return OOM_EXIT_CODE
  if (exit.kind === 'refused' && exit.reason === 'base_gone') return BASE_GONE_EXIT_CODE
  return exit.kind === 'refused' || exit.kind === 'suspend_failed' ? 1 : 0
}

/** The footer's mode in the three words the hub takes; a mode outside them (auto, bypass) counts as `ask`, unread as nothing. */
export function remoteModeOf(mode: { id?: string } | undefined): RemoteMode | undefined {
  if (!mode?.id) return undefined
  return mode.id === 'plan' || mode.id === 'accept-edits' ? mode.id : 'ask'
}

/** A verb on the host's own door: it answers `{ok}` with HTTP 200 for a refusal too. */
async function act(local: ReturnType<typeof singleProjectApi>, body: Record<string, unknown>): Promise<boolean> {
  try {
    const r = await local.fetch('POST', '/api/fleet/act', { 'content-type': 'application/json' }, new TextEncoder().encode(JSON.stringify(body)))
    return r.status === 200 && (JSON.parse(text(r.body)) as { ok?: boolean }).ok === true
  } catch { return false }
}
