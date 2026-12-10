import { useCallback, useEffect, useState, type ComponentType, type CSSProperties } from 'react'
import { BarChart3, ChevronRight, ClipboardList, Ellipsis, Gauge, MessageSquare, type LucideIcon } from 'lucide-react'
import { areaOfPath, APP_AREAS, type AreaId } from '../../lib/appAreas'
import { mobileAreaSlot, previousPage, rememberPreviousPage } from '../../lib/mobileAreaTabs'
import { cloudSlot } from '../../lib/cloudSlot'
import { BottomSheet } from '../BottomSheet'
import { AREA_LUCIDE, AreaTree, areaRowStyle, areaTrailingStyle } from './AreaTree'
import { MobilePillBar } from './MobilePillBar'

export interface MobileAreaAction {
  key: string
  label: string
  icon: LucideIcon | ComponentType<{ size?: number; style?: CSSProperties }>
  onClick: () => void
  accent?: boolean
  badge?: string
  value?: string
  description?: string
  /** Toggles such as language and theme remain open for immediate feedback. */
  keepOpen?: boolean
}

/** Global actions share the area-list geometry, with current values aligned to the right. */
export function MobileActionRow({ action }: { action: MobileAreaAction }) {
  const Icon = action.icon
  return (
    <button type="button" onClick={action.onClick} style={{
      ...areaRowStyle(true), width: '100%', flex: 'none', border: 'none',
      cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left',
      ...(action.accent ? {
        boxShadow: 'inset 0 0 0 1px var(--anthropic-orange)', color: 'var(--anthropic-orange)',
        background: 'var(--anthropic-orange-dim)',
      } : {}),
    }}>
      <Icon size={17} style={{ flexShrink: 0 }} />
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: 'block', fontWeight: action.accent ? 700 : 500 }}>{action.label}</span>
        {action.description && <span style={{ display: 'block', whiteSpace: 'normal', fontSize: 12, color: 'var(--text-tertiary)' }}>{action.description}</span>}
      </span>
      <span style={{ ...areaTrailingStyle(true), marginRight: -12 }}>
      {action.badge ? <span style={{ borderRadius: 9, padding: '2px 9px', background: 'var(--anthropic-orange)', color: '#111', fontSize: 10, fontWeight: 700 }}>{action.badge}</span>
        : action.value ? <span style={{ fontSize: 13, color: 'var(--text-tertiary)' }}>{action.value}</span>
        : <ChevronRight size={14} style={{ color: 'var(--text-tertiary)', flexShrink: 0 }} />}
      </span>
    </button>
  )
}

export function MobileAreaBar({ lang, pathname, badges, attention, onNavigate, actions, visibleSettings, onSheetOpenChange }: {
  lang: 'pt' | 'en'
  pathname: string
  badges?: Partial<Record<AreaId, number>>
  attention?: number
  onNavigate: (to: string) => void
  actions: MobileAreaAction[]
  visibleSettings?: ReadonlySet<string>
  onSheetOpenChange?: (open: boolean) => void
}) {
  const pt = lang === 'pt'
  const [open, setOpen] = useState(false)
  useEffect(() => {
    onSheetOpenChange?.(open)
    return () => onSheetOpenChange?.(false)
  }, [open, onSheetOpenChange])
  const closeSheet = useCallback(() => { setOpen(false) }, [])
  useEffect(() => { closeSheet() }, [pathname, closeSheet])
  const go = (to: string) => { closeSheet(); onNavigate(to) }
  const current = areaOfPath(pathname)
  // Away from the sessions list the centre is the way back to it: a house labelled Início inside the
  // Sessions area (an open conversation, Leadership), the Sessions icon everywhere else and on the list itself.
  useEffect(() => { rememberPreviousPage(pathname + window.location.search) }, [pathname])
  const inSessions = current?.area.id === 'sessions'
  const backPath = inSessions ? previousPage() : '/'
  const backArea = inSessions ? areaOfPath(backPath.split('?')[0]!)?.area ?? APP_AREAS.find(a => a.id === 'metrics')! : null
  const backLabel = backArea ? (pt ? backArea.labelPt : backArea.labelEn) : ''
  const sessions = inSessions ? (pt ? `Voltar para ${backLabel}` : `Back to ${backLabel}`) : (pt ? 'Sessões' : 'Sessions')
  const sessionBadge = inSessions ? undefined : (badges?.sessions ?? attention)

  return (
    <>
      <MobilePillBar
        centerIndex={2}
        ariaLabel={pt ? 'Navegação principal' : 'Main navigation'}
        activeIndex={open ? 4 : mobileAreaSlot(pathname)}
        items={[
          { key: 'tasks', label: 'Agentask', icon: ClipboardList, onActivate: () => go('/tasks'), badge: badges?.tasks },
          { key: 'usage', label: pt ? 'Uso' : 'Usage', icon: Gauge, onActivate: () => go('/usage'), badge: badges?.usage },
          { key: 'sessions', label: sessions, ariaLabel: sessionBadge && sessionBadge > 0 ? `${sessions}, ${sessionBadge} ${pt ? 'precisam de você' : 'need you'}` : sessions,
            icon: backArea ? AREA_LUCIDE[backArea.icon] : MessageSquare, onActivate: () => { closeSheet(); onNavigate(inSessions ? backPath : '/sessions') }, badge: sessionBadge },
          { key: 'metrics', label: pt ? 'Métricas' : 'Metrics', icon: BarChart3, onActivate: () => go('/'), badge: badges?.metrics },
          { key: 'more', label: pt ? 'Mais' : 'More', icon: Ellipsis, onActivate: () => setOpen(v => !v), expanded: open, hasPopup: 'dialog' },
        ]}
      />
      <BottomSheet open={open} onClose={closeSheet} title={pt ? 'Ir para' : 'Go to'} lang={lang}>
        <div style={{ padding: '0 12px', display: 'flex', flexDirection: 'column', gap: 12 }}>
          {/* The host's aside foot (its workspace and account): on a phone the aside is this sheet. */}
          {cloudSlot.AsideFoot && <cloudSlot.AsideFoot lang={lang} collapsed={false} />}
          <AreaTree lang={lang} pathname={pathname} variant="sheet" badges={badges} onNavigate={go} visibleSettings={visibleSettings} />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, borderTop: '1px solid var(--border)', paddingTop: 12 }}>
            {actions.map(action => <MobileActionRow key={action.key} action={{ ...action, onClick: () => { if (!action.keepOpen) closeSheet(); action.onClick() } }} />)}
          </div>
        </div>
      </BottomSheet>
    </>
  )
}
