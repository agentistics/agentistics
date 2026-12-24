/**
 * NewSessionChips — the assistant, effort and permission chips of the New session screen.
 *
 * Each is a `ChipButton` showing the answer already chosen and a `ChipMenu` listing the others. They
 * hold NO rule of their own: the options are the harness's (`WizardHarness`), the words are
 * `effortLabel` / `CANONICAL_MODE_TEXT`, and what may be chosen is decided by `NewSessionModal`.
 *
 * THE ASSISTANT LIST puts the plan's room beside each assistant (`PlanUsageIndicator`, the same
 * ring the composer wears) and lists each assistant's ACCOUNTS under it when it has more than one
 * reading, so "which one has room" is answered where the choice is made. Assistants that are not
 * installed are not rows: they share ONE line at the end ("… not installed · Install…"), because half
 * a grid of greyed cards weighed as much as the ones that can start.
 */
import { useMemo, useState } from 'react'
import { Check, User } from 'lucide-react'
import { CANONICAL_MODE_TEXT, currentUsedPct, windowRenewed, type CanonicalMode, type PlanLimits } from '@agentistics/core'
import { effortLabel } from '../../lib/effortLabel'
import { effortColor, effortSteps } from '../../lib/effortScale'
import { HARNESS_LABELS } from '../../lib/harness'
import { modeStyle } from '../../lib/modeStyle'
import { useIsMobile } from '../../hooks/useIsMobile'
import { HarnessMark } from './HarnessMark'
import { ChipButton, ChipMenu, MenuHeading, MenuRow } from './ChipMenu'

type Lang = 'pt' | 'en'

/**
 * One assistant as the list needs it — structurally `HarnessPickerOption`, declared here rather than
 * imported because `HarnessPicker` carries an external link, and `doors.lint`'s helper inventory
 * counts every importer of such a module, even for a type.
 */
export interface ChipHarness {
  id: string
  label: string
  installed?: boolean
  installUnverified?: boolean
  canInstall?: boolean
  docUrl?: string
}

/**
 * The small usage ring. Declared here, with its colour handed in, because importing the plan meter
 * (or `lib/planLimits`) from this file would make it a new importer of a pinned raw-writer helper
 * (`doors.lint`); the host passes `tone` and `accountName` from the modules it already imports.
 */
function Ring({ pct, size, stroke, tone }: { pct: number | null; size: number; stroke: number; tone: (pct: number) => string }) {
  const r = (size - stroke) / 2
  const c = 2 * Math.PI * r
  const v = pct === null ? 0 : Math.min(100, Math.max(0, pct))
  return (
    <span style={{ display: 'inline-flex', flexShrink: 0, width: size, height: size }}>
      <svg aria-hidden width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--ag-tint-4)" strokeWidth={stroke} strokeDasharray={pct === null ? '3 3' : undefined} />
        {pct !== null && <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={tone(v)} strokeWidth={stroke} strokeDasharray={c} strokeDashoffset={c * (1 - v / 100)} strokeLinecap="round" transform={`rotate(-90 ${size / 2} ${size / 2})`} />}
      </svg>
    </span>
  )
}

/** How much of the tightest window an account has spent — what "room" is measured against. */
function used(l: PlanLimits, now: number): number | null {
  return l.windows.length ? Math.max(...l.windows.map(w => currentUsedPct(w, now))) : null
}

/** One compact reading: a ring over the tightest window, then "5 h 22% · semana 41%". */
function LimitCells({ limits, now, pt, tone }: { limits: PlanLimits; now: number; pt: boolean; tone: (pct: number) => string }) {
  const pct = used(limits, now)
  const label = (w: PlanLimits['windows'][number]) => (w.kind === '5h' ? '5 h' : pt ? 'semana' : 'week')
  return (
    <span data-limit-cells style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0, fontSize: 11, color: 'var(--text-tertiary)', fontVariantNumeric: 'tabular-nums' }}>
      <Ring pct={pct} size={16} stroke={2.5} tone={tone} />
      <span>{limits.windows.map((w, i) => `${i > 0 ? ' · ' : ''}${label(w)} ${windowRenewed(w, now) ? '–' : `${Math.round(currentUsedPct(w, now))}%`}`).join('')}</span>
    </span>
  )
}

export interface AssistantChipProps {
  lang: Lang
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Every assistant the machine knows: startable ones first, then the missing. `null` while asking. */
  harnesses: readonly ChipHarness[] | null
  value: string
  accountId: string
  onChange: (harnessId: string, accountId: string) => void
  onInstall: (id: string) => void
  planLimits: readonly PlanLimits[] | null
  /** The account's display name (`accountDisplayName` over the registry's labels). */
  accountName: (harness: string, account: string) => string
  /** Ring colour for a used percentage (`limitTone`). */
  tone: (pct: number) => string
  now: number
  lastId?: string
  /** The server's own sentence for an empty list that is a fault, with its retry. */
  notice?: string
  onRetry?: () => void
  /** Each assistant's own default model, for the sub-line ("padrão" when it names none). */
  defaultModelOf: (id: string) => string
  fill?: boolean
}

export function AssistantChip(p: AssistantChipProps) {
  const pt = p.lang === 'pt'
  const isMobile = useIsMobile()
  const [showMissing, setShowMissing] = useState(false)
  const list = p.harnesses ?? []
  const ready = list.filter(h => h.installed !== false && !h.installUnverified)
  const missing = list.filter(h => h.installed === false && !h.installUnverified)
  // An assistant whose install could not be checked is neither startable nor plainly absent: it is
  // SAID on the install line, with its reason, rather than vanishing from the list.
  const unverified = list.filter(h => h.installUnverified === true)
  const chosen = list.find(h => h.id === p.value)
  const name = (id: string, fallback: string) => (HARNESS_LABELS as Record<string, string>)[id] ?? fallback
  const limitsOf = (id: string) => (p.planLimits ?? []).filter(l => l.harness === id)
  const chosenLimits = chosen ? limitsOf(chosen.id) : []
  const chosenReading = chosenLimits.find(l => l.account === p.accountId) ?? (chosenLimits.length === 1 ? chosenLimits[0] : undefined)
  // With several accounts and none picked the router chooses, so the ring shows the one with most room.
  const chosenUsed = chosenReading
    ? used(chosenReading, p.now)
    : chosenLimits.length > 1 ? chosenLimits.map(l => used(l, p.now)).filter((u): u is number => u !== null).sort((a, b) => a - b)[0] ?? null : null
  // The account with the most room, among those of one assistant — tagged where the choice is made.
  const roomiest = useMemo(() => {
    const best: Record<string, string> = {}
    for (const h of ready) {
      const accounts = limitsOf(h.id).filter(l => l.windows.length)
      if (accounts.length < 2) continue
      best[h.id] = [...accounts].sort((a, b) => (used(a, p.now) ?? 101) - (used(b, p.now) ?? 101))[0]!.account
    }
    return best
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.planLimits, p.now, p.harnesses])
  const close = () => { p.onOpenChange(false); setShowMissing(false) }

  return (
    <ChipMenu fill={p.fill}
      open={p.open}
      onOpenChange={o => { if (!o) setShowMissing(false); p.onOpenChange(o) }}
      lang={p.lang}
      title={pt ? 'Assistente' : 'Assistant'}
      minWidth={380}
      trigger={({ open, toggle }) => (
        <ChipButton open={open} onClick={toggle} aria-label={pt ? 'Assistente' : 'Assistant'} data-assistant-chip needed={!chosen}
          style={{ color: chosen ? 'var(--text-primary)' : 'var(--text-tertiary)', fontWeight: chosen ? 650 : 500 }}>
          {chosen && <HarnessMark harness={chosen.id} size={18} />}
          <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {chosen ? name(chosen.id, chosen.label) : (pt ? 'Escolher assistente' : 'Pick an assistant')}
          </span>
          {chosenUsed !== null && <Ring pct={chosenUsed} size={16} stroke={2.5} tone={p.tone} />}
        </ChipButton>
      )}
    >
      <div role="listbox" aria-label={pt ? 'Assistentes' : 'Assistants'}>
        <MenuHeading>{pt ? 'Assistentes desta máquina' : 'Assistants on this machine'}</MenuHeading>
        {p.harnesses === null && <div style={{ padding: '8px 10px', fontSize: 12, color: 'var(--text-tertiary)' }}>{pt ? 'Vendo o que está instalado…' : 'Checking what is installed…'}</div>}
        {p.harnesses !== null && ready.length === 0 && (
          <div style={{ padding: '8px 10px', fontSize: 12, color: 'var(--text-tertiary)' }}>
            {p.notice ?? (pt ? 'Nenhum assistente que o agentop saiba iniciar foi encontrado nesta máquina.' : 'No assistant agentop knows how to start was found on this machine.')}
            {p.notice && p.onRetry && <button type="button" onClick={p.onRetry} style={{ marginLeft: 8, border: 'none', background: 'none', color: 'var(--anthropic-orange)', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12 }}>{pt ? 'Tentar de novo' : 'Try again'}</button>}
          </div>
        )}
        {ready.map(h => {
          const accounts = limitsOf(h.id)
          const multi = accounts.length > 1
          const single = !multi ? accounts[0] : accounts.find(l => l.account === roomiest[h.id])
          const on = p.value === h.id
          // With several accounts and none picked the router takes the one with most room, so THAT
          // account row wears the selection and its headroom (the prototype's reading).
          const effectiveAccount = on && multi ? (p.accountId || roomiest[h.id] || '') : ''
          return (
            <div key={h.id}>
              <MenuRow tall selected={on && (!multi || effectiveAccount === '')} data-harness-card={h.id}
                onClick={() => { p.onChange(h.id, ''); close() }}>
                <HarnessMark harness={h.id} size={20} />
                <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 650 }}>
                    {name(h.id, h.label)}
                    {p.lastId === h.id && <span style={{ fontSize: 10, fontWeight: 600, padding: '0 6px', borderRadius: 999, lineHeight: '16px', color: 'var(--text-tertiary)', border: '1px solid var(--border)' }}>{pt ? 'última usada' : 'last used'}</span>}
                  </span>
                  <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>{p.defaultModelOf(h.id) || (pt ? 'padrão' : 'default')}</span>
                </span>
                {single && single.windows.length > 0
                  ? <LimitCells limits={single} now={p.now} pt={pt} tone={p.tone} />
                  : !multi && <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>{pt ? 'sem leitura de limite' : 'no limit reading'}</span>}
                {on && !multi && <Check size={13} strokeWidth={3} style={{ color: 'var(--anthropic-orange)', flexShrink: 0 }} />}
              </MenuRow>
              {multi && accounts.map((l, i) => {
                const label = p.accountName(h.id, l.account)
                const title = label === l.account ? `${name(h.id, h.label)} #${i + 1}` : label
                return (
                  <MenuRow key={l.account} selected={on && effectiveAccount === l.account} data-harness-account={l.account}
                    style={{ marginLeft: 28, width: 'calc(100% - 28px)' }}
                    onClick={() => { p.onChange(h.id, l.account); close() }}>
                    <User size={12} aria-hidden style={{ color: 'var(--text-tertiary)', flexShrink: 0 }} />
                    <span style={{ flex: 1, minWidth: 0, fontWeight: 600, overflowWrap: 'anywhere' }}>{title}</span>
                    {l.windows.length > 0 ? <LimitCells limits={l} now={p.now} pt={pt} tone={p.tone} /> : null}
                    {roomiest[h.id] === l.account && (
                      <span data-most-room style={{ flexShrink: 0, fontSize: 10, fontWeight: 650, padding: '0 6px', borderRadius: 999, lineHeight: '16px', color: 'var(--accent-green)', background: 'color-mix(in srgb, var(--accent-green) 14%, transparent)' }}>{pt ? 'mais folga' : 'most room'}</span>
                    )}
                  </MenuRow>
                )
              })}
            </div>
          )
        })}
        {(missing.length > 0 || unverified.length > 0) && (
          <div data-missing-harnesses style={{ borderTop: '1px solid var(--border)', marginTop: 6, paddingTop: 6 }}>
            {missing.length > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 10px' }}>
                <span style={{ flex: 1, minWidth: 0, fontSize: 11.5, color: 'var(--text-tertiary)', lineHeight: 1.4 }}>
                  {missing.map(h => name(h.id, h.label)).join(', ')}{' '}
                  {missing.length === 1 ? (pt ? 'não está instalado' : 'is not installed') : (pt ? 'não estão instalados' : 'are not installed')}
                </span>
                <button type="button" data-install-line aria-expanded={showMissing} onClick={() => setShowMissing(s => !s)}
                  style={{ border: 'none', background: 'none', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12, fontWeight: 650, color: 'var(--anthropic-orange)', minHeight: isMobile ? 44 : 32, padding: '0 4px' }}>
                  {pt ? 'Instalar…' : 'Install…'}
                </button>
              </div>
            )}
            {unverified.length > 0 && (
              <div data-unverified-harnesses style={{ padding: '6px 10px', fontSize: 11.5, color: 'var(--text-tertiary)', lineHeight: 1.4 }}>
                {unverified.map(h => name(h.id, h.label)).join(', ')}{': '}
                {pt ? 'não deu para confirmar a instalação, por isso não aparece na lista.' : 'the install could not be confirmed, so it is not in the list.'}
              </div>
            )}
            {showMissing && missing.map(h => {
              const howTo = h.canInstall === false && !!h.docUrl
              return howTo ? (
                <a key={h.id} role="menuitem" data-missing-harness={h.id} href={h.docUrl} target="_blank" rel="noopener noreferrer" onClick={close}
                  style={{ display: 'flex', alignItems: 'center', gap: 10, width: '100%', boxSizing: 'border-box', padding: '7px 10px', minHeight: isMobile ? 44 : undefined, borderRadius: 8, textDecoration: 'none', color: 'var(--text-primary)', fontSize: 13 }}>
                  <HarnessMark harness={h.id} size={16} />
                  <span style={{ flex: 1, minWidth: 0 }}>{name(h.id, h.label)}</span>
                  <span style={{ fontSize: 11.5, fontWeight: 650, color: 'var(--anthropic-orange)' }}>{pt ? 'Como instalar' : 'How to install'}</span>
                </a>
              ) : (
                <MenuRow key={h.id} role="menuitem" data-missing-harness={h.id}
                  onClick={() => { p.onInstall(h.id); close() }}>
                  <HarnessMark harness={h.id} size={16} />
                  <span style={{ flex: 1, minWidth: 0 }}>{name(h.id, h.label)}</span>
                  <span style={{ fontSize: 11.5, fontWeight: 650, color: 'var(--anthropic-orange)' }}>{pt ? 'Instalar' : 'Install'}</span>
                </MenuRow>
              )
            })}
          </div>
        )}
      </div>
    </ChipMenu>
  )
}

export function EffortChip({ lang, open, onOpenChange, efforts, value, onChange, unsetText, fill, joined }: {
  fill?: boolean
  /** Half of the joined model · effort pill. */
  joined?: boolean
  lang: Lang
  open: boolean
  onOpenChange: (open: boolean) => void
  efforts: readonly string[]
  value: string
  onChange: (v: string) => void
  /** What happens when nothing is picked, in words. */
  unsetText: string
}) {
  const pt = lang === 'pt'
  const steps = effortSteps(efforts)
  if (steps.length === 0) return null
  const chosen = steps.find(s => s.value === value)
  return (
    <ChipMenu fill={fill} open={open} onOpenChange={onOpenChange} lang={lang} title={pt ? 'Esforço' : 'Effort'} minWidth={260}
      trigger={({ open: isOpen, toggle }) => (
        <ChipButton open={isOpen} joined={joined} onClick={toggle} aria-label={pt ? 'Esforço' : 'Effort'} style={{ color: chosen ? 'var(--text-secondary)' : 'var(--text-tertiary)' }}>
          <span aria-hidden style={{ width: 8, height: 8, borderRadius: 999, flexShrink: 0, background: chosen ? effortColor(chosen.intensity) : 'var(--text-tertiary)' }} />
          {chosen ? effortLabel(chosen.value, lang) : (pt ? 'Esforço padrão' : 'Default effort')}
        </ChipButton>
      )}>
      <div role="listbox" aria-label={pt ? 'Esforço' : 'Effort'}>
        <MenuHeading>{pt ? 'Quanto pensar' : 'How hard to think'}</MenuHeading>
        <MenuRow selected={value === ''} onClick={() => { onChange(''); onOpenChange(false) }}>
          <span aria-hidden style={{ width: 8, height: 8, borderRadius: 999, background: 'var(--text-tertiary)' }} />
          <span style={{ flex: 1 }}>{unsetText}</span>
        </MenuRow>
        {steps.map(s => (
          <MenuRow key={s.value} selected={value === s.value} data-effort={s.value} onClick={() => { onChange(s.value); onOpenChange(false) }}>
            <span aria-hidden style={{ width: 8, height: 8, borderRadius: 999, background: effortColor(s.intensity) }} />
            <span style={{ flex: 1 }}>{effortLabel(s.value, lang)}</span>
          </MenuRow>
        ))}
        <div style={{ padding: '6px 10px 4px', fontSize: 11, color: 'var(--text-tertiary)', lineHeight: 1.45 }}>
          {pt ? 'Mais esforço pensa por mais tempo e custa mais.' : 'More effort thinks for longer and costs more.'}
        </div>
      </div>
    </ChipMenu>
  )
}

export function ModeChip({ lang, open, onOpenChange, modes, value, onChange, fromAutonomous, fill }: {
  fill?: boolean
  lang: Lang
  open: boolean
  onOpenChange: (open: boolean) => void
  modes: readonly CanonicalMode[]
  value: CanonicalMode
  onChange: (v: CanonicalMode) => void
  fromAutonomous?: boolean
}) {
  const pt = lang === 'pt'
  const style = modeStyle({ id: value, canonical: value })
  const alarm = value === 'no-questions'
  return (
    <ChipMenu fill={fill} open={open} onOpenChange={onOpenChange} lang={lang} title={pt ? 'Permissões' : 'Permissions'} minWidth={320}
      trigger={({ open: isOpen, toggle }) => (
        <ChipButton open={isOpen} onClick={toggle} aria-label={pt ? 'Permissões' : 'Permissions'} data-mode-chip={value}
          style={alarm ? { background: style.bg, borderColor: style.border, color: 'var(--text-primary)' } : { color: 'var(--text-secondary)' }}>
          <span aria-hidden style={{ width: 8, height: 8, borderRadius: 999, flexShrink: 0, background: value === 'default' ? 'var(--text-tertiary)' : style.fg }} />
          {CANONICAL_MODE_TEXT[value][lang].label}
        </ChipButton>
      )}>
      <div role="listbox" aria-label={pt ? 'Permissões' : 'Permissions'}>
        <MenuHeading>{pt ? 'Permissões da sessão' : 'Session permissions'}</MenuHeading>
        {modes.map(m => {
          const s = modeStyle({ id: m, canonical: m })
          return (
            <MenuRow key={m} tall selected={value === m} data-mode={m} onClick={() => { onChange(m); onOpenChange(false) }}>
              <span aria-hidden style={{ width: 8, height: 8, borderRadius: 999, flexShrink: 0, background: m === 'default' ? 'var(--text-tertiary)' : s.fg }} />
              <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
                <span style={{ fontWeight: 650 }}>{CANONICAL_MODE_TEXT[m][lang].label}</span>
                <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>{CANONICAL_MODE_TEXT[m][lang].hint}</span>
              </span>
            </MenuRow>
          )
        })}
        {fromAutonomous && <div style={{ padding: '4px 10px', fontSize: 11, color: 'var(--text-tertiary)' }}>{pt ? 'Veio do modo autônomo.' : 'Came from autonomous mode.'}</div>}
      </div>
    </ChipMenu>
  )
}
