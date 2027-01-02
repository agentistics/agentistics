import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Navigate, useNavigate, useOutletContext } from 'react-router-dom'
import { useIsMobile } from '../hooks/useIsMobile'
import { format } from 'date-fns'
import { fmtDateLocalized } from '../lib/dateFormat'
import {
  MessageSquare, Zap, Clock, Flame, GitCommit, Coins,
  Wrench, FileCode, TrendingUp, BarChart2,
  Trophy, Bot, Target,
  Calendar, Receipt, Crown, CheckCircle2, Activity, Flag,
} from 'lucide-react'
import type { AppContext } from '../lib/app-context'
import { sessionTime } from '../lib/sessionTime'
import { planAllocation, projectFolder, t } from '@agentistics/core'
import { widerValue } from '../lib/statCardSize'
import { fmt, fmtFull, fmtDuration, fmtCost, totalTokens, UNPRICED_TOTAL_MARKER } from '@agentistics/core'
import type { Lang } from '@agentistics/core'
import type { SurfaceHarnessId } from '@agentistics/core'
import { ExpandButton, Section } from '../components/Section'
import { PageHeader } from '../components/nav/PageHeader'
import { AssistantsRace } from '../components/overview/AssistantsRace'
import { DeliveredByTask } from '../components/overview/DeliveredByTask'
import { changeWords, HoursHero } from '../components/overview/HoursHero'
import { Spark } from '../components/overview/Spark'
import { WeekHourHeatmap } from '../components/charts/WeekHourHeatmap'
import { useDeliveries } from '../hooks/useDeliveries'
import { getDateRangeFilter, useDerivedStats } from '../hooks/useData'
import { buildOverviewScope, dayShort, delta, groupProjects, nDec, nInt, previousRange } from '../lib/overviewScope'
import { StatCard } from '../components/StatCard'
import { TokenStatCard } from '../components/TokenStatCard'
import { HighlightsBoard } from '../components/HighlightsBoard'
import { ActivityChart } from '../components/ActivityChart'
import { ActivityHeatmap } from '../components/ActivityHeatmap'
import { HourChart } from '../components/HourChart'
import { ModelBreakdown } from '../components/ModelBreakdown'
import { BudgetPanel } from '../components/BudgetPanel'
import { CacheHitRatePanel } from '../components/CacheHitRatePanel'
import { ProjectsList } from '../components/ProjectsList'
import { TagCloud } from '../components/TagCloud'
import { ToolMetricsPanel } from '../components/ToolMetricsPanel'
import { AgentMetricsPanel } from '../components/AgentMetricsPanel'
import { TopBoards } from '../components/TopBoards'
import { HARNESS_LABELS, HARNESS_PROVIDERS } from '../lib/harness'
import { gitLinesReported } from '../lib/gitLinesReported'
import { StreakBreakdownButton } from '../components/StreakBreakdownButton'
import { PlanValuePanel } from '../components/PlanValuePanel'
import { HomeComparisons } from '../components/HomeComparisons'
import { modelCostByHarness, planCostSubtitle, planScopeHarnesses, planScopeNote } from '../lib/costBasis'
import { costEstimateNote } from '../lib/costEstimateNote'
import { isSubsetPayload } from '../lib/subsetPayload'
import { CenteredLoader } from '../components/CenteredLoader'

import type { CardId } from '../lib/cardOrder'
import { Pill } from '../components/Pill'
import { HomeAsk, type HomeMessage } from '../components/home/HomeAsk'
import { handComposerOver, type ComposerHandle } from '../lib/composerFront'
import { HomeEmpty, HomeLayout, HomeLink, HomeToday } from '../components/home/HomeLayout'
import { SessionLine, type SessionLineProps } from '../components/nav/SessionLine'
import { LooseSessions, SessionTeamCard, useIsLeaderRow } from '../components/nav/SessionTeams'
import { homeTeams } from '../lib/homeTeams'
import { commonProjectOf, looseFacts } from '../lib/teamMenu'
import { sessionDisplayTitle } from '../lib/sessionDisplayTitle'
import { toggleFoldedTeam, useFoldedTeams } from '../lib/sessionsAsidePrefs'
import { ApprovalCard } from '../components/sessions/ApprovalCard'
import { NewSessionModal } from '../components/sessions/NewSessionModal'
import { PendingSessionCard } from '../components/sessions/PendingSessionCard'
import { handAnswerOver } from '../lib/answerHandoff'
import { approvalIdentity } from '../lib/approvalQuestion'
import { endedAge, isLive, liveAge, teamSummary } from '../lib/asideTabs'
import { loadClosedFleet, nudgeFleet, useFleet, useFleetIndex, type FleetPayload } from '../lib/fleet'
import { greeting, homeSentence, homeToday, resumableRows, useHomeOn, waitingRows, workingRows, type HomeOption } from '../lib/homeScreen'
import { dayKey, deliveriesBetween } from '../lib/overviewScope'
import { markSessionPending } from '../lib/pendingSessionStore'
import { reopenSession } from '../lib/reopeningStore'
import { reopenedSessionRoute, sessionPath } from '../lib/sessionRoute'

export default function HomePage() {
  const ctx = useOutletContext<AppContext>()
  const {
    data, derived, statsCache, filters, setFilters,
    lang, theme, currency, setCurrency, brlRate,
    monthlyBudgetUSD, updateBudget,
    setExpandedChart, setSelectedSession, setInfoModalIndex,
    infoItems, cardOrder,
    cardPrecision, setCardPrecision,
    costBasis, setCostBasis, planBasis, billingReady, openBillingSetup,
  } = ctx
  const d = derived
  const isMobile = useIsMobile()
  // The payload on screen is the first-screen SUBSET (see `isSubsetPayload`): every figure below would
  // be a sum over the newest sessions only. Skeletons until the full payload lands — never a number
  // that is about to change.
  const subset = isSubsetPayload(data)
  // The period on screen (every filter of the app) beside the equally long one right before it.
  const deliveries = useDeliveries(data)
  const range = React.useMemo(
    () => getDateRangeFilter(filters.dateRange, filters.customStart, filters.customEnd),
    [filters.dateRange, filters.customStart, filters.customEnd],
  )
  // "Running now" has no period before it.
  const preset = filters.customStart || filters.customEnd ? undefined : filters.dateRange
  const earlier = React.useMemo(() => (ctx.activeOnly ? null : previousRange(range, preset)), [ctx.activeOnly, range, preset])
  const prevFilters = React.useMemo(
    () => (earlier ? { ...filters, dateRange: 'all' as const, customStart: earlier.start, customEnd: earlier.end } : filters),
    [filters, earlier],
  )
  const prevDerived = useDerivedStats(earlier ? data : null, prevFilters, ctx.tags)
  const scope = React.useMemo(() => buildOverviewScope({
    sessions: data.sessions, filteredSessions: derived.filteredSessions, heatmap: derived.heatmapData, range, deliveries,
    before: earlier && prevDerived ? {
      ...earlier,
      filteredSessions: prevDerived.filteredSessions, totalSessions: prevDerived.totalSessions,
      totalMessages: prevDerived.totalMessages, totalToolCalls: prevDerived.totalToolCalls,
    } : null,
  }), [data.sessions, derived.filteredSessions, derived.heatmapData, range, deliveries, earlier, prevDerived])
  const pt = lang === 'pt'
  const lg = pt ? 'pt' : 'en'
  const projectGroups = React.useMemo(() => groupProjects(derived.projectStats), [derived.projectStats])

  /** "12% more than in the 30 days before", or `null` with nothing to compare. */
  function changeSub(now: number, before: number | undefined): string | null {
    const pct = scope.prev ? delta(now, before) : null
    return pct === null ? null : changeWords(pct, scope.prev!.days, lg)
  }

  function costCardSub(activeLang: Lang, harness: SurfaceHarnessId | undefined): string {
    if (!harness) return t('card.est_cost_sub_generic', activeLang)
    const provider = HARNESS_PROVIDERS[harness] ?? 'Anthropic'
    return t('card.est_cost_sub_with_provider', activeLang).replace('{provider}', provider)
  }

  const planFactor = planBasis.basis ? planAllocation(planBasis.basis).aggregateFactor : null
  // Agents are Claude-only, so they allocate against CLAUDE's plan, not the fleet's aggregate.
  const claudePlanFactor = costBasis === 'plan' && planBasis.basis
    ? planAllocation(planBasis.basis).byHarness.claude ?? null
    : null
  const planScope = planBasis.basis ? planScopeHarnesses(planBasis.basis) : null
  // "Your plan returned N×" exists only where a plan is registered and a cost could be computed.
  const planYield = planBasis.basis && planBasis.basis.coverage.computable && planBasis.basis.multiple !== null
    ? { multiple: planBasis.basis.multiple, used: planBasis.basis.apiCostUSD, paid: planBasis.basis.planCostUSD }
    : null
  function planCostSub(activeLang: Lang): string {
    const lg = activeLang === 'pt' ? 'pt' : 'en'
    return planCostSubtitle({
      multiple: planBasis.basis?.multiple ?? null,
      coveredDays: planBasis.basis?.coverage.coveredDays ?? 0,
      scope: planScope
        ? planScopeNote({
            covered: planScope.covered.map(h => HARNESS_LABELS[h] ?? h),
            inScope: planScope.inScope,
            lang: lg,
          })
        : null,
      lang: lg,
    })
  }

  function renderCard(id: CardId) {
    const fullKey = `kpi.${id}`
    // Counts open written out in full, with the language's thousands separator; the toggle still works.
    const full = cardPrecision[fullKey] ?? (id === 'messages' || id === 'sessions' || id === 'tool-calls')
    const toggleFull = () => setCardPrecision(fullKey, !full)
    const tog = (rawVal: number) => rawVal >= 1000 ? toggleFull : undefined

    let card: React.ReactNode = null
    if (id === 'messages') {
      card = <StatCard lang={lang} label={lang === 'pt' ? 'Mensagens' : 'Messages'} value={full ? fmtFull(d.totalMessages, lang) : fmt(d.totalMessages)} sub={changeSub(d.totalMessages, scope.prev?.messages) ?? (lang === 'pt' ? 'no período selecionado' : 'in selected period')} action={<Spark data={scope.series.messages} color="var(--anthropic-orange)" />} icon={<MessageSquare size={15} />} accent="var(--anthropic-orange)" info={infoItems[0]} onInfoClick={() => setInfoModalIndex(0)} fullPrecision={full} onTogglePrecision={tog(d.totalMessages)} />
    } else if (id === 'sessions') {
      card = <StatCard lang={lang} label={lang === 'pt' ? 'Sessões' : 'Sessions'} value={full ? fmtFull(d.totalSessions, lang) : fmt(d.totalSessions)} sub={[changeSub(d.totalSessions, scope.prev?.sessions), `${lang === 'pt' ? 'média de' : 'avg'} ${d.totalSessions > 0 ? nInt(d.totalMessages / d.totalSessions, lg) : 0} ${lang === 'pt' ? 'msgs/sessão' : 'msgs/session'}`].filter(Boolean).join('\n')} action={<Spark data={scope.series.sessions} color="var(--accent-blue)" />} icon={<Zap size={15} />} accent="var(--accent-blue)" info={infoItems[1]} onInfoClick={() => setInfoModalIndex(1)} fullPrecision={full} onTogglePrecision={tog(d.totalSessions)} />
    } else if (id === 'tool-calls') {
      card = <StatCard lang={lang} label={lang === 'pt' ? 'Tool calls' : 'Tool calls'} value={full ? fmtFull(d.totalToolCalls, lang) : fmt(d.totalToolCalls)} sub={changeSub(d.totalToolCalls, scope.prev?.tools) ?? (lang === 'pt' ? 'execuções totais' : 'total executions')} icon={<Wrench size={15} />} accent="var(--accent-green)" info={infoItems[2]} onInfoClick={() => setInfoModalIndex(2)} fullPrecision={full} onTogglePrecision={tog(d.totalToolCalls)} />
    } else if (id === 'tokens') {
      // ONE card carrying all four billed counters and their total, in place of the two that
      // showed input and output alone — 0,34 % of the volume on a real machine, with the cache
      // (the rest) on no KPI row at all. It reads `derived.tokenTotals`, which is built from the
      // same filtered model usage `totalCostUSD` is priced from, so the tokens and the money
      // beside them always describe the same set of turns under any filter. The legacy
      // `totalInputTokens` had its own session-level fallback and could disagree with the cost.
      card = (
        <TokenStatCard
          lang={lang === 'pt' ? 'pt' : 'en'}
          label={lang === 'pt' ? 'Tokens' : 'Tokens'}
          tokens={d.tokenTotals}
          accent="var(--accent-blue)"
          info={infoItems[8]}
          onInfoClick={() => setInfoModalIndex(8)}
          fullPrecision={full}
          onTogglePrecision={tog(totalTokens(d.tokenTotals))}
        />
      )
    } else if (id === 'cost') {
      // In plan basis the headline is C — what the plan actually cost over the measured days —
      // and the subline carries the multiple plus the WINDOW. The window is not decoration: a
      // user who filtered "all time" and got a figure over the last 90 days (as far back as the
      // daily series reaches) has a correct number under a misleading heading, and naming the
      // days measured is the only thing that corrects it.
      //
      // C IS READ STRAIGHT OFF THE BASIS. It used to be `totalCostUSD × aggregateFactor`, which is
      // only equal to C when the filter's scope is exactly the covered scope — and it usually is
      // not. Unfiltered, `totalCostUSD` spans every harness while the factor is C/A of the ONE
      // that has a plan, so the headline came out as C inflated by the other harnesses' share of A
      // (measured: R$2.500,86 against a real R$500 × 126/30.44 = R$2.069,65, and the panel right
      // below it — which always read `planCostUSD` — printed the correct figure at the same time).
      // A rescale is the right shape for a per-ROW allocation and the wrong shape for the total.
      const planUsable = costBasis === 'plan' && planBasis.basis !== null && planBasis.basis.coverage.computable
      const showPlan = planUsable && planBasis.basis !== null
      const shownUSD = showPlan && planBasis.basis ? planBasis.basis.planCostUSD : d.totalCostUSD
      // Defect A's fix prices every day it can from the sessions' own counters and falls back to
      // `apportionModelUsage`'s guess only for the days nothing in scope can answer — reported
      // here so that guess never reads as a measurement. Only on the API sub-line: the plan
      // basis's own subtitle already states its coverage in days.
      // Every token in scope belongs to a route nobody can price: the cost is UNKNOWN, never R$0,00 (same rule
      // as the Compare page's `allUnpriced`).
      const allUnpriced = !showPlan && d.unpricedTokens > 0 && d.unpricedTokens >= totalTokens(d.tokenTotals)
      const estimateNote = !showPlan ? costEstimateNote(d.costEstimatedDays, lang === 'pt' ? 'pt' : 'en') : null
      card = (
        <StatCard
          label={showPlan ? (lang === 'pt' ? 'Custo do plano' : 'Plan cost') : (lang === 'pt' ? 'Custo estimado' : 'Est. cost')}
          value={allUnpriced ? (lang === 'pt' ? 'não registrado' : 'not recorded') : fmtCost(shownUSD, currency, brlRate)}
          // Sized by whichever currency renders wider, so flipping USD ⇄ BRL never resizes the
          // headline — BRL is ~5× the amount and can carry an extra digit.
          sizeBasis={allUnpriced ? undefined : widerValue(fmtCost(shownUSD, 'USD', brlRate), fmtCost(shownUSD, 'BRL', brlRate))}
          sub={showPlan ? planCostSub(lang) : [costCardSub(lang, filters.harness), estimateNote, d.unpricedTokens > 0 ? UNPRICED_TOTAL_MARKER[lang === 'pt' ? 'pt' : 'en'] : ''].filter(Boolean).join('\n')}
          icon={<TrendingUp size={15} />} accent="var(--anthropic-orange)" info={infoItems[5]} onInfoClick={() => setInfoModalIndex(5)}
          // Only the currency lives here. The API/Plan switch moved to the filter bar, where it
          // was asked for and where people look to change what they are seeing — keeping a second
          // copy on the card crowded a narrow header into wrapping its own label onto two lines.
          action={
            <button onClick={() => setCurrency(currency === 'USD' ? 'BRL' : 'USD')} style={{ fontSize: 10, fontWeight: 700, padding: '2px 6px', borderRadius: 4, border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-tertiary)', cursor: 'pointer', fontFamily: 'inherit', transition: 'all 0.15s', letterSpacing: '0.03em' }} title={currency === 'USD' ? 'Switch to BRL (R$)' : 'Switch to USD'}>
              {currency}
            </button>
          }
        />
      )
    } else if (id === 'streak') {
      const bestStr = d.longestStreak > 0 ? ` · ${lang === 'pt' ? 'recorde' : 'best'}: ${d.longestStreak}d` : ''
      const streakSub = d.streak === 0 && d.streakLastActiveDate
        ? (lang === 'pt'
          ? `último dia ativo: ${format(new Date(d.streakLastActiveDate + 'T12:00:00'), 'dd/MM')}${bestStr}`
          : `last active: ${format(new Date(d.streakLastActiveDate + 'T12:00:00'), 'MMM d')}${bestStr}`)
        : d.streak > 0 && d.streak >= d.longestStreak
          ? (lang === 'pt' ? 'dias consecutivos: é o seu recorde' : 'consecutive days: your record')
          : `${lang === 'pt' ? 'dias consecutivos' : 'consecutive days'}${bestStr}`
      card = <StatCard label={lang === 'pt' ? 'Sequência' : 'Streak'} value={`${d.streak}d`} sub={streakSub} icon={<Flame size={15} />} accent="#ef4444" info={infoItems[3]} onInfoClick={() => setInfoModalIndex(3)}
        action={d.streakDayBreakdown && d.streakDayBreakdown.length > 0 && filters.projects.length !== 1 ? <StreakBreakdownButton items={d.streakDayBreakdown} pt={lang === 'pt'} /> : undefined}
      />
    } else if (id === 'longest-session') {
      card = (
        <StatCard label={lang === 'pt' ? 'Sessão mais longa' : 'Longest session'}
          value={(() => {
            // Headline is the ACTIVE time; the wall clock moves to the sub-line. Ranking is by
            // active time too (useDerivedStats), so the two always describe the same session.
            const t = sessionTime(d.longestSession, lang)
            return d.longestSession ? (t.active ?? t.elapsed) : '—'
          })()}
          valueTitle={d.longestSession ? sessionTime(d.longestSession, lang).tooltip : undefined}
          sub={d.longestSession ? (() => {
            const t = sessionTime(d.longestSession, lang)
            const msgs = (d.longestSession!.user_message_count ?? 0) + (d.longestSession!.assistant_message_count ?? 0)
            // Both figures are NAMED here ("active" / "elapsed") but NOT explained: the full
            // definition lives in the ⓘ modal and the value tooltip. The complete sub-line wraps
            // within the card; the project is shown as its folder name.
            return `${t.activeLabel} · ${t.elapsed} ${t.elapsedLabel} · ${msgs} ${lang === 'pt' ? 'msgs' : 'msgs'}`
              + (filters.projects.length === 0 && d.longestSession!.project_path
                ? ` · ${projectFolder(d.longestSession!.project_path)}`
                : '')
          })() : ''}
          icon={<Clock size={15} />} accent="var(--accent-purple)" info={infoItems[4]} onInfoClick={() => setInfoModalIndex(4)} />
      )
    } else if (id === 'commits') {
      // Two facts, said as two. The KPI is what the ASSISTANTS did (summable, filterable by
      // harness); the repository figure — a `git log`, which also counts what was committed by
      // hand — is context beside it, and is absent whenever it would not mean anything here.
      // `\n`, not ` · `: StatCard renders the sub as `pre-line` precisely so it can be a couple of
      // short labelled lines, which is also what keeps it readable at 390px.
      const commitsSub = [
        [lang === 'pt' ? 'por assistentes' : 'by assistants',
         d.gitPushes > 0 ? `${fmt(d.gitPushes)} pushes` : ''].filter(Boolean).join(' · '),
        d.repoGit ? `· ${fmt(d.repoGit.commits)} ${lang === 'pt' ? 'no repositório' : 'in the repository'}` : '',
      ].filter(Boolean).join('\n')
      card = <StatCard label="Commits" value={fmtFull(d.gitCommits, lang)} sub={commitsSub} icon={<GitCommit size={15} />} accent="var(--accent-cyan)" info={infoItems[6]} onInfoClick={() => setInfoModalIndex(6)} />
    } else if (id === 'files') {
      const canGitLines = gitLinesReported(filters)
      const filesSub = canGitLines && d.linesAdded + d.linesRemoved > 0
        ? `+${fmt(d.linesAdded)} / -${fmt(d.linesRemoved)} ${lang === 'pt' ? 'linhas' : 'lines'}`
        : canGitLines
          ? (lang === 'pt' ? 'por assistentes' : 'by assistants')
          : (lang === 'pt' ? 'linhas adicionadas/removidas não disponíveis' : 'lines added/removed not available')
      card = <StatCard label={lang === 'pt' ? 'Arquivos' : 'Files'} value={canGitLines ? fmtFull(d.filesModified, lang) : 'N/A'} sub={filesSub} icon={<FileCode size={15} />} accent="var(--accent-green)" info={infoItems[7]} onInfoClick={() => setInfoModalIndex(7)} />
    }

    if (subset && React.isValidElement<{ label?: string; icon?: React.ReactNode; accent?: string }>(card)) {
      const p = card.props
      card = (
        <StatCard
          loading
          lang={lang}
          label={p.label ?? ''}
          value=""
          icon={p.icon ?? <Coins size={15} />}
          {...(p.accent ? { accent: p.accent } : {})}
        />
      )
    }

    // Tokens carries five figures and takes two cells. Without a plan card the cost takes two as
    // well, so the grid's rows still come out flush.
    return cell(id, card, id === 'tokens' || (id === 'cost' && !planYield))
  }

  function cell(id: string, card: React.ReactNode, wide = false) {
    return (
      <div
        key={id}
        data-flash-id={id}
        className={wide ? 'ag-span-2' : undefined}
        style={{ position: 'relative', display: 'flex', flexDirection: 'column' }}
      >
        {card}
      </div>
    )
  }

  /** What the board concluded in the period. */
  function renderDelivered() {
    const label = pt ? 'Tarefas entregues' : 'Tasks delivered'
    const icon = <CheckCircle2 size={15} />
    if (subset || scope.deliveries === null) {
      return cell('delivered', <StatCard loading lang={lang} label={label} value="" icon={icon} accent="var(--accent-green)" />)
    }
    const done = scope.delivered
    const pct = done && done.previous !== null ? delta(done.count, done.previous) : null
    // The board knows nothing about assistant, project or model filters, and says so.
    const unfiltered = Boolean(filters.harness || filters.harnesses?.length || filters.projects.length || filters.models.length)
    const sub = !done
      ? (pt ? 'o quadro não respondeu' : 'the board did not answer')
      : [
          pct !== null && scope.prev ? changeWords(pct, scope.prev.days, lg) : (pt ? 'concluídas no Agentask' : 'concluded on Agentask'),
          unfiltered ? (pt ? 'no quadro inteiro, sem os filtros' : 'the whole board, filters not applied') : '',
        ].filter(Boolean).join('\n')
    return cell('delivered', (
      <StatCard lang={lang} label={label} value={done ? nInt(done.count, lg) : '—'} sub={sub} icon={icon} accent="var(--accent-green)"
        action={done ? <Spark data={done.series} color="var(--accent-green)" /> : undefined} />
    ))
  }

  function renderPlanYield() {
    if (!planYield) return null
    const label = pt ? 'Seu plano rendeu' : 'Your plan returned'
    const icon = <Receipt size={15} />
    const money = (v: number) => fmtCost(v, currency, brlRate)
    return cell('plan-yield', subset
      ? <StatCard loading lang={lang} label={label} value="" icon={icon} accent="var(--accent-purple)" />
      : <StatCard lang={lang} label={label} value={`${nDec(planYield.multiple, lg)}×`} icon={icon} accent="var(--accent-purple)"
          sub={pt ? `${money(planYield.used)} de uso por ${money(planYield.paid)} de plano` : `${money(planYield.used)} of usage for ${money(planYield.paid)} of plan`} />)
  }

  function renderCards() {
    const cards: React.ReactNode[] = [renderDelivered()]
    for (const id of cardOrder) {
      cards.push(renderCard(id))
      if (id === 'commits') cards.push(renderPlanYield())
    }
    return cards
  }

  const firstDay = scope.days[0]
  const lastDay = scope.days[scope.days.length - 1]
  const crossesYear = Boolean(firstDay && lastDay && firstDay.slice(0, 4) !== lastDay.slice(0, 4))
  const headline = subset || !firstDay || !lastDay
    ? undefined
    : pt
      ? `O que seus agentes fizeram de ${dayShort(firstDay, lg, crossesYear)} a ${dayShort(lastDay, lg, crossesYear)}.`
      : `What your agents did from ${dayShort(firstDay, lg, crossesYear)} to ${dayShort(lastDay, lg, crossesYear)}.`
  const subheading: React.CSSProperties = { margin: 0, fontSize: 12, color: 'var(--text-secondary)' }
  const rowHead: React.CSSProperties = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 12, minHeight: 24 }
  const twoColumns: React.CSSProperties = { display: 'grid', gridTemplateColumns: isMobile ? 'minmax(0, 1fr)' : 'minmax(0, 1fr) minmax(0, 1fr)', gap: 16, alignItems: 'stretch' }

  return (
    <>
      <PageHeader lang={lg} areaId="metrics" pageId="overview" isMobile={isMobile} status={headline} />

      {/* "Active only" narrows this whole page to conversations running right now — a scope
          `stats-cache.json` cannot represent at all, so every total below is a per-session sum
          rather than the deep cached history. Said here, once, above everything it affects,
          rather than left silent: an unexplained smaller number reads as a bug. */}
      {derived.activeOnlyScoped && (
        <p role="status" style={{
          margin: '0 0 4px', fontSize: 12, lineHeight: 1.5, color: 'var(--text-tertiary)',
        }}>
          {lang === 'pt'
            ? 'Mostrando só as conversas rodando agora — estes totais são somados por sessão.'
            : 'Showing only conversations running right now — these totals are summed per session.'}
        </p>
      )}

      {/* Session date range */}
      {!subset && derived.firstSessionDate && derived.lastSessionDate && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-tertiary)', flexWrap: 'wrap' }}>
          <Calendar size={12} style={{ flexShrink: 0, opacity: 0.6 }} />
          <span style={{ fontSize: 11, opacity: 0.7 }}>{lang === 'pt' ? '1ª sessão' : 'first session'}</span>
          <span style={{ color: 'var(--text-secondary)', fontWeight: 500, fontVariantNumeric: 'tabular-nums' }}>{fmtDateLocalized(derived.firstSessionDate.toISOString(), lang)}</span>
          <span style={{ opacity: 0.4 }}>→</span>
          <span style={{ display: 'inline-flex', alignItems: 'baseline', flexWrap: 'wrap', gap: 6 }}>
            <span style={{ fontSize: 11, opacity: 0.7 }}>{lang === 'pt' ? 'última sessão' : 'last session'}</span>
            <span style={{ color: 'var(--text-secondary)', fontWeight: 500, fontVariantNumeric: 'tabular-nums' }}>{fmtDateLocalized(derived.lastSessionDate.toISOString(), lang)}</span>
            <span style={{ opacity: 0.3, margin: '0 2px' }}>·</span>
            <span><strong style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>{derived.sessionSpanDays.toLocaleString()}</strong> {lang === 'pt' ? 'dias' : 'days'}</span>
          </span>
        </div>
      )}

      <HoursHero scope={scope} lang={lg} theme={theme} loading={subset} />

      {/* KPI Cards grid */}
      <style>{`
        @keyframes liveFlash {
          0%   { box-shadow: 0 0 0 2px rgba(217,119,6,0.55), 0 0 14px rgba(217,119,6,0.12); }
          60%  { box-shadow: 0 0 0 2px rgba(217,119,6,0.18), 0 0 6px rgba(217,119,6,0.04); }
          100% { box-shadow: 0 0 0 0px rgba(217,119,6,0); }
        }
        .live-flash { animation: liveFlash 1.2s ease-out forwards; border-radius: var(--radius-lg); }
      `}</style>
      {/* `ag-dense` is load-bearing, not cosmetic: the tokens card spans two cells, and a wide cell
          that does not fit in the columns left on a row is pushed down, leaving a HOLE in the
          middle of the grid. The row is user-reorderable, so that arrangement is reachable.
          `dense` backfills the gap with the next card that fits. */}
      <div className="ag-grid cols-3 ag-dense">
        {renderCards()}
      </div>

      {subset ? (
        <CenteredLoader
          placement="area"
          size={40}
          testId="home-full-history-loader"
          label={lang === 'pt' ? 'Carregando o histórico completo…' : 'Loading the full history…'}
        />
      ) : (<>

      <Section flashId="race" title={<><Flag size={14} /> {pt ? 'Corrida dos assistentes' : 'Assistants race'}</>}>
        <AssistantsRace racers={scope.racers} lang={lg} />
      </Section>

      <Section flashId="rhythm" title={<><Activity size={14} /> {pt ? 'Seu ritmo' : 'Your rhythm'}</>}>
        <div style={{ ...twoColumns, gap: isMobile ? 22 : 24 }}>
          <div style={{ minWidth: 0 }}>
            <div style={rowHead}><p style={subheading}>{pt ? 'Dia da semana e hora' : 'Weekday and hour'}</p></div>
            <WeekHourHeatmap cells={scope.cells} lang={lg} label={pt ? 'Mensagens por dia da semana e hora, no período' : 'Messages by weekday and hour, in the period'} />
            <div data-flash-id="heatmap" style={{ marginTop: 22 }}>
              <div style={rowHead}>
                <p style={subheading}>{pt ? 'Dia a dia' : 'Day by day'}</p>
                <ExpandButton onClick={() => setExpandedChart('heatmap')} />
              </div>
              <ActivityHeatmap data={derived.heatmapData} />
            </div>
          </div>
          <div data-flash-id="hours" style={{ minWidth: 0 }}>
            <div style={rowHead}>
              <p style={subheading}>{pt ? 'Hora do dia, no período' : 'Hour of the day, in the period'}</p>
              <ExpandButton onClick={() => setExpandedChart('hours')} />
            </div>
            <HourChart hourCounts={derived.hourCounts} hourMeta={derived.hourMeta} />
          </div>
        </div>
      </Section>

      <div style={twoColumns}>
        <Section flashId="projects" style={{ height: '100%' }} title={<><FileCode size={14} /> {pt ? 'Projetos com mais sessões' : 'Projects with most sessions'}</>}
          action={filters.projects.length > 0 ? (
            <button onClick={() => setFilters(f => ({ ...f, projects: [] }))} style={{ fontSize: 11, color: 'var(--text-tertiary)', background: 'transparent', border: 'none', cursor: 'pointer', fontFamily: 'inherit' }}>
              {pt ? 'Limpar' : 'Clear'}
            </button>
          ) : null}
        >
          <ProjectsList projectStats={projectGroups} name={projectFolder} onFilter={root => setFilters(f => ({ ...f, projects: projectGroups[root]?.paths ?? [root] }))} />
        </Section>
        <Section flashId="delivered-tasks" style={{ height: '100%' }} title={<><CheckCircle2 size={14} /> {pt ? 'Onde saíram as entregas' : 'Where the deliveries came from'}</>}>
          <DeliveredByTask scope={scope} lang={lg} />
        </Section>
      </div>

      {/* Highlights */}
      <Section flashId="highlights" title={<><Trophy size={14} /> {pt ? 'Recordes do período' : 'Records of the period'}</>}>
        <HighlightsBoard sessions={derived.filteredSessions} projects={data.projects as any} lang={lang} harness={filters.harness} />
      </Section>

      {/* Leaderboards — the period, and the most recent active day inside it. Sits directly under
          the records because both answer "what stands out", and this one is the actionable half. */}
      <Section flashId="top-boards" title={<><Crown size={14} /> {pt ? 'Quem lidera' : 'Who leads'}</>}>
        <TopBoards
          sessions={derived.filteredSessions}
          historicalUsage={derived.historicalUsage}
          lang={lang}
          currency={currency}
          brlRate={brlRate}
          onSelectSession={setSelectedSession}
        />
      </Section>

      <Section flashId="activity" title={<><BarChart2 size={14} /> {pt ? 'Atividade ao longo do tempo' : 'Activity over time'}</>} onExpand={() => setExpandedChart('activity')}>
        <ActivityChart data={derived.heatmapData} theme={theme} lang={pt ? 'pt' : 'en'} />
      </Section>

      {/* Model usage */}
      <Section flashId="models" title={<><TrendingUp size={14} /> {lang === 'pt' ? 'Uso por modelo' : 'Model usage & cost'}</>} onExpand={() => setExpandedChart('models')}>
        <ModelBreakdown
          modelUsage={derived.modelUsage}
          currency={currency}
          planFactor={costBasis === "plan" ? planFactor : null}
          planFactors={costBasis === 'plan' && planBasis.basis ? planAllocation(planBasis.basis).byHarness : null}
          costByHarness={modelCostByHarness(d.modelUsage, d.filteredSessions)}
          brlRate={brlRate}
          lang={lang}
          fallbackInputTokens={filters.projects.length > 0 ? derived.inputTokens : undefined}
          fallbackOutputTokens={filters.projects.length > 0 ? derived.outputTokens : undefined}
          fallbackCostUSD={filters.projects.length > 0 ? derived.totalCostUSD : undefined}
          note={
            filters.dateRange !== 'all' || filters.customStart || filters.customEnd
              ? (lang === 'pt'
                ? '* Valores aproximados: tokens rateados pelo total diário. Proporção input/output baseada no histórico global.'
                : '* Approximate values: tokens prorated from daily totals. Input/output split based on global historical ratio.')
              : undefined
          }
        />
      </Section>

      {/* Pinned comparisons — each keeps its own filters and its own basis. */}
      <HomeComparisons ctx={ctx} />

      {/* API vs plan — only once a plan is registered and a cost could actually be computed.
          An empty version inviting setup would be a third prompt competing with the first-run
          modal and the disabled basis toggle, which already do that job. */}
      {planBasis.basis?.coverage.computable && (
        <Section flashId="plan-value" title={<><Receipt size={14} /> {lang === 'pt' ? 'API vs. seu plano' : 'API vs your plan'}</>}>
          <PlanValuePanel planBasis={planBasis} currency={currency} brlRate={brlRate} lang={lang} />
        </Section>
      )}

      {/* Budget */}
      <Section flashId="budget" title={<><Target size={14} /> {lang === 'pt' ? 'Orçamento & projeção' : 'Budget & forecast'}</>}>
        <BudgetPanel statsCache={statsCache} budgetUSD={monthlyBudgetUSD} onBudgetChange={updateBudget} currency={currency} brlRate={brlRate} lang={lang} monthlyCommitmentUSD={ctx.monthCommitment?.usd ?? null} commitmentPartial={ctx.monthCommitment?.partial ?? false} harness={filters.harness} />
      </Section>

      {/* Cache — full width */}
      <Section flashId="cache" title={<><Zap size={14} /> {lang === 'pt' ? 'Eficiência de cache' : 'Cache efficiency'}</>}>
        <CacheHitRatePanel hitRate={derived.cacheHitRate} cacheTotals={derived.cacheTotals} grossSavedUSD={derived.cacheGrossSavedUSD} writeOverheadUSD={derived.cacheWriteOverheadUSD} netSavedUSD={derived.cacheNetSavedUSD} perModel={derived.cachePerModel} currency={currency} brlRate={brlRate} costBasis={costBasis} lang={lang} harness={filters.harness} />
      </Section>

      <Section flashId="languages" title={<><FileCode size={14} /> {pt ? 'Linguagens' : 'Languages'}</>}>
        <TagCloud data={derived.langCounts} color="var(--accent-blue)" />
      </Section>

      {/* Tool metrics */}
      <Section flashId="tools" title={<><Wrench size={14} /> {lang === 'pt' ? 'Métricas de ferramentas' : 'Tool metrics'}</>}>
        <ToolMetricsPanel toolCounts={derived.toolCounts} toolOutputTokens={derived.toolOutputTokens} agentFileReads={derived.agentFileReads} lang={lang} />
      </Section>

      {/* Agent metrics */}
      <Section flashId="agents" title={<><Bot size={14} /> {lang === 'pt' ? 'Métricas de agentes' : 'Agent metrics'}</>}>
        <AgentMetricsPanel invocations={derived.agentInvocations} agentTypeBreakdown={derived.agentTypeBreakdown} totalInvocations={derived.totalAgentInvocations} totalTokens={derived.totalAgentTokens} totalCostUSD={derived.totalAgentCostUSD} totalDurationMs={derived.totalAgentDurationMs} currency={currency} brlRate={brlRate} planFactor={claudePlanFactor} lang={lang} harness={filters.harness} />
      </Section>

      {/* Sessions are NOT here. They have their own page (`/sessions`), which is registered
          unconditionally in both the desktop SideNav and the mobile bottom nav and is the only
          surface that can offer what to DO with a session — the live fleet, its state and its
          verbs. Home listing them too meant the same rows in two places, one of them inert, and
          the page that owns them one click away. */}
      </>)}
    </>
  )
}

const NEED_YOU_MAX = 6
const WORKING_MAX = 5
const RESUME_MAX = 5

const SUGGESTIONS = {
  pt: ['Quanto meus agentes trabalharam hoje?', 'O que ficou pronto hoje?', 'Corrigir um erro no projeto'],
  en: ['How long did my agents work today?', 'What was finished today?', 'Fix a bug in the project'],
} as const

/**
 * The Home screen (`/home`, behind the experimental switch in Settings → Preferences). It lives in this
 * file because it is the one that already holds the app's data; everything it draws is
 * `components/home/*`, and every rule is `lib/homeScreen.ts`.
 */
export function StartPage() {
  const on = useHomeOn()
  return on ? <Start /> : <Navigate to="/" replace />
}

function Start() {
  const { data, lang: rawLang, capabilities } = useOutletContext<AppContext>()
  const lang = rawLang === 'pt' ? 'pt' as const : 'en' as const
  const pt = lang === 'pt'
  const isMobile = useIsMobile()
  const navigate = useNavigate()
  const { fleet, loading, unsupported, stale, act } = useFleet(lang)
  const byId = useFleetIndex(fleet.sessions)
  const [draft, setDraft] = useState<HomeMessage | null>(null)
  const composer = useRef<ComposerHandle | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t) }, [])

  type Row = FleetPayload['rows'][number]
  const waiting = useMemo(() => waitingRows(fleet.rows), [fleet.rows])
  const working = useMemo(() => workingRows(fleet.rows), [fleet.rows])
  const resumeVerb = (id: string) => byId.get(id)?.verbs.find(v => v.action === 'resume')
  const resume = useMemo(
    () => resumableRows(fleet.rows, id => byId.get(id)?.verbs.some(v => v.action === 'resume' && v.enabled) === true).slice(0, RESUME_MAX),
    [fleet.rows, byId],
  )
  const isLeaderRow = useIsLeaderRow()
  const foldedTeams = useFoldedTeams()
  // Ended conversations come in pages; ask for the first one only when none is here yet.
  const askHistory = !loading && resume.length === 0 && (fleet.closedTotal ?? 0) > 0
  useEffect(() => { if (askHistory) loadClosedFleet() }, [askHistory])

  const subset = isSubsetPayload(data)
  const today = dayKey(new Date(now))
  const figures = useMemo(() => (data && !subset ? homeToday(data.sessions, new Date(`${today}T12:00:00`)) : null), [data, subset, today])
  const deliveries = useDeliveries(data)
  const delivered = deliveries === 'unavailable' ? 'none' as const : deliveries && deliveriesBetween(deliveries, today, today).length

  const openRow = (id: string) => navigate(sessionPath(id))
  const reopen = async (row: Row) => {
    setNotice(null)
    const out = await reopenSession(row.id, act)
    if (!out.ok || !out.id) { setNotice(out.message); return }
    const to = reopenedSessionRoute(out.id, { id: row.id, harness: row.harness, title: row.title })
    navigate(to.path, to.options)
  }
  const arrive = (id: string, started: { harness?: string; label?: string }) => {
    markSessionPending({ id, ...started })
    nudgeFleet()
    navigate(sessionPath(id), { state: { creating: started } })
  }
  const askNay = async (prompt: string, after?: (id: string) => void): Promise<string | null> => {
    try {
      const res = await fetch(`/api/fleet/nay?lang=${lang}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt }),
      })
      const out = await res.json().catch(() => null) as { ok?: boolean; message?: string; id?: string; launch?: { harness?: string } } | null
      if (out?.ok && out.id) {
        after?.(out.id)
        arrive(out.id, { label: 'Nay', ...(out.launch?.harness ? { harness: out.launch.harness } : {}) })
        return null
      }
      if (out?.message === 'chat_disabled') return pt ? 'A conversa com a Nay está desligada em Ajustes → Chat.' : 'Talking to Nay is turned off in Settings → Chat.'
      return out?.message || (pt ? 'Não foi possível falar com a Nay agora.' : 'Could not reach Nay right now.')
    } catch {
      return pt ? 'Não foi possível falar com o servidor.' : 'Could not reach the server.'
    }
  }
  // A `:vault` chip needs the session it is granted to: the message goes into that session's own
  // composer, which asks for the grant and sends it (`composerFront.ts`).
  const handOver = (id: string, m: HomeMessage, send: boolean) =>
    handComposerOver(id, { text: m.text, attachments: m.attachments, ...(m.vault ? { vault: m.vault } : {}), send })
  const run = async (o: HomeOption, m: HomeMessage): Promise<string | null> => {
    if (o.kind === 'ask') return m.vault ? askNay('', id => handOver(id, m, true)) : askNay(m.full)
    if (o.kind === 'new') { setDraft(m); return null }
    // Opening a session: the words were a search, but files and secrets picked here go with the person.
    if (m.attachments.length > 0 || m.vault) handOver(o.id, m, false)
    openRow(o.id)
    return null
  }

  const line = (s: Row, ended = false, extra: Partial<SessionLineProps> = {}) => {
    const verb = ended ? resumeVerb(s.id) : undefined
    return (
      <SessionLine key={s.id} session={s} selected={false} lang={lang} {...(isMobile ? { tap: 44 } : {})}
        time={isLive(s.state) ? liveAge(s, now, pt) : endedAge(s, now, pt)}
        onOpen={() => openRow(s.id)} {...(verb ? { reopenVerb: verb, onReopen: () => { void reopen(s) } } : {})} {...extra} />
    )
  }
  // A card's sessions in the sidebar's own hierarchy (`homeTeams.ts`, `SessionTeams.tsx`).
  const lines = (rows: readonly Row[], ended = false) => {
    const { teams, loose } = homeTeams(fleet.rows, rows, isLeaderRow)
    const common = commonProjectOf(loose)
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, margin: '0 -6px' }}>
        {teams.map(t => {
          const folded = foldedTeams.includes(t.key)
          const title = sessionDisplayTitle(t.leader.title)
          return (
            <SessionTeamCard key={t.key} teamKey={t.key} leaderTitle={t.leader.title} pt={pt} tap={isMobile ? 44 : undefined}
              context={t.leaderContext} folded={folded} hasTeam={t.members.length > 0} showMembers={!folded && t.members.length > 0}
              onToggle={() => toggleFoldedTeam(t.key)}
              renderLeader={leading => line(t.leader, ended && !t.leaderContext, {
                lead: true,
                ...(leading ? { leading } : {}),
                ...(folded && t.members.length > 0 ? {
                  summary: teamSummary(t.members, pt), onOpen: () => toggleFoldedTeam(t.key),
                  openLabel: pt ? `Mostrar a equipe de ${title}` : `Show ${title}'s team`,
                } : {}),
              })}>
              {t.members.map(m => line(m, ended))}
            </SessionTeamCard>
          )
        })}
        {loose.length > 0 && (
          <LooseSessions pt={pt}>
            {loose.map(r => {
              const facts = looseFacts(r, fleet.rows, pt, common)
              return line(r, ended, facts ? { facts: <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{facts}</span> } : {})
            })}
          </LooseSessions>
        )}
      </div>
    )
  }
  const count = (n: number, warn: boolean) => (n > 0 ? <Pill tone={warn ? 'warn' : 'muted'}>{n}</Pill> : null)
  const link = (label: string, to: string) => <HomeLink isMobile={isMobile} onClick={() => navigate(to)}>{label}</HomeLink>
  const all = pt ? 'Ver todas' : 'See all'

  // The first open question is answered right here; the rest are rows, one click from their own card.
  const question = waiting.find(s => s.state === 'waiting-approval' && (byId.get(s.id)?.dialogOptions?.length ?? 0) > 0)
  const questionRow = question && byId.get(question.id)
  const others = waiting.filter(s => s !== question)
  const fleetReady = !loading && !unsupported
  const sentence = unsupported
    ? (pt ? 'As sessões não podem ser lidas neste acesso.' : 'Sessions cannot be read from this access.')
    : loading ? (pt ? 'Lendo as suas sessões…' : 'Reading your sessions…') : homeSentence(waiting.length, working.length, pt)

  return (
    <>
      <HomeLayout
        isMobile={isMobile}
        title={`${greeting(new Date(now).getHours(), pt)}. ${pt ? 'O que você precisa?' : 'What do you need?'}`}
        sentence={stale && !unsupported ? `${sentence} ${stale}` : sentence}
        ask={<HomeAsk lang={lang} isMobile={isMobile} rows={fleet.rows} canAsk={capabilities?.localChat !== false} canStart={capabilities?.localShell !== false && !unsupported} suggestions={SUGGESTIONS[lang]} onRun={run} handle={composer} />}
        needYou={
          <Section title={<>{pt ? 'Precisa de você' : 'Needs you'} {count(waiting.length, true)}</>} action={waiting.length > NEED_YOU_MAX ? link(all, '/sessions') : undefined}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {question && questionRow && (
                <div>
                  {lines([question])}
                  <ApprovalCard key={question.id} row={questionRow} lang={lang} act={act}
                    // Writing needs the composer: the option and its ticks go with the person to the chat.
                    onWrite={o => {
                      handAnswerOver(question.id, { ...o, shape: approvalIdentity(questionRow.approvalLines ?? [], questionRow.dialogOptions ?? []) })
                      openRow(question.id)
                    }} />
                </div>
              )}
              {others.length > 0 && lines(others.slice(0, NEED_YOU_MAX - (question ? 1 : 0)))}
              {waiting.length === 0 && <HomeEmpty>{!fleetReady ? sentence : pt ? 'Nada esperando você. Pode seguir com o seu dia.' : 'Nothing is waiting for you. Carry on with your day.'}</HomeEmpty>}
            </div>
          </Section>
        }
        now={
          <Section title={<>{pt ? 'Trabalhando agora' : 'Working now'} {count(working.length, false)}</>} action={working.length > WORKING_MAX ? link(all, '/sessions') : undefined}>
            <PendingSessionCard lang={lang} />
            {working.length > 0 ? lines(working.slice(0, WORKING_MAX)) : <HomeEmpty>{!fleetReady ? sentence : pt ? 'Nenhum agente trabalhando agora.' : 'No agent is working right now.'}</HomeEmpty>}
          </Section>
        }
        resume={resume.length > 0 && (
          <Section title={pt ? 'Continuar de onde parou' : 'Pick up where you left off'}>
            {lines(resume, true)}
            {notice && <p role="alert" style={{ margin: '10px 0 0', fontSize: 12.5, color: 'var(--accent-red)' }}>{notice}</p>}
          </Section>
        )}
        today={
          <Section title={pt ? 'Hoje' : 'Today'} action={link(pt ? 'Visão geral' : 'Overview', '/')}>
            <HomeToday pt={pt} hours={figures?.hours ?? null} sessions={figures?.sessions ?? null} delivered={delivered} />
          </Section>
        }
      />
      {draft !== null && (
        <NewSessionModal lang={lang} initialPreset={draft.vault ? {} : { prompt: draft.text, attachments: draft.attachments }}
          onClose={() => { composer.current?.restore(draft.text, draft.attachments, draft.vault); setDraft(null) }}
          onStarted={(id, started) => { setDraft(null); if (!id) return; if (draft.vault) handOver(id, draft, true); arrive(id, started ?? {}) }} />
      )}
    </>
  )
}
