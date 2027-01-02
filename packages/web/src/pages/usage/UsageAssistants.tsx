/**
 * Usage → "Assistants" (option B1): one row per assistant the product supports — mark, name, state, version,
 * ONE primary button for the next step (Install / Update / Sign in / How to install) and a "⋯" menu
 * (see models, sign in with another account, uninstall). Not-installed ones sit behind "Show N not installed".
 *
 * It replaces Settings → AI assistants. Nothing is drawn by hand that already exists: the marks, the state
 * chip, the pill, the two dialogs, the verbs (`harnessRowActions`) and the sign-in door are the same pieces.
 */
import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, ExternalLink, MoreHorizontal, ArrowUpCircle } from 'lucide-react'
import { useIsMobile } from '../../hooks/useIsMobile'
import type { HarnessChatStatus } from '../../hooks/useChatHarnesses'
import { useOpenAccountSignIn } from '../../lib/accountSignIn'
import { harnessRowActions } from '../../lib/harnessRowActions'
import { harnessSetupNote } from '../../lib/harnessNotes'
import {
  assistantHeader, assistantMenu, assistantMeta, assistantState, assistantSummary, foldLabel, pendingUpdates, splitAssistants,
} from '../../lib/assistantRows'
import { HarnessMark } from '../../components/sessions/HarnessMark'
import { HarnessStatusBadge } from '../../components/HarnessStatusBadge'
import { HarnessInstallDialog } from '../../components/HarnessInstallDialog'
import { HarnessUninstallDialog } from '../../components/HarnessUninstallDialog'
import { PanelMenu, menuRowStyle } from '../../components/tasks/PickerMenu'
import { MetricNote } from '../../components/MetricNote'
import { SectionHeader, dialogButtonStyle } from '../settings/primitives'

export const ASSISTANTS_ANCHOR = 'assistentes'

type Target = { id: string; label: string; installed?: boolean }

/** The two dialogs and the three gestures that open them — shared by the section and the notice above the charts. */
export function useAssistantActions(reload: () => void) {
  const [installing, setInstalling] = useState<Target | null>(null)
  const [removing, setRemoving] = useState<Target | null>(null)
  return {
    install: (h: HarnessChatStatus) => setInstalling({ id: h.id, label: h.label, installed: h.installed }),
    uninstall: (h: HarnessChatStatus) => setRemoving({ id: h.id, label: h.label }),
    dialogs: (pt: boolean) => (
      <>
        <HarnessInstallDialog target={installing} pt={pt} onClose={() => setInstalling(null)} onDone={() => reload()} />
        <HarnessUninstallDialog target={removing} pt={pt} onClose={() => setRemoving(null)} onDone={() => reload()} />
      </>
    ),
  }
}
export type AssistantActions = ReturnType<typeof useAssistantActions>

/** The notice at the top of Usage while an update is waiting. "Later" hides it until the page is opened again. */
export function AssistantUpdateNotice({ lang, catalog, actions }: { lang: 'pt' | 'en'; catalog: readonly HarnessChatStatus[]; actions: AssistantActions }) {
  const pt = lang === 'pt'
  const isMobile = useIsMobile()
  const [later, setLater] = useState(false)
  const pending = pendingUpdates(catalog)
  if (later || pending.length === 0) return null
  const first = pending[0]!
  const names = pending.map(h => h.label).join(', ')
  const btn = { ...dialogButtonStyle('secondary', isMobile), width: isMobile ? '100%' : undefined, flexShrink: 0 }
  return (
    <div data-assistant-update-notice role="status" style={{
      display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', padding: '10px 14px', marginBottom: 14, borderRadius: 10,
      background: 'color-mix(in srgb, var(--accent-amber) 12%, transparent)', border: '1px solid color-mix(in srgb, var(--accent-amber) 35%, transparent)', fontSize: 12.5,
    }}>
      <ArrowUpCircle size={15} style={{ color: 'var(--accent-amber)', flexShrink: 0 }} />
      <span style={{ flex: '1 1 220px', minWidth: 0, color: 'var(--text-secondary)' }}>
        <b style={{ color: 'var(--text-primary)' }}>
          {pt ? (pending.length === 1 ? `${names}: nova versão disponível.` : `Novas versões disponíveis: ${names}.`)
            : (pending.length === 1 ? `${names}: a new version is available.` : `New versions available: ${names}.`)}
        </b>
        {first.version ? ` ${pt ? 'Você está na' : 'You are on'} ${first.version}${pending.length > 1 ? '…' : '.'}` : ''}
      </span>
      <button type="button" data-agx-write data-assistant-update-now onClick={() => actions.install(first)}
        style={{ ...btn, background: 'var(--anthropic-orange)', color: '#fff', border: '1px solid transparent' }}>
        {pt ? 'Atualizar agora' : 'Update now'}
      </button>
      <button type="button" data-assistant-update-later onClick={() => setLater(true)}
        style={{ ...btn, background: 'transparent', color: 'var(--text-secondary)', border: '1px solid transparent' }}>
        {pt ? 'Depois' : 'Later'}
      </button>
    </div>
  )
}

function Row({ h, lang, actions, accounts, openModels, onToggleModels, onSignIn }: {
  h: HarnessChatStatus; lang: 'pt' | 'en'; actions: AssistantActions; accounts?: number
  openModels: boolean; onToggleModels: () => void; onSignIn: (h: HarnessChatStatus) => void
}) {
  const pt = lang === 'pt'
  const isMobile = useIsMobile()
  const verbs = harnessRowActions(h)
  const menu = assistantMenu(h)
  const meta = assistantMeta(h, lang, accounts)
  const state = assistantState(h)
  // The next step (Update / Sign in) wears the SAME solid orange as the notice's "Update now": one primary look per screen.
  const solid = verbs.primary === 'update' || verbs.primary === 'sign-in'
  const buttonStyle = {
    ...dialogButtonStyle(solid ? 'primary' : 'secondary', isMobile),
    ...(solid ? { background: 'var(--anthropic-orange)', color: '#fff', border: '1px solid transparent' } : {}),
    width: undefined, flex: isMobile ? 1 : undefined, flexShrink: 0, justifyContent: 'center',
  } as React.CSSProperties
  const primary = verbs.primary === 'link' ? (
    h.setup.docUrl ? (
      <a href={h.setup.docUrl} target="_blank" rel="noopener noreferrer" data-harness-official-link
        style={{ ...buttonStyle, display: 'inline-flex', alignItems: 'center', gap: 6, textDecoration: 'none', color: 'var(--text-primary)', background: 'var(--bg-card)' }}>
        <ExternalLink size={12} />{pt ? 'Como instalar' : 'How to install'}
      </a>
    ) : null
  ) : verbs.primary ? (
    <button data-agx-write type="button" data-assistant-primary={verbs.primary} style={{ ...buttonStyle, ...(verbs.primary === 'install' ? { color: 'var(--text-primary)', background: 'var(--bg-card)' } : {}) }}
      onClick={() => { if (verbs.primary === 'sign-in') onSignIn(h); else actions.install(h) }}>
      {verbs.primary === 'sign-in' ? (pt ? 'Entrar' : 'Sign in') : verbs.primary === 'update' ? (pt ? 'Atualizar' : 'Update') : (pt ? 'Instalar' : 'Install')}
    </button>
  ) : null
  const menuLabel: Record<'models' | 'sign-in' | 'uninstall', string> = {
    models: openModels ? (pt ? 'Ocultar modelos' : 'Hide models') : (pt ? 'Ver modelos' : 'See models'),
    'sign-in': pt ? 'Entrar com outra conta' : 'Sign in with another account',
    uninstall: pt ? 'Desinstalar…' : 'Uninstall…',
  }

  return (
    <div data-assistant-row={h.id} data-assistant-state={state} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '11px 14px', borderBottom: '1px solid var(--border)', flexWrap: isMobile ? 'wrap' : 'nowrap' }}>
      <HarnessMark harness={h.id} size={26} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ fontWeight: 700, fontSize: 13, color: 'var(--text-primary)' }}>{h.label}</span>
          <HarnessStatusBadge h={h} pt={pt} />
          {h.chat === false && <span data-harness-no-chat style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>{pt ? '· sem chat na Nay' : '· no Nay chat'}</span>}
        </div>
        {meta && <div style={{ fontSize: 11.5, color: 'var(--text-tertiary)', marginTop: 2, lineHeight: 1.45 }}>{meta}</div>}
        {/* The "Learn more / check eligibility" link of the old screen: only where there is a note to read it with and the
            primary button is not already that same link (Copilot's "How to install"). */}
        {!h.installed && verbs.primary !== 'link' && h.setup.docUrl && harnessSetupNote(h.id, lang) && (
          <a href={h.setup.docUrl} target="_blank" rel="noopener noreferrer" data-harness-learn-more
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11.5, color: 'var(--anthropic-orange)', textDecoration: 'none', marginTop: 4 }}>
            <ExternalLink size={11} />{pt ? 'Saiba mais / confira a elegibilidade' : 'Learn more / check eligibility'}
          </a>
        )}
        {openModels && (
          <div data-assistant-models style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 6, lineHeight: 1.6 }}>
            {h.models.map(m => (
              <div key={m.id}>{m.label}{m.id === h.defaultModel ? ` · ${pt ? 'padrão' : 'default'}` : ''}</div>
            ))}
          </div>
        )}
      </div>
      {(primary || menu.length > 0) && (
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexShrink: 0, ...(isMobile ? { width: '100%', justifyContent: 'flex-end' } : {}) }}>
          {primary}
          {menu.length > 0 && (
            <PanelMenu ariaLabel={`${pt ? 'Mais ações' : 'More actions'} · ${h.label}`} width={210} align="right"
              triggerClassName="ag-tap-icon"
              triggerStyle={{ width: 32, height: 32, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', borderRadius: 8, border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-secondary)', cursor: 'pointer', padding: 0 }}
              render={close => (
                <div role="menu" style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                  {menu.map(e => (
                    <button key={e} type="button" role="menuitem" data-assistant-menu={e}
                      style={menuRowStyle(isMobile, false, e === 'uninstall' ? 'var(--accent-red)' : undefined)}
                      onClick={() => {
                        close()
                        if (e === 'models') onToggleModels()
                        else if (e === 'sign-in') onSignIn(h)
                        else actions.uninstall(h)
                      }}>
                      {menuLabel[e]}
                    </button>
                  ))}
                </div>
              )}>
              <MoreHorizontal size={16} />
            </PanelMenu>
          )}
        </div>
      )}
    </div>
  )
}

export function UsageAssistants({ lang, catalog, loading, actions, accountCounts }: {
  lang: 'pt' | 'en'; catalog: readonly HarnessChatStatus[]; loading: boolean; actions: AssistantActions
  /** Live accounts per assistant (`useAccountCounts`); absent until `/api/accounts` answers. */
  accountCounts?: Record<string, number>
}) {
  const pt = lang === 'pt'
  const openSignIn = useOpenAccountSignIn()
  const [unfold, setUnfold] = useState(false)
  const [models, setModels] = useState<string | null>(null)
  const anchor = useRef<HTMLDivElement>(null)
  // `/usage/accounts#assistentes` (the old Settings → AI assistants address lands here) scrolls to the section once it exists.
  useEffect(() => {
    if (loading || catalog.length === 0 || typeof window === 'undefined' || window.location.hash !== `#${ASSISTANTS_ANCHOR}`) return
    anchor.current?.scrollIntoView?.({ block: 'start' })
  }, [loading, catalog.length])
  if (loading || catalog.length === 0) return null
  const { open, folded } = splitAssistants(catalog)
  const row = (h: HarnessChatStatus) => (
    <Row key={h.id} h={h} lang={lang} actions={actions} accounts={accountCounts?.[h.id]} openModels={models === h.id}
      onToggleModels={() => setModels(models === h.id ? null : h.id)} onSignIn={x => openSignIn(x.id)} />
  )
  return (
    <div id={ASSISTANTS_ANCHOR} ref={anchor} data-usage-assistants style={{ scrollMarginTop: 72, marginBottom: 22 }}>
      <SectionHeader label={`${pt ? 'Assistentes' : 'Assistants'} · ${assistantHeader(assistantSummary(catalog), lang)}`} />
      <div style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius-lg)', background: 'var(--bg-card)', overflow: 'hidden' }}>
        {open.map(row)}
        {folded.length > 0 && (
          <button type="button" data-assistants-fold aria-expanded={unfold} onClick={() => setUnfold(!unfold)}
            style={{ display: 'flex', gap: 8, alignItems: 'center', width: '100%', padding: '10px 14px', border: 'none', borderBottom: unfold ? '1px solid var(--border)' : 'none', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12.5, color: 'var(--text-secondary)', background: 'var(--bg-secondary)', textAlign: 'left', minHeight: 44 }}>
            {unfold ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            {foldLabel(folded.length, unfold, lang)}
          </button>
        )}
        {unfold && folded.map((h, i) => (
          <div key={h.id} style={i === folded.length - 1 ? { marginBottom: -1 } : undefined}>{row(h)}</div>
        ))}
      </div>
      {catalog.some(h => h.installUnverified) && <MetricNote><span data-install-unverified>{pt
        ? 'Não foi possível verificar o que está instalado neste computador.'
        : 'Could not check what is installed on this computer.'}</span></MetricNote>}
    </div>
  )
}
