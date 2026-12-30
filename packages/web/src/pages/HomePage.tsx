import React, { useEffect, useMemo, useState } from 'react'
import { Navigate, useNavigate, useOutletContext } from 'react-router-dom'
import { useIsMobile } from '../hooks/useIsMobile'
import { format } from 'date-fns'
import { fmtDateLocalized } from '../lib/dateFormat'
import {
  MessageSquare, Zap, Clock, Flame, GitCommit, Coins,
  Wrench, FileCode, TrendingUp, BarChart2,
  Trophy, Bot, Target,
  Calendar, Receipt, Crown,
} from 'lucide-react'
import type { AppContext } from '../lib/app-context'
import { sessionTime } from '../lib/sessionTime'
import { planAllocation, projectFolder, t } from '@agentistics/core'
import { widerValue } from '../lib/statCardSize'
import { fmt, fmtFull, fmtDuration, fmtCost, totalTokens, UNPRICED_TOTAL_MARKER } from '@agentistics/core'
import type { Lang } from '@agentistics/core'
import type { SurfaceHarnessId } from '@agentistics/core'
import { Section } from '../components/Section'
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
import { HomeAsk } from '../components/home/HomeAsk'
import { HomeEmpty, HomeLayout, HomeLink, HomeToday } from '../components/home/HomeLayout'
import { SessionLine } from '../components/nav/SessionLine'
import { ApprovalCard } from '../components/sessions/ApprovalCard'
import { NewSessionModal } from '../components/sessions/NewSessionModal'
import { PendingSessionCard } from '../components/sessions/PendingSessionCard'
import { useDeliveries } from '../hooks/useDeliveries'
import { handAnswerOver } from '../lib/answerHandoff'
import { approvalIdentity } from '../lib/approvalQuestion'
import { endedAge, liveAge } from '../lib/asideTabs'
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
    const full = cardPrecision[fullKey] ?? false
    const toggleFull = () => setCardPrecision(fullKey, !full)
    const tog = (rawVal: number) => rawVal >= 1000 ? toggleFull : undefined

    let card: React.ReactNode = null
    if (id === 'messages') {
      card = <StatCard lang={lang} label={lang === 'pt' ? 'Mensagens' : 'Messages'} value={full ? fmtFull(d.totalMessages, lang) : fmt(d.totalMessages)} sub={lang === 'pt' ? 'no período selecionado' : 'in selected period'} icon={<MessageSquare size={15} />} accent="var(--anthropic-orange)" info={infoItems[0]} onInfoClick={() => setInfoModalIndex(0)} fullPrecision={full} onTogglePrecision={tog(d.totalMessages)} />
    } else if (id === 'sessions') {
      card = <StatCard lang={lang} label={lang === 'pt' ? 'Sessões' : 'Sessions'} value={full ? fmtFull(d.totalSessions, lang) : fmt(d.totalSessions)} sub={`${lang === 'pt' ? 'média de' : 'avg'} ${d.totalSessions > 0 ? Math.round(d.totalMessages / d.totalSessions) : 0} ${lang === 'pt' ? 'msgs/sessão' : 'msgs/session'}`} icon={<Zap size={15} />} accent="var(--accent-blue)" info={infoItems[1]} onInfoClick={() => setInfoModalIndex(1)} fullPrecision={full} onTogglePrecision={tog(d.totalSessions)} />
    } else if (id === 'tool-calls') {
      card = <StatCard lang={lang} label={lang === 'pt' ? 'Tool calls' : 'Tool calls'} value={full ? fmtFull(d.totalToolCalls, lang) : fmt(d.totalToolCalls)} sub={lang === 'pt' ? 'execuções totais' : 'total executions'} icon={<Wrench size={15} />} accent="var(--accent-green)" info={infoItems[2]} onInfoClick={() => setInfoModalIndex(2)} fullPrecision={full} onTogglePrecision={tog(d.totalToolCalls)} />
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

    return (
      <div
        key={id}
        data-flash-id={id}
        // The tokens card carries five figures and takes the width of the two it replaced, so the
        // grid's CELL count — and therefore whether the last row comes out flush — is unchanged.
        className={id === 'tokens' ? 'ag-span-2' : undefined}
        style={{ position: 'relative', display: 'flex', flexDirection: 'column' }}
      >
        {card}
      </div>
    )
  }

  return (
    <>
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
      <div className="ag-grid cols-5 ag-dense">
        {cardOrder.map(id => renderCard(id))}
      </div>

      {subset ? (
        <CenteredLoader
          placement="area"
          size={40}
          testId="home-full-history-loader"
          label={lang === 'pt' ? 'Carregando o histórico completo…' : 'Loading the full history…'}
        />
      ) : (<>

      {/* Highlights */}
      <Section flashId="highlights" title={<><Trophy size={14} /> {lang === 'pt' ? 'Recordes' : 'Highlights'}</>}>
        <HighlightsBoard sessions={derived.filteredSessions} projects={data.projects as any} lang={lang} harness={filters.harness} />
      </Section>

      {/* Leaderboards — the period, and the most recent active day inside it. Sits directly under
          the records because both answer "what stands out", and this one is the actionable half. */}
      <Section flashId="top-boards" title={<><Crown size={14} /> {lang === 'pt' ? 'Quem lidera' : 'Who leads'}</>}>
        <TopBoards
          sessions={derived.filteredSessions}
          historicalUsage={derived.historicalUsage}
          lang={lang}
          currency={currency}
          brlRate={brlRate}
          onSelectSession={setSelectedSession}
        />
      </Section>

      {/* Activity + Heatmap */}
      <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '3fr 2fr', gap: 16, alignItems: 'stretch' }}>
        <Section flashId="activity" style={{ height: '100%' }} title={<><BarChart2 size={14} /> {lang === 'pt' ? 'Atividade ao longo do tempo' : 'Activity over time'}</>} onExpand={() => setExpandedChart('activity')}>
          <ActivityChart data={derived.heatmapData} theme={theme} />
        </Section>
        <Section flashId="heatmap" style={{ height: '100%' }} title={lang === 'pt' ? 'Heatmap de atividade' : 'Activity heatmap'} onExpand={() => setExpandedChart('heatmap')}>
          <ActivityHeatmap data={derived.heatmapData} />
        </Section>
      </div>

      {/* Hour distribution */}
      <Section flashId="hours" title={lang === 'pt' ? 'Uso por hora do dia' : 'Usage by hour'} onExpand={() => setExpandedChart('hours')}>
        <HourChart hourCounts={derived.hourCounts} hourMeta={derived.hourMeta} />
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

      {/* Projects + Languages */}
      <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '3fr 2fr', gap: 16, alignItems: 'stretch' }}>
        <Section flashId="projects" style={{ height: '100%' }} title={<><FileCode size={14} /> {lang === 'pt' ? 'Principais projetos' : 'Top projects'}</>}
          action={filters.projects.length > 0 ? (
            <button onClick={() => setFilters(f => ({ ...f, projects: [] }))} style={{ fontSize: 11, color: 'var(--text-tertiary)', background: 'transparent', border: 'none', cursor: 'pointer', fontFamily: 'inherit' }}>
              {lang === 'pt' ? 'Limpar' : 'Clear'}
            </button>
          ) : null}
        >
          <ProjectsList projectStats={derived.projectStats} onFilter={path => setFilters(f => ({ ...f, projects: [path] }))} />
        </Section>
        <Section title={<><FileCode size={14} /> {lang === 'pt' ? 'Linguagens' : 'Languages'}</>} style={{ height: '100%' }}>
          <TagCloud data={derived.langCounts} color="var(--accent-blue)" />
        </Section>
      </div>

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
  const [draft, setDraft] = useState<string | null>(null)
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
  const askNay = async (prompt: string): Promise<string | null> => {
    try {
      const res = await fetch(`/api/fleet/nay?lang=${lang}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt }),
      })
      const out = await res.json().catch(() => null) as { ok?: boolean; message?: string; id?: string; launch?: { harness?: string } } | null
      if (out?.ok && out.id) { arrive(out.id, { label: 'Nay', ...(out.launch?.harness ? { harness: out.launch.harness } : {}) }); return null }
      if (out?.message === 'chat_disabled') return pt ? 'A conversa com a Nay está desligada em Ajustes → Chat.' : 'Talking to Nay is turned off in Settings → Chat.'
      return out?.message || (pt ? 'Não foi possível falar com a Nay agora.' : 'Could not reach Nay right now.')
    } catch {
      return pt ? 'Não foi possível falar com o servidor.' : 'Could not reach the server.'
    }
  }
  const run = async (o: HomeOption, text: string): Promise<string | null> => {
    if (o.kind === 'ask') return askNay(text)
    if (o.kind === 'new') { setDraft(text); return null }
    openRow(o.id)
    return null
  }

  const line = (s: Row, ended = false) => {
    const verb = ended ? resumeVerb(s.id) : undefined
    return (
      <SessionLine key={s.id} session={s} selected={false} lang={lang} {...(isMobile ? { tap: 44 } : {})}
        time={ended ? endedAge(s, now, pt) : liveAge(s, now, pt)} {...(s.project ? { facts: <span>{s.project}</span> } : {})}
        onOpen={() => openRow(s.id)} {...(verb ? { reopenVerb: verb, onReopen: () => { void reopen(s) } } : {})} />
    )
  }
  const lines = (rows: readonly Row[], ended = false) => <div style={{ display: 'flex', flexDirection: 'column', margin: '0 -6px' }}>{rows.map(s => line(s, ended))}</div>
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
        ask={<HomeAsk lang={lang} isMobile={isMobile} rows={fleet.rows} canAsk={capabilities?.localChat !== false} canStart={capabilities?.localShell !== false && !unsupported} suggestions={SUGGESTIONS[lang]} onRun={run} />}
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
        <NewSessionModal lang={lang} initialPreset={{ prompt: draft }} onClose={() => setDraft(null)}
          onStarted={(id, started) => { setDraft(null); if (id) arrive(id, started ?? {}) }} />
      )}
    </>
  )
}
