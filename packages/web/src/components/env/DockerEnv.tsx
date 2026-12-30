/**
 * DOCKER.AMBIENTES S5 (option B + A's section) — the pieces that say where agent commands run: the offer on top of the
 * session list, the session header's chip, the one dialog all of them open, and what a cleanup did.
 * State and words: `lib/dockerEnv.ts`.
 */
import { useEffect, useState, type ReactNode } from 'react'
import { AlertCircle, Box, Check, ExternalLink } from 'lucide-react'
import type { EnvOs, EnvScope } from '@agentistics/core'
import { useIsMobile } from '../../hooks/useIsMobile'
import { Button, ConfirmModal, DialogActions, dialogButtonStyle, ScopeNote, TabSelect } from '../../pages/settings/primitives'
import { Pill } from '../Pill'
import { OfferCard } from '../sessions/OfferCard'
import { SESSION_CHIP_STYLE } from '../sessions/RoleChip'
import {
  bytesText, chipView, homeText, noImageText, chooseEnv, cleanupSentence, dialogFor, envErrorText, installText, isPt, notifyEnv, offerState, openEnvDialog, OS_LABEL, refreshEnv,
  snoozeOffer, stepRows, useEnvDialog, useEnvStatus, useOfferSnoozed, type CleanupView, type EnvStatusView, type Lang,
} from '../../lib/dockerEnv'
import './DockerEnv.css'

const Dot = () => <span aria-hidden style={{ width: 6, height: 6, borderRadius: '50%', background: 'currentColor' }} />
export const Experimental = () => <Pill tone="neutral">Experimental</Pill>

/** Decline for the whole machine, with the way back in the notice. */
export async function declineDocker(pt: boolean): Promise<void> {
  const r = await chooseEnv('namespace', 'all')
  notifyEnv(r.ok ? { type: 'info', code: 'env.docker_declined' } : { type: 'error', title: 'Docker', message: envErrorText(r.error, pt ? 'pt' : 'en') })
}

/** `session` = the one open beside the list, so the dialog can offer it and its project. */
export function DockerOfferCard({ lang, tap, session }: { lang: Lang; tap?: number; session?: string }) {
  const status = useEnvStatus()
  const snoozed = useOfferSnoozed()
  const pt = isPt(lang), offer = offerState(status)
  if (!offer || snoozed) return null
  const no = { label: pt ? 'Agora não' : 'Not now', write: true, onClick: () => { void declineDocker(pt) } }
  const c = {
    running: { text: pt ? 'Docker encontrado nesta máquina. Rodar os comandos dos agentes numa caixa isolada, apagada depois da entrega?' : 'Docker found on this machine. Run agent commands in an isolated box, removed after delivery?', primary: pt ? 'Usar Docker' : 'Use Docker', go: () => openEnvDialog({ kind: 'scope', ...(session ? { session } : {}) }), secondary: no },
    stopped: { text: pt ? 'O Docker está instalado mas parado. Inicie-o para os agentes rodarem em caixas isoladas.' : 'Docker is installed but stopped. Start it so agents run in isolated boxes.', primary: pt ? 'Como iniciar' : 'How to start', go: () => openEnvDialog({ kind: 'start' }), secondary: { label: pt ? 'Adiar 1h' : 'Snooze 1h', onClick: () => snoozeOffer(3_600_000) } },
    none: { text: pt ? 'Instale o Docker para cada agente trabalhar numa caixa isolada que é apagada no fim.' : 'Install Docker so each agent works in an isolated box removed at the end.', primary: pt ? 'Instalar Docker' : 'Install Docker', go: () => openEnvDialog({ kind: 'install' }), secondary: no },
    unavailable: { text: pt ? 'Docker encontrado, mas ainda não validado neste sistema. Fica desligado por enquanto.' : 'Docker found, but not yet validated on this system. It stays off for now.', primary: pt ? 'Entendi' : 'Got it', go: () => snoozeOffer(30 * 86_400_000), secondary: undefined },
  }[offer]
  return (
    <OfferCard testId="docker-offer" icon={<Box size={14} color="var(--accent-cyan)" />} tap={tap}
      primary={{ label: c.primary, onClick: c.go }} {...(c.secondary ? { secondary: c.secondary } : {})}
      onClose={() => snoozeOffer()} closeLabel={pt ? 'Dispensar' : 'Dismiss'}>
      {c.text} <Experimental />
    </OfferCard>
  )
}

/** `below` = on its own line under the title (phone): a 44px target that takes only the chip's own height. */
export function DockerChip({ id, lang, below = false }: { id: string; lang: Lang; below?: boolean }) {
  const status = useEnvStatus(id)
  const mobile = useIsMobile()
  const c = chipView(status, lang)
  if (!c || !status) return null
  const last = status.session?.lastCleanup
  const open = () => openEnvDialog(last && (last.state !== 'done' && status.session?.environment === 'docker' || last.state === 'running' || status.session?.environment === 'removed') ? { kind: 'report', cleanup: last } : { kind: dialogFor(status), session: id })
  const title = isPt(lang) ? 'Onde os comandos desta sessão rodam' : 'Where this session’s commands run'
  return (
    <button type="button" data-testid="session-env-chip" title={`${title}: ${c.text}`} aria-label={`${title}: ${c.text}`} onClick={open}
      style={{ border: 'none', background: 'transparent', padding: 0, font: 'inherit', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', minWidth: 0, ...(mobile ? { minHeight: 44 } : {}), ...(below ? { margin: '-9px 0 -12px', maxWidth: '100%' } : {}) }}>
      <span style={{ ...SESSION_CHIP_STYLE, color: c.color, flexShrink: 1, minWidth: 0 }}>
        {c.icon === 'check' ? <Check size={11} aria-hidden style={{ flexShrink: 0 }} /> : c.icon === 'alert' ? <AlertCircle size={11} aria-hidden style={{ flexShrink: 0 }} /> : <Dot />}
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{c.text}</span>
      </span>
    </button>
  )
}

/** What a cleanup did (or, with no record, will do), step by step. */
export function CleanupSteps({ cleanup, lang, short = false }: { cleanup: CleanupView | null; lang: Lang; short?: boolean }) {
  return (
    <ol className="env-steps">
      {stepRows(cleanup, lang, short).map((s, i) => (
        <li key={s.id} data-step={s.id} data-state={cleanup ? s.state : 'planned'}>
          <span className="env-step-mark" aria-hidden>{cleanup ? s.state === 'done' ? <Check size={11} /> : s.state === 'failed' ? '!' : s.state === 'running' ? '›' : '·' : i + 1}</span>
          <div>{s.label}{s.value && <span className="env-muted"> · {s.value}</span>}<small>{s.sub}</small></div>
        </li>
      ))}
    </ol>
  )
}

/** Under the conversation: the cleanup while it runs, its result, or why this session does not run in Docker. */
export function DockerCleanNote({ id, lang }: { id: string; lang: Lang }) {
  const status = useEnvStatus(id), c = status?.session?.lastCleanup
  const mobile = useIsMobile()
  if (!c) {
    const missing = noImageText(status, lang)
    return missing ? <div className="env-clean-note" data-testid="env-clean-note"><span className="env-note" style={{ color: 'var(--text-tertiary)', cursor: 'default' }}><AlertCircle size={12} aria-hidden />{missing}</span></div> : null
  }
  const color = c.state === 'done' ? 'var(--accent-green)' : c.state === 'running' ? 'var(--accent-cyan)' : 'var(--anthropic-orange)'
  return (
    <div className="env-clean-note" data-testid="env-clean-note">
      <button type="button" className="env-note" onClick={() => openEnvDialog({ kind: 'report', cleanup: c })} style={{ color, minHeight: mobile ? 44 : undefined }}>
        {c.state === 'done' ? <Check size={12} aria-hidden /> : c.state === 'running' ? <Dot /> : <AlertCircle size={12} aria-hidden />}
        <span>{cleanupSentence(c, lang)}</span>
      </button>
      {c.state === 'running' && <CleanupSteps cleanup={c} lang={lang} />}
    </div>
  )
}

/** What to install on each system and what it costs. agentistics opens the official page and nothing else. */
export function InstallGuide({ status, lang, actions }: { status: EnvStatusView; lang: Lang; actions?: ReactNode }) {
  const pt = isPt(lang), mobile = useIsMobile()
  const [os, setOs] = useState<EnvOs>(status.platform.os)
  const c = installText(os, lang)
  return (
    <div className="env-install">
      <div className="env-os"><span className="env-muted">{pt ? 'Seu sistema' : 'Your system'}</span>
        <TabSelect value={os} onChange={setOs} wrap={mobile} buttonMinHeight={mobile ? 44 : undefined} options={(['linux', 'wsl2', 'macos', 'windows'] as const).map(v => ({ value: v, label: OS_LABEL[v] }))} />
        <span className="env-muted">{pt ? 'detectado' : 'detected'}: {OS_LABEL[status.platform.os]}</span></div>
      <div><b>{pt ? 'O que instalar' : 'What to install'}:</b> {c.what}</div>
      <dl>{c.cost.map(([a, b]) => <div key={a}><dt>{a}</dt><dd>{b}</dd></div>)}</dl>
      {c.testing && <div className="env-scope"><ScopeNote>{pt ? 'Ainda em teste no seu sistema: depois de instalar, fica desligado até ser validado. Os agentes continuam no isolamento de hoje.' : 'Still being tested on your system: after installing it stays off until validated. Agents keep today’s isolation.'}</ScopeNote></div>}
      <ol>{c.steps.map(s => <li key={s}>{s}</li>)}</ol>
      <div className="env-actions">
        <a href={c.url} target="_blank" rel="noopener noreferrer" style={{ ...dialogButtonStyle('primary', mobile), textDecoration: 'none' }}>{c.button} <ExternalLink size={12} aria-hidden /></a>
        {actions}
      </div>
    </div>
  )
}

export function StartHelp({ status, lang }: { status: EnvStatusView; lang: Lang }) {
  const pt = isPt(lang)
  return <div className="env-guide">
    {pt ? 'O Docker está instalado mas não respondeu. Para iniciar:' : 'Docker is installed but did not answer. To start it:'}{' '}
    {status.docker.kind === 'native' ? <code>sudo service docker start</code> : pt ? 'Abra o Docker Desktop.' : 'Open Docker Desktop.'}<br />
    {pt ? 'Enquanto isso, os agentes rodam no isolamento de hoje (nada fica parado).' : 'Meanwhile agents run in today’s isolation (nothing waits).'}
  </div>
}

function ScopeDialog({ session, status, lang, close }: { session?: string; status: EnvStatusView; lang: Lang; close: () => void }) {
  const pt = isPt(lang), project = status.session?.project
  const [scope, setScope] = useState<EnvScope>(session ? 'session' : 'all')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const using = status.decision.docker || status.choice.backend === 'docker'
  const options: { id: EnvScope; title: string; sub: string }[] = [
    ...(session ? [{ id: 'session' as const, title: pt ? 'Só esta sessão' : 'This session only', sub: pt ? 'as outras continuam como estão' : 'others stay as they are' }] : []),
    ...(project ? [{ id: 'project' as const, title: `${pt ? 'Este projeto' : 'This project'} · ${project.name}`, sub: pt ? 'toda sessão nova neste repositório' : 'every new session in this repository' }] : []),
    { id: 'all', title: pt ? 'Todas as sessões' : 'All sessions', sub: pt ? 'padrão da máquina; um projeto ou sessão pode mudar' : 'machine default; a project or session can override' },
  ]
  const save = async (backend: 'docker' | 'namespace') => {
    setBusy(true); setError('')
    const r = await chooseEnv(backend, scope, scope === 'session' ? session : scope === 'project' ? project?.key : undefined)
    setBusy(false)
    if (r.ok) close(); else setError(envErrorText(r.error, lang))
  }
  return (
    <ConfirmModal open tone="default" noIcon mobileSheet maxWidth={460} title={pt ? 'Usar Docker em…' : 'Use Docker in…'}
      message={pt ? 'Cada teste ou build roda numa caixa sem rede (+0,2 s). Quando a entrega estiver commitada e enviada, a caixa, os volumes, a rede e o cache da sessão são apagados, depois de uma cópia de segurança.' : 'Each test or build runs in a network-less box (+0.2 s). Once the delivery is committed and pushed, the box, volumes, network and session cache are removed, after a safety copy.'}
      confirmLabel="" cancelLabel="" onConfirm={() => {}} onCancel={close}
      footer={<DialogActions {...(using ? { start: <Button write disabled={busy} onClick={() => { void save('namespace') }}>{pt ? 'Usar isolamento padrão' : 'Use default isolation'}</Button> } : {})}>
        <Button onClick={close}>{pt ? 'Cancelar' : 'Cancel'}</Button>
        <Button write kind="primary" disabled={busy} onClick={() => { void save('docker') }}>{busy ? (pt ? 'Salvando…' : 'Saving…') : pt ? 'Usar Docker' : 'Use Docker'}</Button>
      </DialogActions>}>
      <div role="radiogroup" className="env-radios">
        {options.map(o => (
          <button key={o.id} type="button" role="radio" aria-checked={scope === o.id} onClick={() => setScope(o.id)}>
            <span className="env-radio-dot" aria-hidden /><span>{o.title}<small>{o.sub}</small></span>
          </button>
        ))}
      </div>
      {error && <p role="alert" className="env-error">{error}</p>}
    </ConfirmModal>
  )
}

/** Mounted once (App): the dialog the card, the chip, the notice and Settings all open. */
export function DockerDialogHost({ lang, pathname = '' }: { lang: Lang; pathname?: string }) {
  // Settings → Environment IS the offer: a notice there would only cover the header and repeat the page.
  const onPage = pathname === '/settings/environment'
  const d = useEnvDialog(), status = useEnvStatus(), offer = offerState(status)
  // The first time this machine's Docker is seen, the list’s offer also comes as a notice. It lives here, not in the card: on a phone
  // the open session has no list beside it.
  useEffect(() => {
    if (offer !== 'running' || !status || onPage) return
    const key = 'agentistics-docker-found'
    try { if (localStorage.getItem(key) === status.offeredFor) return; localStorage.setItem(key, status.offeredFor) } catch { return }
    // The server keeps one row per code + meta: the Docker state in it lets a changed Docker be announced again.
    notifyEnv({ type: 'info', code: 'env.docker_found', meta: { docker: status.offeredFor } })
  }, [offer, status?.offeredFor, onPage])
  if (!d) return null
  return d.kind === 'report' ? <ReportDialog cleanup={d.cleanup} lang={lang} /> : <AskDialog kind={d.kind} {...(d.session ? { session: d.session } : {})} lang={lang} />
}
const close = () => openEnvDialog(null)

function AskDialog({ kind, session, lang }: { kind: 'scope' | 'install' | 'start'; session?: string; lang: Lang }) {
  const status = useEnvStatus(session), pt = isPt(lang)
  if (!status?.docker) return null
  // Docker started or was installed while the dialog was open: the next question takes its place.
  const now = kind === 'scope' ? 'scope' : dialogFor(status)
  if (now === 'scope') return <ScopeDialog {...(session ? { session } : {})} status={status} lang={lang} close={close} />
  if (now === 'start') return (
    <ConfirmModal open write={false} tone="default" noIcon mobileSheet title={pt ? 'Iniciar o Docker' : 'Start Docker'}
      message={pt ? 'Assim que ele responder, o cartão some e a escolha de onde usar aparece.' : 'As soon as it answers, the card goes away and the scope choice appears.'}
      confirmLabel={pt ? 'Verificar de novo' : 'Check again'} cancelLabel={pt ? 'Fechar' : 'Close'} onConfirm={() => { void refreshEnv() }} onCancel={close}>
      <StartHelp status={status} lang={lang} />
    </ConfirmModal>
  )
  return (
    <ConfirmModal open write={false} tone="default" noIcon mobileSheet maxWidth={620} title={pt ? 'Instalar o Docker' : 'Install Docker'} headerAction={<Experimental />}
      message={pt ? 'O agentistics não instala sozinho: mostramos o que instalar no seu sistema e quanto custa.' : 'agentistics does not install it by itself: we show what to install on your system and what it costs.'}
      confirmLabel="" cancelLabel="" onConfirm={() => {}} onCancel={close} footer={<></>}>
      <InstallGuide status={status} lang={lang} actions={<><Button write onClick={() => { close(); void declineDocker(pt) }}>{pt ? 'Não quero Docker' : 'I don’t want Docker'}</Button></>} />
    </ConfirmModal>
  )
}

function ReportDialog({ cleanup, lang }: { cleanup: CleanupView; lang: Lang }) {
  // A report opened while the cleanup runs keeps moving.
  const live = useEnvStatus(cleanup.target.kind === 'session' ? cleanup.target.id : undefined)?.session?.lastCleanup
  const c = live?.id === cleanup.id ? live : cleanup, pt = isPt(lang)
  // The chip of a kept environment opens this report, so the choice it used to open stays one press away.
  const kept = c.target.kind === 'session' && c.state !== 'done' && c.state !== 'running'
  return (
    <ConfirmModal open write={false} tone="default" noIcon mobileSheet maxWidth={520} title={c.target.label ?? c.target.id} message={cleanupSentence(c, lang)}
      confirmLabel={pt ? 'Fechar' : 'Close'} cancelLabel="" onConfirm={close} onCancel={close}
      footer={<DialogActions {...(kept ? { start: <Button onClick={() => openEnvDialog({ kind: 'scope', session: c.target.id })}>{pt ? 'Usar Docker em…' : 'Use Docker in…'}</Button> } : {})}><Button onClick={close}>{pt ? 'Fechar' : 'Close'}</Button></DialogActions>}>
      <CleanupReport cleanup={c} lang={lang} />
    </ConfirmModal>
  )
}

/** `short` = the Settings panel: the five things removed, with what was freed already said in its heading. */
export function CleanupReport({ cleanup: c, lang, short = false }: { cleanup: CleanupView; lang: Lang; short?: boolean }) {
  const pt = isPt(lang)
  return <>
    <CleanupSteps cleanup={c} lang={lang} short={short} />
    <p className="env-muted env-foot">
      {!short && c.freedBytes > 0 && <>{pt ? `${bytesText(c.freedBytes, lang)} liberados. ` : `${bytesText(c.freedBytes, lang)} freed. `}</>}
      {c.snapshot?.verified && (pt ? `Cópia em ${homeText(c.snapshot.path)} · guardada 14 dias.` : `Copy at ${homeText(c.snapshot.path)} · kept 14 days.`)}
    </p>
  </>
}
