import React, { useState } from 'react'
import { useOutletContext } from 'react-router-dom'
import { useIsMobile } from '../../hooks/useIsMobile'
import { Cpu, AlertCircle, CircleDot, ExternalLink } from 'lucide-react'
import type { AppContext } from '../../lib/app-context'
import { useChatHarnesses, type HarnessChatStatus } from '../../hooks/useChatHarnesses'
import { useOpenAccountSignIn } from '../../lib/accountSignIn'
import { SectionHeader, dialogButtonStyle } from './primitives'
import { HarnessInstallDialog } from '../../components/HarnessInstallDialog'
import { HarnessUninstallDialog, UninstallButton } from '../../components/HarnessUninstallDialog'
import { harnessSetupNote } from '../../lib/harnessNotes'
import { harnessRowActions } from '../../lib/harnessRowActions'
import { CenteredLoader } from '../../components/CenteredLoader'
import { Pill } from '../../components/Pill'

export { Pill }

export function HarnessStatusBadge({ h, pt = false }: { h: HarnessChatStatus; pt?: boolean }) {
  if (h.installUnverified) return <Pill tone="muted">{pt ? 'instalação não verificada' : 'install not verified'}</Pill>
  if (h.updateAvailable) {
    return <Pill tone="warn">{pt ? 'Atualização disponível' : 'Update available'}</Pill>
  }
  if (h.ready || (h.installed && h.authKnown === false)) {
    return (
      <Pill tone="ok">
        <CircleDot size={10} />
        {h.version ? `${pt ? 'Instalado' : 'Installed'} · v${h.version}` : (pt ? 'Instalado' : 'Installed')}
      </Pill>
    )
  }
  if (!h.installed) {
    return (
      <Pill tone="muted">
        <AlertCircle size={10} />
        {pt ? 'Não instalado' : 'Not installed'}
      </Pill>
    )
  }
  return (
    <Pill tone="warn">
      <AlertCircle size={10} />
      {pt ? 'Precisa entrar na conta' : 'Needs sign-in'}{h.version ? ` · v${h.version}` : ''}
    </Pill>
  )
}

function HarnessCard({ h, pt, action }: { h: HarnessChatStatus; pt: boolean; action?: React.ReactNode }) {
  const { setup } = h
  const note = harnessSetupNote(h.id, pt ? 'pt' : 'en')
  const settled = h.ready || (h.installed && h.authKnown === false)
  const hasGuidance = !settled && (setup.docUrl || note)

  return (
    <div style={{
      padding: '14px 16px', borderRadius: 10,
      border: h.ready
        ? '1px solid color-mix(in srgb, var(--accent-green) 25%, var(--border))'
        : '1px solid var(--border)',
      background: h.ready ? 'color-mix(in srgb, var(--accent-green) 5%, var(--bg-elevated))' : 'var(--bg-elevated)',
      display: 'flex', flexDirection: 'column', gap: 0,
    }}>
      {/* Row: icon + name + badge */}
      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: hasGuidance ? 10 : 0 }}>
        <div style={{
          width: 32, height: 32, borderRadius: 8, flexShrink: 0,
          background: 'var(--bg-card)', border: '1px solid var(--border)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
        }}>
          <Cpu size={14} color={h.ready ? 'var(--accent-green)' : 'var(--text-tertiary)'} />
        </div>
        <div style={{ flex: '1 1 140px', minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>{h.label}</span>
            <HarnessStatusBadge h={h} pt={pt} />
            {h.chat === false && <span data-harness-no-chat><Pill tone="muted">{pt ? 'Sem chat na Nay' : 'No Nay chat'}</Pill></span>}
          </div>
          {h.ready && h.models.length > 0 && (
            <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 2 }}>
              {h.models.length} model{h.models.length !== 1 ? 's' : ''} available
              {h.defaultModel ? ` · default: ${h.defaultModel}` : ''}
            </div>
          )}
        </div>
        {action}
      </div>

      {/* Setup guidance for non-ready harnesses */}
      {hasGuidance && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingLeft: 42 }}>
          {/* Install / sign in are buttons now — people are never asked to type a command. */}
          {note && (
            <div style={{
              fontSize: 11, color: 'var(--text-tertiary)', lineHeight: 1.5,
              padding: '5px 8px', borderRadius: 6,
              background: 'var(--bg-secondary)', border: '1px solid var(--border)',
              marginTop: 2,
            }}>
              {note}
            </div>
          )}
          {setup.docUrl && (
            <a
              href={setup.docUrl}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 4,
                fontSize: 11.5, color: 'var(--anthropic-orange)', textDecoration: 'none',
                marginTop: 2,
              }}
            >
              <ExternalLink size={11} />
              {/* "eligibility" only where a notice above talks about it (gemini, copilot); everywhere else it is just the official page. */}
              {note
                ? (pt ? 'Saiba mais / confira a elegibilidade' : 'Learn more / check eligibility')
                : (pt ? 'Site oficial' : 'Official site')}
            </a>
          )}
        </div>
      )}
    </div>
  )
}

export default function HarnessesSettings() {
  const ctx = useOutletContext<AppContext>()
  const pt = ctx.lang === 'pt'
  // The WHOLE catalog (all=1): every assistant agentistics supports, with or without a Nay chat driver.
  const { harnesses, loading, reload } = useChatHarnesses(true)
  const isMobile = useIsMobile()
  const [target, setTarget] = useState<HarnessChatStatus | null>(null)
  const [removing, setRemoving] = useState<HarnessChatStatus | null>(null)
  const signingIn: string | null = null
  const [notice, setNotice] = useState('')
  const openSignIn = useOpenAccountSignIn()
  // "Entrar" opens Usage → Accounts' "Add account" dialog (the one in-app login), never a session.
  const signIn = (h: HarnessChatStatus) => { setNotice(''); openSignIn(h.id) }
  const installedCount = harnesses.filter(h => h.installed).length

  return (
    <div>
      <SectionHeader label={pt ? 'Assistentes de IA' : 'AI assistants'} />
      <p style={{ fontSize: 12.5, color: 'var(--text-tertiary)', lineHeight: 1.55, margin: '0 0 14px' }}>
        {pt
          ? 'Todos os assistentes que o agentistics suporta. Instale, entre na conta ou desinstale cada um daqui; os que não conversam pela Nay aparecem marcados.'
          : 'Every assistant agentistics supports. Install, sign in or uninstall each one here; the ones that do not chat through Nay are marked.'}
      </p>

      {loading ? (
        <CenteredLoader size={40} label={pt ? 'Verificando' : 'Checking'} testId="harnesses-loading" />
      ) : harnesses.length === 0 ? (
        <div style={{ fontSize: 13, color: 'var(--text-tertiary)', textAlign: 'center', padding: '24px 0' }}>
          {pt ? 'Nenhum assistente encontrado.' : 'No assistants found.'}
        </div>
      ) : (
        <>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {harnesses.map(h => {
              const verbs = harnessRowActions(h)
              const buttonStyle = { ...dialogButtonStyle('secondary', isMobile), width: undefined, flexShrink: 0, color: 'var(--text-primary)', background: 'var(--bg-card)' }
              const primary = verbs.primary === 'link' ? (
                h.setup.docUrl ? (
                  <a href={h.setup.docUrl} target="_blank" rel="noopener noreferrer" data-harness-official-link
                    style={{ ...buttonStyle, display: 'inline-flex', alignItems: 'center', gap: 6, textDecoration: 'none' }}>
                    <ExternalLink size={12} />{pt ? 'Instalar pelo site oficial' : 'Install from the official site'}
                  </a>
                ) : null
              ) : verbs.primary ? (
                <button data-agx-write type="button" disabled={signingIn === h.id} onClick={() => {
                  if (verbs.primary === 'sign-in') { void signIn(h); return }
                  setTarget(h)
                }} style={buttonStyle}>
                  {verbs.primary === 'sign-in' ? (pt ? 'Entrar' : 'Sign in') : verbs.primary === 'update' ? (pt ? 'Atualizar' : 'Update') : (pt ? 'Instalar' : 'Install')}
                </button>
              ) : null
              const secondarySignIn = verbs.signIn ? (
                <button data-agx-write type="button" onClick={() => { void signIn(h) }} style={buttonStyle}>{pt ? 'Entrar' : 'Sign in'}</button>
              ) : null
              const action = primary || secondarySignIn || verbs.uninstall ? (
                <div style={{ display: 'flex', gap: 8, flexShrink: 0, marginLeft: 'auto', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                  {primary}
                  {secondarySignIn}
                  {verbs.uninstall && <UninstallButton pt={pt} label={h.label} onClick={() => setRemoving(h)} />}
                </div>
              ) : undefined
              return <HarnessCard key={h.id} h={h} pt={pt} action={action} />
            })}
          </div>
          <div style={{
            marginTop: 14, padding: '10px 14px', borderRadius: 8,
            background: 'var(--bg-secondary)', border: '1px solid var(--border)',
            fontSize: 11, color: 'var(--text-tertiary)', lineHeight: 1.6,
          }}>
            {pt
              ? `${installedCount} de ${harnesses.length} assistentes instalados. Instale e entre na conta pelos botões acima.`
              : `${installedCount} of ${harnesses.length} assistants installed. Install and sign in with the buttons above.`}
          </div>
        </>
      )}
      {notice && <div role="alert" style={{ marginTop: 10, fontSize: 12, color: 'var(--text-secondary)' }}>{notice}</div>}
      <HarnessInstallDialog target={target} pt={pt} onClose={() => setTarget(null)} onDone={() => reload()} />
      <HarnessUninstallDialog target={removing} pt={pt} onClose={() => setRemoving(null)} onDone={() => reload()} />
    </div>
  )
}
