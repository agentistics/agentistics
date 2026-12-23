/**
 * Settings → Cloud (PV.9d). Signed out: what signing in does and the one button. Signed in: this computer,
 * plan and account-wide usage, what it sends, the computers it knows of, and Sign out.
 *
 * Account, computers and switches come from the machine contract (1.6). Removing another computer is done in the
 * browser (`manageUrl`); session sync and remote access are not shown. The "Cloud backup" switch is the same
 * `backup.toCloud` as Settings → Backup's destination.
 */
import type { ReactNode } from 'react'
import { useOutletContext } from 'react-router-dom'
import { Cloud, Monitor } from 'lucide-react'
import { useIsMobile } from '../../hooks/useIsMobile'
import { ToggleSwitch } from '../../components/ToggleSwitch'
import { confirmDestination, openCloudDialog, openManagePage, readRemoteSessions, setDestination, setFlow, setRemoteSessions, startSignIn, useCloud, useCloudNotices } from '../../lib/cloudStore'
import {
  accountTitle, backupOffered, backupSwitchOn, bytesText, cloudState, isFull, newComputers, OS_LABEL, planName, retentionText, scheduleText, signedOutBackupLine,
  signInMethodsText, switchValue, usageFraction, waitlistUrl, type CloudStatus,
} from '../../lib/cloudView'
import { UsageBar } from '../../components/cloud/CloudChrome'
import { dialogButtonStyle, SectionHeader } from './primitives'
import { useEffect, useRef, useState } from 'react'
import { cloudSlot } from '../../lib/cloudSlot'
import { waitForHostSlot } from '../../lib/hostSlotSync'

export function Card({ title, aside, children, testId }: { title: string; aside?: ReactNode; children: ReactNode; testId?: string }) {
  return (
    <section data-cloud-card={testId} style={{ border: '1px solid var(--border)', borderRadius: 10, background: 'var(--bg-card)', padding: '16px 18px 18px', marginBottom: 14, minWidth: 0 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
        <SectionHeader label={title} />
        {aside}
      </div>
      {children}
    </section>
  )
}

const sub = { fontSize: 11.5, color: 'var(--text-tertiary)', lineHeight: 1.5 } as const
const rowTitle = { fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' } as const

function Row({ title, line, control, first }: { title: ReactNode; line: ReactNode; control?: ReactNode; first?: boolean }) {
  return (
    // Wraps: a phone's full-width button goes under the words instead of squeezing them to a letter per line.
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12, padding: '11px 0', borderTop: first ? 'none' : '1px solid var(--border)' }}>
      <div style={{ flex: '1 1 200px', minWidth: 0 }}>
        <div style={rowTitle}>{title}</div>
        <div style={sub}>{line}</div>
      </div>
      {control}
    </div>
  )
}

function SignedOut({ s, lang }: { s: CloudStatus; lang: 'pt' | 'en' }) {
  const isMobile = useIsMobile()
  const { starting } = useCloud()
  const pt = lang === 'pt'
  return (
    <Card title={pt ? 'Agentistics Cloud' : 'Agentistics Cloud'} testId="signed-out">
      <p style={{ margin: '0 0 8px', fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.55 }}>
        {pt
          ? 'Ao entrar, este computador passa a mandar para sua conta métricas de uso (nunca o conteúdo das conversas) e backups cifrados aqui mesmo.'
          : 'Once you sign in, this computer sends your account usage metrics (never conversation content) and backups encrypted right here.'}
      </p>
      <p style={{ margin: '0 0 14px', ...sub }}>{s.problem ?? s.pairAgain ?? signedOutBackupLine(s, lang)}</p>
      <button data-agx-write type="button" disabled={starting} onClick={() => void startSignIn()}
        style={{ ...dialogButtonStyle('primary', isMobile), display: 'inline-flex', alignItems: 'center', gap: 8, width: isMobile ? '100%' : undefined, justifyContent: 'center' }}>
        <Cloud size={14} aria-hidden />{pt ? 'Entrar na Cloud' : 'Sign in to Cloud'}
      </button>
    </Card>
  )
}

/** D2 — a per-machine switch, off by default, that only this computer's own page can change. */
function RemoteSessionsCard({ pt, isMobile, remote }: { pt: boolean; isMobile: boolean; remote: boolean }) {
  const [on, setOn] = useState<boolean | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { void readRemoteSessions().then(setOn) }, [])
  if (on === null) return null
  const toggle = () => void setRemoteSessions(!on).then((e) => { setError(e); if (!e) setOn(!on) })
  return (
    <Card title={pt ? 'Sessões pedidas de longe' : 'Sessions requested from afar'} testId="remote-sessions">
      <Row first title={pt ? 'Aceitar sessões pedidas de longe' : 'Accept sessions requested from afar'}
        line={remote
          ? (pt ? 'Só pode ser mudado no próprio computador.' : 'Can only be changed on this computer itself.')
          : on
            ? (pt ? 'Ligado: só os seus outros aparelhos aprovados podem abrir sessões aqui, nos projetos que este computador já conhece, com o login e o limite de permissão daqui.' : 'On: only your other approved devices can open sessions here, in projects this computer already knows, with its own login and permission ceiling.')
            : (pt ? 'Desligado: nenhum pedido de abrir sessão de longe é aceito. Ler e conversar com sessões existentes continua como está.' : 'Off: no request to open a session from afar is accepted. Reading and talking to existing sessions stays as it is.')}
        control={<ToggleSwitch on={on} tap={isMobile ? 44 : undefined} label={pt ? 'Aceitar sessões pedidas de longe' : 'Accept sessions requested from afar'} onToggle={toggle} disabled={remote} />} />
      {error && <div style={{ ...sub, color: '#ef4444', overflowWrap: 'anywhere' }}>{error}</div>}
    </Card>
  )
}

function SignedIn({ s, lang }: { s: CloudStatus; lang: 'pt' | 'en' }) {
  const isMobile = useIsMobile()
  const notices = useCloudNotices()
  const pt = lang === 'pt'
  const [confirmError, setConfirmError] = useState<string | null>(null)
  const m = s.machine!
  const fraction = usageFraction(s.plan)
  const on = backupSwitchOn(s)
  const [flowError, setFlowError] = useState<string | null>(null)
  const flowSwitch = (name: 'metrics' | 'sessionTitles', label: string) => {
    const value = m.flows[name] !== false
    return <ToggleSwitch on={value} tap={isMobile ? 44 : undefined} label={label} onToggle={() => void setFlow(name, !value).then(setFlowError)} />
  }
  // On = send (consent first, if the account had it off); off = disk only, the consent stays as it is.
  const toggleBackup = () => void (async () => {
    if (!on && m.flows.backup === false) {
      const e = await setFlow('backup', true)
      setFlowError(e)
      if (e) return
    }
    await setDestination(switchValue(!on))
  })()
  const manage = (e: { preventDefault: () => void }) => {
    if (s.remote) return
    e.preventDefault()
    void openManagePage().then((ok) => setFlowError(ok ? null : pt ? `Abra no navegador: ${s.manageUrl}` : `Open in your browser: ${s.manageUrl}`))
  }
  const offersBackup = backupOffered(s)
  const waitlist = waitlistUrl(s)
  const fresh = new Set(newComputers(s, notices).map((c) => c.id))
  const icon = <Monitor size={13} style={{ marginRight: 7, verticalAlign: -2 }} aria-hidden />

  return <>
    <Card title={pt ? 'Conta' : 'Account'} testId="account">
      <Row first
        title={<span style={{ overflowWrap: 'anywhere' }}>{accountTitle(s, lang)}</span>}
        line={<span style={{ overflowWrap: 'anywhere' }}>{signInMethodsText(s.account?.signInMethods ?? [], lang) || s.cloudUrl}</span>}
        control={<button data-agx-write type="button" onClick={() => openCloudDialog('signout')}
          style={{ ...dialogButtonStyle('secondary', isMobile), color: '#ef4444', flexShrink: 0 }}>{pt ? 'Sair da Cloud' : 'Sign out'}</button>} />
      {waitlist && (
        <Row title={pt ? 'Entrar na lista de espera da Cloud' : 'Join the Cloud waitlist'}
          line={pt ? 'Abre a sua conta no navegador, onde você escolhe. Nada é inscrito daqui.' : 'Opens your account in the browser, where you choose. Nothing is signed up from here.'}
          control={<a href={waitlist} target="_blank" rel="noreferrer noopener" data-waitlist-link
            style={{ ...dialogButtonStyle('secondary', isMobile), textDecoration: 'none', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{pt ? 'Abrir' : 'Open'}</a>} />
      )}
    </Card>

    {offersBackup && s.plan && (
      <Card title={pt ? 'Plano e armazenamento' : 'Plan and storage'} testId="plan">
        <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 10 }}>
          {planName(s.plan.id)} <span style={{ ...sub, fontSize: 12.5, fontWeight: 400 }}>· {retentionText(s.plan.id, lang)}</span>
        </div>
        {fraction !== null ? <>
          <UsageBar fraction={fraction} tone={isFull(s) ? 'danger' : 'ok'} />
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginTop: 6, ...sub }}>
            <span>{bytesText(s.plan.usedBytes, lang)} / {bytesText(s.plan.quotaBytes, lang)}</span>
            <span>{pt ? 'backups desta conta (todos os computadores)' : 'this account\'s backups (all computers)'}</span>
          </div>
        </> : <div style={sub}>{pt ? 'A Cloud não informou o uso.' : 'The Cloud did not report usage.'}</div>}
      </Card>
    )}

    <Card title={pt ? 'O que este computador envia' : 'What this computer sends'} testId="flows">
      <Row first title={pt ? 'Métricas de uso' : 'Usage metrics'}
        line={pt ? 'Nunca o conteúdo das conversas.' : 'Never conversation content.'}
        control={flowSwitch('metrics', pt ? 'Métricas de uso' : 'Usage metrics')} />
      <Row title={pt ? 'Títulos das sessões' : 'Session titles'}
        line={pt ? 'Desligar apaga os títulos já guardados.' : 'Switching off deletes the stored titles.'}
        control={flowSwitch('sessionTitles', pt ? 'Títulos das sessões' : 'Session titles')} />
      {offersBackup && <Row title={pt ? 'Backup na Cloud' : 'Cloud backup'}
        line={!on
          ? (pt ? 'Desligado: os backups ficam no disco (e no GitHub, se configurado). Nada é apagado da Cloud.' : 'Off: backups stay on disk (and GitHub, if configured). Nothing is deleted from Cloud.')
          : s.key?.waitingForKey
            ? (pt ? 'Esperando sua chave: os backups ficam só no disco.' : 'Waiting for your key: backups stay on this disk.')
            : (pt ? `${scheduleText(s, lang).replace(/^./, (c) => c.toUpperCase())} · cifrado neste computador antes de sair.` : `${scheduleText(s, lang)} · encrypted on this computer before it leaves.`)}
        control={<ToggleSwitch on={on} tap={isMobile ? 44 : undefined} label={pt ? 'Backup na Cloud' : 'Cloud backup'} onToggle={toggleBackup} />} />}
      {flowError && <div style={{ ...sub, color: '#ef4444', overflowWrap: 'anywhere' }}>{flowError}</div>}
    </Card>

    <RemoteSessionsCard pt={pt} isMobile={isMobile} remote={s.remote} />

    {offersBackup && s.key?.waitingForKey && (
      <Card title={pt ? 'Como abrir a chave' : 'How to unlock the key'} testId="keywait">
        <Row first title={pt ? 'Usar minhas 24 palavras' : 'Use my 24 words'}
          line={pt ? 'As que você anotou ao entrar no primeiro computador. Abrir pede a confirmação do cofre, no mesmo passo.' : 'The ones you wrote down on your first computer. Unlocking asks the vault to confirm, in the same step.'}
          control={<button data-agx-write type="button" onClick={() => openCloudDialog('recover')} style={{ ...dialogButtonStyle('primary', isMobile), flexShrink: 0 }}>{pt ? 'Usar palavras' : 'Use words'}</button>} />
      </Card>
    )}

    {offersBackup && s.key?.unconfirmed && !s.key.waitingForKey && (
      <Card title={pt ? 'Confirmar o destino' : 'Confirm the destination'} testId="confirm">
        <Row first title={pt ? 'Os backups ainda não foram confirmados para esta conta' : 'Backups are not confirmed for this account yet'}
          line={pt ? 'O cofre pede sua confirmação antes de mandar backups para um destino novo.' : 'The vault asks you to confirm before backups go to a new destination.'}
          control={<button data-agx-write type="button" onClick={() => void confirmDestination().then((r) => setConfirmError(r.ok ? null : r.sentence))}
            style={{ ...dialogButtonStyle('primary', isMobile), flexShrink: 0 }}>{pt ? 'Confirmar' : 'Confirm'}</button>} />
        {confirmError && <div style={{ ...sub, color: '#ef4444' }}>{confirmError}</div>}
      </Card>
    )}

    <Card title={pt ? 'Computadores' : 'Computers'} testId="computers"
      aside={s.computers.length ? <span style={sub}>{s.computers.length} {pt ? 'conectados' : 'connected'}</span> : undefined}>
      {!s.computers.length && <Row first title={<>{icon}{m.name}</>} line={pt ? 'A Cloud não enviou a lista de computadores.' : 'The Cloud did not send the computer list.'} />}
      {s.computers.map((c, i) => (
        <Row key={c.id} first={i === 0}
          title={<>{icon}{c.name}
            {c.thisMachine && <span style={{ marginLeft: 8, fontSize: 10.5, fontWeight: 700, color: '#10b981', border: '1px solid color-mix(in srgb, #10b981 40%, transparent)', borderRadius: 999, padding: '1px 7px', whiteSpace: 'nowrap' }}>{pt ? 'este computador' : 'this computer'}</span>}
            {fresh.has(c.id) && <span style={{ marginLeft: 8, fontSize: 10.5, fontWeight: 700, color: '#f59e0b' }}>{pt ? 'novo' : 'new'}</span>}</>}
          line={[c.os ? OS_LABEL[c.os] ?? c.os : '', !offersBackup ? '' : c.lastBackupAt
            ? `${pt ? 'último backup' : 'last backup'} ${new Date(c.lastBackupAt).toLocaleDateString(pt ? 'pt-BR' : 'en')}`
            : pt ? 'sem backup' : 'no backup yet'].filter(Boolean).join(' · ')}
          control={!c.thisMachine && s.manageUrl
            ? <a href={s.manageUrl} target="_blank" rel="noreferrer noopener" onClick={manage}
              style={{ ...dialogButtonStyle('secondary', isMobile), color: '#ef4444', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{pt ? 'Remover' : 'Remove'}</a>
            : undefined} />
      ))}
      {s.manageUrl && <div style={{ ...sub, paddingTop: 8, borderTop: '1px solid var(--border)' }}>{pt ? 'Remover abre a sua conta no navegador, onde você confirma.' : 'Remove opens your account in the browser, where you confirm.'}</div>}
    </Card>
  </>
}

export default function CloudSettings() {
  const ctx = useOutletContext<{ lang: string }>()
  const lang = ctx.lang === 'pt' ? 'pt' : 'en'
  const pt = lang === 'pt'
  const { status, absent } = useCloud()
  const state = cloudState(status)
  const hostPagesReady = useHostSlotAfterSignIn(status?.connected)
  const isMobile = useIsMobile()

  if (absent || (status && !status.configured)) {
    return (
      <Card title="Agentistics Cloud" testId="unavailable">
        <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.55 }}>
          {status?.configError ?? (pt ? 'A Cloud não está disponível nesta instalação.' : 'Cloud is not available on this installation.')}
        </p>
      </Card>
    )
  }
  if (!status || state === 'hidden') return <p style={sub}>{pt ? 'Carregando…' : 'Loading…'}</p>
  if (!status.connected) return <SignedOut s={status} lang={lang} />
  return <>
    {hostPagesReady && (
      <Card title="Agentistics Cloud" testId="host-pages">
        <Row first title={pt ? 'Recarregar para ver a Organização' : 'Reload to see your Organization'}
          line={pt ? 'As telas da conta chegaram a este computador.' : 'The account screens have arrived on this computer.'}
          control={<button type="button" onClick={() => window.location.reload()} style={{ ...dialogButtonStyle('primary', isMobile), flexShrink: 0 }}>{pt ? 'Recarregar' : 'Reload'}</button>} />
      </Card>
    )}
    <SignedIn s={status} lang={lang} />
  </>
}

/**
 * Right after a sign-in made on this page, the host may announce its pages: wait for that (ten tries),
 * store the module path and offer a reload — never reload under the person.
 */
function useHostSlotAfterSignIn(connected: boolean | undefined): boolean {
  const before = useRef(connected)
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const was = before.current
    before.current = connected
    if (!connected) { setReady(false); return }
    if (was !== false || cloudSlot.areas) return
    let stop = false
    void waitForHostSlot({ cancelled: () => stop }).then(ok => { if (ok && !stop) setReady(true) })
    return () => { stop = true }
  }, [connected])
  return ready
}
