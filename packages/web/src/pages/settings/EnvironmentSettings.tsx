/**
 * Settings → Environment (DOCKER.AMBIENTES S5): the permanent home of "where agents run" — the Docker card, the machine
 * default, each project's own choice, and what is removed after a delivery (or what the last cleanup removed).
 */
import { useOutletContext } from 'react-router-dom'
import { useState } from 'react'
import { AlertCircle, Box, Check, Circle } from 'lucide-react'
import type { EnvBackend } from '@agentistics/core'
import { useIsMobile } from '../../hooks/useIsMobile'
import { Pill, type PillTone } from '../../components/Pill'
import { CleanupReport, CleanupSteps, declineDocker, Experimental, InstallGuide, StartHelp } from '../../components/env/DockerEnv'
import { chooseEnv, bytesText, cleanupSentence, dockerState, homeText, envErrorText, OS_LABEL, openEnvDialog, refreshEnv, snoozeOffer, useEnvStatus, useLastCleanup, useOfferSnoozed, type Lang } from '../../lib/dockerEnv'
import { Button, Divider, PrefRow, SectionHeader, Select, TabSelect } from './primitives'

export default function EnvironmentSettings() {
  const { lang } = useOutletContext<{ lang: Lang }>()
  const pt = lang === 'pt', mobile = useIsMobile()
  const status = useEnvStatus()
  const last = useLastCleanup()
  const snoozed = useOfferSnoozed()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const choose = async (backend: EnvBackend | 'inherit', scope: 'all' | 'project', target?: string) => {
    setBusy(true); setError('')
    const r = await chooseEnv(backend, scope, target)
    setBusy(false)
    if (!r.ok) setError(envErrorText(r.error, lang))
  }
  const title = <SectionHeader label={pt ? 'Onde os agentes rodam' : 'Where agents run'} />
  if (!status) return <div>{title}<p className="env-muted">{pt ? 'Verificando o Docker…' : 'Checking Docker…'}</p></div>
  if (!status.flag) return <div>{title}<p className="env-muted">{pt ? 'Este recurso ainda é experimental e está desligado nesta máquina.' : 'This feature is still experimental and is off on this machine.'}</p></div>

  const st = dockerState(status), usable = st === 'running' || st === 'using'
  const up = [pt ? 'Rodando' : 'Running', status.docker.version && `v${status.docker.version}`, status.docker.apiVersion && `API ${status.docker.apiVersion}`].filter(Boolean).join(' · ')
  const B: Record<typeof st, [PillTone, string]> = {
    using: ['ok', up], running: ['ok', up],
    stopped: ['warn', pt ? 'Instalado, parado' : 'Installed, stopped'], none: ['muted', pt ? 'Não instalado' : 'Not installed'],
    refused: ['neutral', pt ? 'Você recusou · isolamento padrão' : 'You declined · default isolation'],
    unavailable: ['muted', pt ? 'Ainda não validado neste sistema' : 'Not yet validated on this system'],
  }
  const action = {
    running: <Button write disabled={busy} kind="primary" onClick={() => openEnvDialog({ kind: 'scope' })}>{pt ? 'Usar Docker' : 'Use Docker'}</Button>,
    using: <Button onClick={() => openEnvDialog({ kind: 'scope' })}>{pt ? 'Em uso' : 'In use'}</Button>,
    stopped: <Button onClick={() => { void refreshEnv() }}>{pt ? 'Verificar de novo' : 'Check again'}</Button>,
    refused: <Button write disabled={busy} onClick={() => { void choose('inherit', 'all') }}>{pt ? 'Oferecer de novo' : 'Offer again'}</Button>,
    none: null, unavailable: null,
  }[st]
  const when = status.chosenAt ? new Date(status.chosenAt).toLocaleDateString(lang, { day: '2-digit', month: '2-digit' }) : ''
  const guide = {
    using: null,
    running: pt ? 'Com Docker, cada teste ou build dos agentes roda numa caixa sem rede que nasce e morre com ele. Custo: +0,2 s por vez. O servidor de teste continua como hoje.' : 'With Docker each agent test or build runs in a network-less box born and killed with it. Cost: +0.2 s each time. The test server stays as it is today.',
    stopped: <StartHelp status={status} lang={lang} />,
    none: <InstallGuide status={status} lang={lang} actions={<>
      {!snoozed && <Button onClick={() => snoozeOffer()}>{pt ? 'Agora não' : 'Not now'}</Button>}
      <Button write onClick={() => { void declineDocker(pt) }}>{pt ? 'Não quero Docker' : 'I don’t want Docker'}</Button>
    </>} />,
    refused: pt ? `Você escolheu não usar Docker${when ? ` em ${when}` : ''}. Não perguntamos de novo até o Docker mudar de estado. Os agentes usam o isolamento de hoje.` : `You chose not to use Docker${when ? ` on ${when}` : ''}. We will not ask again until Docker changes state. Agents use today’s isolation.`,
    unavailable: pt ? 'O Docker responde, mas ainda não foi medido neste sistema. Fica desligado até ser validado; os agentes usam o isolamento de hoje.' : 'Docker answers, but has not been measured on this system yet. It stays off until validated; agents use today’s isolation.',
  }[st]
  const green = usable ? 'var(--accent-green)' : 'var(--text-tertiary)'
  const all = status.prefs.all
  const inherit = all === 'docker' ? 'Docker' : pt ? 'Isolamento padrão' : 'Default isolation'
  const tab = all === 'docker' ? 'docker' : all === 'namespace' ? 'namespace' : 'inherit'

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, flexWrap: 'wrap' }}>{title}<Experimental /></div>
      <p style={{ fontSize: 12.5, color: 'var(--text-tertiary)', lineHeight: 1.55, margin: '0 0 14px' }}>
        {pt ? 'Escolha se os comandos dos agentes rodam numa caixa Docker descartável ou no isolamento padrão. Depois da entrega, tudo o que a caixa criou é apagado.' : 'Choose whether agent commands run in a disposable Docker box or in the default isolation. After delivery, everything the box created is removed.'}
      </p>
      <div data-testid="docker-card" data-state={st} style={{ padding: '14px 16px', borderRadius: 10, border: usable ? '1px solid color-mix(in srgb, var(--accent-green) 25%, var(--border))' : '1px solid var(--border)', background: usable ? 'color-mix(in srgb, var(--accent-green) 5%, var(--bg-elevated))' : 'var(--bg-elevated)' }}>
        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
          <div style={{ width: 32, height: 32, borderRadius: 8, flexShrink: 0, background: 'var(--bg-card)', border: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Box size={14} color={green} /></div>
          <div style={{ flex: '1 1 140px', minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>Docker</span><Pill tone={B[st][0]}>{usable ? <Circle size={10} aria-hidden /> : <AlertCircle size={11} aria-hidden />}{B[st][1]}</Pill>
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 2 }}>
              {[pt ? 'Detectado agora' : 'Detected just now', OS_LABEL[status.platform.os], status.docker.present ? (status.docker.kind === 'native' ? 'Docker Engine' : 'Docker Desktop') : ''].filter(Boolean).join(' · ')}
            </div>
          </div>
          {!mobile && action}
        </div>
        {(guide || (mobile && action)) && <div className="env-card-guide">{typeof guide === 'string' ? <div className="env-guide">{guide}</div> : guide}{mobile && action}</div>}
      </div>
      {error && <p role="alert" className="env-error">{error}</p>}

      <Divider />
      <SectionHeader label={pt ? 'Usar Docker em' : 'Use Docker in'} />
      <PrefRow label={pt ? 'Padrão da máquina' : 'Machine default'} sub={usable ? (pt ? 'Um projeto abaixo ou uma sessão (no chip dela) pode mudar.' : 'A project below or a session (on its chip) can override.') : pt ? 'Disponível quando o Docker estiver rodando.' : 'Available once Docker is running.'}>
        <fieldset disabled={!usable || busy} style={{ border: 0, padding: 0, margin: 0, opacity: usable ? 1 : 0.5 }}>
          <TabSelect write value={tab} wrap={mobile} buttonMinHeight={mobile ? 44 : undefined} onChange={v => { void choose(v, 'all') }} options={[
            { value: 'docker', label: pt ? 'Todas as sessões' : 'All sessions' }, { value: 'inherit', label: pt ? 'Projetos escolhidos' : 'Chosen projects' }, { value: 'namespace', label: pt ? 'Nenhuma' : 'None' },
          ]} />
        </fieldset>
      </PrefRow>
      {!!status.projects?.length && <div className="env-projects" style={{ opacity: usable ? 1 : 0.5 }}>
        {(status.projects ?? []).map(p => (
          <div key={p.key} className="env-project"><PrefRow label={p.name} sub={homeText(p.key)}>
            <div className="env-project-pick"><Select write control disabled={!usable || busy} value={status.prefs.projects?.[p.key] ?? 'inherit'} onChange={v => { void choose(v as EnvBackend | 'inherit', 'project', p.key) }} options={[
              { value: 'inherit', label: `${pt ? 'Herdar' : 'Inherit'} (${inherit})` }, { value: 'docker', label: 'Docker' }, { value: 'namespace', label: pt ? 'Isolamento padrão' : 'Default isolation' },
            ]} /></div></PrefRow></div>
        ))}
      </div>}

      <Divider />
      <SectionHeader label={last ? (pt ? 'Última limpeza' : 'Last cleanup') : pt ? 'Depois da entrega' : 'After delivery'} />
      <div className="env-panel" data-testid="env-cleanup-panel">
        {last ? <>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
            <Pill tone={last.state === 'done' ? 'ok' : last.state === 'running' ? 'neutral' : 'warn'}>{last.state === 'done' ? <><Check size={11} aria-hidden /> {pt ? 'Limpo' : 'Cleaned'}</> : last.state === 'running' ? `${last.progress}%` : pt ? 'Atenção' : 'Attention'}</Pill>
            <span style={{ fontSize: 12.5, fontWeight: 600 }}>{last.target.label ?? last.target.id}</span>
            <span className="env-muted">{new Date(last.finishedAt ?? last.startedAt).toLocaleString(lang, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}{last.freedBytes > 0 && ` · ${bytesText(last.freedBytes, lang)} ${pt ? 'liberados' : 'freed'}`}</span>
          </div>
          {last.state !== 'done' && <p className="env-muted" style={{ margin: '0 0 10px' }}>{cleanupSentence(last, lang)}</p>}
          <CleanupReport cleanup={last} lang={lang} short />
          <div className="env-actions" style={{ marginTop: 10 }}><Button onClick={() => openEnvDialog({ kind: 'report', cleanup: last })}>{pt ? 'Ver relatório' : 'View report'}</Button></div>
        </> : <>
          <p style={{ fontSize: 12.5, color: 'var(--text-secondary)', margin: '0 0 10px', lineHeight: 1.5 }}>{pt ? <>Quando a entrega estiver <b>commitada e enviada ao GitHub</b> e o agente parado, o agentistics confere tudo e então:</> : <>When the delivery is <b>committed and pushed to GitHub</b> and the agent stopped, agentistics checks everything and then:</>}</p>
          <CleanupSteps cleanup={null} lang={lang} />
          <p className="env-muted env-foot">{pt ? 'Falta algo (commit não enviado, cópia não conferida)? Nada é apagado e o motivo aparece aqui. Seus próprios contêineres nunca entram na conta.' : 'Something missing (unpushed commit, unverified copy)? Nothing is deleted and the reason shows here. Your own containers are never touched.'}</p>
        </>}
      </div>
    </div>
  )
}
