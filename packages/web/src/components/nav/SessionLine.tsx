/**
 * SessionLine — one session, on one line: title, then time, then the state ICON.
 *
 * The approved list design ("A + C + D", 2026-10-23) draws every session the same way in all three
 * tabs: no harness, model or task line (those stay in the open session's header), and the state is
 * said ONCE — the icon carries the state and the text beside it carries the TIME, never the state
 * word again. The full card (`SessionRow`) remains for the surfaces that still want it.
 *
 * The state is a coloured ICON with a tooltip (option A of `leader/estado-icones`, owner 2026-11-26):
 * an activity WORD there ("rodando há 1 min", "na fila") squeezed the title into two lines and broke
 * it mid-word ("Moto / r"). The full sentence is the icon's tooltip and accessible name
 * (`LineStatusIcon`, `lib/lineStatus.ts`).
 *
 * Everything a row could do before is still here: open, right-click / long-press menu with the
 * row's own verbs, pin, reopen, the "go to session" button of the Nay dock, the muted mark and the
 * reopening status. The title is ONE line and ends in "…" (owner, 2026-11-26 — superseding the
 * two-line clamp of 2026-11-06); it never wraps, so it can never break inside a word, and the whole
 * title is in the row's `title` (hover) and in the open session's header, so nothing is lost.
 */

import { createContext, useContext, useEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import { VoiceRowMark } from '../chat/VoiceMessage'
import { scratchKey } from '../../lib/sessionScratch'
import { RoleIcon, type RoleIconKind } from './RoleIcon'
import { BellOff, MoreVertical, Pin, RotateCcw, SquareArrowOutUpRight } from 'lucide-react'
import type { ControlSession } from '@agentistics/tui/control/session-fleet'
import { STATE_COLOR } from '../../lib/sessionCardStyle'
import { sessionDisplayTitle, hasLeaderTitle } from '../../lib/sessionDisplayTitle'
import { sessionIdentityKey } from '../../lib/sessionIdentity'
import { lineStatusKind, lineStatusText } from '../../lib/lineStatus'
import { LineStatusIcon } from './LineStatusIcon'
import { mutedTooltip, useMutedKeys } from '../../lib/notifyMenu'
import { registerSessionRoleAlias, useSessionRole } from '../../lib/sessionRoles'
import { reopeningLabel, useReopening } from '../../lib/reopeningStore'
import { endingLabel, useEnding, useEndingTimedOut } from '../../lib/endingSessions'
import { needsOwner } from '@agentistics/core'
import type { RowVerb } from '../../lib/rowMenu'
import { AgentisticsLoader } from '../AgentisticsLoader'
import { IconButton } from '../sessions/RepoSearchView'
import { PackBadge } from '../chat/Agentiskills'
import { fleetPacksOf } from '../../lib/fleet'
import { cloudSlot } from '../../lib/cloudSlot'

/**
 * How a row reaches `onGoToSession` without threading it through every list between the aside and
 * the row. `null` = no button (the workspace itself, where the row click already goes there).
 */
export const GoToSessionContext = createContext<((id: string) => void) | null>(null)

export interface SessionLineProps {
  session: ControlSession
  selected: boolean
  /** Minimum row height on mobile — 44px, and undefined on desktop. */
  tap?: number
  /** The right-hand time ("4 min", "13:51"). Absent draws nothing. */
  time?: string | null
  /** The machine says this one fell — the state icon and the title take the fell colour. */
  fell?: boolean
  /** Bold, slightly taller — the leader line of a team. */
  lead?: boolean
  /** Drawn between the title and the time — the folded leader's "3 na equipe · 1 esperando você". */
  summary?: string
  /** Facts under the title (role chip, project) — the "No leader" rows' own identification. */
  facts?: ReactNode
  /** Something before the open button (the team's fold chevron). */
  leading?: ReactNode
  pinned?: boolean
  onPin?: () => void
  /** What a click on the title does. Absent = the click is `onToggle` (a folded leader only unfolds). */
  onOpen: () => void
  /** Accessible name override for the open button (the folded leader's "Mostrar a equipe de …"). */
  openLabel?: string
  verbs?: RowVerb[]
  onOpenMenu?: (x: number, y: number, verbs: RowVerb[]) => void
  onReopen?: () => void
  reopenVerb?: RowVerb
  lang: 'pt' | 'en'
}

/** The title's line box (13px × 1.35): the role icon is centred in a box exactly this tall. */
const TITLE_LINE_PX = 17.5

/**
 * ONE line, then "…" (owner, 2026-11-26). A title that never wraps can never break inside a word;
 * the full text is the open button's `title` (hover). The class `ag-line-title-one` carries the same
 * three rules, so the shape is checkable by class as well as by style.
 */
export const TITLE_ONE_LINE: CSSProperties = {
  display: 'block', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
}
export const TITLE_ONE_LINE_CLASS = 'ag-line-title-one'

export function SessionLine({
  session, selected, tap, time, fell = false, lead = false, summary, facts, leading, pinned = false, onPin, onOpen, openLabel,
  verbs, onOpenMenu, onReopen, reopenVerb, lang,
}: SessionLineProps) {
  const pt = lang !== 'en'
  // Where the row runs, when an optional host slot says (several machines in one list); never on a local install.
  const where = cloudSlot.sessionWhere?.(session, pt ? 'pt' : 'en') ?? null
  const shownFacts: ReactNode = where ? <>{facts}{facts ? <span aria-hidden>·</span> : null}<span data-session-where>{where}</span></> : facts
  const roleKey = sessionIdentityKey(session)
  const storedRole = useSessionRole(roleKey)
  const role: RoleIconKind = storedRole ?? (hasLeaderTitle(session.title) ? 'leader' : 'auto')
  useEffect(() => { registerSessionRoleAlias(session.id, roleKey) }, [session.id, roleKey])
  const muted = useMutedKeys().includes(roleKey)
  const packs = fleetPacksOf(session.id)
  const reopening = useReopening().has(session.id)
  const endingMark = useEnding(session.id)
  const endingTimedOut = useEndingTimedOut(session.id)
  const ending = endingMark && !endingTimedOut
  const goTo = useContext(GoToSessionContext)
  const waiting = needsOwner(session)
  const workers = session.waitingOnWorkers ?? 0
  const statusKind = lineStatusKind(session.state, session.activeSignal, fell, workers, session.afterNotice === true)
  const longPress = useRef<ReturnType<typeof setTimeout> | null>(null)
  const clearLongPress = () => { if (longPress.current !== null) { clearTimeout(longPress.current); longPress.current = null } }
  const canMenu = !!verbs && verbs.length > 0 && !!onOpenMenu
  const title = sessionDisplayTitle(session.title)
  const iconSize = tap ?? 22
  const iconBtn = {
    border: 'none', background: 'transparent', padding: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
    flexShrink: 0, width: iconSize, height: iconSize, borderRadius: 6, cursor: 'pointer', color: 'var(--text-tertiary)',
  } as const
  return (
    <div
      data-session-row
      data-session-line
      data-state={session.state}
      aria-current={selected ? 'true' : undefined}
      onContextMenu={e => {
        if (!canMenu) return
        e.preventDefault()
        onOpenMenu!(e.clientX, e.clientY, verbs!)
      }}
      onTouchStart={e => {
        if (!canMenu) return
        const t = e.touches[0]
        if (!t) return
        const x = t.clientX, y = t.clientY
        longPress.current = setTimeout(() => onOpenMenu!(x, y, verbs!), 500)
      }}
      onTouchMove={clearLongPress}
      onTouchEnd={clearLongPress}
      onTouchCancel={clearLongPress}
      style={{
        position: 'relative', display: 'flex', alignItems: 'center', gap: 4, width: '100%', boxSizing: 'border-box', minWidth: 0,
        minHeight: tap ?? (lead ? 34 : 30), padding: '0 4px 0 0', borderRadius: 7,
        background: selected ? 'var(--bg-elevated)' : 'transparent',
        color: selected ? 'var(--text-primary)' : 'var(--text-secondary)',
        transition: 'background 0.15s',
      }}
      className="ag-session-line"
    >
      {leading}
      <button
        type="button"
        data-session-open
        onClick={onOpen}
        {...(openLabel ? { 'aria-label': openLabel } : {})}
        title={fell ? `${title} · ${pt ? 'esta sessão caiu' : 'this session fell'}` : title}
        style={{
          flex: 1, minWidth: 0, display: 'flex', alignItems: 'flex-start', gap: 8,
          // Top-aligned in the row, with the padding that centres ONE title line in the minimum height:
          // a single-line row looks exactly as before, and a wrapped title grows DOWNWARD, so the role
          // icon (and the team chevron beside it) always sit on the FIRST line, never mid-card.
          alignSelf: 'flex-start', marginTop: ((tap ?? (lead ? 34 : 30)) - (tap ?? (lead ? 32 : 28))) / 2,
          minHeight: tap ?? (lead ? 32 : 28), boxSizing: 'border-box',
          padding: `${((tap ?? (lead ? 32 : 28)) - TITLE_LINE_PX) / 2}px ${leading ? '6px 3px 4px' : '6px 3px 6px'}`, borderRadius: 6,
          border: 'none', background: 'transparent', color: 'inherit', font: 'inherit', textAlign: 'left', cursor: 'pointer',
        }}
      >
        {/* Icon and title share one top-aligned box, centred in the row as a whole: the icon sits on the
            title's FIRST line (a box as tall as that line), whether the row is taller than its text (a
            leader card) or the title wraps (a long worker name). */}
        <span data-line-head style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'flex-start', gap: 8 }}>
        <RoleIcon kind={role} size={13} pt={pt} style={{ height: TITLE_LINE_PX, alignItems: 'center' }} />
        {/* Title and the folded team's summary share one wrapping box: the summary drops under the
            name when the line is short, instead of crushing the name to a letter per line. */}
        <span style={{ flex: 1, minWidth: 0, display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 8, rowGap: 1 }}>
          {/* One line, truncated with "…": it never wraps, so it never breaks inside a word. */}
          <span data-line-title className={TITLE_ONE_LINE_CLASS} style={{
            flex: '1 1 auto', minWidth: 0, lineHeight: `${TITLE_LINE_PX}px`,
            ...TITLE_ONE_LINE,
            fontSize: 13, fontWeight: lead || waiting ? 600 : 500,
            color: fell ? STATE_COLOR.lost : undefined,
          }}>
            {title}
          </span>
          {summary && (
            <span data-team-summary style={{ flexBasis: '100%', minWidth: 0, fontSize: 11, lineHeight: 1.35, color: 'var(--text-tertiary)', whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{summary}</span>
          )}
          {shownFacts && (
            <span data-session-facts style={{ flexBasis: '100%', minWidth: 0, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 2, fontSize: 11, lineHeight: 1.35, color: 'var(--text-tertiary)' }}>{shownFacts}</span>
          )}
        </span>
        </span>
        {/* J.7 0.2 §C — the small Agentiskills mark: this session runs a pack (public title in the tooltip). */}
        {packs && <span style={{ display: 'flex', alignItems: 'center', height: TITLE_LINE_PX, flexShrink: 0 }}><PackBadge packs={packs} lang={pt ? 'pt' : 'en'} /></span>}
        {/* VOZ.UNIFICADA: ● and the time while this chat is being recorded, "rascunho" while it holds audios. */}
        <VoiceRowMark origin={scratchKey(session)} sessionId={session.id} lang={pt ? 'pt' : 'en'} />
        {/* Muted sits with the title, not in the trailing columns, so time and icon keep their x. */}
        {muted && (
          <span role="img" aria-label={mutedTooltip(pt)} title={mutedTooltip(pt)}
            style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, width: 14, color: 'var(--text-tertiary)' }}>
            <BellOff size={12} />
          </span>
        )}
        {reopening && (
          <span role="status" style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0, fontSize: 11, color: 'var(--anthropic-orange)' }}>
            <AgentisticsLoader size={12} label={reopeningLabel(pt)} />
            {reopeningLabel(pt)}
          </span>
        )}
        {/* Being ended: the reopening status, in the same place and look (see `endingSessions.ts`). */}
        {ending && (
          <span role="status" data-row-ending style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0, fontSize: 11, color: 'var(--anthropic-orange)' }}>
            <AgentisticsLoader size={12} label={endingLabel(pt)} />
            {endingLabel(pt)}
          </span>
        )}
        {time && (
          <span data-line-time style={{
            flexShrink: 0, fontSize: 12, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums',
            color: 'var(--text-tertiary)',
          }}>{time}</span>
        )}
      </button>
      {/* The state, as the dot used to be: last of the row's own columns. Outside the open button —
          it is a tab stop of its own (the tooltip opens on focus), and a focusable inside a button is
          invalid HTML. */}
      <LineStatusIcon kind={statusKind} text={lineStatusText(statusKind, time, pt, workers)} {...(tap ? { tap } : {})} />
      {onReopen && reopenVerb && (
        <IconButton write
          label={!reopenVerb.enabled && reopenVerb.reason ? reopenVerb.reason : (pt ? 'Reabrir' : 'Reopen')}
          size={iconSize}
          disabled={!reopenVerb.enabled || reopening} color="var(--anthropic-orange)"
          onClick={e => { e.stopPropagation(); if (reopenVerb.enabled && !reopening) onReopen() }}
        >
          <RotateCcw size={13} />
        </IconButton>
      )}
      {goTo && (
        <button type="button"
          aria-label={pt ? 'Ir para a sessão' : 'Go to session'}
          title={pt ? 'Abrir esta sessão na tela de Sessões' : 'Open this session in the Sessions workspace'}
          onClick={e => { e.stopPropagation(); goTo(session.id) }}
          style={iconBtn}
        >
          <SquareArrowOutUpRight size={13} />
        </button>
      )}
      {/*
        * THE TRAILING COLUMNS: time, state icon, then (on a phone) the ⋮, then the pin. On desktop the
        * pin slot is reserved on EVERY row, empty where the row has nothing to put there, so leaders,
        * members, loose rows and folder rows line up column for column. On a phone an empty slot takes
        * NO width: the state icon ends the row (option A) and the title gets the space.
        */}
      {tap && canMenu && (
        <button type="button"
          aria-label={pt ? `Opções de ${title}` : `Options for ${title}`}
          aria-haspopup="menu"
          onClick={e => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); onOpenMenu!(r.left, r.bottom, verbs!) }}
          style={iconBtn}
        >
          <MoreVertical size={13} />
        </button>
      )}
      {/* The pin: a leader shows it faint until set (prototype); any other row shows it when pinned,
          and on desktop on hover/focus. On a phone a non-leader pins from its ⋮ menu instead. */}
      {onPin && (lead || pinned || !tap) ? (
        <button data-agx-write type="button"
          aria-pressed={pinned}
          aria-label={pinned ? (pt ? 'Desafixar' : 'Unpin') : (pt ? 'Fixar no topo' : 'Pin to the top')}
          title={pinned ? (pt ? 'Fixada no topo' : 'Pinned to the top') : (pt ? 'Fixar no topo' : 'Pin to the top')}
          onClick={e => { e.stopPropagation(); onPin() }}
          className={lead || pinned || tap ? undefined : 'ag-row-pin'}
          style={{
            ...iconBtn,
            color: pinned ? 'var(--text-primary)' : 'var(--text-tertiary)',
            opacity: pinned ? 1 : lead ? 0.45 : tap ? 1 : 0, transition: 'opacity 0.15s',
          }}
        >
          <Pin size={12} fill={pinned ? 'currentColor' : 'none'} />
        </button>
      ) : tap ? null : <span aria-hidden data-slot="pin" style={{ width: iconSize, flexShrink: 0 }} />}
    </div>
  )
}
