/**
 * spawn-account.ts — PURE (PLAN.ACCOUNTS D3, flag `multi-account`). Which harness ACCOUNT a spawn
 * runs on, decided once for every door: `POST /api/fleet/new`, `agentop session start --account`,
 * `session batch` and every reopen.
 *
 * Rules that must hold (spec §4, §6 "The hard rule"):
 * - **Flag off, nothing changes for the spawn.** No account is chosen, nothing is stamped, the
 *   spawn's argv/env are byte-identical. A request naming an account is REFUSED in words, never
 *   silently ignored. The availability rule still holds: an AGENT is refused when the account
 *   signed in to the default root is off for agents (the hidden-account rule is not a flag).
 * - **An account runs only where it is SIGNED IN.** Its root comes from the registry's bindings,
 *   never from `HarnessAccount.root` alone: a signed-out account's root reads `null`, which is NOT
 *   the default login. A signed-out account is refused in words (`account_signed_out`), never
 *   launched under whatever login holds a root now.
 * - **An account an agent may not use is refused only for an agent.** `account_unavailable` (403)
 *   when the account is off (or retired) AND the request carries a verified session identity; the
 *   owner's own browser/CLI may pick an account that is off for agents.
 * - **An unknown id is a usage error** (`unknown_account`, 422), never a fallback to the default root.
 * - **A retired account starts nothing** (`account_retired`): its root may be gone, and a session
 *   started there would sign in again under an account the owner removed.
 * - **The automatic pick never lands on a hidden account.** No `account` → the router's pick for
 *   that harness (the C2 budgets, which are already agent-visible), else the default root when its
 *   account is visible (or unknown), else the oldest visible account; an AGENT with nothing visible
 *   left is refused rather than handed a hidden one.
 * - **A recorded account is immutable**: a reopen spawns in the record's account, whatever the flag
 *   says now, and is never moved to another one. An AGENT reopening a row whose account is now off
 *   for agents is refused in words; the owner may still reopen it.
 */
import { HARNESS_LABELS, accountHasHeadroom, pickAccount,pickWithHeadroom, type AccountBudget, type HarnessId } from '@agentistics/core'
import type { AccountRefusalCode } from '@agentistics/tui/control'

/** What a spawn needs to know about one registered account — a structural subset of `HarnessAccount`. */
export interface SpawnAccountRow {
  id: string
  harness: HarnessId
  /** Where the account is SIGNED IN (from the bindings); `null`: the default root. Meaningless unless `bound`. */
  root: string | null
  /** A binding names this account: it is signed in at `root`. False = signed out everywhere. */
  bound: boolean
  /** The account is also bound to the harness's default home (its own root may win `root`). */
  defaultRoot?: boolean
  available: boolean
  retired?: boolean
  /**
   * The harness refused this account's login while running (`HarnessAccount.loginExpiredAt`). Still
   * `bound` — the conversation's files are still at `root`, so a switch AWAY from it works — but no
   * fresh spawn, switch or auto-switch may land ON it until it is signed in again.
   */
  expired?: true
  firstSeen?: number
}

/** The account a spawn runs on. `root: null` removes its inherited isolation variable. */
export interface SpawnAccount { id: string; root: string | null }

export type SpawnAccountRefusal =
  | 'accounts_disabled' | 'unknown_account' | 'account_unavailable' | 'account_retired' | 'account_signed_out'
  | 'harness_not_installed'

/** The one sentence for an assistant that is not on this machine (spawn and sign-in doors). */
export function harnessNotInstalledMessage(harness: string, lang: 'en' | 'pt'): string {
  const name = (HARNESS_LABELS as Record<string, string>)[harness] ?? harness
  return lang === 'pt'
    ? `${name} não está instalado neste computador, então nada foi iniciado. Instale em Uso → Contas e assistentes e tente de novo.`
    : `${name} is not installed on this computer, so nothing was started. Install it in Usage → Accounts & assistants and try again.`
}

export type SpawnAccountDecision =
  | { ok: true; account?: SpawnAccount }
  | { ok: false; reason: SpawnAccountRefusal; detail: string }

export interface SpawnAccountContext {
  /** `featureOn('multi-account')`. */
  enabled: boolean
  accounts: readonly SpawnAccountRow[]
  /** The router's account per harness (agent-visible budgets only), see `routerPicks`. */
  picks?: Partial<Record<HarnessId, string>>
  /** Assistants KNOWN to have no CLI here: naming an account of one is refused before anything launches. */
  notInstalled?: readonly HarnessId[]
}

const REFUSALS: readonly string[] = [
  'accounts_disabled', 'unknown_account', 'account_unavailable', 'account_retired', 'account_signed_out',
  'harness_not_installed',
] satisfies SpawnAccountRefusal[]
// The tui's structural copy (`AccountRefusalCode`) must stay the same set, in both directions.
const _sameRefusals: [SpawnAccountRefusal, AccountRefusalCode] = [] as unknown as [AccountRefusalCode, SpawnAccountRefusal]
void _sameRefusals
export const isAccountRefusal = (reason: string): reason is SpawnAccountRefusal => REFUSALS.includes(reason)

const visible = (a: SpawnAccountRow) => a.available && !a.retired
const usable = (a: SpawnAccountRow) => visible(a) && a.bound && !a.expired
const at = (a: SpawnAccountRow): SpawnAccount => ({ id: a.id, root: a.root })
/** The account signed in to the harness's DEFAULT root, if the registry knows it. */
const homeOf = (mine: readonly SpawnAccountRow[]) => mine.find(a => a.bound && a.root === null && !a.retired)
/**
 * The LOGIN a default-root process actually uses — retired accounts included. Retiring keeps the
 * binding and the on-disk login, so a retired account still bound there is exactly who a spawn with
 * no account would run as; it is not a selection candidate, but it is that root's identity.
 */
const defaultLoginOf = (mine: readonly SpawnAccountRow[]) => mine.find(a => a.bound && a.root === null)

/**
 * The hidden-account rule for a spawn that names no account and runs in the default root (flag off,
 * a row recorded before accounts, or a flag-on pick that falls back to the default root): an agent is
 * refused when that root's login is off for agents or retired.
 */
function defaultRootCheck(mine: readonly SpawnAccountRow[], agentCaller: boolean): SpawnAccountDecision {
  const login = defaultLoginOf(mine)
  return agentCaller && login && !visible(login) ? { ok: false, reason: 'account_unavailable', detail: login.id } : { ok: true }
}

/**
 * Decide the account of a FRESH spawn. `requested` is the id the caller named (absent = automatic);
 * `agentCaller` is true only when the request carries a VERIFIED session identity.
 */
export function decideSpawnAccount(input: {
  harness: HarnessId
  requested?: string
  agentCaller: boolean
  context: SpawnAccountContext
}): SpawnAccountDecision {
  const { harness, requested, agentCaller, context } = input
  const mine = context.accounts.filter(a => a.harness === harness)
  if (requested && context.notInstalled?.includes(harness)) return { ok: false, reason: 'harness_not_installed', detail: harness }
  if (!context.enabled) {
    return requested ? { ok: false, reason: 'accounts_disabled', detail: requested } : defaultRootCheck(mine, agentCaller)
  }
  if (requested) {
    const found = mine.find(a => a.id === requested)
    if (!found) return { ok: false, reason: 'unknown_account', detail: requested }
    if (agentCaller && !visible(found)) return { ok: false, reason: 'account_unavailable', detail: requested }
    if (found.retired) return { ok: false, reason: 'account_retired', detail: requested }
    if (!found.bound || found.expired) return { ok: false, reason: 'account_signed_out', detail: requested }
    return { ok: true, account: at(found) }
  }
  const live = mine.filter(a => !a.retired)
  if (!live.length) return defaultRootCheck(mine, agentCaller)
  const picked = context.picks?.[harness]
  const routed = picked ? live.find(a => a.id === picked && usable(a)) : undefined
  if (routed) return { ok: true, account: at(routed) }
  const home = homeOf(live)
  if (home && visible(home) && !home.expired) return { ok: true, account: at(home) }
  // A visible account signed in to a SECONDARY root comes before an unregistered (or hidden) default.
  const other = live.filter(usable).sort((a, b) => (a.firstSeen ?? 0) - (b.firstSeen ?? 0))[0]
  if (other) return { ok: true, account: at(other) }
  // The owner keeps the default root: its own (hidden) login, or an unregistered one as before
  // accounts existed. An agent with no allowed target left is refused rather than handed either.
  if (!agentCaller) return home ? { ok: true, account: at(home) } : { ok: true }
  // A visible account the registry could not bind (e.g. a Codex login with no readable e-mail) while
  // NO binding names the default root's login: that root runs exactly as before accounts existed.
  // Refusing here blocked every agent spawn of that harness (2.140.5). A default root another
  // (hidden) login holds is still refused below.
  const signedOut = live.find(visible)
  if (signedOut && !defaultLoginOf(mine)) return { ok: true }
  return signedOut
    ? { ok: false, reason: 'account_signed_out', detail: signedOut.id }
    : { ok: false, reason: 'account_unavailable', detail: (home ?? live[0]!).id }
}

/**
 * Decide the account of a REOPEN/attach/restart: the record's own, never a new choice and never
 * another account. A row with no `accountId` (before accounts, or flag off at spawn) reopens in the
 * default root exactly as before, under the same agent rule as a flag-off fresh spawn.
 */
export function decideRecordedAccount(
  accountId: string | undefined,
  accounts: readonly SpawnAccountRow[],
  caller: { agentCaller?: boolean; harness?: HarnessId } = {},
): SpawnAccountDecision {
  const agentCaller = caller.agentCaller === true
  if (!accountId) {
    return caller.harness ? defaultRootCheck(accounts.filter(a => a.harness === caller.harness), agentCaller) : { ok: true }
  }
  const found = accounts.find(a => a.id === accountId)
  if (!found) return { ok: false, reason: 'unknown_account', detail: accountId }
  if (found.retired) return { ok: false, reason: 'account_retired', detail: accountId }
  if (agentCaller && !found.available) return { ok: false, reason: 'account_unavailable', detail: accountId }
  if (!found.bound) return { ok: false, reason: 'account_signed_out', detail: accountId }
  return { ok: true, account: at(found) }
}

/** The accounts a harness's spawn may be routed to: named, startable, registered and not on hold. */
function routable(budgets: readonly AccountBudget[], harness: HarnessId): AccountBudget[] {
  return budgets.filter(b => b.harness === harness && b.account && b.account !== 'default'
    && b.spawnable !== false && b.plan !== 'unregistered' && b.status !== 'hold')
}

/** The rows whose headroom can be trusted: a stale or duplicated meter never proves room. */
const fresh = (rows: readonly AccountBudget[]): AccountBudget[] => rows.filter(b => !b.stale && !b.yieldsTo)

/**
 * The router's account per harness, from the AGENT-VISIBLE budgets (`planLimitsPayload().budgets`):
 * the shared headroom rule (`pickWithHeadroom`). With no account having headroom the older order
 * (`pickAccount` over the accounts not on hold) still answers, and `routerFallbacks` says why. A
 * harness whose accounts are all on hold or unregistered gets no pick, so the default rule applies.
 */
export function routerPicks(budgets: readonly AccountBudget[]): Partial<Record<HarnessId, string>> {
  const out: Partial<Record<HarnessId, string>> = {}
  for (const h of new Set(budgets.map(b => b.harness))) {
    const eligible = routable(budgets, h)
    const pick = pickWithHeadroom(fresh(eligible)) ?? pickAccount(eligible)
    if (pick?.account) out[h] = pick.account
  }
  return out
}

/** One sentence per harness whose router pick has no headroom (the fallback of `routerPicks`). */
export function routerFallbacks(budgets: readonly AccountBudget[]): string[] {
  return [...new Set(budgets.map(b => b.harness))].flatMap(h => {
    const eligible = routable(budgets, h)
    return eligible.length && !pickWithHeadroom(fresh(eligible))
      ? [`${h}: no account has headroom (over pace, 5-hour window or week at its hold line, or no fresh reading); the spawn keeps the previous order.`]
      : []
  })
}

/** HTTP status of a refusal: an agent kept off an account is 403, the rest are the caller's input. */
export function spawnAccountStatus(reason: SpawnAccountRefusal): 403 | 409 | 422 {
  return reason === 'account_unavailable' ? 403 : reason === 'account_retired' || reason === 'account_signed_out' || reason === 'harness_not_installed' ? 409 : 422
}

/** One start an agent may still make, with the command ready to run. */
export interface SpawnAlternative { harness: HarnessId; account?: string; room?: string; command: string }

const ALTERNATIVES_MAX = 6
const command = (harness: HarnessId, account?: string) =>
  `agentop session ${harness}${account ? ` --account ${account}` : ''} --bg --cwd <dir> -p "<request>"`

/** An account `planLimitsPayload().unmeasured` holds: it has no budget row, and is never a start. */
export interface SpawnHold { harness: HarnessId; account: string }

/**
 * The shared headroom rule with pace left out (owner decision: pace is not a brake). What stops a
 * start is a hold, a login that cannot start, 5 h >= 85 % or the week >= 95 %.
 */
const hasRoom = (b: AccountBudget): boolean => accountHasHeadroom({ ...b, paceStatus: undefined })

/**
 * What an AGENT can start instead of a refused spawn, the most headroom first (accounts with no fresh
 * reading after the measured ones; ties: the refused harness, then the given order), capped only after
 * that. Only starts `decideSpawnAccount` would accept for an agent, never the refused account, never
 * one the plan limits hold (budgets or `unmeasured`) or whose login expired.
 */
export function spawnAlternatives(input: {
  refused: { harness: HarnessId; accountId?: string }
  context: SpawnAccountContext
  /** Harnesses installed here and not hidden from agents. */
  harnesses: readonly HarnessId[]
  budgets: readonly AccountBudget[]
  unmeasured?: readonly SpawnHold[]
}): SpawnAlternative[] {
  const { refused, context, budgets, unmeasured = [] } = input
  const order = [...input.harnesses].sort((a, b) => Number(b === refused.harness) - Number(a === refused.harness))
  const out: (SpawnAlternative & { used: number })[] = []
  const add = (harness: HarnessId, account: string | undefined, key: string) => {
    if (unmeasured.some(u => u.harness === harness && u.account === key)) return
    const own = budgets.find(x => x.harness === harness && x.account === key)
    // A stale duplicate meter speaks through the fresh row of the same login.
    const b = (own?.yieldsTo ? budgets.find(x => x.harness === harness && x.account === own.yieldsTo) : undefined) ?? own
    if (b && !hasRoom(b)) return
    const read = b && !b.stale ? b : undefined
    out.push({
      harness, ...(account ? { account } : {}),
      ...(read ? { room: `5h ${Math.round(read.fiveHourPct)}%, week ${Math.round(read.weekPct)}%` } : {}),
      command: command(harness, account),
      used: read ? Math.max(read.fiveHourPct, read.weekPct) : Number.MAX_SAFE_INTEGER,
    })
  }
  for (const harness of order) {
    const mine = context.accounts.filter(a => a.harness === harness && !a.retired)
    if (context.enabled && mine.length) {
      for (const a of mine) if (a.id !== refused.accountId && usable(a)) add(harness, a.id, a.id)
      continue
    }
    const login = defaultLoginOf(context.accounts.filter(a => a.harness === harness))
    if (login && (!visible(login) || login.expired || login.id === refused.accountId)) continue
    add(harness, undefined, login?.id ?? 'default')
  }
  // Stable sort: equal readings keep the order built above.
  return out.sort((a, b) => a.used - b.used).slice(0, ALTERNATIVES_MAX).map(({ used: _used, ...a }) => a)
}

/** The part of a refusal that tells a model what to do next. `undefined` = the caller could not look. */
function nextStep(alternatives: readonly SpawnAlternative[] | undefined, lang: 'en' | 'pt'): string {
  const pt = lang === 'pt'
  const never = pt
    ? 'Não peça ao dono para ligá-la e não use subagente no lugar de um worker.'
    : 'Do not ask the owner to turn it on, and do not use a subagent instead of a worker session.'
  if (alternatives && !alternatives.length) {
    return `${never} ${pt
      ? 'Nenhuma outra conta ou harness está disponível para agentes agora: registre o bloqueio na subtarefa (agentistics_task_comment) e siga com o resto do trabalho.'
      : 'No other account or harness is available to agents right now: record the block on the subtask (agentistics_task_comment) and carry on with the rest of the work.'}`
  }
  if (!alternatives) {
    return `${never} ${pt ? 'Escolha outra conta ou harness com folga em agentistics_plan_limits.' : 'Pick another account or harness with headroom from agentistics_plan_limits.'}`
  }
  return `${never} ${pt ? 'Abra o worker em uma destas opções:' : 'Start the worker on one of these instead:'}\n${alternatives.map(a => `- ${a.command}${a.room ? `  (${a.room})` : ''}`).join('\n')}`
}

/** The sentence for a refusal, in the caller's language; `alternatives` is what a model can do instead. */
export function spawnAccountMessage(reason: SpawnAccountRefusal, detail: string, lang: 'en' | 'pt', reopen = false, alternatives?: readonly SpawnAlternative[]): string {
  const said = refusalReason(reason, detail, lang, reopen)
  // `account_unavailable` is only ever answered to an agent, so it always says what to do next.
  return reason === 'account_unavailable' || alternatives ? `${said} ${nextStep(alternatives, lang)}` : said
}

function refusalReason(reason: SpawnAccountRefusal, detail: string, lang: 'en' | 'pt', reopen: boolean): string {
  const pt = lang === 'pt'
  switch (reason) {
    case 'harness_not_installed':
      return harnessNotInstalledMessage(detail, lang)
    case 'accounts_disabled':
      return pt ? `Várias contas não estão ativadas nesta máquina, então a conta "${detail}" não pode ser escolhida.`
        : `Multiple accounts are not enabled on this machine, so account "${detail}" cannot be chosen.`
    case 'unknown_account':
      if (reopen) {
        return pt ? `Esta conversa pertence à conta "${detail}", que não está mais registrada, então não pode ser reaberta.`
          : `This conversation belongs to account "${detail}", which is no longer registered, so it cannot be reopened.`
      }
      return pt ? `Nenhuma conta "${detail}" deste assistente está registrada.`
        : `No account "${detail}" of this assistant is registered.`
    case 'account_unavailable':
      if (reopen) {
        return pt ? `Esta conversa pertence à conta "${detail}", que está desligada para agentes; um agente não pode reabri-la.`
          : `This conversation belongs to account "${detail}", which is off for agents; an agent cannot reopen it.`
      }
      return pt ? `A conta "${detail}" está desligada para agentes.`
        : `Account "${detail}" is off for agents.`
    case 'account_signed_out':
      return pt ? `A conta "${detail}" não está conectada em nenhuma pasta deste assistente; entre nela de novo antes de ${reopen ? 'reabrir esta conversa' : 'iniciar uma sessão nela'}.`
        : `Account "${detail}" is not signed in anywhere for this assistant; sign in to it again before ${reopen ? 'reopening this conversation' : 'starting a session on it'}.`
    case 'account_retired':
      if (!reopen) {
        return pt ? `A conta "${detail}" foi removida, então nenhuma sessão pode ser iniciada nela.`
          : `Account "${detail}" was removed, so no session can start on it.`
      }
      return pt ? `Esta conversa pertence a uma conta que foi removida ("${detail}"), então não pode ser iniciada nela.`
        : `This conversation belongs to an account that was removed ("${detail}"), so nothing can start on it.`
  }
}
