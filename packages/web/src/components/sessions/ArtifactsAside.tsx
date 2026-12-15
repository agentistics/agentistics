import { AgentisticsLoader } from '../../components/AgentisticsLoader'
/**
 * ArtifactsAside — the session's `contents` panel: what it is doing, and what it produced.
 *
 * THE STUDIO USED TO LIVE HERE TOO, as a MODE that took the whole slot over the moment it opened —
 * one open flag for two components, so opening the Studio lit the Contents button beside it and the
 * Studio's own bar carried a way back into a panel nobody asked to see. It is now its OWN panel
 * (`lib/panelSlots.ts`'s `studio`, rendered by `StudioHost.tsx`), placed independently in the
 * `right` or `bottom` slot — never inside this component, never as a `StripId` this component's
 * strip can select. See
 * `docs/superpowers/specs/2026-09-12-studio-slots-and-references-design.md` §1 for the full model.
 * This component is `contents` alone: a header, a tab strip, and one tab's body.
 *
 * THE FILES AND DOCS TABS ARE GONE. They listed what this session itself wrote — one of them a
 * subset of the other — and the Studio's tree holds the whole folder, so the panel held three
 * answers to one question. `ArtifactDoc` survives them: a WROTE row in the live feed still opens the
 * file it names, which is the last reader of it.
 *
 * EVERY SCROLLING REGION HERE IS `overscroll-behavior: contain`. On a phone this panel is a
 * full-screen layer over a workspace whose document is deliberately locked (`lib/mobileViewport.ts`),
 * so a flick that runs off the end of a list must stop where it began rather than chain outward and
 * drag the layer under it. It was reported the other way round — "ele roda a página inteira e não
 * deixa scrollar" — with the whole page rubber-banding out from under the header.
 *
 * IT NEVER CHANGES WHAT IT SHOWS ON ITS OWN. The lists update with each poll of the conversation —
 * that is the "in real time" half — but the OPEN FILE changes only on a click. There is deliberately
 * no effect here that selects an artifact from incoming data: a panel that swaps the document you
 * are reading because the session wrote something else is a panel you cannot read in.
 *
 * THE GALLERY IS THE OTHER DIRECTION. The Live feed answers "what did this session DO"; the gallery
 * answers "what did I SEND it" — the attachments a person put on a message, grouped by the message
 * that carried them. It reads the same `turns` the Live feed does, so it can never claim something
 * the transcript does not show, and its rules live in `gallery.ts`.
 *
 * EMPTY IS NEVER ONE SHARED BOX. "The conversation has not loaded", "there is nothing here" and
 * "this harness cannot be read this way" are different facts and get different sentences. The last
 * reuses `/api/fleet/chat`'s own `unavailable` text verbatim rather than inventing a second wording
 * for the same refusal.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { consumePanelFocusRequest } from '../../lib/artifactsStore'
import { asideCache, asideKey } from '../../lib/asideCache'
import { resolveSubagentStatus, settleSubagentTurns, shouldPollSubagent, type StatusObservation } from '../../lib/artifactLayout'
import { focusMissNotice, isFreshFocusAsk, isFocusedRow, rowsCarry, ROW_FLASH } from '../../lib/noteFocus'
import { BarChart3, Bot, Brain, ChevronDown, ChevronLeft, ChevronRight, ExternalLink, Eye, FileEdit, Loader, PanelRightClose, Pencil, Plug, Plus, Send, Sparkles, Terminal, Trash2, Workflow } from 'lucide-react'
import { artifactShortfall, type Artifact } from '../../lib/sessionArtifacts'
import {
  countSkills, groupSkills, shortName, skillInvocation, type SkillEntry,
} from '../../lib/skillGroups'
import { requestDraft } from '../../lib/composerStore'
import { splitFrontmatter } from '../../lib/skillGroups'
import ReactMarkdown from 'react-markdown'
import { SessionTasksTab } from '../tasks/SessionTasksTab'
import remarkGfm from 'remark-gfm'
import { useIsMobile } from '../../hooks/useIsMobile'
import { agoLabel, liveEvents, writeStatus, type LiveEvent, type LiveTurn, type WriteStatus } from '../../lib/artifactTabs'
import {
  stepNotice, stepOpenable, stepPollMs, stepUrl,
  type StepPayload, type StepState,
} from '../../lib/stepDetail'
import {
  SUBAGENT_PAGE, appendPage, listedObservation, stampPage, runningCount, subagentCount, subagentStatusText, subagentsPollMs,
  subagentsStateOf, unmeasuredText, unpricedText,
  type SubagentRow, type SubagentStatus, type SubagentsPayload, type SubagentsState,
} from '../../lib/subagents'
import {
  agentDetailStateOf, agentDetailUrl, agentIsRunning, agentOpenable, agentOpensByDefault,
  declaredPhases, groupAgentsByPhase, labelCaveat, placementKnown, runOpensByDefault,
  runningCommandIndex,
  liveRunCount, runDurationText, runStatusNote, runStatusText, unmeasuredRunText,
  unplacedPhaseText, workflowCount, workflowsPollMs, workflowsStateOf,
  type AgentDetailState, type WorkflowAgentDetail, type WorkflowAgentRow,
  type WorkflowRunRow, type WorkflowsPayload, type WorkflowsState,
} from '../../lib/workflows'
import { ConfirmModal } from '../../pages/settings/primitives'
import {
  builtinText, cannotWriteText, mcpAssistant, offerableScopes, removalText, replaceText, runText, runningMcpCount, scopeText, vaultHeaderRefusal,
  type McpAssistant, type McpEntry, type McpListPayload, type McpScope,
} from '../../lib/mcpPanel'
import { mcpCheckText } from '../../lib/mcpCheckText'
import { fmt, fmtCost } from '@agentistics/core'
import {
  galleryFileCount, galleryGroups, parseGalleryScope, parseGalleryView, producedGroups, viewedGroups,
  type GalleryScope, type GalleryTurn, type GalleryView,
} from '../../lib/gallery'
import { prCaption } from '../../lib/prCaption'
import {
  SessionDrilldownBody, SessionDrilldownHead, type SessionDrilldownProps,
} from '../SessionDrilldown'
import { ArtifactDoc } from './ArtifactDoc'
import { ChatSearchTab } from './ChatSearchTab'
import { GalleryTab } from './GalleryTab'
import { turnAnchorIds } from '../../lib/promptHistory'
// The FOURTH copy of this shape lived here, byte-identical to the three the repository
// explorer's own views had already folded into `repoNote.tsx`. Imported under the name this
// file's own call sites already use: one shape, one place for it to change.
import { RepoNote as Note } from './repoNote'
import { createSharedPref } from '../../lib/sharedPref'
import { DeliveryCalendar } from '../calendar/DeliveryCalendar'
import { LiveDelivery } from '../tasks/LiveDelivery'
import type { TabPanelId } from '../../lib/panelSlots'
import { SessionLimitsCard } from './SessionLimitsCard'
import { panelTitle } from '../../lib/panelMeta'

/**
 * The tabs this panel draws a BODY for. Kept as its own local alias of `panelSlots.ts`'s
 * `TabPanelId` (rather than spelling that name out at every call site below) — the SET is unchanged
 * from before the right icon rail; only the fact that each is now its own independently-placed
 * `PanelId`, rather than a tab inside one shared `contents` container, changed.
 *
 * `files` and `docs` were the first two and are gone: they listed what this session itself wrote,
 * which the Studio's own tree now holds in full.
 */
type TabId = TabPanelId

/** Where the view toggle is remembered. One key, read and written in one place. */
// SHARED. How a person reads the gallery and a skill is about the work, not about the screen —
// picking "list" on the desktop and finding "grid" on the tablet is the same application answering
// twice. See `sharedPref.ts` for the first-paint and arming rules.
const galleryViewStore = createSharedPref<'grid' | 'list'>({
  key: 'agentistics:gallery-view',
  prefKey: 'galleryView',
  fallback: 'grid',
  parse: raw => (raw === 'grid' || raw === 'list' ? raw : null),
})
const galleryScopeStore = createSharedPref<GalleryScope>({
  key: 'agentistics:gallery-scope',
  prefKey: 'galleryScope',
  fallback: 'all',
  parse: raw => (typeof raw === 'string' ? parseGalleryScope(raw) : null),
})
const skillFormatStore = createSharedPref<'md' | 'text'>({
  key: 'agentistics:skill-format',
  prefKey: 'skillFormat',
  fallback: 'md',
  parse: raw => (raw === 'md' || raw === 'text' ? raw : null),
})

export interface ArtifactsAsideProps {
  /**
   * The session's own directory.
   *
   * Only the MCP tab uses it, and it uses it for a decision rather than a label: the `local` and
   * `project` scopes are resolved against a directory, so without one they are ABSENT from the
   * picker rather than present and silently widened to "this machine".
   */
  cwd?: string
  /**
   * WHICH OF THE TEN TABS THIS MOUNT SHOWS — CONTROLLED, not this component's own state.
   *
   * Before the right icon rail, this panel owned an internal `tab` state and drew its own switcher
   * (a tab strip, an overflow "All tabs" grid) to move between the ten. Each of the ten is its own
   * PANEL now (`panelSlots.ts`), placed and opened independently — the rail is the switcher, and
   * this component is mounted once per ACTIVE tab id, never asked to switch itself. Two mounts can
   * exist at once (one on the rail's own content area, a different one docked at the bottom).
   */
  activeTab: TabPanelId
  /**
   * A ROW an opener asked to land ON, once — the edge marker's whole sentence is "the harness is
   * running something", and pressing it to land on the top of the feed answers a question nobody
   * asked. `null`/absent when nothing was asked; a request for a DIFFERENT tab than `activeTab` is
   * simply not this mount's concern (the caller already filters by tab before passing it down).
   */
  focusRequest?: { ref?: string; at: number; consumed?: boolean } | null
  sessionId: string
  lang: 'pt' | 'en'
  /**
   * The session itself, for the TASKS tab — what it is called, which harness, and what it is filed
   * under right now. Absent on a surface that has the id and nothing else; the tab then offers
   * nothing rather than inventing a name.
   */
  session?: { id: string; title: string; harness?: string; task?: string }
  /** Open a task's page from the tasks tab. */
  onOpenTask?: (taskId: string) => void
  /** The filing changed — the caller re-reads the fleet so the row's badge agrees with the tab. */
  onTaskChanged?: () => void
  /** Desktop only: the "Usage limits" card (plan list + account switch) in the Metrics tab. */
  limitsCard?: { onSwitched: (newId: string) => void; onOpenAll: () => void }
  /** Every file this session touched, newest first. */
  artifacts: readonly Artifact[]
  /** The conversation has not answered yet — distinct from having answered with nothing. */
  loading: boolean
  /**
   * The harness's own refusal, when the conversation cannot be read at all. Already localized by
   * the server; shown verbatim so this panel and the chat give one answer.
   */
  unavailable?: string
  /** Already-localized: the conversation behind these lists is a WINDOW onto a longer one. */
  older?: string
  /**
   * THE COUNT IN THE HEADER IS SHORT, AND THESE TWO SAY WHY — see `artifactShortfall`.
   *
   * `unlistedWrites`: the session wrote through commands whose paths cannot be read at all, so
   * those files are in NO count. The browser's own reading of turns it already has
   * (`hasUnlistedWrites`).
   *
   * `outsideNote`: already localized BY THE SERVER and rendered VERBATIM — a count in a sentence,
   * never the paths (`fleet-web.ts`'s `listSessionArtifacts`). It qualifies OPENING, which is still
   * live here in three places: the gallery's produced block, the live feed's WROTE rows, and the
   * header count itself. Absent draws no line, which is the ordinary case.
   */
  unlistedWrites?: boolean
  outsideNote?: string
  onClose: () => void
  /**
   * Suppress this header's own close button (addendum item 4, owner: "nao quero mais que exista o
   * icone de aside no aside lateral direito"). `onClose` STAYS REQUIRED — it is still what this
   * mount closes through, and on a phone (no `rightSlotBar` at all) it is the ONLY way out — this
   * only hides the BUTTON, on the ONE mount where it duplicates a control that already sits right
   * above it: the right slot on desktop, where `rightSlotBar`'s own `PanelFixedControls` minimize
   * IS a literal close for every one of these ten panels (`panelMinimizeAction`'s `close-right`) —
   * calling the exact same `closeSlotPanel(id)` this header's own button called. The bottom band
   * hides it too on desktop (owner, 2026-09-29): its own bar's minimize sits right above this header,
   * and the extra button read as a stray "minimize the aside" control inside the bar.
   */
  hideCloseButton?: boolean
  /**
   * THE PANEL'S OWN FULL-SCREEN/MINIMIZE/GEAR TRIO, folded into THIS header's own row instead of a
   * second, separate strip above it (owner: "todos os componentes desse aside devem ser assim...
   * nao deve ter um header vazio, os icones de maximizar, minimizar etc devem ficar na mesma linha
   * do titulo"). `SessionsPage`'s old `rightSlotBar` used to render `PanelFixedControls` in its own
   * row, ABOVE this header — two rows for one panel, the top one carrying nothing else, which is
   * the "empty header" this prop removes. Absent draws no trailing controls at all — the caller
   * decides whether any exist for this placement (the right slot always does; a mount with no such
   * controls, or none built for this render, simply passes nothing).
   */
  headerControls?: ReactNode
  /**
   * The conversation's turns, for the LIVE tab.
   *
   * The feed is derived from the same turns the chat renders, so it can never claim something the
   * transcript does not show — which is the only guarantee that matters for a view whose whole
   * promise is "this is what is happening".
   */
  turns?: readonly LiveTurn[]
  /** The row's state, so a subagent feed of an ended parent settles too. */
  state?: string
  /**
   * EVERYTHING THE STORE KNOWS ABOUT THIS CONVERSATION — the METRICS tab.
   *
   * The full reading used to exist only as a centred dialog on the dashboard's session lists,
   * where it is 980px wide with nothing beside it. Here it is a tab, so the figures sit next to
   * the conversation they are about, and the panels are the SAME ones (`SessionDrilldown`) —
   * a second copy would be a second set of answers about one session.
   *
   * ABSENT means the store has no record of this conversation yet, and then there is NO TAB. An
   * empty tab is a promise that something might be behind it, and the control that opens this
   * one (the metrics card's link) is withheld on exactly the same fact, so the two agree.
   */
  metrics?: SessionDrilldownProps
  /**
   * The SEARCH tab handed a message to the chat. On a phone the caller clears the screen for the
   * chat (`ChatSearchTab.onHandedToChat`); absent falls back to `onClose`.
   */
  onHandedToChat?: () => void
}


export function ArtifactsAside({
  sessionId, cwd, lang, artifacts, loading, unavailable, older, turns, state, onClose,
  unlistedWrites, outsideNote, hideCloseButton, headerControls,
  activeTab, focusRequest, session, onOpenTask, onTaskChanged, limitsCard, metrics, onHandedToChat,
}: ArtifactsAsideProps) {
  const pt = lang === 'pt'
  const isMobile = useIsMobile()
  const [open, setOpen] = useState<Artifact | null>(null)
  // `tab` kept as the internal name — every call site below already spells out which question it
  // is answering — now simply an alias of the CONTROLLED `activeTab` prop rather than this
  // component's own state. See `ArtifactsAsideProps.activeTab`'s own doc comment.
  const tab: TabId = activeTab
  /**
   * Which of the two things in `subagents/` the list is showing, and how many there are of each.
   *
   * ONE effect and ONE state serve both tabs — a second copy of the poll, the merge and the paging
   * would be a second set of rules about the same directory. The kind is a parameter of the read;
   * the counts come back on every read, so a tab shows its badge without having been opened.
   */
  const agentKind: 'agent' | 'fork' = tab === 'forks' ? 'fork' : 'agent'
  const [agentKinds, setAgentKinds] = useState<{ agents: number; forks: number } | null>(null)
  /** The SUBAGENTS tab's own state — declared here because the tab BAR reads its count. */
  /**
   * Seeded from `asideCache` for the same reason the Skills and PRs tabs are: closing the panel and
   * coming back is not a reason to re-read anything. What a session's subagents DID is a fact about
   * the session, not about this mount — and this is the most expensive tab of the lot, since the
   * list costs a full read of the parent transcript.
   */
  const [wfState, setWfState] = useState<WorkflowsState | null>(
    () => asideCache.read<WorkflowsState>(asideKey(sessionId, 'workflows')).value ?? null,
  )
  const [openRun, setOpenRun] = useState<string | null>(null)
  /** Runs already opened for the user once. Closing one must STAY closed — the poll runs every
   *  five seconds, and re-opening it on each would take the panel away from them repeatedly. */
  const autoOpened = useRef<Set<string>>(new Set())
  const [agentsState, setAgentsState] = useState<SubagentsState | null>(
    () => asideCache.read<SubagentsState>(asideKey(sessionId, 'subagents')).value ?? null,
  )
  const [openAgent, setOpenAgent] = useState<SubagentRow | null>(null)
  /** The MCP tab's own state — declared here because the tab BAR reads its count. */
  /** Whose MCP servers the tab is about: OpenCode and Hermes keep their own. */
  const assistant = mcpAssistant(session?.harness)
  const mcpKeyPart = assistant === 'claude' ? cwd ?? '' : `${assistant}:${cwd ?? ''}`
  const [mcp, setMcp] = useState<McpListPayload | null>(
    () => asideCache.read<McpListPayload>(asideKey(sessionId, 'mcps', mcpKeyPart)).value ?? null,
  )
  const [mcpError, setMcpError] = useState<string | null>(null)
  const [mcpNonce, setMcpNonce] = useState(0)

  /**
   * The step the edge strip asked for, until the reader moves on.
   *
   * It does two things and they are deliberately the same state: the row opens itself, and it is
   * highlighted so the eye finds it in a feed that may be long. The highlight FADES — it exists to
   * answer "where", and a marker that stays becomes part of the row.
   */
  const [focusStep, setFocusStep] = useState<string | undefined>(undefined)
  useEffect(() => {
    if (focusStep === undefined) return
    // Long enough to be found, short enough not to become furniture.
    const t = setTimeout(() => setFocusStep(undefined), 4000)
    return () => clearTimeout(t)
  }, [focusStep])

  /**
   * Honour a requested ROW, once per request — the tab itself is no longer requested here at all
   * (the caller only ever mounts this component WITH `activeTab` already set to the requested tab;
   * `panelSlots.showPanel` did the "which panel is open" half before this component existed for
   * this render). Keyed on the STAMP and not on the value: the reader must stay free to move
   * afterwards, which a `[focusRequest.ref]` dependency would take away.
   */
  const askedAt = focusRequest?.at
  // A request pulses the panel body for a moment: an already-open panel otherwise shows nothing.
  const [pulse, setPulse] = useState(false)
  useEffect(() => {
    if (askedAt === undefined) return
    setPulse(true)
    const t = setTimeout(() => setPulse(false), 1200)
    return () => clearTimeout(t)
  }, [askedAt])
  useEffect(() => {
    setFocusStep(focusRequest?.ref)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askedAt])

  /**
   * CHRONOLOGICAL, oldest first, and the view follows the tail.
   *
   * It was newest-first, and the ordering was unreadable because nothing on the row said which end
   * was which — reported as exactly that. A feed of what a session is DOING reads like a terminal
   * or a chat: the newest thing is at the BOTTOM, you arrive at it, and it stays in view while more
   * arrives. Each row carries how long ago it happened, so the direction is stated rather than
   * inferred from a scroll position.
   */
  const feed = useMemo(() => liveEvents(turns ?? []), [turns])
  /**
   * The gallery: what the PERSON sent, grouped by message, what the SESSION produced, and what the
   * SESSION viewed with `Read` and never sent or wrote.
   *
   * Three sources, one list, because a reader looking for a picture is not asking who made it. The
   * sent groups carry the messages they came with and read as the conversation; produced and viewed
   * each go last, as a single block with no message of their own — viewed after produced, since a
   * screenshot the session WROTE is closer to the conversation than one it merely looked at.
   */
  const gallery = useMemo(() => [
    ...galleryGroups((turns ?? []) as readonly GalleryTurn[]),
    ...producedGroups(artifacts),
    ...viewedGroups(turns ?? []),
  ], [turns, artifacts])
  // The chat's own identity-based anchor for a turn position — the gallery's "go to message" goes
  // through it, so both surfaces name one bubble by the same id (see `promptHistory.ts`).
  const galleryAnchors = useMemo(() => turnAnchorIds(sessionId, turns ?? []), [sessionId, turns])
  const galleryAnchorOf = useCallback((i: number) => galleryAnchors[i], [galleryAnchors])
  const galleryFiles = useMemo(() => galleryFileCount(gallery), [gallery])
  /** LIST or GRID, remembered. A private window that refuses storage simply keeps the default. */
  const [galleryView, setGalleryView] = useState<GalleryView>(() => {
    return galleryViewStore.get()
  })
  /** WHOSE files — remembered like the view is. A private window that refuses storage keeps `all`. */
  const [galleryScope, setGalleryScope] = useState<GalleryScope>(() => {
    return galleryScopeStore.get()
  })
  const chooseGalleryScope = (v: GalleryScope) => {
    setGalleryScope(v)
    galleryScopeStore.set(v)
  }
  const chooseGalleryView = (v: GalleryView) => {
    setGalleryView(v)
    galleryViewStore.set(v)
  }
  /**
   * The skills this session can invoke, read ONCE and only when the tab is opened.
   *
   * The composer fetches the same list for its `/` picker; this is a second reader of one route,
   * not a second source. Deliberately not lifted into a shared store: the two are opened at
   * different moments and a store would fetch for a reader that never asked.
   *
   * `null` is "not read yet" and `[]` is "none", which are different sentences on screen — the same
   * distinction the rest of this panel keeps.
   */
  // Seeded from the cache so a panel reopened on this session DRAWS its list immediately. `null`
  // still means "not read yet" and is the only thing that makes a tab wait — see `asideCache.ts`.
  type SkillsAnswer = { skills: SkillEntry[]; note: string | null }
  const [skills, setSkills] = useState<SkillEntry[] | null>(
    () => asideCache.read<SkillsAnswer>(asideKey(sessionId, 'skills')).value?.skills ?? null,
  )
  const [skillsNote, setSkillsNote] = useState<string | null>(
    () => asideCache.read<SkillsAnswer>(asideKey(sessionId, 'skills')).value?.note ?? null,
  )
  const [skillQuery, setSkillQuery] = useState('')
  /** The skill being READ, and its file. `null` is the list; a name is the detail view. */
  const [openSkill, setOpenSkill] = useState<string | null>(null)
  /** How the skill's file is shown. Remembered, because it is a preference and not a per-skill one. */
  const [skillFormat, setSkillFormat] = useState<'md' | 'text'>(() => {
    return skillFormatStore.get()
  })
  const chooseSkillFormat = (v: 'md' | 'text') => {
    setSkillFormat(v)
    skillFormatStore.set(v)
  }
  const [skillBody, setSkillBody] = useState<
    { ok: true; text: string; truncated: boolean } | { ok: false; message: string } | null
  >(null)
  useEffect(() => {
    if (openSkill === null) { setSkillBody(null); return }
    let alive = true
    // A skill's own file does not change while the panel is open, and reopening the same one used
    // to re-read it from disk every time. Keyed by the skill NAME as well as the session.
    const key = asideKey(sessionId, 'skill', openSkill)
    const hit = asideCache.read<typeof skillBody>(key)
    setSkillBody(hit.value ?? null)
    if (hit.value && !hit.stale) return
    fetch(`/api/fleet/skill?id=${encodeURIComponent(sessionId)}&name=${encodeURIComponent(openSkill)}&lang=${pt ? 'pt' : 'en'}`)
      .then(r => r.json())
      .then((d: { ok?: boolean; text?: string; truncated?: boolean; message?: string }) => {
        const answer = d?.ok
          ? { ok: true as const, text: d.text ?? '', truncated: d.truncated === true }
          : { ok: false as const, message: d?.message ?? (pt ? 'Não foi possível ler.' : 'Could not read it.') }
        asideCache.write(key, answer)
        if (!alive) return
        setSkillBody(answer)
      })
      .catch(() => {
        if (alive) setSkillBody({ ok: false, message: pt ? 'Não foi possível ler.' : 'Could not read it.' })
      })
    return () => { alive = false }
  }, [openSkill, sessionId, pt])
  const skillGroups = useMemo(
    () => groupSkills(skills ?? [], skillQuery, pt ? 'pt' : 'en'),
    [skills, skillQuery, pt],
  )
  const [gridOpen, setGridOpen] = useState(false)
  /**
   * OPENING THE ASIDE ASKS EVERY TAB FOR ITS NUMBER.
   *
   * Skills, PRs, Subagents and MCPs each fetch for themselves, and each used to wait for its own
   * tab to be opened — so the bar and the grid could only draw a dash until somebody had walked
   * into all four, one at a time. Asked for directly: "abrir a sessao ja deve disparar a busca".
   *
   * THE MOUNT IS THE RIGHT MOMENT, and it is the aside's OWN open rather than the session's: this
   * component is unmounted while the panel is shut (`SessionsPage` drops it once the closing
   * animation ends), so mounting IS the panel appearing. With it shut there is no bar and no grid,
   * so a count nobody can see would be a multi-MB transcript read, a `/proc` scan and a GitHub call
   * spent on every session somebody clicks past.
   *
   * What stays lazy is the RE-READ, not the first one. A finished tab's answer cannot change, and
   * `asideCache` serves the second open of the same session for free — so this costs one request
   * per tab per session, once. Only the tab actually on screen keeps polling; see the subagents
   * effect, where the poll is scheduled against `tab` and not against this.
   */

  useEffect(() => {
    // The cached list is already on screen; this refreshes BEHIND it and only when it has aged out.
    // A fetch on every mount is the reload being fixed; never fetching would pin the list forever.
    const key = asideKey(sessionId, 'skills')
    const hit = asideCache.read<SkillsAnswer>(key)
    if (hit.value && !hit.stale) return
    let alive = true
    fetch(`/api/fleet/skills?id=${encodeURIComponent(sessionId)}&lang=${pt ? 'pt' : 'en'}`)
      .then(r => (r.ok ? r.json() : null))
      .then((d: { skills?: SkillEntry[]; reason?: string } | null) => {
        const answer: SkillsAnswer = { skills: d?.skills ?? [], note: d?.reason ?? null }
        asideCache.write(key, answer)
        if (!alive) return
        setSkills(answer.skills)
        setSkillsNote(answer.note)
      })
      .catch(() => { if (alive) setSkills(s => s ?? []) })
    return () => { alive = false }
  }, [skills, sessionId, pt])

  /** The repository's pull requests. Read when the tab opens, then cached — see `github-prs.ts`. */
  type PrAnswer = {
    pulls: { number: number; title: string; url: string; state: string; draft: boolean; review?: string; branch: string }[]
    unavailable?: string
    detail?: string
    /** The cap the server read with — see `github-prs.ts`'s `PR_LIMIT`. Never restated here. */
    limit?: number
  }
  const [prs, setPrs] = useState<PrAnswer | null>(() => asideCache.read<PrAnswer>(asideKey(sessionId, 'prs')).value ?? null)
  useEffect(() => {
    const key = asideKey(sessionId, 'prs')
    const hit = asideCache.read<PrAnswer>(key)
    if (hit.value && !hit.stale) return
    let alive = true
    fetch(`/api/fleet/prs?id=${encodeURIComponent(sessionId)}&lang=${pt ? 'pt' : 'en'}`)
      .then(r => r.json())
      .then((d: PrAnswer) => { asideCache.write(key, d); if (alive) setPrs(d) })
      .catch(() => { if (alive) setPrs(p => p ?? { pulls: [], unavailable: 'failed' }) })
    return () => { alive = false }
  }, [prs, sessionId, pt])

  const feedRef = useRef<HTMLDivElement>(null)
  /** A clock, so "3m ago" ages while the panel is open rather than freezing at its first render. */
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30000)
    return () => clearInterval(t)
  }, [])
  useEffect(() => {
    if (tab !== 'live') return
    const el = feedRef.current
    if (!el) return
    // Follow the tail only while the reader IS at the tail. Yanking the view down while somebody
    // scrolled up to read something is the worst thing a live view does — the same rule the chat
    // keeps.
    const atTail = el.scrollHeight - el.scrollTop - el.clientHeight < 80
    if (atTail || el.scrollTop === 0) el.scrollTop = el.scrollHeight
  }, [feed.length, tab])

  const created = artifacts.filter(a => a.kind === 'new').length
  /**
   * WHAT THE COUNT BESIDE IT DOES NOT COVER, and it goes HERE rather than on a tab.
   *
   * `N files · M new` is the only surviving statement of how many files this session wrote — the two
   * lists that used to carry these sentences are gone — so an unqualified count is the claim that
   * needs qualifying, and the sentence belongs against the number it is about. The header is also
   * the one piece of chrome every tab shares, which is what makes it cover the two surfaces that
   * still OPEN a file and can still come up short: the gallery's produced block, and a WROTE row in
   * the live feed whose path was dropped (it renders as plain text, with nothing else to explain
   * it).
   *
   * Order and wording are `artifactShortfall`'s, never composed here.
   */
  const shortfall = artifactShortfall({
    ...(unlistedWrites === true ? { unlisted: true } : {}),
    ...(outsideNote ? { outside: outsideNote } : {}),
    lang,
  })

  const header = (
    <header style={{
      display: 'flex', flexDirection: 'column', gap: 4, flexShrink: 0, minWidth: 0,
      padding: '10px 12px', borderBottom: '1px solid var(--border)',
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
        {/* THE TITLE TRUNCATES, THE CONTROLS NEVER MOVE (owner: "um painel cujo título é longo não
            deve empurrar os controles para fora da linha") — `minWidth: 0` on this whole row plus
            on the title span itself is what lets `text-overflow: ellipsis` engage instead of the
            span refusing to shrink below its own content width, the ordinary flexbox trap. */}
        <span style={{
          fontSize: 12, fontWeight: 700, letterSpacing: 0.3, color: 'var(--text-primary)',
          minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        }}>
          {panelTitle(activeTab, pt)}
        </span>
        {artifacts.length > 0 && (
          <span style={{ fontSize: 11, color: 'var(--text-tertiary)', flexShrink: 0 }}>
            {artifacts.length} {pt ? (artifacts.length === 1 ? 'arquivo' : 'arquivos') : (artifacts.length === 1 ? 'file' : 'files')}
            {created > 0 && ` · ${created} ${pt ? (created === 1 ? 'novo' : 'novos') : 'new'}`}
          </span>
        )}
        <span style={{ flex: 1 }} />
        {!hideCloseButton && (
          <button
            onClick={onClose}
            aria-label={pt ? 'Fechar artefatos' : 'Close artifacts'}
            title={pt ? 'Fechar o painel' : 'Close the panel'}
            style={{
              display: 'flex', width: 26, height: 26, borderRadius: 7, flexShrink: 0,
              alignItems: 'center', justifyContent: 'center', border: 'none',
              background: 'transparent', color: 'var(--text-tertiary)', cursor: 'pointer',
            }}
          >
            <PanelRightClose size={15} />
          </button>
        )}
        {/* THE PANEL'S OWN FULL-SCREEN/MINIMIZE/GEAR — see `ArtifactsAsideProps.headerControls`'s
            own header for why this used to be a second, separate (and mostly empty) row above this
            one instead of the trailing end of it. */}
        {headerControls}
      </div>
      {shortfall.map(line => (
        <p key={line} style={{
          margin: 0, fontSize: 10.5, lineHeight: 1.45, color: 'var(--text-tertiary)',
        }}>
          {line}
        </p>
      ))}
    </header>
  )


  /**
   * THE SUBAGENTS TAB — every subagent this conversation ran, running or finished.
   *
   * Fetched when the tab is opened and re-fetched only while one is still RUNNING: a finished
   * agent's numbers cannot change, and the list costs a full read of the parent transcript (that is
   * where the outcomes are recorded). All of those rules are in `lib/subagents.ts`.
   */
  useEffect(() => {
    // The tab is what asks. Nothing is fetched for a panel nobody opened onto it.
    // The cache is per KIND: the two tabs are two lists of the same directory.
    const key = asideKey(sessionId, agentKind === 'fork' ? 'forks' : 'subagents')
    const hit = asideCache.read<SubagentsState>(key)
    // The POLL re-reads the first page only: it is the newest by last activity, so it is where a
    // running agent's numbers move. Pages already asked for are merged, never replaced.
    const loaded = hit.value?.phase === 'ready' ? hit.value.rows.length : 0
    // A fresh answer with nothing RUNNING behind it cannot change; anything else is refreshed, and
    // a stale answer stays on screen while it is (`AsideRead.stale`).
    if (hit.value && !hit.stale && subagentsPollMs(hit.value) === null) return
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    // Only a tab with NOTHING to draw waits. With a cached answer on screen the refresh happens
    // behind it — a spinner over an answer we already have is the reload the cache exists to remove.
    let first = hit.value === undefined
    const read = async () => {
      if (first) setAgentsState({ phase: 'loading' })
      try {
        const res = await fetch(`/api/fleet/subagents?id=${encodeURIComponent(sessionId)}&kind=${agentKind}&limit=${Math.max(SUBAGENT_PAGE, loaded)}&lang=${pt ? 'pt' : 'en'}`)
        if (!alive) return
        if (!res.ok) {
          setAgentsState(prev => prev ?? { phase: 'failed', message: pt ? 'Não foi possível ler os subagentes.' : 'The subagents could not be read.' })
          return
        }
        const body = await res.json() as SubagentsPayload & { counts?: { agents: number; forks: number } }
        // Both counts ride every answer, so the OTHER tab's badge is right without it having been
        // opened — and the Forks tab only exists at all once this says there is one.
        if (body.counts) setAgentKinds(body.counts)
        const fresh = stampPage(subagentsStateOf(body), Date.now())
        // Merge onto what is already on screen, so a poll never drops the pages somebody loaded.
        const next: SubagentsState = fresh.phase === 'ready'
          ? { ...fresh, rows: appendPage(hit.value?.phase === 'ready' ? hit.value.rows : [], fresh.rows) }
          : fresh
        asideCache.write(key, next)
        if (!alive) return
        setAgentsState(next)
        // POLLED ONLY WHILE THE TAB IS ON SCREEN. The list costs a full read of the parent
        // transcript, and re-reading it every five seconds for a count in a corner of a bar is the
        // disk-burner `chat-tail.ts` documents, moved one panel over.
        const wait = tab === 'agents' || tab === 'forks' ? subagentsPollMs(next) : null
        if (wait !== null) timer = setTimeout(read, wait)
      } catch {
        if (alive) setAgentsState(prev => prev ?? { phase: 'failed', message: pt ? 'Não foi possível ler os subagentes.' : 'The subagents could not be read.' })
      } finally { first = false }
    }
    void read()
    return () => { alive = false; if (timer) clearTimeout(timer) }
  }, [tab, agentKind, sessionId, pt])

  /**
   * The session's DYNAMIC WORKFLOW runs.
   *
   * Fetched when the tab is opened and re-fetched only while a run is still going — a finished
   * run's numbers cannot change, and the list costs a read of the parent transcript plus every
   * agent's. Both halves are memoized server-side on their own file stamps; the rule for when to
   * ask at all is `lib/workflows.ts`.
   */
  useEffect(() => {
    const key = asideKey(sessionId, 'workflows')
    const hit = asideCache.read<WorkflowsState>(key)
    if (hit.value && !hit.stale && workflowsPollMs(hit.value) === null) return
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    // Only a tab with NOTHING to draw waits — a spinner over an answer already on screen is the
    // reload `asideCache` exists to remove.
    let first = hit.value === undefined
    const read = async () => {
      if (first) setWfState({ phase: 'loading' })
      try {
        const res = await fetch(`/api/fleet/workflows?id=${encodeURIComponent(sessionId)}&lang=${pt ? 'pt' : 'en'}`)
        if (!alive) return
        if (!res.ok) {
          setWfState(prev => prev ?? { phase: 'failed', message: pt ? 'Não foi possível ler os workflows.' : 'The workflows could not be read.' })
          return
        }
        const next = workflowsStateOf(await res.json() as WorkflowsPayload)
        asideCache.write(key, next)
        if (!alive) return
        setWfState(next)
        const wait = tab === 'workflows' ? workflowsPollMs(next) : null
        if (wait !== null) timer = setTimeout(read, wait)
      } catch {
        if (alive) setWfState(prev => prev ?? { phase: 'failed', message: pt ? 'Não foi possível ler os workflows.' : 'The workflows could not be read.' })
      } finally { first = false }
    }
    void read()
    return () => { alive = false; if (timer) clearTimeout(timer) }
  }, [tab, sessionId, pt])

  /**
   * A different session is a different fleet of subagents — but it may be one this panel already
   * read. Re-SEED from the cache rather than blanking: a hit here is the difference between coming
   * back to an answer and coming back to a spinner, which is the whole point of `asideCache`.
   */
  useEffect(() => {
    setAgentsState(asideCache.read<SubagentsState>(asideKey(sessionId, 'subagents')).value ?? null)
    setOpenAgent(null)
    setWfState(asideCache.read<WorkflowsState>(asideKey(sessionId, 'workflows')).value ?? null)
    setOpenRun(null)
    setMcp(asideCache.read<McpListPayload>(asideKey(sessionId, 'mcps', mcpKeyPart)).value ?? null)
    setMcpError(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, cwd])

  /** Loading the NEXT page — its own flag, so the button spins without the list going blank. */
  const [agentsMore, setAgentsMore] = useState(false)
  const loadMoreAgents = async () => {
    const st = agentsState
    if (st?.phase !== 'ready' || agentsMore) return
    setAgentsMore(true)
    try {
      const res = await fetch(
        `/api/fleet/subagents?id=${encodeURIComponent(sessionId)}&offset=${st.rows.length}&limit=${SUBAGENT_PAGE}&lang=${pt ? 'pt' : 'en'}`,
      )
      if (!res.ok) return
      const page = stampPage(subagentsStateOf(await res.json() as SubagentsPayload), Date.now())
      if (page.phase !== 'ready') return
      const next: SubagentsState = { ...page, rows: appendPage(st.rows, page.rows) }
      asideCache.write(asideKey(sessionId, 'subagents'), next)
      setAgentsState(next)
    } catch { /* the list stays as it is; the button can be pressed again */ }
    finally { setAgentsMore(false) }
  }


  /** A run somebody is WATCHING opens by itself — that is what the tab polls for. Once. */
  useEffect(() => {
    if (wfState?.phase !== 'ready') return
    const live = wfState.rows.find(r => runOpensByDefault(r) && !autoOpened.current.has(r.runId))
    if (!live) return
    autoOpened.current.add(live.runId)
    setOpenRun(prev => prev ?? live.runId)
  }, [wfState])

  const workflowsBody = (): React.ReactNode => {
    const st = wfState
    if (st === null || st.phase === 'loading') {
      return <Note icon={<AgentisticsLoader />} text={pt
        ? 'Lendo os workflows desta conversa… isso abre a transcrição de cada agente.'
        : 'Reading this conversation’s workflows… this opens each agent’s transcript.'} />
    }
    // FOUR SENTENCES, never one shared empty box: the harness runs none, the read failed, this
    // conversation launched none, or here they are.
    if (st.phase === 'unsupported') return <Note icon={<Workflow size={16} />} text={st.message} />
    if (st.phase === 'failed') return <Note text={st.message} />
    if (st.rows.length === 0) {
      return <Note icon={<Workflow size={16} />} text={pt
        ? 'Esta conversa não lançou nenhum Dynamic Workflow.'
        : 'This conversation has not launched a Dynamic Workflow.'} />
    }
    return (
      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '6px 6px 10px' }}>
        {st.rows.map(r => (
          <WorkflowCard
            key={r.runId} sessionId={sessionId} row={r} pt={pt} now={now}
            open={openRun === r.runId}
            onToggle={() => setOpenRun(openRun === r.runId ? null : r.runId)}
          />
        ))}
      </div>
    )
  }

  const consumedAgentAsk = useRef<number | undefined>(undefined)
  // A background-task note carries the tool-use / task id it answers: open that agent directly.
  useEffect(() => {
    const ref = focusRequest?.ref
    if (ref === undefined || focusRequest?.consumed || agentsState === null || agentsState.phase !== 'ready') return
    // Consume the request once: later polls (and "back to the list") must not re-open the agent.
    if (!isFreshFocusAsk(consumedAgentAsk.current, askedAt)) return
    const hit = agentsState.rows.find(r => r.agentId === ref || r.toolUseId === ref)
    if (hit) { consumedAgentAsk.current = askedAt; if (askedAt !== undefined) consumePanelFocusRequest(askedAt); setOpenAgent(hit) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askedAt, agentsState])

  const agentsBody = (): React.ReactNode => {
    // One open agent replaces the list, exactly as an open FILE does — 440px cannot hold a list and
    // a conversation side by side.
    if (openAgent) {
      const listed = agentsState?.phase === 'ready'
        ? listedObservation(agentsState.rows.find(r => r.agentId === openAgent.agentId))
        : undefined
      return (
        <SubagentActivity
          sessionId={sessionId} row={openAgent} pt={pt} now={now} {...(state ? { state } : {})}
          {...(listed ? { listed } : {})}
          onBack={() => setOpenAgent(null)}
        />
      )
    }
    const st = agentsState
    if (st === null || st.phase === 'loading') {
      return <Note icon={<AgentisticsLoader />} text={pt
        ? 'Lendo os subagentes desta conversa… isso lê a transcrição de cada um.'
        : 'Reading this conversation’s subagents… this opens each one’s transcript.'} />
    }
    // FOUR SENTENCES, and never one shared empty box: the harness cannot report them, the read
    // failed, this conversation ran/branched none, or here they are. The EMPTY sentence is the one
    // place `agentKind` still matters once forks got their own rail panel: a fork is not something
    // that was DELEGATED (module header: "nothing dispatched it, it is claimed by no tool_use"), so
    // reusing the subagent wording on an empty Forks panel would misname what is missing.
    if (st.phase === 'unsupported') return <Note icon={<Bot size={16} />} text={st.message} />
    if (st.phase === 'failed') return <Note text={st.message} />
    if (st.rows.length === 0) {
      return <Note icon={<Bot size={16} />} text={agentKind === 'fork'
        ? (pt ? 'Nenhuma conversa foi ramificada a partir desta.' : 'No conversation has been forked from this one.')
        : (pt ? 'Esta conversa não delegou nada a um subagente.' : 'This conversation has not delegated anything to a subagent.')} />
    }
    return (
      <div data-testid="agents-list" style={{ flex: 1, minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', padding: '6px 6px 10px', ...(pulse ? { outline: '2px solid var(--anthropic-orange)', outlineOffset: -2, borderRadius: 8 } : {}) }}>
        {/* A PAGE SAYS IT IS A PAGE. Newest first, by each agent's last activity. */}
        {st.total > st.rows.length && (
          <p style={{ margin: '0 8px 6px', fontSize: 10, lineHeight: 1.5, color: 'var(--text-tertiary)' }}>
            {pt
              ? `Mostrando os ${st.rows.length} mais recentes de ${st.total}.`
              : `Showing the ${st.rows.length} most recent of ${st.total}.`}
          </p>
        )}
        {st.rows.map(r => (
          <SubagentCard key={r.agentId} row={r} pt={pt} now={now} onOpen={() => setOpenAgent(r)} />
        ))}
        {st.hasMore && (
          <button
            onClick={() => void loadMoreAgents()}
            disabled={agentsMore}
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 6, width: '100%', justifyContent: 'center',
              minHeight: isMobile ? 44 : 30, borderRadius: 8, marginTop: 2, fontFamily: 'inherit',
              fontSize: 11.5, fontWeight: 600, cursor: agentsMore ? 'default' : 'pointer',
              border: '1px dashed var(--border)', background: 'transparent', color: 'var(--text-secondary)',
            }}
          >
            {agentsMore ? <AgentisticsLoader size={13} /> : null}
            {agentsMore
              ? (pt ? 'Lendo mais…' : 'Reading more…')
              : (pt ? `Carregar mais ${Math.min(SUBAGENT_PAGE, st.total - st.rows.length)}` : `Load ${Math.min(SUBAGENT_PAGE, st.total - st.rows.length)} more`)}
          </button>
        )}
      </div>
    )
  }

  /**
   * THE MCP TAB — what this machine has configured, what is actually running, and the two writes.
   *
   * Re-read on `mcpNonce`, which a write bumps: the list after an install must be the list the
   * harness's own command produced, not the one this panel guessed it would produce.
   */
  useEffect(() => {
    // The DIRECTORY is part of the key: the `local` and `project` scopes are read against it, so
    // two sessions in different repositories have genuinely different answers.
    const key = asideKey(sessionId, 'mcps', mcpKeyPart)
    const hit = asideCache.read<McpListPayload>(key)
    // Never skipped on a fresh hit alone: a running MCP server can stop between two openings, and
    // `mcpNonce` — bumped by a write — must always re-read. The TTL is what bounds it.
    if (hit.value && !hit.stale && mcpNonce === 0) return
    let alive = true
    const read = async () => {
      try {
        const q = new URLSearchParams({
          ...(cwd ? { projectPath: cwd } : {}), ...(assistant !== 'claude' ? { harness: assistant } : {}),
        }).toString()
        const res = await fetch(`/api/mcp/servers${q ? `?${q}` : ''}`)
        if (!alive) return
        if (!res.ok) {
          // 403 is the exposure profile refusing host power, and it is a different fact from a
          // machine with no MCPs — the same rule the live-sessions panel keeps.
          setMcpError(res.status === 403
            ? (pt ? 'Este perfil de exposição não permite ler nem mudar a configuração de MCP desta máquina.'
              : 'This exposure profile does not allow reading or changing this machine’s MCP configuration.')
            : (pt ? 'Não foi possível ler os MCPs.' : 'The MCP servers could not be read.'))
          return
        }
        setMcpError(null)
        const payload = await res.json() as McpListPayload
        asideCache.write(key, payload)
        if (alive) setMcp(payload)
      } catch {
        if (alive) setMcpError(pt ? 'Não foi possível ler os MCPs.' : 'The MCP servers could not be read.')
      }
    }
    void read()
    return () => { alive = false }
  }, [sessionId, cwd, assistant, mcpKeyPart, pt, mcpNonce])

  const mcpBody = (): React.ReactNode => (
    <McpTab
      lang={lang}
      list={mcp}
      error={mcpError}
      assistant={assistant}
      {...(cwd ? { cwd } : {})}
      onChanged={() => setMcpNonce(n => n + 1)}
    />
  )

  const liveBody = (): React.ReactNode => {
    if (feed.length === 0) {
      return <Note text={pt
        ? 'Nada aconteceu nesta conversa ainda.'
        : 'Nothing has happened in this conversation yet.'} />
    }
    return (
      <div ref={feedRef} style={{ flex: 1, minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', padding: '6px 6px 10px' }}>
        {/* THE DIRECTION, said rather than inferred. A reader arriving at a scrolled list cannot
            tell which end is the newest, and asked exactly that. It sits at the TOP because that is
            the end somebody scrolls away from — the bottom explains itself by being where the view
            lands. */}
        <p style={{
          margin: '0 8px 6px', fontSize: 10, lineHeight: 1.5, color: 'var(--text-tertiary)',
          borderBottom: '1px solid var(--border-subtle)', paddingBottom: 6,
        }}>
          {pt
            ? 'Mais antigo em cima · o mais recente fica embaixo, e a view acompanha.'
            : 'Oldest at the top · the newest stays at the bottom, and the view follows it.'}
        </p>
        {feed.map((e, i) => (
          <EventRow
            key={i} e={e} pt={pt} now={now} sessionId={sessionId}
            // THE ROW THE STRIP ASKED FOR. `EventRow` has answered `focused` since it was written —
            // it opens itself, scrolls into view and flashes — and nothing ever passed it, so
            // `openArtifacts('live', hint.ref)` landed at the top of a feed to be searched. The
            // state was computed and faded on a timer the whole time; only this line was missing.
            focused={e.ref !== undefined && isFocusedRow(e.ref, focusStep)}
            // A WROTE row is a link to the file it names — the last reader of `ArtifactDoc` now that
            // the Files and Docs tabs are gone. Only when the file is still on disk: the feed shows
            // every write the transcript recorded, and offering to open a deleted one would be a row
            // whose only outcome is a refusal.
            {...(openFromFeed(e.text) ? { onOpen: () => openFromFeed(e.text)!() } : {})}
            {...(e.kind === 'wrote'
              ? { status: writeStatus(e.text, new Set(artifacts.map(a => a.path))) }
              : {})}
          />
        ))}
      </div>
    )
  }

  /**
   * Clicking a written path in the feed opens the FILE, as a document over this region.
   *
   * It used to switch to the Files tab first; with that tab gone it opens `ArtifactDoc` directly, and
   * it is the only remaining caller of it. `open` replaces this panel's whole chrome, which is
   * harmless now that the Studio is not something this panel can tear down at all — it is its own
   * panel, mounted by `StudioHost` wherever `panelSlots.ts` places it.
   *
   * Returns null when the path is no longer on disk, and the row is then plain text rather than a
   * dead link: the feed records every write the transcript saw, and a link whose only outcome is a
   * refusal is the control-that-reads-as-broken this codebase argues against everywhere else.
   */
  const openFromFeed = (path: string): (() => void) | null => {
    const hit = artifacts.find(a => a.path === path)
    if (!hit) return null
    return () => setOpen(hit)
  }

  /**
   * The SKILLS this session can invoke.
   *
   * A reference list, not a launcher: invoking one is typing `/name`, which the composer's own
   * picker already does with the draft in front of you. Putting a run button here would be a second
   * way to send something into a session, and the two would disagree the first time one of them
   * learned about arguments.
   *
   * THREE STATES, three sentences: not read yet, none installed, and the host's own reason when it
   * has one (a harness that has no skills at all says so through the route).
   */
  const skillsBody = () => {
    // THE DETAIL IS A SCREEN, not a modal: the panel is already a narrow column, and a dialog over
    // a column that width covers the thing it is about. `esc` and a back row return to the list.
    if (openSkill !== null) {
      const sk = (skills ?? []).find(x => x.name === openSkill)
      return (
        <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 }}>
          <div style={{
            display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0,
            padding: '8px 12px', borderBottom: '1px solid var(--border-subtle)',
          }}>
            <button
              onClick={() => setOpenSkill(null)}
              style={{
                display: 'flex', alignItems: 'center', gap: 5, minHeight: 28, padding: '0 8px',
                borderRadius: 7, border: '1px solid var(--border-subtle)', background: 'transparent',
                color: 'var(--text-secondary)', fontFamily: 'inherit', fontSize: 11.5, cursor: 'pointer',
              }}
            >
              <ChevronLeft size={13} />{pt ? 'Skills' : 'Skills'}
            </button>
            <span style={{
              minWidth: 0, flex: 1, fontSize: 12, fontWeight: 650, color: 'var(--text-primary)',
              fontFamily: 'var(--font-mono, ui-monospace, monospace)',
              overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
            }}>/{openSkill}</span>
            {/* INVOKE puts the line in the composer; it never sends. What reaches a session is
                what the person pressed enter on — see `composerStore.ts`. */}
            <button data-agx-write
              onClick={() => requestDraft(sessionId, skillInvocation({ name: openSkill, description: '' }))}
              title={pt ? 'Coloca /nome na caixa de mensagem' : 'Puts /name in the message box'}
              style={{
                display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0,
                minHeight: 28, padding: '0 10px', borderRadius: 7, cursor: 'pointer',
                border: '1px solid var(--anthropic-orange)',
                background: 'var(--anthropic-orange-dim)', color: 'var(--anthropic-orange)',
                fontFamily: 'inherit', fontSize: 11.5, fontWeight: 650,
              }}
            >
              <Sparkles size={12} />{pt ? 'Usar esta skill' : 'Use this skill'}
            </button>
          </div>
          <div style={{ padding: '10px 12px', overflowY: 'auto', overscrollBehavior: 'contain', minHeight: 0, flex: 1 }}>
            {sk?.description && (
              <p style={{ margin: '0 0 10px', fontSize: 11.5, lineHeight: 1.55, color: 'var(--text-secondary)' }}>
                {sk.description}
              </p>
            )}
            {skillBody === null ? (
              <Note icon={<Loader size={13} className="ag-working-spin" />}
                text={pt ? 'Lendo a skill…' : 'Reading the skill…'} />
            ) : !skillBody.ok ? (
              <Note text={skillBody.message} />
            ) : (
              <>
                {/* TWO READINGS OF ONE FILE, and both are wanted: a SKILL.md is written to be read
                    (headings, lists, tables) and is also a file whose exact bytes matter when you
                    are about to run it. Formatted by default, source one click away, and the
                    choice is remembered. */}
                <div role="tablist" style={{
                  display: 'flex', gap: 2, padding: 2, marginBottom: 8, borderRadius: 8,
                  background: 'var(--bg-base)', border: '1px solid var(--border-subtle)',
                  width: 'fit-content',
                }}>
                  {([['md', pt ? 'Formatado' : 'Formatted'], ['text', pt ? 'Texto' : 'Text']] as const)
                    .map(([id, label]) => (
                      <button className="ag-tap"
                        key={id}
                        role="tab"
                        aria-selected={skillFormat === id}
                        onClick={() => chooseSkillFormat(id)}
                        style={{
                          minHeight: 24, padding: '0 10px', borderRadius: 6,
                          border: 'none', cursor: 'pointer', fontFamily: 'inherit', fontSize: 11,
                          background: skillFormat === id ? 'var(--bg-elevated)' : 'transparent',
                          color: skillFormat === id ? 'var(--anthropic-orange)' : 'var(--text-tertiary)',
                          fontWeight: skillFormat === id ? 650 : 400,
                        }}
                      >{label}</button>
                    ))}
                </div>
                {skillFormat === 'md' ? (
                  <div className="ag-chat-md" style={{
                    fontSize: 12, lineHeight: 1.6, color: 'var(--text-secondary)',
                    overflowWrap: 'anywhere',
                  }}>
                    {/* The FRONTMATTER is not prose and markdown does not know that: rendered, its
                        `---` becomes a rule and `name:`/`description:` become a paragraph that
                        reads like the skill's first sentence. It is shown as the header it is. */}
                    {(() => {
                      const { front, body } = splitFrontmatter(skillBody.text)
                      return (
                        <>
                          {front !== '' && (
                            <pre style={{
                              margin: '0 0 10px', padding: '8px 10px', borderRadius: 8,
                              background: 'var(--bg-base)', border: '1px solid var(--border-subtle)',
                              fontFamily: 'var(--font-mono, ui-monospace, monospace)',
                              fontSize: 10.5, lineHeight: 1.55, color: 'var(--text-tertiary)',
                              whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
                            }}>{front}</pre>
                          )}
                          <ReactMarkdown remarkPlugins={[remarkGfm]}>{body}</ReactMarkdown>
                        </>
                      )
                    })()}
                  </div>
                ) : (
                  <pre style={{
                    margin: 0, padding: '10px 12px', borderRadius: 9, overflowX: 'auto',
                    background: 'var(--bg-base)', border: '1px solid var(--border-subtle)',
                    fontFamily: 'var(--font-mono, ui-monospace, monospace)',
                    fontSize: 11, lineHeight: 1.6, color: 'var(--text-secondary)',
                    whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
                  }}>{skillBody.text}</pre>
                )}
                {skillBody.truncated && (
                  <p style={{ margin: '8px 0 0', fontSize: 11, color: 'var(--text-tertiary)' }}>
                    {pt
                      ? 'Mostrando só o começo — o arquivo é grande.'
                      : 'Showing the beginning only — the file is large.'}
                  </p>
                )}
              </>
            )}
          </div>
        </div>
      )
    }

    return (
      <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 }}>
        {skills !== null && skills.length > 0 && (
          <div style={{ padding: '8px 12px', flexShrink: 0 }}>
            <input
              value={skillQuery}
              onChange={e => setSkillQuery(e.target.value)}
              placeholder={pt ? 'Buscar skill…' : 'Search skills…'}
              aria-label={pt ? 'Buscar skill' : 'Search skills'}
              style={{
                width: '100%', boxSizing: 'border-box', minHeight: 30, padding: '0 10px',
                borderRadius: 8, border: '1px solid var(--border-subtle)',
                background: 'var(--bg-base)', color: 'var(--text-primary)',
                fontFamily: 'inherit',
                // 16px on a phone or iOS Safari zooms the viewport — the repo's own rule.
                fontSize: isMobile ? 16 : 12,
              }}
            />
          </div>
        )}
        <div style={{ padding: '0 12px 10px', overflowY: 'auto', overscrollBehavior: 'contain', minHeight: 0, flex: 1 }}>
          {skills === null ? (
            <Note text={pt ? 'Lendo as skills desta sessão…' : 'Reading this session’s skills…'} />
          ) : skills.length === 0 ? (
            <Note text={skillsNote ?? (pt
              ? 'Nenhuma skill instalada para esta sessão.'
              : 'No skills installed for this session.')} />
          ) : countSkills(skillGroups) === 0 ? (
            // The list is not empty — the SEARCH emptied it, and those are different sentences.
            <Note text={pt
              ? `Nenhuma skill encontrada para “${skillQuery.trim()}”.`
              : `No skill matches “${skillQuery.trim()}”.`} />
          ) : (
            <>
              {skillsNote && (
                <p style={{ margin: '0 0 8px', fontSize: 11, lineHeight: 1.5, color: 'var(--text-tertiary)' }}>
                  {skillsNote}
                </p>
              )}
              {/*
                * A REFERENCE NO ROW CARRIES IS SAID, never swallowed. The chip promised to show
                * which skill was used; a tab that opens and highlights nothing is indistinguishable
                * from a button that did not work. It happens for real — a skill loaded from a
                * directory this machine no longer lists, or a list that has not arrived yet.
                */}
              {focusStep !== undefined && !rowsCarry(skills.map(sk => sk.name), focusStep) && (
                <p style={{
                  margin: '0 0 8px', padding: '7px 10px', borderRadius: 8, fontSize: 11,
                  lineHeight: 1.5, color: 'var(--text-secondary)',
                  background: 'var(--bg-elevated)', border: '1px solid var(--border-subtle)',
                }}>
                  {focusMissNotice(focusStep, pt)}
                </p>
              )}
              {skillGroups.map(group => (
                <Band key={group.key || '_own'} label={`${group.label} · ${group.skills.length}`}>
                  {group.skills.map(sk => (
                    <SkillButton
                      key={sk.name} sk={sk} label={shortName(sk)}
                      focused={isFocusedRow(sk.name, focusStep)}
                      onOpen={() => setOpenSkill(sk.name)}
                    />
                  ))}
                </Band>
              ))}
            </>
          )}
        </div>
      </div>
    )
  }

  /**
   * The repository's pull requests.
   *
   * A READ, and it says so by having no verb: this product runs assistants that open and merge PRs
   * when a person asks them to, and a merge button here would be a different feature with a
   * different consent question. Every row is a link out.
   *
   * The four absences are four sentences — `gh` missing, `gh` not logged in, no GitHub repository
   * here, and it ran and failed. A single "no pull requests" would send a reader to fix the wrong
   * thing, and three of them are not about pull requests at all.
   */
  const PR_ABSENT: Record<string, { pt: string; en: string }> = {
    'no-gh': {
      pt: 'O GitHub CLI (gh) não está instalado nesta máquina — é ele que lê os PRs.',
      en: 'The GitHub CLI (gh) is not installed on this machine — it is what reads the PRs.',
    },
    'no-auth': {
      pt: 'O gh está instalado e não autenticado. Rode `gh auth login` no terminal.',
      en: 'gh is installed and not authenticated. Run `gh auth login` in a terminal.',
    },
    'no-repo': {
      pt: 'A pasta desta sessão não é um repositório do GitHub.',
      en: 'This session’s folder is not a GitHub repository.',
    },
    failed: {
      pt: 'O gh respondeu com erro.',
      en: 'gh answered with an error.',
    },
  }

  /**
   * THIS SESSION'S FULL METRICS — the same two panels the dashboard's dialog draws.
   *
   * It reads the STORE's record for the conversation, not the transcript, which is why it is
   * offered even when the conversation itself cannot be read: those are different sources, and a
   * harness that refuses one has not refused the other. The head loses its own "Session details"
   * title (`title={false}`) — the tab that was pressed to get here already said it.
   */
  const metricsBody = () => (
    <div style={{ overflowY: 'auto', overscrollBehavior: 'contain', minHeight: 0, flex: 1 }}>
      {metrics && (
        <>
          <div style={{ padding: '12px 14px 0' }}>
            <SessionDrilldownHead session={metrics.session} lang={metrics.lang} title={false} />
          </div>
          {limitsCard && (
            <section data-metrics-limits style={{ margin: '12px 14px 0', padding: '8px 10px 10px', border: '1px solid var(--border)', background: 'var(--bg-card)', borderRadius: 12 }}>
              <span style={{ display: 'block', padding: '4px 0 6px', fontSize: 11, letterSpacing: '.08em', textTransform: 'uppercase', fontWeight: 700, color: 'var(--text-tertiary)' }}>
                {pt ? 'Limites de uso' : 'Usage limits'}
              </span>
              <SessionLimitsCard sessionId={sessionId} lang={pt ? 'pt' : 'en'} onSwitched={limitsCard.onSwitched} onOpenAll={limitsCard.onOpenAll} />
            </section>
          )}
          <SessionDrilldownBody {...metrics} />
        </>
      )}
    </div>
  )

  const prsBody = () => (
    <div style={{ padding: '10px 12px', overflowY: 'auto', overscrollBehavior: 'contain', minHeight: 0, flex: 1 }}>
      {prs === null ? (
        <Note icon={<Loader size={13} className="ag-working-spin" />}
          text={pt ? 'Lendo os pull requests…' : 'Reading the pull requests…'} />
      ) : prs.unavailable ? (
        <Note text={[
          (PR_ABSENT[prs.unavailable] ?? PR_ABSENT.failed!)[pt ? 'pt' : 'en'],
          prs.detail ?? '',
        ].filter(Boolean).join(' ')} />
      ) : prs.pulls.length === 0 ? (
        <Note text={pt ? 'Nenhum pull request neste repositório.' : 'No pull requests in this repository.'} />
      ) : (
        <>
          <p style={{
            margin: '0 0 8px', fontSize: 10.5, lineHeight: 1.45, color: 'var(--text-tertiary)',
          }}>{prCaption({ shown: prs.pulls.length, limit: prs.limit, lang: pt ? 'pt' : 'en' })}</p>
          {prs.pulls.map(pr => (
          <a
            key={pr.number}
            href={pr.url}
            target="_blank"
            rel="noreferrer noopener"
            style={{
              display: 'block', padding: '8px 10px', marginBottom: 6, borderRadius: 9,
              background: 'var(--bg-elevated)', border: '1px solid var(--border-subtle)',
              textDecoration: 'none', color: 'inherit',
            }}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 3 }}>
              <PrState state={pr.state} draft={pr.draft} pt={pt} />
              {pr.review && <PrReview review={pr.review} pt={pt} />}
              <span style={{ marginLeft: 'auto', fontSize: 10.5, color: 'var(--text-tertiary)' }}>
                #{pr.number}
              </span>
              <ExternalLink size={11} style={{ flexShrink: 0, color: 'var(--text-tertiary)' }} />
            </span>
            <span style={{
              display: 'block', fontSize: 12, lineHeight: 1.45, color: 'var(--text-primary)',
            }}>{pr.title}</span>
            {pr.branch && (
              <span style={{
                display: 'block', marginTop: 3, fontSize: 10.5, color: 'var(--text-tertiary)',
                fontFamily: 'var(--font-mono, ui-monospace, monospace)',
                overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
              }}>{pr.branch}</span>
            )}
          </a>
          ))}
        </>
      )}
    </div>
  )

  /**
   * The gallery, or the reason it is not showing one.
   *
   * "The conversation has not loaded" and "nothing was ever sent" are different facts and get
   * different sentences — the same rule the other three tabs follow. The empty one is `GalleryTab`'s
   * own, because it is a statement about the gallery rather than about this panel.
   */
  const galleryBody = (): React.ReactNode => {
    if (loading && (turns?.length ?? 0) === 0) {
      return (
        <Note icon={<Loader size={13} className="ag-working-spin" />}
          text={pt ? 'Lendo a conversa…' : 'Reading the conversation…'} />
      )
    }
    return (
      <>
        {/*
         * A REFERENCE NO ROW CARRIES IS SAID, never swallowed — the same rule the skills tab
         * follows. It happens for real: a "the assistant viewed an image" chip whose companion
         * chain could not be traced carries no reference at all (see `viewed-image.ts`), so its
         * click opens the Gallery with nothing to point at.
         */}
        {focusStep !== undefined && !rowsCarry(gallery.flatMap(g => g.files.map(f => f.path)), focusStep) && (
          <p style={{
            margin: 0, padding: '7px 10px', flexShrink: 0,
            fontSize: 11, lineHeight: 1.5, color: 'var(--text-secondary)',
            background: 'var(--bg-elevated)', borderBottom: '1px solid var(--border-subtle)',
          }}>
            {focusMissNotice(focusStep, pt)}
          </p>
        )}
        <GalleryTab
          sessionId={sessionId}
          groups={gallery}
          lang={lang}
          view={galleryView}
          onViewChange={chooseGalleryView}
          scope={galleryScope}
          onScopeChange={chooseGalleryScope}
          {...(focusStep !== undefined ? { focusStep } : {})}
          {...(older ? { older } : {})}
          anchorOf={galleryAnchorOf}
        />
      </>
    )
  }

  return (
    // The Studio no longer lives inside this box at all — it is `StudioHost`'s own persistent DOM
    // node, physically appended into whichever slot's box currently shows it (`lib/panelSlots.ts`,
    // `StudioHost.tsx`). This component is `contents` alone now, so nothing here needs to survive a
    // move it no longer participates in.
    <div style={{
      display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, minWidth: 0,
    }}>
      {open ? (
        <ArtifactDoc sessionId={sessionId} artifact={open} lang={lang} onBack={() => setOpen(null)} />
      ) : (
        <>
          {header}
          {/* NO TAB STRIP HERE ANY MORE — the rail (or the bottom band's own tab, or the mobile
              switcher) is what selects `activeTab` now; this mount only ever draws ITS OWN tab's
              body. See `ArtifactsAsideProps.activeTab`'s own doc comment. */}
          {/* The TASKS tab outranks the refusal: it is about the board, not about reading this
              conversation, so a session whose transcript cannot be read can still be filed. */}
          <div style={{
            flex: 1, minHeight: 0, minWidth: 0, display: 'flex', flexDirection: 'column',
          }}>
          {tab === 'calendar' ? (
            <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}><DeliveryCalendar lang={lang} embedded /></div>
          ) : tab === 'livedelivery' ? (
            <div style={{ flex: 1, minHeight: 0, overflow: 'auto' }}><LiveDelivery lang={lang} compact /></div>
          ) : tab === 'tasks' && session ? (
            <div style={{ overflowY: 'auto', minHeight: 0 }}>
              <SessionTasksTab
                session={session}
                lang={lang}
                {...(onOpenTask ? { onOpenTask } : {})}
                {...(onTaskChanged ? { onChanged: onTaskChanged } : {})}
              />
            </div>
          ) : tab === 'metrics' && metrics ? metricsBody()
            /* Like the tasks tab, and for the same reason: these figures come from the STORE, not
               from the transcript, so a conversation this panel cannot READ still has metrics. */
            /* THE STORE HAS NO RECORD OF THIS CONVERSATION — post-rail, the Métricas panel is
               reachable from the rail for EVERY session, not only the ones the old strip entry used
               to hide it for (`ArtifactsAsideProps.metrics`'s own doc comment: "ABSENT means the
               store has no record of this conversation yet, and then there is NO TAB"). There is
               still a tab now — the rail put one there — so the panel has to say WHY it has nothing,
               rather than the blank region a reader got here before this branch existed. */
            /* SEARCH reads the transcript ITSELF, on the server, and states the chat's refusal on its
               own when there is one — so it answers before the refusal arm, which would otherwise
               hide the field on a native session whose chat this panel is never handed. */
            : tab === 'search' ? (
              <ChatSearchTab
                sessionId={sessionId} lang={lang}
                {...(session?.harness ? { harness: session.harness } : {})}
                {...(isMobile ? { onHandedToChat: onHandedToChat ?? onClose } : {})}
              />
            )
            : tab === 'metrics' ? <Note icon={<BarChart3 size={16} />} text={pt
              ? 'O banco ainda não tem registro desta conversa — as métricas aparecem depois que a sessão termina de ser processada.'
              : 'The store has no record of this conversation yet — metrics appear once the session has finished being processed.'} />
            /* THE REFUSAL outranks every remaining tab: there is no feed, gallery or list to be
               empty when the conversation cannot be read at all. */
            : unavailable ? <Note text={unavailable} />
            : tab === 'live' ? liveBody()
            : tab === 'gallery' ? galleryBody()
            : tab === 'skills' ? skillsBody()
            : tab === 'agents' || tab === 'forks' ? agentsBody()
            : tab === 'workflows' ? workflowsBody()
            : tab === 'mcps' ? mcpBody()
            : tab === 'prs' ? prsBody()
            /* UNREACHABLE, and deliberately `null` rather than an invented sentence. Every `TabId`
               above now has a real arm — `tasks` alone still carries a condition (it needs a
               `session` prop, which every caller in this codebase always supplies), so this is a
               defensive floor rather than a reachable gap. A sentence here would be copy nobody can
               ever read. */
            : null}
          </div>
        </>
      )}
    </div>
  )
}

function Band({ label, children }: { label?: string; children: React.ReactNode }) {
  return (
    <div style={{ marginBottom: 8 }}>
      {label && (
        <p style={{
          margin: '4px 6px 4px', fontSize: 9.5, fontWeight: 700, letterSpacing: 0.5,
          textTransform: 'uppercase', color: 'var(--text-tertiary)',
        }}>{label}</p>
      )}
      {children}
    </div>
  )
}

/**
 * One line of the live feed.
 *
 * The KIND leads, as a glyph and a colour, because "read a file" and "ran a command" are different
 * events and a grey list of strings is a log rather than a view. The text is monospaced for the
 * three kinds that carry a path or a command — those are read character by character — and left in
 * the reading face for the two that carry prose.
 */
/**
 * ONE STEP, opened.
 *
 * `local` needs nothing (the text is already in the payload — `stepOpenable`'s rule 2); `remote`
 * asks `/api/fleet/step`, and asks AGAIN only while the server says the step is still running,
 * which is the whole of "expanding in real time". Every rule here is in `lib/stepDetail.ts`.
 */
function useStepDetail(
  sessionId: string, e: LiveEvent, open: boolean, pt: boolean, agentId?: string,
): StepState | null {
  const kind = stepOpenable(e)
  const [state, setState] = useState<StepState | null>(null)

  useEffect(() => {
    if (!open || kind === null) { setState(null); return }
    if (kind === 'local') { setState({ phase: 'local', text: e.full ?? '' }); return }

    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    // The FIRST read shows a spinner; every later one replaces the content in place, so a running
    // step's pane does not blink back to "loading" twice a second while somebody is reading it.
    let first = true

    const read = async () => {
      if (first) setState({ phase: 'loading' })
      try {
        const res = await fetch(stepUrl(sessionId, e.ref!, pt ? 'pt' : 'en', agentId))
        if (!alive) return
        if (!res.ok) {
          setState({ phase: 'failed', message: pt ? 'Não foi possível abrir este passo.' : 'This step could not be opened.' })
          return
        }
        const body = await res.json() as StepPayload
        if (!alive) return
        const next: StepState = body.ok ? { phase: 'ready', step: body } : { phase: 'failed', message: body.message }
        setState(next)
        const wait = stepPollMs(next)
        if (wait !== null) timer = setTimeout(read, wait)
      } catch {
        if (alive) setState({ phase: 'failed', message: pt ? 'Não foi possível abrir este passo.' : 'This step could not be opened.' })
      } finally {
        first = false
      }
    }
    void read()
    return () => { alive = false; if (timer) clearTimeout(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, kind, sessionId, e.ref, e.full, pt, agentId])

  return state
}

/** A block of the session's own bytes — a command, its output, a written file. Scrolls itself. */
function StepBlock({ label, text, tone }: { label: string; text: string; tone?: 'error' }) {
  return (
    <div style={{ minWidth: 0 }}>
      <div style={{
        fontSize: 9, fontWeight: 700, letterSpacing: 0.4, textTransform: 'uppercase',
        color: tone === 'error' ? '#ef4444' : 'var(--text-tertiary)', marginBottom: 3,
      }}>{label}</div>
      {/* Wide output scrolls INSIDE its own box; the panel body must never scroll sideways. */}
      <pre style={{
        margin: 0, padding: '6px 8px', borderRadius: 6, maxHeight: 260, overflow: 'auto',
        background: 'var(--bg-elevated)', border: '1px solid var(--border-subtle)',
        fontFamily: 'var(--font-mono, ui-monospace, monospace)', fontSize: 10.5, lineHeight: 1.5,
        color: 'var(--text-secondary)', whiteSpace: 'pre', tabSize: 2,
      }}>{text}</pre>
    </div>
  )
}

/**
 * ONE SKILL, and the row a note's chip can point AT.
 *
 * A component rather than the inline `<button>` it replaced, for one reason: a row that scrolls
 * itself into view needs a ref and an effect, and neither can live inside a `.map`. The behaviour is
 * `EventRow`'s, deliberately — same flash (`ROW_FLASH`), same `scrollIntoView`, because "the one you
 * asked for" must not look like two different things in two tabs of one panel.
 */
function SkillButton({ sk, label, focused, onOpen }: {
  sk: { name: string; description?: string }
  label: string
  focused: boolean
  onOpen: () => void
}) {
  const ref = useRef<HTMLButtonElement | null>(null)
  useEffect(() => {
    // `nearest` and not `center`: the row is often already on screen, and yanking a list that did
    // not need to move is its own kind of lost place.
    if (focused) ref.current?.scrollIntoView({ block: 'nearest' })
  }, [focused])
  return (
    <button
      ref={ref}
      onClick={onOpen}
      style={{
        display: 'block', width: '100%', textAlign: 'left',
        padding: '8px 10px', marginBottom: 6, borderRadius: 9, cursor: 'pointer',
        background: 'var(--bg-elevated)', border: '1px solid var(--border-subtle)',
        fontFamily: 'inherit',
        ...(focused ? { animation: ROW_FLASH } : {}),
      }}
    >
      <span style={{
        display: 'block', fontSize: 12, fontWeight: 650, color: 'var(--text-primary)',
        fontFamily: 'var(--font-mono, ui-monospace, monospace)',
      }}>/{label}</span>
      {sk.description && (
        <span style={{
          display: 'block', marginTop: 3, fontSize: 11, lineHeight: 1.5,
          color: 'var(--text-tertiary)',
        }}>{sk.description}</span>
      )}
    </button>
  )
}

function EventRow({ e, pt, now, onOpen, status, sessionId, agentId, focused }: {
  e: LiveEvent; pt: boolean; now: number; onOpen?: () => void; status?: WriteStatus
  sessionId: string
  /** Set inside a SUBAGENT's activity: its refs live in its own transcript, not the parent's. */
  agentId?: string
  /** The edge strip pointed at THIS row: it opens itself and wears a marker until it fades. */
  focused?: boolean
}) {
  const isMobile = useIsMobile()
  const [open, setOpen] = useState(focused === true)
  const openable = stepOpenable(e)
  // It may become the pointed-at row after it was drawn — the strip is pressed while the feed is
  // already on screen. Opening then is the same gesture one render later; it never CLOSES anything,
  // so a row the reader shut stays shut.
  const wasFocused = useRef(focused === true)
  useEffect(() => {
    if (focused === true && !wasFocused.current) setOpen(true)
    wasFocused.current = focused === true
  }, [focused])
  /** Brings the pointed-at row into view — `nearest`, never `smooth`: the feed follows its own tail
   *  and a smooth scroll racing that leaves the box drifting. */
  const rowRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (focused === true) rowRef.current?.scrollIntoView({ block: 'nearest' })
  }, [focused])
  const detail = useStepDetail(sessionId, e, open, pt, agentId)
  const notice = detail ? stepNotice(detail, pt) : null
  const meta: Record<LiveEvent['kind'], { icon: React.ReactNode; color: string; label: string }> = {
    wrote: { icon: <FileEdit size={11} />, color: 'var(--anthropic-orange)', label: pt ? 'escreveu' : 'wrote' },
    read: { icon: <Eye size={11} />, color: 'var(--text-tertiary)', label: pt ? 'leu' : 'read' },
    ran: { icon: <Terminal size={11} />, color: 'var(--text-secondary)', label: pt ? 'rodou' : 'ran' },
    thought: { icon: <Brain size={11} />, color: '#a78bfa', label: pt ? 'pensou' : 'thought' },
    delegated: { icon: <Send size={11} />, color: '#22c55e', label: pt ? 'delegou' : 'delegated' },
    // Anything this feed has no verb of its own for. An MCP call is the common case, and it is
    // named rather than dropped — see `toolDisplayName`.
    used: { icon: <Plug size={11} />, color: 'var(--text-tertiary)', label: pt ? 'usou' : 'used' },
  }
  const m = meta[e.kind]
  const mono = e.kind === 'wrote' || e.kind === 'read' || e.kind === 'ran'
  /**
   * THE ROW'S OWN CLICK EXPANDS IT; opening the FILE is a separate control on the right.
   *
   * The row used to be a link to the file, and expanding is now what people actually asked the feed
   * for ("as linhas de execução devem ser clicáveis e EXPANDIR abaixo delas, em tempo real"). Both
   * are kept, and they are two controls rather than one that guesses: on a `wrote` row of a shell
   * command, "show me what ran" and "take me to the file" are different questions and the row
   * cannot know which one was meant.
   */
  const Tag = openable ? 'button' : 'div'
  return (
    <div
      ref={rowRef}
      style={{
        borderRadius: 7,
        background: open ? 'var(--bg-elevated)' : 'transparent',
        ...(focused === true ? { animation: ROW_FLASH } : {}),
      }}
    >
    <div style={{ display: 'flex', alignItems: 'flex-start' }}>
    <Tag
      {...(openable ? {
        onClick: () => setOpen(v => !v),
        title: e.text,
        'aria-expanded': open,
      } : {})}
      style={{
        display: 'flex', alignItems: 'flex-start', gap: 7,
        padding: isMobile ? '10px 8px' : '5px 8px', minHeight: isMobile && openable ? 44 : undefined,
        opacity: e.live ? 1 : 0.92,
        width: '100%', textAlign: 'left', border: 'none', background: 'transparent',
        borderRadius: 7, fontFamily: 'inherit', minWidth: 0,
        cursor: openable ? 'pointer' : 'default',
      }}
      {...(openable ? {
        onMouseEnter: (ev: React.MouseEvent<HTMLElement>) => { ev.currentTarget.style.background = 'var(--bg-elevated)' },
        onMouseLeave: (ev: React.MouseEvent<HTMLElement>) => { ev.currentTarget.style.background = 'transparent' },
      } : {})}
    >
      {/* The chevron is drawn ONLY where the row opens — rule 1 of `stepDetail.ts`. */}
      <span style={{ color: 'var(--text-tertiary)', paddingTop: 2, flexShrink: 0, width: 11 }}>
        {openable ? (open ? <ChevronDown size={11} /> : <ChevronRight size={11} />) : null}
      </span>
      <span style={{ color: m.color, paddingTop: 2, flexShrink: 0 }}>{m.icon}</span>
      <span style={{ minWidth: 0, flex: 1 }}>
        <span style={{
          fontSize: 9.5, fontWeight: 700, letterSpacing: 0.4, textTransform: 'uppercase',
          color: m.color, marginRight: 6,
        }}>{m.label}</span>
        <span style={{
          fontSize: 11.5, color: 'var(--text-secondary)', wordBreak: 'break-word',
          fontFamily: mono ? 'var(--font-mono, ui-monospace, monospace)' : 'inherit',
        }}>{e.text}</span>
        {/* WHY this path is not a link. Without it one row opens and its neighbour does nothing,
            with no way to tell which is which — and "it is scratch" and "it is gone" send a reader
            to two different conclusions about their own work. */}
        {status === 'temp' && (
          <span style={{
            marginLeft: 6, padding: '0 5px', borderRadius: 4, fontSize: 9,
            fontWeight: 700, letterSpacing: 0.3, color: 'var(--text-tertiary)',
            background: 'var(--bg-elevated)', border: '1px solid var(--border-subtle)',
          }}>{pt ? 'temporário' : 'temp'}</span>
        )}
        {status === 'gone' && (
          <span style={{
            marginLeft: 6, padding: '0 5px', borderRadius: 4, fontSize: 9,
            fontWeight: 700, letterSpacing: 0.3, color: 'var(--text-tertiary)',
            background: 'var(--bg-elevated)', border: '1px solid var(--border-subtle)',
          }}>{pt ? 'não está mais lá' : 'no longer there'}</span>
        )}
      </span>
      {/* HOW LONG AGO, right-aligned, so the column reads as a timeline down the edge. Absent when
          the transcript recorded no time — nothing here is invented. */}
      {agoLabel(e.at, now, pt) !== '' && (
        <span style={{
          flexShrink: 0, fontSize: 10, color: 'var(--text-tertiary)',
          fontVariantNumeric: 'tabular-nums', paddingTop: 2,
        }}>{agoLabel(e.at, now, pt)}</span>
      )}
    </Tag>
    {/* Take me to the FILE — the other question this row can answer, and only where the file is
        still on disk. */}
    {onOpen && (
      <button className="ag-tap-icon"
        onClick={onOpen}
        title={pt ? 'Abrir o arquivo' : 'Open the file'}
        aria-label={pt ? 'Abrir o arquivo' : 'Open the file'}
        style={{
          flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
          width: 24, height: 24, margin: '4px 4px 0 0',
          borderRadius: 6, padding: 0,
          // THE TOUCH TARGET GREW AND THE ICON DID NOT. At 44px this was an 11px tertiary glyph in
          // an empty square — present, hit-testable, and invisible on a phone: reported as "só
          // falta colocar um ícone que me leve até o arquivo" about a button that was already
          // there. Measured on a 390px viewport: sixteen of them rendered at x=336, 44px wide, and
          // the reader saw none. The target is a rule; the icon has to be read at the same size.
          border: `1px solid ${isMobile ? 'color-mix(in srgb, var(--anthropic-orange) 40%, transparent)' : 'var(--border-subtle)'}`,
          background: 'transparent',
          color: isMobile ? 'var(--anthropic-orange)' : 'var(--text-tertiary)',
          cursor: 'pointer',
        }}
      >
        <ExternalLink size={isMobile ? 17 : 11} />
      </button>
    )}
    </div>
    {open && (
      <div style={{ padding: '0 8px 8px 26px', display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
        {detail === null || detail.phase === 'loading' ? (
          <span style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
            {pt ? 'Abrindo o passo…' : 'Opening the step…'}
          </span>
        ) : detail.phase === 'failed' ? (
          // The server's OWN sentence, verbatim: "I cannot open this one" and "there is nothing
          // here" are different facts and this panel does not reword either.
          <span role="status" style={{ fontSize: 10.5, color: 'var(--text-tertiary)', lineHeight: 1.5 }}>
            {detail.message}
          </span>
        ) : detail.phase === 'local' ? (
          <StepBlock label={pt ? 'raciocínio' : 'reasoning'} text={detail.text} />
        ) : (
          <>
            <StepBlock label={detail.step.name} text={detail.step.input} />
            {detail.step.output !== null && detail.step.output !== '' && (
              <StepBlock
                label={detail.step.isError ? (pt ? 'erro' : 'error') : (pt ? 'saída' : 'output')}
                text={detail.step.output}
                {...(detail.step.isError ? { tone: 'error' as const } : {})}
              />
            )}
            {/* A step that produced nothing SAYS so — an empty pane and "it printed nothing" are
                different facts, and only one of them is about the command. */}
            {!detail.step.running && (detail.step.output === null || detail.step.output === '') && (
              <span style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
                {pt ? 'Este passo não imprimiu nada.' : 'This step printed nothing.'}
              </span>
            )}
          </>
        )}
        {notice && (
          <span style={{ fontSize: 10, color: 'var(--text-tertiary)', lineHeight: 1.5 }}>{notice}</span>
        )}
      </div>
    )}
    </div>
  )
}

/**
 * ONE SUBAGENT, as a row.
 *
 * The numbers are the point: tokens (ALL FOUR counters — the server sums them through `tokens.ts`)
 * and the cost of them. Where a number does not exist it is REPLACED by the sentence that says why,
 * never printed as a zero — a subagent measured here read 123,6 M cached tokens against 698 fresh
 * ones, so a zero on this row is not a rounding error, it is a wrong answer by a factor of a
 * hundred thousand.
 */

/**
 * One workflow RUN.
 *
 * The row says its state in a WORD and a colour — never a colour alone — and every figure that
 * does not exist is an absence with a reason beside it, not a zero. Opening it lists the agents it
 * ran, grouped by the phase the script declared, because "14 agents" is a number and "the extract
 * phase ran 8 of them" is the thing somebody is actually watching.
 */

/**
 * One agent inside a phase, and what it ran.
 *
 * The commands are a SEPARATE request, made only when this row is opened: the list reads every
 * agent of every run on each poll, and one 72-agent run is megabytes of shell. Same split, and the
 * same reason, as the subagents tab's list versus its activity.
 */

/** Keeps the executing line in view. Its own component so the effect runs AFTER the line it
 *  watches has been drawn, without the parent having to re-render to schedule it. */
function FollowLine({ target }: { target: React.RefObject<HTMLDivElement | null> }) {
  useEffect(() => {
    target.current?.scrollIntoView({ block: 'nearest' })
  })
  return null
}

function WorkflowAgentLine({ sessionId, runId, agent, pt, runLive }: {
  sessionId: string; runId: string; agent: WorkflowAgentRow; pt: boolean; runLive: boolean
}) {
  const isMobile = useIsMobile()
  const working = agentIsRunning(agent, runLive)
  // The agent actually doing something opens by itself — following it is the point.
  const [open, setOpen] = useState(() => agentOpensByDefault(agent, runLive))
  // It may only START working after the row was drawn. Opening then is the same gesture, one poll
  // later; it never CLOSES anything, so a row the user shut stays shut.
  const wasWorking = useRef(working)
  useEffect(() => {
    if (working && !wasWorking.current && agentOpensByDefault(agent, runLive)) setOpen(true)
    wasWorking.current = working
  }, [working, agent, runLive])
  /** The line being executed, so following it means the box scrolls to it rather than the user
   *  hunting for the pulse. `nearest` and never `smooth`: this fires on every poll while a run
   *  works, and a smooth scroll every five seconds is a box that will not sit still. */
  const followRef = useRef<HTMLDivElement | null>(null)
  const [detail, setDetail] = useState<AgentDetailState | null>(null)
  const openable = agentOpenable(agent)
  const caveat = labelCaveat(agent, pt)

  useEffect(() => {
    if (!open || !openable || detail !== null) return
    let alive = true
    setDetail({ phase: 'loading' })
    void (async () => {
      try {
        const res = await fetch(agentDetailUrl(sessionId, runId, agent.agentId!, pt))
        if (!alive) return
        if (!res.ok) {
          setDetail({ phase: 'failed', message: pt ? 'Não foi possível ler este agente.' : 'This agent could not be read.' })
          return
        }
        setDetail(agentDetailStateOf(await res.json() as WorkflowAgentDetail))
      } catch {
        if (alive) setDetail({ phase: 'failed', message: pt ? 'Não foi possível ler este agente.' : 'This agent could not be read.' })
      }
    })()
    return () => { alive = false }
  }, [open, openable, detail, sessionId, runId, agent.agentId, pt])

  const line = (
    <div style={{
      display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0, width: '100%',
      fontSize: 10.5, color: 'var(--text-tertiary)', lineHeight: 1.5,
    }}>
      {openable && (
        <span aria-hidden style={{ flexShrink: 0, opacity: 0.7, display: 'inline-flex' }}>
          {open ? <ChevronDown size={10} /> : <ChevronRight size={10} />}
        </span>
      )}
      {/* Working is said by a dot AND by the label's colour — never by colour alone. */}
      {working && (
        <span aria-hidden style={{
          flexShrink: 0, width: 5, height: 5, borderRadius: '50%',
          background: 'var(--anthropic-orange)', animation: 'ag-agent-pulse 1.6s ease-in-out infinite',
        }} />
      )}
      <span style={{
        minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        color: working ? 'var(--anthropic-orange)' : 'var(--text-secondary)',
        // A label nothing recorded IS the file name; saying it in the same weight as a real one
        // would present a hash as a name somebody chose.
        fontStyle: agent.labelSource === 'none' ? 'italic' : undefined,
      }}>{agent.label}</span>
      <span style={{ marginLeft: 'auto', flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>
        {agent.toolCalls !== null && agent.toolCalls > 0
          ? `${fmt(agent.toolCalls)} ${pt ? 'chamadas' : 'calls'} · ` : ''}
        {agent.totalTokens !== null ? `${fmt(agent.totalTokens)} tok` : (pt ? 'sem medida' : 'unmeasured')}
        {agent.costUSD !== null ? ` · ${fmtCost(agent.costUSD)}` : ''}
      </span>
    </div>
  )

  return (
    <div style={{ padding: '1px 0' }}>
      {openable ? (
        <button
          onClick={() => setOpen(o => !o)}
          style={{
            display: 'block', width: '100%', textAlign: 'left', border: 'none', background: 'transparent',
            padding: isMobile ? '6px 2px' : '2px', cursor: 'pointer', fontFamily: 'inherit',
            minHeight: isMobile ? 44 : undefined, borderRadius: 5, minWidth: 0,
          }}
          onMouseEnter={e => { e.currentTarget.style.background = 'var(--bg-elevated)' }}
          onMouseLeave={e => { e.currentTarget.style.background = 'transparent' }}
        >
          {line}
        </button>
      ) : <div style={{ padding: 2 }}>{line}</div>}

      {/* A guessed name and a recorded one look identical on screen; only one is worth trusting. */}
      {caveat !== null && (
        <p style={{ margin: '0 0 0 18px', fontSize: 9.5, color: 'var(--text-tertiary)', fontStyle: 'italic', opacity: 0.85 }}>
          {caveat}
        </p>
      )}

      {open && (
        <div style={{ margin: '3px 0 5px 18px', minWidth: 0 }}>
          {detail === null || detail.phase === 'loading' ? (
            <p style={{ margin: 0, fontSize: 10, color: 'var(--text-tertiary)', display: 'flex', alignItems: 'center', gap: 5 }}>
              <AgentisticsLoader size={11} />{pt ? 'Lendo a transcrição deste agente…' : 'Reading this agent’s transcript…'}
            </p>
          ) : detail.phase === 'failed' ? (
            <p style={{ margin: 0, fontSize: 10, color: 'var(--text-tertiary)', fontStyle: 'italic' }}>{detail.message}</p>
          ) : (
            <>
              <FollowLine target={followRef} />
              {detail.detail.prompt !== '' && (
                <p style={{
                  margin: '0 0 4px', fontSize: 10, lineHeight: 1.5, color: 'var(--text-tertiary)',
                  display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden',
                }} title={detail.detail.prompt}>
                  {detail.detail.prompt}
                </p>
              )}
              {detail.detail.commands.length === 0 ? (
                <p style={{ margin: 0, fontSize: 10, color: 'var(--text-tertiary)', fontStyle: 'italic' }}>
                  {pt ? 'Este agente não chamou nenhuma ferramenta.' : 'This agent called no tools.'}
                </p>
              ) : (
                <>
                  {/* Wide content scrolls inside its own box; the panel body never scrolls sideways. */}
                  <div style={{
                    maxHeight: 210, overflowY: 'auto', overflowX: 'auto',
                    border: '1px solid var(--border-subtle)', borderRadius: 6, padding: '4px 6px',
                    background: 'var(--bg-elevated)',
                  }}>
                    {detail.detail.commands.map((c, i) => {
                      const now = runningCommandIndex(detail.detail.pendingIndex, detail.detail.commands.length, runLive) === i
                      return (
                        <div
                          key={i}
                          ref={now ? followRef : undefined}
                          style={{
                            fontFamily: 'var(--font-mono, ui-monospace, monospace)', fontSize: 10, lineHeight: 1.6,
                            color: now ? 'var(--text-primary)' : 'var(--text-secondary)',
                            whiteSpace: 'pre', minWidth: 0,
                            ...(now ? {
                              animation: 'ag-line-pulse 1.8s ease-in-out infinite',
                              borderRadius: 4, margin: '0 -3px', padding: '0 3px', fontWeight: 600,
                            } : {}),
                          }}
                        >{c}</div>
                      )
                    })}
                  </div>
                  {/* The COUNT stays exact even when the list is cut, so the two never disagree. */}
                  {detail.detail.commandsClipped && (
                    <p style={{ margin: '3px 0 0', fontSize: 9.5, color: 'var(--text-tertiary)', fontStyle: 'italic' }}>
                      {pt
                        ? `Mostrando as primeiras ${fmt(detail.detail.commands.length)} de ${fmt(detail.detail.toolCalls)} chamadas.`
                        : `Showing the first ${fmt(detail.detail.commands.length)} of ${fmt(detail.detail.toolCalls)} calls.`}
                    </p>
                  )}
                </>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}

function WorkflowCard({ sessionId, row, pt, now, open, onToggle }: {
  sessionId: string; row: WorkflowRunRow; pt: boolean; now: number; open: boolean; onToggle: () => void
}) {
  const isMobile = useIsMobile()
  const st = runStatusText(row.status, pt)
  const note = runStatusNote(row.status, pt)
  const unmeasured = unmeasuredRunText(row, pt)
  const dur = runDurationText(row.durationMs, row.live, pt)
  return (
    <div style={{
      border: '1px solid var(--border-subtle)', borderRadius: 8, marginBottom: 6, minWidth: 0,
    }}>
      <button
        onClick={onToggle}
        style={{
          display: 'block', width: '100%', textAlign: 'left', border: 'none', background: 'transparent',
          padding: isMobile ? '10px 10px' : '7px 9px', cursor: 'pointer', fontFamily: 'inherit',
          minWidth: 0, minHeight: isMobile ? 44 : undefined, borderRadius: 8,
        }}
        onMouseEnter={e => { e.currentTarget.style.background = 'var(--bg-elevated)' }}
        onMouseLeave={e => { e.currentTarget.style.background = 'transparent' }}
      >
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0 }}>
          <span style={{
            fontSize: 9, fontWeight: 700, letterSpacing: 0.4, textTransform: 'uppercase',
            color: st.color, flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 4,
          }}>
            {row.live && (
              <span aria-hidden style={{
                width: 6, height: 6, borderRadius: '50%', background: st.color,
                animation: 'ag-agent-pulse 1.6s ease-in-out infinite',
              }} />
            )}
            {st.text}
          </span>
          <span style={{
            fontSize: 12, fontWeight: 600, color: 'var(--text-primary)', minWidth: 0,
            overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
          }}>{row.name}</span>
          {agoLabel(row.startedAt, now, pt) !== '' && (
            <span style={{
              marginLeft: 'auto', flexShrink: 0, fontSize: 10, color: 'var(--text-tertiary)',
              fontVariantNumeric: 'tabular-nums',
            }}>{agoLabel(row.startedAt, now, pt)}</span>
          )}
        </div>
        <div style={{
          marginTop: 4, display: 'flex', flexWrap: 'wrap', gap: '2px 10px',
          fontSize: 10.5, color: 'var(--text-tertiary)', lineHeight: 1.5,
        }}>
          <span>{fmt(row.agentCount)} {pt ? 'agentes' : 'agents'}</span>
          {row.phases.length > 0 && (
            <span>{fmt(row.phases.length)} {pt ? (row.phases.length === 1 ? 'fase' : 'fases') : (row.phases.length === 1 ? 'phase' : 'phases')}</span>
          )}
          {dur !== null && <span style={{ fontVariantNumeric: 'tabular-nums' }}>{dur}</span>}
          {/* TOKENS: every counter. The breakdown rides the title so the headline can be accounted
              for without spending a row on four numbers. */}
          {row.totalTokens !== null ? (
            <span title={row.tokens
              ? `${pt ? 'entrada' : 'input'} ${fmt(row.tokens.input)} · ${pt ? 'saída' : 'output'} ${fmt(row.tokens.output)} · ${pt ? 'cache lido' : 'cache read'} ${fmt(row.tokens.cacheRead)} · ${pt ? 'cache escrito' : 'cache written'} ${fmt(row.tokens.cacheWrite)}`
              : undefined}>
              <strong style={{ color: 'var(--text-secondary)' }}>{fmt(row.totalTokens)}</strong> tok
            </span>
          ) : unmeasured !== null ? <span style={{ fontStyle: 'italic' }}>{unmeasured}</span> : null}
          {row.costUSD !== null && (
            <span><strong style={{ color: 'var(--text-secondary)' }}>{fmtCost(row.costUSD)}</strong></span>
          )}
        </div>
        {/* A state a reader cannot be expected to infer is explained in a sentence. */}
        {note !== null && (
          <p style={{ margin: '3px 0 0', fontSize: 10, lineHeight: 1.45, color: 'var(--text-tertiary)', fontStyle: 'italic' }}>
            {note}
          </p>
        )}
      </button>
      {open && (
        <div style={{ borderTop: '1px solid var(--border-subtle)', padding: '5px 9px 7px' }}>
          {row.agents.length === 0 ? (
            <p style={{ margin: 0, fontSize: 10.5, color: 'var(--text-tertiary)', fontStyle: 'italic' }}>
              {row.live
                ? (pt ? 'Nenhum agente escreveu ainda.' : 'No agent has written yet.')
                : (pt ? 'Nenhuma transcrição de agente ficou no disco.' : 'No agent transcript was left on disk.')}
            </p>
          ) : !placementKnown(row) ? (
            /* Nothing could be placed yet — the exact mapping is written when the run ENDS. Drawing
               phase headings here would render every declared phase as "nothing ran" beside agents
               that are plainly running: three false impressions from two true facts. So the plan is
               STATED and the agents listed under it. */
            <>
              {declaredPhases(row).length > 0 && (
                <p style={{ margin: '0 0 5px', fontSize: 10, lineHeight: 1.5, color: 'var(--text-tertiary)' }}>
                  {pt ? 'Fases previstas: ' : 'Planned phases: '}
                  <span style={{ color: 'var(--text-secondary)' }}>{declaredPhases(row).join(' → ')}</span>
                  {row.live
                    ? (pt ? ' — em qual delas cada agente está só fica registrado quando a run termina.'
                          : ' — which one each agent is in is only recorded once the run ends.')
                    : (pt ? ' — esta run não registrou em qual delas cada agente rodou.'
                          : ' — this run did not record which one each agent ran in.')}
                </p>
              )}
              {row.agents.map((a, i) => (
                <WorkflowAgentLine
                  key={a.agentId ?? `${a.label}-${i}`}
                  sessionId={sessionId} runId={row.runId} agent={a} pt={pt} runLive={row.live}
                />
              ))}
            </>
          ) : groupAgentsByPhase(row).map((g, gi) => (
            <div key={`${g.title}-${gi}`} style={{ marginBottom: 5 }}>
              {/* THE PHASE IS THE PLAN. A flat list of agents is the run's shape flattened away —
                  which agent ran in which phase is what somebody opens a run to see. */}
              <div style={{
                display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0,
                borderBottom: '1px solid var(--border-subtle)', paddingBottom: 2, marginBottom: 3,
              }}>
                <span style={{
                  fontSize: 9.5, fontWeight: 700, letterSpacing: 0.3, textTransform: 'uppercase',
                  color: g.title === '' ? 'var(--text-tertiary)' : 'var(--text-secondary)',
                  fontStyle: g.title === '' ? 'italic' : undefined,
                  minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                }}>{g.title === '' ? unplacedPhaseText(pt) : g.title}</span>
                <span style={{ marginLeft: 'auto', flexShrink: 0, fontSize: 10, color: 'var(--text-tertiary)' }}>
                  {g.agents.length === 0
                    ? (pt ? 'nada rodou' : 'nothing ran')
                    : `${fmt(g.agents.length)} ${pt ? (g.agents.length === 1 ? 'agente' : 'agentes') : (g.agents.length === 1 ? 'agent' : 'agents')}`}
                </span>
              </div>
              {g.agents.map((a, i) => (
                <WorkflowAgentLine
                  key={a.agentId ?? `${a.label}-${i}`}
                  sessionId={sessionId} runId={row.runId} agent={a} pt={pt} runLive={row.live}
                />
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function SubagentCard({ row, pt, now, onOpen }: {
  row: SubagentRow; pt: boolean; now: number; onOpen: () => void
}) {
  const isMobile = useIsMobile()
  const st = subagentStatusText(row.status, pt)
  const unmeasured = unmeasuredText(row, pt)
  const unpriced = unpricedText(row, pt)
  const title = row.description ?? row.agentType ?? row.agentId
  /**
   * A FORK IS NOT A SUBAGENT, AND THE ROW HAS TO SAY SO.
   *
   * Reported as the two halves of one screen contradicting each other: this panel showed
   * "Subagents 1" while the session's own metrics card said none had run. The card was RIGHT. What
   * is listed here is a conversation FORK — `agentType: 'fork'`, no `toolUseId`, claimed by no
   * `tool_use` anywhere — and `agent-metrics.ts` deliberately files those outside the invocation
   * list for exactly that reason: nothing dispatched it, so counting it as an agent this session
   * ran would make the totals wrong in the direction that reads as work you did not do.
   *
   * It is still SHOWN, because it is real work with real tokens against this conversation and
   * finding it any other way means a file manager. It is shown as what it is.
   */
  const isFork = row.agentType === 'fork'
  return (
    <button
      onClick={onOpen}
      style={{
        display: 'block', width: '100%', textAlign: 'left', border: '1px solid var(--border-subtle)',
        background: 'transparent', borderRadius: 8, padding: isMobile ? '10px 10px' : '7px 9px',
        marginBottom: 6, cursor: 'pointer', fontFamily: 'inherit', minWidth: 0,
        minHeight: isMobile ? 44 : undefined,
      }}
      onMouseEnter={e => { e.currentTarget.style.background = 'var(--bg-elevated)' }}
      onMouseLeave={e => { e.currentTarget.style.background = 'transparent' }}
    >
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0 }}>
        <span style={{
          fontSize: 9, fontWeight: 700, letterSpacing: 0.4, textTransform: 'uppercase',
          color: st.color, flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 4,
        }}>
          {row.status === 'running' && (
            <span aria-hidden style={{
              width: 6, height: 6, borderRadius: '50%', background: st.color,
              animation: 'ag-agent-pulse 1.6s ease-in-out infinite',
            }} />
          )}
          {st.text}
        </span>
        {/* Named, not merely styled: "fork" beside a status a reader already knows how to read is
            the shortest way to say this row is a different KIND of thing from the ones around it. */}
        {isFork && (
          <span style={{
            fontSize: 9, fontWeight: 700, letterSpacing: 0.4, textTransform: 'uppercase',
            flexShrink: 0, padding: '1px 5px', borderRadius: 5,
            color: 'var(--text-secondary)', background: 'var(--bg-elevated)',
            border: '1px solid var(--border-subtle)',
          }}>{pt ? 'fork' : 'fork'}</span>
        )}
        <span style={{
          fontSize: 12, fontWeight: 600, color: 'var(--text-primary)', minWidth: 0,
          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        }}>{title}</span>
        {agoLabel(row.lastAt ?? row.startedAt, now, pt) !== '' && (
          <span style={{
            marginLeft: 'auto', flexShrink: 0, fontSize: 10, color: 'var(--text-tertiary)',
            fontVariantNumeric: 'tabular-nums',
          }}>{agoLabel(row.lastAt ?? row.startedAt, now, pt)}</span>
        )}
      </div>
      <div style={{
        marginTop: 4, display: 'flex', flexWrap: 'wrap', gap: '2px 10px',
        fontSize: 10.5, color: 'var(--text-tertiary)', lineHeight: 1.5,
      }}>
        {/* TOKENS: every counter. The breakdown rides the title attribute so the headline can be
            accounted for without spending a row on four numbers. */}
        {row.totalTokens !== null ? (
          <span
            title={row.tokens
              ? `${pt ? 'entrada' : 'input'} ${fmt(row.tokens.input)} · ${pt ? 'saída' : 'output'} ${fmt(row.tokens.output)} · ${pt ? 'cache lido' : 'cache read'} ${fmt(row.tokens.cacheRead)} · ${pt ? 'cache escrito' : 'cache written'} ${fmt(row.tokens.cacheWrite)}`
              : undefined}
          >
            <strong style={{ color: 'var(--text-secondary)' }}>{fmt(row.totalTokens)}</strong> tok
          </span>
        ) : (
          <span>{unmeasured}</span>
        )}
        {row.costUSD !== null
          ? <span><strong style={{ color: 'var(--text-secondary)' }}>{fmtCost(row.costUSD)}</strong></span>
          : unpriced && <span>{unpriced}</span>}
        {row.toolCalls > 0 && <span>{fmt(row.toolCalls)} {pt ? 'chamadas' : 'calls'}</span>}
        {row.modelId && <span style={{ fontFamily: 'var(--font-mono, monospace)' }}>{row.modelId}</span>}
        {row.spawnDepth !== undefined && row.spawnDepth > 1 && (
          <span>{pt ? `nível ${row.spawnDepth}` : `depth ${row.spawnDepth}`}</span>
        )}
      </div>
      <style>{`@keyframes ag-agent-pulse { 0%,100% { opacity: 1 } 50% { opacity: 0.3 } }
        /* "It is here." A marker that ENDS: three beats and gone. A highlight that stays becomes
           part of the row, and then it is pointing at nothing. Background and a ring, never a
           colour on the text — the row still has to be readable while it is being pointed at. */
        @keyframes ag-row-flash {
          0%, 100% { background: transparent; box-shadow: 0 0 0 0 transparent }
          15%, 55% {
            background: color-mix(in srgb, var(--anthropic-orange) 20%, transparent);
            box-shadow: 0 0 0 1px color-mix(in srgb, var(--anthropic-orange) 55%, transparent)
          }
        }
        /* The line being executed. A BACKGROUND pulse, not an opacity one: the text must stay
           readable through the whole cycle — a command you cannot read while it runs is the one
           moment you most want to read it. Soft on purpose; it sits under a monospace block. */
        @keyframes ag-line-pulse {
          0%,100% { background: color-mix(in srgb, var(--anthropic-orange) 10%, transparent) }
          50%     { background: color-mix(in srgb, var(--anthropic-orange) 26%, transparent) }
        }`}</style>
    </button>
  )
}

/**
 * ONE SUBAGENT'S OWN ACTIVITY — what it is doing, or what it did.
 *
 * It is the very feed the Live tab draws, over the subagent's own turns, so a subagent's work is
 * read by one implementation rather than a second one that would drift. Its rows open the same way,
 * against the subagent's transcript (`stepUrl`'s `agentId`).
 */
function SubagentActivity({ sessionId, row, pt, now, state, listed, onBack }: {
  sessionId: string; row: SubagentRow; pt: boolean; now: number; state?: string; listed?: StatusObservation<SubagentStatus>; onBack: () => void
}) {
  const [turns, setTurns] = useState<readonly LiveTurn[] | null>(null)
  /** The read stopped on its cap — this feed is a window, and says so. */
  const [older, setOlder] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  /** Each source of the status carries the instant it was observed; the newest one wins. */
  const [fetchedObs, setFetchedObs] = useState<StatusObservation<SubagentStatus> | undefined>(undefined)
  const openedObs = useRef<StatusObservation<SubagentStatus>>({ status: row.status, at: Date.now() })
  // The list observation arrives stamped with when its RESPONSE was received (`stampRows`);
  // a re-render or a cached row reuse carries the same stamp, a newer response a newer one.
  const listedObs = useRef(listed)
  listedObs.current = listed
  const status = resolveSubagentStatus([openedObs.current, listedObs.current, fetchedObs]) ?? row.status
  const polling = shouldPollSubagent(status)
  const tailRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let fetchedLocal: StatusObservation<SubagentStatus> | undefined
    const read = async () => {
      try {
        const res = await fetch(
          `/api/fleet/subagents?id=${encodeURIComponent(sessionId)}&agent=${encodeURIComponent(row.agentId)}&lang=${pt ? 'pt' : 'en'}`,
        )
        if (!alive) return
        const body = await res.json() as { ok: boolean; turns?: LiveTurn[]; older?: boolean; status?: SubagentStatus; message?: string }
        if (!alive) return
        if (!body.ok) { setFailed(body.message ?? (pt ? 'Não foi possível ler este subagente.' : 'This subagent could not be read.')); return }
        setFailed(null)
        setTurns(body.turns ?? [])
        setOlder(body.older === true)
        if (typeof body.status === 'string') { fetchedLocal = { status: body.status, at: Date.now() }; setFetchedObs(fetchedLocal) }
        // A RUNNING agent is still writing; a finished one cannot change, so it is read once.
        if (shouldPollSubagent(resolveSubagentStatus([openedObs.current, listedObs.current, fetchedLocal]))) timer = setTimeout(read, 3000)
      } catch {
        if (alive) setFailed(pt ? 'Não foi possível ler este subagente.' : 'This subagent could not be read.')
      }
    }
    void read()
    return () => { alive = false; if (timer) clearTimeout(timer) }
  }, [sessionId, row.agentId, pt, polling])

  const feed = useMemo(() => liveEvents(settleSubagentTurns(turns ?? [], status, state)), [turns, status, state])
  // Follow the tail while it is running — the newest step is the one being watched.
  useEffect(() => { if (status === 'running') tailRef.current?.scrollIntoView({ block: 'end' }) }, [feed.length, status])

  const st = subagentStatusText(status, pt)
  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <div style={{
        display: 'flex', alignItems: 'center', gap: 6, padding: '6px 8px', flexShrink: 0,
        borderBottom: '1px solid var(--border-subtle)',
      }}>
        <button
          onClick={onBack}
          style={{
            display: 'inline-flex', alignItems: 'center', gap: 3, border: 'none', background: 'transparent',
            color: 'var(--text-tertiary)', cursor: 'pointer', fontFamily: 'inherit', fontSize: 11,
            padding: 0, minHeight: 44, flexShrink: 0,
          }}
        >
          <ChevronLeft size={13} /> {pt ? 'Subagentes' : 'Subagents'}
        </button>
        <span style={{
          fontSize: 11.5, fontWeight: 600, color: 'var(--text-primary)', minWidth: 0,
          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        }}>{row.description ?? row.agentType ?? row.agentId}</span>
        <span style={{
          marginLeft: 'auto', flexShrink: 0, fontSize: 9, fontWeight: 700, letterSpacing: 0.4,
          textTransform: 'uppercase', color: st.color,
        }}>{st.text}</span>
      </div>
      {failed !== null ? (
        <Note text={failed} />
      ) : turns === null ? (
        <Note icon={<AgentisticsLoader size={16} />} text={pt ? 'Lendo…' : 'Reading…'} />
      ) : feed.length === 0 ? (
        <Note icon={<Bot size={16} />} text={status === 'running'
          ? (pt ? 'Este subagente começou e ainda não fez nada.' : 'This subagent has started and has not done anything yet.')
          : (pt ? 'Este subagente não registrou nenhuma ação.' : 'This subagent recorded no actions.')} />
      ) : (
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', padding: '6px 6px 10px' }}>
          {/* A feed that silently starts in the middle reads as an agent that began there. */}
          {older && (
            <p style={{
              margin: '0 8px 6px', fontSize: 10, lineHeight: 1.5, color: 'var(--text-tertiary)',
              borderBottom: '1px solid var(--border-subtle)', paddingBottom: 6,
            }}>
              {pt
                ? 'Este subagente fez mais do que cabe aqui — isto é o final do que ele fez, não tudo.'
                : 'This subagent did more than fits here — this is the end of what it did, not all of it.'}
            </p>
          )}
          {feed.map((e, i) => (
            <EventRow key={i} e={e} pt={pt} now={now} sessionId={sessionId} agentId={row.agentId} />
          ))}
          <div ref={tailRef} />
        </div>
      )}
    </div>
  )
}

/**
 * The MCP panel: the servers, and the one form that adds another.
 *
 * WRITING IS AN EXPLICIT ACT, and its SCOPE is the user's choice — `user` reaches every project on
 * this machine, `project` is written into a repository other people pull. So the picker states what
 * each one does (`scopeText`), a scope that cannot work here is ABSENT rather than present and
 * failing (`offerableScopes`), and a removal names the scope it is removing from, because that is
 * the exact inverse of the install and nothing else is.
 */
export function McpTab({ lang, list, error, assistant, cwd, onChanged }: {
  lang: 'pt' | 'en'
  list: McpListPayload | null
  error: string | null
  assistant: McpAssistant
  cwd?: string
  onChanged: () => void
}) {
  const pt = lang === 'pt'
  const isMobile = useIsMobile()
  const harnessBody = assistant === 'claude' ? {} : { harness: assistant }
  const [adding, setAdding] = useState(false)
  const [paste, setPaste] = useState('')
  const [name, setName] = useState('')
  const [scope, setScope] = useState<McpScope>('user')
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null)
  /**
   * The row a removal is being confirmed for.
   *
   * A CENTRED modal rather than an inline row, and the row is held here rather than in the card: a
   * destructive act should take the screen, not appear beside twelve other controls where a
   * mis-click reaches it.
   */
  const [removing, setRemoving] = useState<McpEntry | null>(null)
  /** Which row is mid-write, so the card can say so — a removal takes a second or two. */
  const [working, setWorking] = useState<string | null>(null)
  /** The row being edited, and the JSON as it is being typed. */
  const [editing, setEditing] = useState<McpEntry | null>(null)
  const scopes = offerableScopes(cwd, assistant)
  const pasteRefusal = adding ? vaultHeaderRefusal(assistant, paste, pt) : null

  /**
   * DOES IT ANSWER? — per server, on a press.
   *
   * The tab said whether a PROCESS was up (`running` / `idle`), and `idle` is the normal state of a
   * perfectly good server nothing happens to be using — which is also exactly what a broken one
   * looks like. Telling those two apart was impossible from this screen, and the only way to find
   * out was to start a session and see whether the tools were there. "Fico no escuro e não sei os
   * que estão disponíveis."
   *
   * NOT a connection, and the words never say it is: agentistics does not run MCP servers, Claude
   * Code does, once, at session start. This starts the configured command, speaks the protocol's
   * opening handshake, and reports what came back.
   *
   * Keyed by `scope:name` because one name can be configured at two scopes and they are two
   * different servers with two different answers.
   */
  const [checks, setChecks] = useState<Record<string, { outcome: string; serverName?: string; exitCode?: number } | 'running'>>({})
  const check = async (m: { name: string; scope: string }) => {
    const key = `${m.scope}:${m.name}`
    setChecks(c => ({ ...c, [key]: 'running' }))
    try {
      const res = await fetch('/api/mcp/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: m.name, scope: m.scope, ...harnessBody, ...(cwd ? { projectPath: cwd } : {}) }),
      })
      const out = await res.json() as { ok?: boolean; outcome?: string; handshake?: { serverName?: string }; exitCode?: number }
      setChecks(c => ({
        ...c,
        [key]: out.ok && out.outcome
          ? {
            outcome: out.outcome,
            ...(out.handshake?.serverName ? { serverName: out.handshake.serverName } : {}),
            ...(out.exitCode !== undefined ? { exitCode: out.exitCode } : {}),
          }
          // A refused or unreachable ROUTE is not a verdict about the server, and must not be shown
          // as one — the profile can forbid this entirely.
          : { outcome: 'unavailable' },
      }))
    } catch {
      setChecks(c => ({ ...c, [key]: { outcome: 'unavailable' } }))
    }
  }

  const write = async (path: string, body: Record<string, unknown>, row?: string) => {
    setBusy(true)
    setWorking(row ?? null)
    setSaid(null)
    try {
      const res = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, ...harnessBody, lang, ...(cwd ? { projectPath: cwd } : {}) }),
      })
      const out = await res.json() as { ok: boolean; names?: string[]; message?: string; note?: string }
      if (out.ok) {
        setSaid({ tone: 'ok', text: [(out.names ?? []).join(', '), out.note].filter(Boolean).join(' — ') })
        setPaste(''); setName(''); setAdding(false); setEditing(null)
        onChanged()
        /**
         * CHECKED AT THE ONE MOMENT SOMEBODY IS LOOKING — right after they added it.
         *
         * Asked for: "ao adicionar ele subir o mcp caso seja um mcp local ou tentar uma conexão,
         * pq daí eu fico no escuro". Adding wrote a configuration and said nothing about whether it
         * works, and the answer arrived a session later, if at all.
         *
         * Only here, and never while merely LISTING: a tab that started every configured server on
         * load would be spawning processes nobody asked for, every time it was opened. One explicit
         * act, one check.
         *
         * `install` is the only path that gets it — a REMOVE has nothing to check, and an EDIT
         * leaves the row on screen with its own button.
         */
        if (path === '/api/mcp/install') {
          for (const n of out.names ?? []) void check({ name: n, scope })
        }
      } else {
        // The SERVER's own sentence, verbatim — including the harness command's own error, which
        // says far more about a refused config than any wording invented here.
        setSaid({ tone: 'bad', text: out.message ?? (pt ? 'não deu certo' : 'that did not work') })
      }
    } catch {
      setSaid({ tone: 'bad', text: pt ? 'não foi possível falar com o servidor' : 'the server could not be reached' })
    } finally { setBusy(false); setWorking(null) }
  }

  if (error !== null) return <Note icon={<Plug size={16} />} text={error} />
  if (list === null) return <Note icon={<AgentisticsLoader />} text={pt ? 'Lendo os MCPs…' : 'Reading the MCP servers…'} />

  return (
    <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', padding: '6px 6px 10px' }}>
      {/* The one thing a machine without the harness's CLI cannot do, said before anything offers
          to do it. */}
      {!list.canWrite && (
        <p style={{
          margin: '0 2px 8px', fontSize: 10.5, lineHeight: 1.5, color: 'var(--text-tertiary)',
          border: '1px solid var(--border-subtle)', borderRadius: 7, padding: '6px 8px',
        }}>{cannotWriteText(pt, assistant)}</p>
      )}

      {list.servers.length === 0 && (
        <Note icon={<Plug size={16} />} text={pt
          ? 'Nenhum servidor MCP configurado para esta máquina ou este projeto.'
          : 'No MCP server is configured for this machine or this project.'} />
      )}

      {list.servers.map(s => (
        <McpRow
          key={`${s.scope}:${s.name}`} entry={s} pt={pt} canWrite={list.canWrite} busy={busy}
          working={working === `${s.scope}:${s.name}`}
          assistant={assistant}
          check={checks[`${s.scope}:${s.name}`] ?? null}
          onCheck={() => void check(s)}
          onRemove={() => setRemoving(s)}
          onEdit={() => { setEditing(s); setSaid(null) }}
        />
      ))}

      {/* THE REMOVAL, centred, and never armed by the click that opened it. `ConfirmModal` is the
          one this codebase already uses for a destructive act; a second one would be a second set
          of rules about what a confirmation looks like. */}
      <ConfirmModal
        open={removing !== null}
        title={pt ? 'Remover este servidor MCP?' : 'Remove this MCP server?'}
        message={removing === null ? '' : (pt
          ? `"${removing.name}" sai de: ${scopeText(removing.scope, pt, assistant).label} — ${scopeText(removing.scope, pt, assistant).reach}. ${removalText(assistant, pt)}`
          : `"${removing.name}" leaves: ${scopeText(removing.scope, pt, assistant).label} — ${scopeText(removing.scope, pt, assistant).reach}. ${removalText(assistant, pt)}`)}
        confirmLabel={pt ? 'Remover' : 'Remove'}
        cancelLabel={pt ? 'Cancelar' : 'Cancel'}
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          const target = removing
          setRemoving(null)
          if (target) void write('/api/mcp/remove', { name: target.name, scope: target.scope }, `${target.scope}:${target.name}`)
        }}
      />

      {/* THE PRIMARY ACTION OF THIS TAB, drawn like one. It was a dashed grey outline under a list of
          grey cards and disappeared into them — reported as "ficou escondido". */}
      {/* THE EDITOR — what is configured, shown, and changeable.
          `claude mcp add-json` refuses a name that already exists, so applying this is a removal
          followed by an addition; the ORIGINAL travels with the request so the server can put it
          back if the addition fails. See `replaceMcp`. */}
      {editing && (
        <McpEditor
          entry={editing}
          assistant={assistant}
          pt={pt}
          busy={busy}
          onCancel={() => setEditing(null)}
          onApply={next => void write('/api/mcp/replace', {
            name: editing.name, scope: editing.scope, paste: next, original: editing.config,
          }, `${editing.scope}:${editing.name}`)}
        />
      )}

      {list.canWrite && !adding && !editing && (
        <button data-agx-write
          onClick={() => { setAdding(true); setSaid(null) }}
          style={{
            display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6,
            width: '100%', marginTop: 6,
            minHeight: isMobile ? 44 : 32,
            padding: isMobile ? '0 14px' : '0 12px', borderRadius: 8, cursor: 'pointer', fontFamily: 'inherit',
            fontSize: 12, fontWeight: 700, border: '1px solid var(--anthropic-orange)',
            background: 'var(--anthropic-orange)', color: '#fff',
          }}
        >
          <Plus size={13} /> {pt ? 'Adicionar um MCP' : 'Add an MCP'}
        </button>
      )}

      {adding && (
        <form
          onSubmit={e => { e.preventDefault(); if (!pasteRefusal) void write('/api/mcp/install', { paste, scope, ...(name ? { name } : {}) }) }}
          style={{
            marginTop: 8, padding: 8, borderRadius: 8, display: 'flex', flexDirection: 'column', gap: 7,
            border: '1px solid var(--border-subtle)',
          }}
        >
          {/* THE THREE SHAPES, SHOWN. This said them in prose — "the whole block, one named entry,
              or just the config" — and was reported as not knowing which to use, with two of the
              three pasted side by side to ask which was right. Both were. A JSON shape is something
              you recognise by SEEING it; a sentence describing one is a sentence you have to
              translate into the thing before you can compare it with what is on your clipboard.
              `parseMcpPaste` accepts all three and has since it was written — this is only the
              screen catching up with what the parser already does. */}
          <p style={{ margin: 0, fontSize: 10.5, lineHeight: 1.5, color: 'var(--text-tertiary)' }}>
            {pt
              ? 'Cole o JSON do servidor. Qualquer um destes três funciona:'
              : 'Paste the server’s JSON. Any of these three works:'}
          </p>
          <div style={{
            display: 'flex', flexDirection: 'column', gap: 5,
            padding: '6px 8px', borderRadius: 6,
            background: 'var(--bg-base)', border: '1px solid var(--border-subtle)',
          }}>
            {([
              ['{"mcpServers": {"serena": {…}}}', pt ? 'o bloco inteiro, como vem no README' : 'the whole block, as a README gives it'],
              ['{"serena": {…}}', pt ? 'só a entrada nomeada' : 'just the named entry'],
              ['{"command": "serena", "args": […]}', pt ? 'só a configuração — aí o Nome abaixo é obrigatório' : 'just the config — then the Name below is required'],
            ] as const).map(([shape, what]) => (
              <div key={shape} style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
                <code style={{
                  fontFamily: 'var(--font-mono, ui-monospace, monospace)', fontSize: 10.5,
                  color: 'var(--text-secondary)', overflowWrap: 'anywhere',
                }}>{shape}</code>
                <span style={{ fontSize: 10, lineHeight: 1.4, color: 'var(--text-tertiary)' }}>{what}</span>
              </div>
            ))}
          </div>
          {assistant !== 'claude' && (
            <p style={{ margin: 0, fontSize: 10.5, lineHeight: 1.5, color: 'var(--text-tertiary)' }}>
              {pt
                ? 'Segredo em variável de ambiente? Use vault://nome: o valor não fica no arquivo e só existe dentro de uma sessão com ele liberado.'
                : 'A secret in an environment variable? Use vault://name: the value stays out of the file and only exists inside a session it is granted to.'}
            </p>
          )}
          <textarea
            value={paste}
            onChange={e => setPaste(e.target.value)}
            rows={5}
            spellCheck={false}
            placeholder={'{"mcpServers":{"sentry":{"type":"http","url":"https://mcp.sentry.dev/mcp"}}}'}
            style={{
              width: '100%', boxSizing: 'border-box', padding: '6px 8px', borderRadius: 6, resize: 'vertical',
              border: '1px solid var(--border)', background: 'var(--bg-elevated)', color: 'var(--text-primary)',
              fontFamily: 'var(--font-mono, ui-monospace, monospace)', fontSize: 11, lineHeight: 1.5,
            }}
          />
          <input
            value={name}
            onChange={e => setName(e.target.value)}
            placeholder={pt ? 'Nome (só se o JSON não trouxer um)' : 'Name (only if the JSON carries none)'}
            style={{
              width: '100%', boxSizing: 'border-box', minHeight: 30, padding: '0 8px', borderRadius: 6,
              border: '1px solid var(--border)', background: 'var(--bg-elevated)', color: 'var(--text-primary)',
              fontFamily: 'inherit',
            }}
          />
          {/* THE SCOPE, with what it MEANS beside it. A scope that cannot work here is absent. */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {scopes.map(sc => {
              const t = scopeText(sc, pt, assistant)
              const on = scope === sc
              return (
                <label
                  key={sc}
                  style={{
                    display: 'flex', alignItems: 'flex-start', gap: 7, borderRadius: 6,
                    minHeight: isMobile ? 44 : undefined, padding: isMobile ? '9px 8px' : '5px 7px',
                    cursor: 'pointer', border: `1px solid ${on ? 'var(--anthropic-orange)' : 'var(--border-subtle)'}`,
                  }}
                >
                  <input
                    type="radio" name="mcp-scope" checked={on} onChange={() => setScope(sc)}
                    style={{ marginTop: 2, accentColor: 'var(--anthropic-orange)' }}
                  />
                  <span style={{ minWidth: 0 }}>
                    <span style={{ display: 'block', fontSize: 11.5, fontWeight: 600, color: 'var(--text-primary)' }}>{t.label}</span>
                    <span style={{ display: 'block', fontSize: 10.5, lineHeight: 1.45, color: 'var(--text-tertiary)' }}>{t.reach}</span>
                  </span>
                </label>
              )
            })}
            {!cwd && (
              <span style={{ fontSize: 10, color: 'var(--text-tertiary)', lineHeight: 1.5 }}>
                {pt
                  ? 'Esta sessão não tem um diretório registrado, então só o escopo desta máquina pode ser oferecido.'
                  : 'This session has no recorded directory, so only the machine-wide scope can be offered.'}
              </span>
            )}
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button data-agx-write className="ag-tap"
              type="submit"
              disabled={busy || paste.trim() === '' || pasteRefusal !== null}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 5, borderRadius: 7,
                padding: isMobile ? '6px 14px' : '5px 11px',
                fontFamily: 'inherit', fontSize: 11.5, fontWeight: 600,
                cursor: busy || paste.trim() === '' || pasteRefusal ? 'default' : 'pointer',
                opacity: busy || paste.trim() === '' || pasteRefusal ? 0.5 : 1,
                border: '1px solid var(--anthropic-orange)', background: 'var(--anthropic-orange)', color: '#fff',
              }}
            >
              <Plus size={12} /> {busy ? (pt ? 'Adicionando…' : 'Adding…') : (pt ? 'Adicionar' : 'Add')}
            </button>
            <button className="ag-tap"
              type="button"
              onClick={() => { setAdding(false); setSaid(null) }}
              style={{
                padding: isMobile ? '6px 14px' : '5px 11px',
                borderRadius: 7, fontFamily: 'inherit', fontSize: 11.5, fontWeight: 600,
                cursor: 'pointer', border: '1px solid var(--border)', background: 'var(--bg-card)',
                color: 'var(--text-secondary)',
              }}
            >{pt ? 'Cancelar' : 'Cancel'}</button>
          </div>
        </form>
      )}

      {pasteRefusal ? <McpSaid tone="bad" text={pasteRefusal} /> : said && (
        <McpSaid tone={said.tone} text={said.tone === 'ok' ? (pt ? `Pronto: ${said.text}` : `Done: ${said.text}`) : said.text} />
      )}
    </div>
  )
}

/** What the tab says about a write: the server's sentence, or the refusal said before sending one. */
function McpSaid({ tone, text }: { tone: 'ok' | 'bad'; text: string }) {
  return (
    <p role="status" style={{
      margin: '8px 2px 0', fontSize: 10.5, lineHeight: 1.5,
      color: tone === 'ok' ? '#22c55e' : '#ef4444',
    }}>{text}</p>
  )
}

/**
 * One server's configuration, open for reading and changing.
 *
 * It exists because "editar um MCP, dai eu consigo ver o json dele" is two things at once and the
 * first is the load-bearing one: a person cannot decide whether a server is configured right
 * without seeing how it is configured. The env VALUES are not here — the server strips them and
 * keeps the keys, so what is on screen shows which variables exist without putting a credential on
 * it. Leaving a key empty sends it empty; that is a real edit, and it is the person's to make.
 */
function McpEditor({ entry, assistant, pt, busy, onCancel, onApply }: {
  entry: McpEntry; assistant: McpAssistant; pt: boolean; busy: boolean; onCancel: () => void; onApply: (json: string) => void
}) {
  const isMobile = useIsMobile()
  const [draft, setDraft] = useState(entry.config)
  // A different row is a different document; the draft must not follow the reader to it.
  useEffect(() => { setDraft(entry.config) }, [entry.scope, entry.name, entry.config])
  const changed = draft.trim() !== entry.config.trim()
  const refusal = vaultHeaderRefusal(assistant, draft, pt)
  const sc = scopeText(entry.scope, pt, assistant)
  return (
    <div style={{
      marginTop: 8, padding: 8, borderRadius: 8, display: 'flex', flexDirection: 'column', gap: 7,
      border: '1px solid var(--anthropic-orange)',
    }}>
      <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--text-primary)' }}>
        {entry.name}
        <span style={{ marginLeft: 6, fontWeight: 500, fontSize: 10.5, color: 'var(--text-tertiary)' }}>
          · {sc.label}
        </span>
      </div>
      <p style={{ margin: 0, fontSize: 10.5, lineHeight: 1.5, color: 'var(--text-tertiary)' }}>
        {assistant === 'claude'
          ? (pt
            ? 'Os valores das variáveis de ambiente não aparecem aqui — só os nomes. Deixar um vazio grava vazio.'
            : 'Environment variable VALUES are not shown here — only their names. Leaving one empty writes it empty.')
          : (pt
            ? 'Os valores de variáveis e cabeçalhos não aparecem aqui — só os nomes. Deixar um vazio mantém o que está gravado.'
            : 'Variable and header VALUES are not shown here — only their names. Leaving one empty keeps what is saved.')}
      </p>
      <textarea
        value={draft}
        onChange={e => setDraft(e.target.value)}
        rows={10}
        spellCheck={false}
        disabled={busy}
        style={{
          width: '100%', boxSizing: 'border-box', padding: '6px 8px', borderRadius: 6, resize: 'vertical',
          border: '1px solid var(--border)', background: 'var(--bg-elevated)', color: 'var(--text-primary)',
          fontFamily: 'var(--font-mono, ui-monospace, monospace)', fontSize: 11, lineHeight: 1.5,
          opacity: busy ? 0.6 : 1,
        }}
      />
      {/* What applying actually DOES, said before it is pressed — it is not an in-place edit. */}
      <p style={{ margin: 0, fontSize: 10, lineHeight: 1.5, color: 'var(--text-tertiary)' }}>
        {replaceText(assistant, pt)}
      </p>
      {refusal && <McpSaid tone="bad" text={refusal} />}
      <div style={{ display: 'flex', gap: 6 }}>
        <button data-agx-write className="ag-tap"
          onClick={() => onApply(draft)}
          disabled={busy || !changed || draft.trim() === '' || refusal !== null}
          style={{
            display: 'inline-flex', alignItems: 'center', gap: 5, borderRadius: 7,
            minHeight: 30, padding: isMobile ? '6px 14px' : '0 12px',
            fontFamily: 'inherit', fontSize: 11.5, fontWeight: 700,
            cursor: busy || !changed || refusal ? 'default' : 'pointer', opacity: busy || !changed || refusal ? 0.5 : 1,
            border: '1px solid var(--anthropic-orange)', background: 'var(--anthropic-orange)', color: '#fff',
          }}
        >
          {busy ? <AgentisticsLoader size={12} /> : null}
          {busy ? (pt ? 'Salvando…' : 'Saving…') : (pt ? 'Salvar' : 'Save')}
        </button>
        <button className="ag-tap"
          onClick={onCancel}
          disabled={busy}
          style={{
            minHeight: 30, padding: isMobile ? '6px 14px' : '0 12px', borderRadius: 7,
            fontFamily: 'inherit', fontSize: 11.5, fontWeight: 600, cursor: busy ? 'default' : 'pointer',
            border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-secondary)',
          }}
        >{pt ? 'Fechar' : 'Close'}</button>
      </div>
    </div>
  )
}

/** One configured server: what it is, where it is configured, and what it is doing right now. */
function McpRow({ entry, assistant, pt, canWrite, busy, working, check, onCheck, onRemove, onEdit }: {
  entry: McpEntry; assistant: McpAssistant; pt: boolean; canWrite: boolean; busy: boolean
  /** This row is mid-write. A removal takes a second or two and must not look inert. */
  working: boolean
  /** The last check's verdict, `'running'` while one is in flight, `null` if never asked. */
  check: { outcome: string; serverName?: string; exitCode?: number } | 'running' | null
  onCheck: () => void
  onRemove: () => void
  onEdit: () => void
}) {
  const isMobile = useIsMobile()
  const run = runText(entry.run, pt)
  const sc = scopeText(entry.scope, pt, assistant)
  return (
    <div style={{
      border: '1px solid var(--border-subtle)', borderRadius: 8, padding: '7px 9px', marginBottom: 6,
      minWidth: 0,
    }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0 }}>
        <span style={{
          fontSize: 9, fontWeight: 700, letterSpacing: 0.4, textTransform: 'uppercase',
          color: run.color, flexShrink: 0,
        }}>{run.text}</span>
        <span style={{
          fontSize: 12, fontWeight: 600, color: 'var(--text-primary)', minWidth: 0,
          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        }}>{entry.name}</span>
        {/* The built-in row has no scope to report: its note below says who provides it. */}
        {!entry.builtin && (
          <span style={{ marginLeft: 'auto', flexShrink: 0, fontSize: 10, color: 'var(--text-tertiary)' }}>{sc.label}</span>
        )}
        {canWrite && !entry.builtin && (
          <>
            <button data-agx-write
              onClick={onEdit}
              disabled={busy}
              title={pt ? 'Ver e editar o JSON' : 'View and edit the JSON'}
              aria-label={pt ? 'Editar' : 'Edit'}
              style={{
                flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                width: 22, height: 22, borderRadius: 6, padding: 0,
                cursor: busy ? 'default' : 'pointer',
                border: '1px solid var(--border-subtle)', background: 'transparent', color: 'var(--text-tertiary)',
              }}
            >
              <Pencil size={11} />
            </button>
            {/* NO `.ag-tap-icon` on this pair, and the exception is the point: Edit and Remove are
                22px with a 6px gap, so a 44px box around either reaches ~5px into the other and
                paints on top of it. On a destructive neighbour that is a mis-tap that runs
                `claude mcp remove`. Where a control needs 44px and its row has no room, the answer
                is painted height — the class is not a way to have both. */}
            <button data-agx-write
              onClick={onRemove}
              disabled={busy}
              title={pt ? 'Remover' : 'Remove'}
              aria-label={pt ? 'Remover' : 'Remove'}
              style={{
                flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                width: 22, height: 22, borderRadius: 6, padding: 0,
                cursor: busy ? 'default' : 'pointer',
                border: '1px solid var(--border-subtle)', background: 'transparent', color: 'var(--text-tertiary)',
              }}
            >
              {/* The wait is SHOWN. `claude mcp remove` takes a second or two, and a button that
                  did nothing visible for that long reads as one that did not work. */}
              {working ? <AgentisticsLoader size={11} /> : <Trash2 size={11} />}
            </button>
          </>
        )}
      </div>
      {/* DOES IT ANSWER? The row already says whether a PROCESS is up, and `idle` is the normal
          state of a good server nothing is using — which is also what a broken one looks like.
          This is what tells those two apart, and it is a CHECK, not a connection: agentistics does
          not run MCP servers, Claude Code does, once, when a session starts. */}
      <div style={{ marginTop: 4, display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
        <button data-agx-write className="ag-tap"
          onClick={onCheck}
          disabled={check === 'running'}
          style={{
            flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 5,
            minHeight: 22, padding: isMobile ? '6px 10px' : '0 7px', borderRadius: 6,
            cursor: check === 'running' ? 'default' : 'pointer',
            border: '1px solid var(--border-subtle)', background: 'transparent',
            color: 'var(--text-secondary)', fontFamily: 'inherit', fontSize: 10.5,
          }}
        >
          {check === 'running' ? <AgentisticsLoader size={11} /> : <Plug size={11} />}
          {pt ? 'Testar' : 'Check'}
        </button>
        {check !== null && check !== 'running' && (() => {
          const v = mcpCheckText(check, pt)
          return (
            <span style={{ fontSize: 10.5, lineHeight: 1.45, color: v.color, minWidth: 0 }}>
              {v.text}
            </span>
          )
        })()}
      </div>
      {entry.builtin && (
        <div style={{ marginTop: 3, fontSize: 10.5, lineHeight: 1.5, color: 'var(--text-tertiary)' }}>{builtinText(pt)}</div>
      )}
      {entry.enabled === false && (
        <div style={{ marginTop: 3, fontSize: 10.5, lineHeight: 1.5, color: '#f59e0b' }}>
          {pt ? 'Desativado na configuração.' : 'Disabled in the configuration.'}
        </div>
      )}
      {/* WHY the status says what it says — the sentence, never a colour alone. */}
      {run.detail && (
        <div style={{ marginTop: 3, fontSize: 10.5, lineHeight: 1.5, color: 'var(--text-tertiary)' }}>{run.detail}</div>
      )}
      <div style={{
        marginTop: 3, fontSize: 10.5, color: 'var(--text-tertiary)', wordBreak: 'break-word',
        fontFamily: 'var(--font-mono, ui-monospace, monospace)',
      }}>
        {entry.url ?? [entry.command, ...(entry.args ?? [])].filter(Boolean).join(' ')}
      </div>
      {/* Environment VARIABLE NAMES only. One configured server here holds a database URI with
          credentials in it, and a value that reaches this panel is on a screen forever. */}
      {entry.envKeys && entry.envKeys.length > 0 && (
        <div style={{ marginTop: 3, fontSize: 10, color: 'var(--text-tertiary)' }}>
          {pt ? 'variáveis: ' : 'env: '}{entry.envKeys.join(', ')}
        </div>
      )}
    </div>
  )
}

/**
 * A spinner that actually SPINS, through the class this file already uses everywhere else.
 *
 * The new tabs drew lucide's `Loader` glyph STILL, which on a read that takes several seconds reads
 * as a frozen icon rather than as work in progress — reported as "não teve nenhum loader
 * indicando". Motion is the whole signal, and `ag-working-spin` is where this codebase keeps it.
 */
function Spinner({ size = 16 }: { size?: number }) {
  return <Loader size={size} className="ag-working-spin" />
}

/** OPEN / MERGED / CLOSED, in the colours GitHub itself uses, so the state is read before the word. */
function PrState({ state, draft, pt }: { state: string; draft: boolean; pt: boolean }) {
  const s = draft ? 'DRAFT' : state.toUpperCase()
  const colour = s === 'MERGED' ? '#a371f7' : s === 'CLOSED' ? 'var(--accent-red)'
    : s === 'DRAFT' ? 'var(--text-tertiary)' : '#3fb950'
  const label = pt
    ? ({ OPEN: 'aberto', MERGED: 'merged', CLOSED: 'fechado', DRAFT: 'rascunho' } as Record<string, string>)[s] ?? s.toLowerCase()
    : s.toLowerCase()
  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center', gap: 4, padding: '1px 7px', borderRadius: 999,
      fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em',
      color: colour, border: `1px solid ${colour}`,
    }}>{label}</span>
  )
}

/** The review decision, and ONLY when GitHub actually stated one — see `parsePrList`. */
function PrReview({ review, pt }: { review: string; pt: boolean }) {
  const map: Record<string, { pt: string; en: string; colour: string }> = {
    APPROVED: { pt: 'aprovado', en: 'approved', colour: '#3fb950' },
    CHANGES_REQUESTED: { pt: 'mudanças pedidas', en: 'changes requested', colour: 'var(--anthropic-orange)' },
    REVIEW_REQUIRED: { pt: 'aguarda review', en: 'review required', colour: 'var(--text-tertiary)' },
  }
  const e = map[review]
  if (!e) return null
  return (
    <span style={{ fontSize: 10, fontWeight: 650, color: e.colour }}>{pt ? e.pt : e.en}</span>
  )
}
