/**
 * The Cloud's two standing places (PV.9d, leader decisions 1 and 2): the aside footer's block (signed out:
 * "Sign in to Cloud"; signed in: this computer, plan, usage bar, backup state) and the top-bar chip.
 * Both read the one poll (`lib/cloudStore`) and the one mapping (`lib/cloudView`).
 * No account menu and no e-mail: the machine contract carries neither.
 */
import { Cloud } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { useIsMobile } from '../../hooks/useIsMobile'
import { openCloudDialog, startSignIn, useCloud } from '../../lib/cloudStore'
import {
  accountTitle, backupStateWord, bytesText, chipFor, cloudState, planName, signedOutBackupLine, usageFraction, type ChipTone,
} from '../../lib/cloudView'

export const TONE_COLOR: Record<ChipTone, string> = {
  accent: 'var(--anthropic-orange)',
  ok: '#10b981',
  warn: '#f59e0b',
  danger: '#ef4444',
  muted: 'var(--text-tertiary)',
}

export function UsageBar({ fraction, tone = 'ok', height = 8 }: { fraction: number; tone?: ChipTone; height?: number }) {
  return (
    <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(fraction * 100)}
      style={{ height, borderRadius: height, background: 'var(--bg-elevated)', overflow: 'hidden' }}>
      <div style={{ width: `${Math.max(1, Math.round(fraction * 100))}%`, height: '100%', background: TONE_COLOR[tone] }} />
    </div>
  )
}

const signInClick = (state: string) => {
  if (state === 'signing-in') openCloudDialog('signin')
  else void startSignIn()
}

export function CloudChip({ lang }: { lang: 'pt' | 'en' }) {
  const { status } = useCloud()
  const navigate = useNavigate()
  const isMobile = useIsMobile()
  const chip = chipFor(status, lang)
  if (!chip) return null
  const state = cloudState(status)
  const color = TONE_COLOR[chip.tone]
  return (
    <button data-agx-write={state === 'signed-out' || state === 'signing-in' ? true : undefined} type="button" data-cloud-chip={state}
      onClick={() => (state === 'signed-out' || state === 'signing-in' ? signInClick(state) : navigate('/settings/cloud'))}
      style={{
        display: 'inline-flex', alignItems: 'center', gap: 6, height: isMobile ? 44 : 30, padding: '0 11px', borderRadius: 999,
        border: `1px solid color-mix(in srgb, ${color} 38%, transparent)`, background: `color-mix(in srgb, ${color} 12%, transparent)`,
        color, fontSize: 12, fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0, fontFamily: 'inherit',
      }}>
      {state === 'signed-out' || state === 'signing-in'
        ? <Cloud size={13} aria-hidden />
        : <span aria-hidden style={{ width: 7, height: 7, borderRadius: '50%', background: color }} />}
      {chip.label}
    </button>
  )
}

export function CloudAsideBlock({ lang, collapsed = false }: { lang: 'pt' | 'en'; collapsed?: boolean }) {
  const { status, starting } = useCloud()
  const navigate = useNavigate()
  const isMobile = useIsMobile()
  const state = cloudState(status)
  if (!status || state === 'hidden') return null
  const pt = lang === 'pt'
  const signedOut = state === 'signed-out' || state === 'signing-in' || state === 'unknown'

  if (collapsed) {
    const chip = chipFor(status, lang)!
    return (
      <button data-agx-write={signedOut ? true : undefined} type="button" className="ag-tap-icon" data-cloud-aside="rail" title={chip.label} aria-label={chip.label}
        onClick={() => (signedOut ? signInClick(state) : navigate('/settings/cloud'))}
        style={{
          width: 34, height: 34, margin: '4px auto', display: 'flex', alignItems: 'center', justifyContent: 'center',
          borderRadius: 8, border: 'none', background: 'transparent', color: TONE_COLOR[chip.tone], cursor: 'pointer', flexShrink: 0,
        }}>
        <Cloud size={16} />
      </button>
    )
  }

  const box = { flexShrink: 0, borderTop: '1px solid var(--border)', padding: '10px 6px 4px', marginTop: 6, display: 'flex', flexDirection: 'column' as const, gap: 8 }

  if (signedOut) {
    return (
      <div data-cloud-aside={state} style={box}>
        <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)', lineHeight: 1.4 }}>
          {state === 'unknown' ? status.problem : signedOutBackupLine(status, lang)}
        </span>
        <button data-agx-write type="button" disabled={starting} onClick={() => signInClick(state)} style={{
          display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 7, minHeight: isMobile ? 44 : 32,
          borderRadius: 8, border: 'none', background: 'var(--anthropic-orange)', color: '#111', fontSize: 13, fontWeight: 700,
          cursor: 'pointer', fontFamily: 'inherit',
        }}>
          <Cloud size={14} aria-hidden />
          {state === 'signing-in' || starting ? (pt ? 'Abrindo…' : 'Opening…') : pt ? 'Entrar na Cloud' : 'Sign in to Cloud'}
        </button>
      </div>
    )
  }

  const word = backupStateWord(status, lang)
  const fraction = usageFraction(status.plan)
  return (
    <button type="button" data-cloud-aside={state} onClick={() => navigate('/settings/cloud')} style={{
      ...box, border: 'none', borderTop: '1px solid var(--border)', background: 'transparent', cursor: 'pointer', textAlign: 'left',
      fontFamily: 'inherit', width: '100%', minHeight: isMobile ? 44 : undefined, color: 'inherit',
    }}>
      <span style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
        <span aria-hidden style={{
          width: 30, height: 30, borderRadius: '50%', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
          background: 'var(--anthropic-orange-dim)', color: 'var(--anthropic-orange)',
        }}>{status.account?.email ? <b style={{ fontSize: 13 }}>{status.account.email[0]!.toUpperCase()}</b> : <Cloud size={15} />}</span>
        <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column' }}>
          <span style={{ fontSize: 12.5, fontWeight: 650, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {accountTitle(status, lang)}
          </span>
          <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {status.plan ? `${planName(status.plan.id)} · ` : ''}{status.machine?.name}
          </span>
        </span>
      </span>
      {fraction !== null && <UsageBar fraction={fraction} tone={state === 'full' ? 'danger' : 'ok'} />}
      <span style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 11 }}>
        <span style={{ color: 'var(--text-tertiary)' }}>
          {fraction !== null ? `${bytesText(status.plan!.usedBytes, lang)} / ${bytesText(status.plan!.quotaBytes, lang)}` : ''}
        </span>
        <span style={{ color: TONE_COLOR[word.tone], fontWeight: 600 }}>{word.text}</span>
      </span>
    </button>
  )
}
