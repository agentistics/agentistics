import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import type { SessionMeta } from '@agentistics/core'
import {
  DEFAULT_NOTIFICATION_SETTINGS, handleSessionStateTransitions, notifyFleetTransitions, observeDeliveries,
  fleetActivityStates, resetNotificationMemory, saveNotificationSettings, type SessionActivity,
} from './sessionNotifications'
import { setSessionMuted } from './mutedSessions'
import { setMuteWorkers, setSessionRole, __resetRoleChecksForTest } from './sessionRoles'
import { postSwitch } from './accountSwitch'
import { getReopening } from './reopeningStore'
import { readNayAlerts, releaseDue, snoozeAlert } from './nayNotifyStore'

/**
 * These tests exist because this module interrupts the user: a card, a sound and the bell (in-app
 * only since 2026-09-30 — what is observed here is each DELIVERY as decided, via `observeDeliveries`). A wrong number on a chart is read by someone who chose to look at the chart; a wrong
 * notification interrupts whatever they were doing instead. So the two failures pinned here are the
 * two that were live in production — one that fired alerts nobody asked for, and one that put a
 * Portuguese word inside an English sentence.
 */

/** A minimal localStorage, so the module runs outside a browser; deliveries are observed directly. */
/** `window = globalThis` below must not outlive the file: later files decide "is there a DOM" with `'window' in globalThis`. */
let windowBefore: PropertyDescriptor | undefined
let windowSaved = false
function installBrowser(): { notifications: Array<{ title: string; body: string }> } {
  const store = new Map<string, string>()
  const notifications: Array<{ title: string; body: string }> = []
  const g = globalThis as Record<string, unknown>
  if (!windowSaved) { windowBefore = Object.getOwnPropertyDescriptor(globalThis, 'window'); windowSaved = true }
  g.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v) },
    removeItem: (k: string) => { store.delete(k) },
  }
  g.window = g
  observeDeliveries(d => { notifications.push({ title: d.title, body: d.body }) })
  // Sound is a no-op here: `playNotificationSound` swallows a missing AudioContext by design.
  saveNotificationSettings({
    ...DEFAULT_NOTIFICATION_SETTINGS,
    enabled: true,
    soundEnabled: false,
    events: { 'waiting-approval': true, waiting: true, working: true, exited: true, stale: true },
  })
  return { notifications }
}

const session = (id: string): SessionMeta => ({
  session_id: id,
  project_path: '/home/padawan/agentistics',
  harness: 'claude',
  first_prompt: 'the migration one',
} as SessionMeta)

let captured: Array<{ title: string; body: string }>

beforeEach(() => { captured = installBrowser().notifications; resetNotificationMemory() })
afterEach(() => {
  const g = globalThis as Record<string, unknown>
  observeDeliveries(null)
  delete g.localStorage
  if (windowSaved) {
    if (windowBefore) Object.defineProperty(globalThis, 'window', windowBefore)
    else delete g.window
    windowBefore = undefined; windowSaved = false
  }
  setSessionRole('mute-worker-managed', null)
  setSessionRole('mute-worker-conversation', null)
  setSessionRole('mute-leader', null)
  setMuteWorkers(false)
})

const map = new Map([['a', session('a')], ['b', session('b')]])

describe('what counts as news', () => {
  it('working to idle is silent, but idle to exited announces exactly once', () => {
    handleSessionStateTransitions({ a: 'working' }, { a: 'idle' }, map, 'en')
    expect(captured).toHaveLength(0)
    handleSessionStateTransitions({ a: 'idle' }, { a: 'exited' }, map, 'en')
    expect(captured).toHaveLength(1)
    expect(captured[0]!.title).toContain('Session Closed')
  })
  it('says nothing when a state has not changed', () => {
    const same: Record<string, SessionActivity> = { a: 'waiting' }
    handleSessionStateTransitions(same, same, map, 'en')
    expect(captured).toHaveLength(0)
  })

  it('reports a real transition', () => {
    handleSessionStateTransitions({ a: 'working' }, { a: 'waiting-approval' }, map, 'en')
    expect(captured).toHaveLength(1)
    expect(captured[0]!.title).toContain('Needs Approval')
  })

  it('would announce every running session against an EMPTY previous map', () => {
    // The production bug, pinned as the behaviour of this function rather than hidden: with no
    // previous state every session looks new. That is correct HERE — a session that appears really
    // is news — and catastrophic when the caller hands it a cold start, which is why the page now
    // takes a silent baseline on its first poll before it ever calls this. Both halves are needed:
    // if this ever stops firing for genuinely new sessions, the page's guard would hide it.
    handleSessionStateTransitions({}, { a: 'waiting', b: 'waiting-approval' }, map, 'en')
    expect(captured).toHaveLength(2)
  })
})

describe('the language of the sentence', () => {
  it('keeps an English notification entirely English', () => {
    // It read "Session … (CLAUDE CODE em agentistics) is waiting …" — one Portuguese connector in
    // the middle of an English sentence, on a surface people read at a glance.
    handleSessionStateTransitions({ a: 'working' }, { a: 'waiting' }, map, 'en')
    expect(captured[0]!.body).toContain(' in agentistics')
    expect(captured[0]!.body).not.toContain(' em ')
  })

  it('keeps a Portuguese notification Portuguese', () => {
    handleSessionStateTransitions({ a: 'working' }, { a: 'waiting' }, map, 'pt')
    expect(captured[0]!.body).toContain(' em agentistics')
  })
})


describe('the caller that was missing — the live fleet', () => {
  it('announces nothing on the FIRST snapshot, and returns the states to compare against', () => {
    // Opening a machine with nine blocked sessions must not greet the reader with nine toasts
    // about things that happened while they were away.
    const rows = [{ id: 'a', state: 'waiting-approval' }, { id: 'b', state: 'working' }]
    const out = notifyFleetTransitions(null, rows, 'en')
    expect(out).toEqual({ a: 'waiting-approval', b: 'working' })
    expect(captured).toHaveLength(0)
  })

  it('rings on a CONFIRMED transition and stays quiet on the level', () => {
    const first = notifyFleetTransitions(null, [{ id: 'a', state: 'working' }], 'en')
    expect(captured).toHaveLength(0)
    // First sighting of `waiting` — held back until it is seen again.
    const second = notifyFleetTransitions(first, [{ id: 'a', state: 'waiting' }], 'en')
    expect(captured).toHaveLength(0)
    const third = notifyFleetTransitions(second, [{ id: 'a', state: 'waiting' }], 'en')
    expect(captured).toHaveLength(1)
    notifyFleetTransitions(third, [{ id: 'a', state: 'waiting' }], 'en')
    expect(captured).toHaveLength(1)
  })

  it('a state that FLICKERS for one poll is never announced', () => {
    // The reported storm: a pane repaints, the row reads `working` for a single poll and goes back.
    let snap = notifyFleetTransitions(null, [{ id: 'a', state: 'waiting' }], 'en')
    for (let i = 0; i < 6; i++) {
      snap = notifyFleetTransitions(snap, [{ id: 'a', state: i % 2 === 0 ? 'working' : 'waiting' }], 'en')
    }
    expect(captured).toHaveLength(0)
  })

  it('a row that leaves the fleet is forgotten, so its return is news again', () => {
    let snap = notifyFleetTransitions(null, [{ id: 'a', state: 'working' }], 'en')
    snap = notifyFleetTransitions(snap, [], 'en')
    expect(snap).toEqual({})
  })

  it('has no words for what a row IS, so those are not events', () => {
    const out = notifyFleetTransitions(null, [
      { id: 'a', state: 'lost' }, { id: 'b', state: 'closed' }, { id: 'c', state: 'unknown' },
    ], 'en')
    expect(out).toEqual({})
  })

  it('names the session from the fleet ROW — it is not a transcript', () => {
    const row = (state: string) =>
      [{ id: 'a', state, title: 'the migration one', cwd: '/home/padawan/agentistics', harness: 'claude' }]
    let snap = notifyFleetTransitions(null, row('working'), 'en')
    // Two polls, because a state is only announced once it has been confirmed.
    snap = notifyFleetTransitions(snap, row('waiting'), 'en')
    notifyFleetTransitions(snap, row('waiting'), 'en')
    expect(captured[0]?.title).toContain('the migration one')
    expect(captured[0]?.body).toContain('agentistics')
  })
})

describe('a row nobody watched arrive is not an event that happened', () => {
  /**
   * The report: "notificações de sessões FECHADAS estão disparando para sessões que já fecharam."
   *
   * A SECOND rule, composed with the two-poll confirmation above rather than replacing it. That one
   * settles WHEN a state is believed; this one settles whether believing it is NEWS. Rows join and
   * leave this list for reasons that are not the session changing state — a short-lived session
   * born and finished inside one poll interval, a retired predecessor `collapseSupersededSessions`
   * hides and shows again, a row reading `lost` for one poll (which has no words here, so it leaves
   * the map) and returning as `exited` on the next. Each arrives with no previous state, and the
   * confirmation alone only DELAYS the announcement by one poll.
   *
   * Every test here polls the same fleet TWICE, because that is what confirmation costs.
   */
  /** Poll the same rows twice — one state, confirmed. Returns the snapshot to carry forward. */
  const settle = (
    prev: Record<string, SessionActivity> | null,
    rows: { id: string; state: string }[],
  ): Record<string, SessionActivity> => {
    const once = notifyFleetTransitions(prev, rows, 'en')
    return notifyFleetTransitions(once, rows, 'en')
  }

  it('does not announce a session first seen already finished', () => {
    const alive = settle(null, [{ id: 'a', state: 'working' }])
    settle(alive, [{ id: 'a', state: 'working' }, { id: 'b', state: 'exited' }])
    expect(captured).toHaveLength(0)
  })

  it('still announces a session it watched finish', () => {
    const alive = settle(null, [{ id: 'a', state: 'working' }])
    settle(alive, [{ id: 'a', state: 'exited' }])
    expect(captured).toHaveLength(1)
    expect(captured[0]!.title).toContain('Session Closed')
  })

  it('does not re-announce a finished row that left the list and came back', () => {
    // `lost` carries no words here, so the row drops out of the activity map and returns with no
    // previous state — which is exactly the flapping case, and it rang every time it came back.
    const alive = settle(null, [{ id: 'a', state: 'working' }])
    const ended = settle(alive, [{ id: 'a', state: 'exited' }])
    expect(captured).toHaveLength(1)
    const gone = settle(ended, [{ id: 'a', state: 'lost' }])
    settle(gone, [{ id: 'a', state: 'exited' }])
    expect(captured).toHaveLength(1)
  })

  it('records a first-sighted row so its NEXT change is news', () => {
    // Withholding the announcement must not withhold the BASELINE, or a row first seen as
    // `working` could never announce anything it did afterwards.
    const alive = settle(null, [{ id: 'a', state: 'working' }])
    const both = settle(alive, [{ id: 'a', state: 'working' }, { id: 'b', state: 'working' }])
    expect(captured).toHaveLength(0)
    expect(both).toEqual({ a: 'working', b: 'working' })
    settle(both, [{ id: 'a', state: 'working' }, { id: 'b', state: 'waiting' }])
    expect(captured).toHaveLength(1)
    expect(captured[0]!.title).toContain('Waiting Input')
  })

  it('makes the ONE exception for a session blocked on a person', () => {
    // Silence on `waiting-approval` costs the session itself: it stays blocked until somebody
    // answers, and there may never be another transition to ring on.
    const alive = settle(null, [{ id: 'a', state: 'working' }])
    settle(alive, [{ id: 'a', state: 'working' }, { id: 'b', state: 'waiting-approval' }])
    expect(captured).toHaveLength(1)
    expect(captured[0]!.title).toContain('Needs Approval')
  })

  it('still waits for the confirmation before making that exception', () => {
    // The exception is about whether a state is NEWS, never about whether it is real — a
    // `waiting-approval` seen for a single poll is exactly the flicker the rule above exists for.
    const alive = settle(null, [{ id: 'a', state: 'working' }])
    notifyFleetTransitions(alive, [{ id: 'a', state: 'working' }, { id: 'b', state: 'waiting-approval' }], 'en')
    expect(captured).toHaveLength(0)
  })
})


describe('a muted session', () => {
  const rows = (state: string) => [{ id: 'm1', conversationId: 'conv-1', state, title: 'quiet one', cwd: '/home/padawan/agentistics', harness: 'claude' }]

  it('delivers nothing, yet its waiting state is still reported', () => {
    setSessionMuted('conv-1', true)
    let prev: Record<string, SessionActivity> | null = notifyFleetTransitions(null, rows('working'), 'en')
    prev = notifyFleetTransitions(prev, rows('working'), 'en')
    prev = notifyFleetTransitions(prev, rows('waiting'), 'en')
    prev = notifyFleetTransitions(prev, rows('waiting'), 'en')
    expect(captured).toEqual([])
    expect(fleetActivityStates(rows('waiting')).m1).toBe('waiting')
    setSessionMuted('conv-1', false)
  })

  it('delivers again once unmuted (the mute is the only difference)', () => {
    let prev: Record<string, SessionActivity> | null = notifyFleetTransitions(null, rows('working'), 'en')
    prev = notifyFleetTransitions(prev, rows('working'), 'en')
    prev = notifyFleetTransitions(prev, rows('waiting'), 'en')
    prev = notifyFleetTransitions(prev, rows('waiting'), 'en')
    expect(captured.length).toBeGreaterThan(0)
  })
})

describe('muted workers', () => {
  let sounds = 0
  let bells: string[] = []
  const originalFetch = globalThis.fetch
  const originalDocument = globalThis.document
  const originalAudioContext = globalThis.AudioContext

  beforeEach(() => {
    sounds = 0
    bells = []
    const g = globalThis as Record<string, unknown>
    g.document = { visibilityState: 'visible' }
    g.AudioContext = class {
      state = 'running'
      currentTime = 0
      destination = {}
      createGain() {
        return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }
      }
      createOscillator() {
        return { frequency: { setValueAtTime() {} }, connect() {}, start() { sounds++ }, stop() {} }
      }
    }
    g.fetch = async (url: unknown, init?: RequestInit) => {
      if (String(url) === '/api/notifications' && init?.method === 'POST') bells.push(String(init.body))
      return new Response(null, { status: 204 })
    }
    saveNotificationSettings({
      ...DEFAULT_NOTIFICATION_SETTINGS, soundEnabled: true,
      events: { ...DEFAULT_NOTIFICATION_SETTINGS.events, working: true },
      eventSounds: { 'waiting-approval': 'chime', waiting: 'chime', working: 'chime', exited: 'chime', stale: 'chime', nay: 'chime' },
    })
  })

  afterEach(() => {
    const g = globalThis as Record<string, unknown>
    g.fetch = originalFetch
    if (originalDocument === undefined) delete g.document
    else g.document = originalDocument
    if (originalAudioContext === undefined) delete g.AudioContext
    else g.AudioContext = originalAudioContext
    resetNotificationMemory()
  })

  it('suppresses turn, approval and responded events before any sidebar row renders', () => {
    setSessionRole('mute-worker-conversation', 'worker')
    setMuteWorkers(true)
    const rows = [{ id: 'mute-worker-managed', conversationId: 'mute-worker-conversation', state: 'working' }]
    let prev = notifyFleetTransitions(null, rows, 'en')
    for (const state of ['waiting', 'waiting-approval', 'working']) {
      prev = notifyFleetTransitions(prev, [{ ...rows[0]!, state }], 'en')
      prev = notifyFleetTransitions(prev, [{ ...rows[0]!, state }], 'en')
    }
    expect(captured).toHaveLength(0)
    expect(bells).toEqual([])
    expect(readNayAlerts()).toEqual([])
    expect(sounds).toBe(0)
  })

  it('mutes a fresh worker whose role is only on the server, under the managed id, when the cache is stale', async () => {
    setMuteWorkers(true)
    const base = globalThis.fetch
    ;(globalThis as Record<string, unknown>).fetch = async (url: unknown, init?: RequestInit) =>
      String(url) === '/api/session-roles' && !init?.method
        ? new Response(JSON.stringify({ roles: { 'fresh-managed': 'worker' } }), { status: 200 })
        : base(url as string, init)
    const row = { id: 'fresh-managed', conversationId: 'fresh-conversation' }
    let prev = notifyFleetTransitions(null, [{ ...row, state: 'working' }], 'en')
    prev = notifyFleetTransitions(prev, [{ ...row, state: 'waiting' }], 'en')
    prev = notifyFleetTransitions(prev, [{ ...row, state: 'waiting' }], 'en')
    await new Promise(r => setTimeout(r, 20))
    expect(captured).toHaveLength(0)
    expect(readNayAlerts()).toEqual([])
    expect(sounds).toBe(0)
    setSessionRole('fresh-managed', null)
  })

  const withRolesFetch = (roles: Record<string, string>, counter: { n: number }, delay = 0) => {
    const base = globalThis.fetch
    ;(globalThis as Record<string, unknown>).fetch = async (url: unknown, init?: RequestInit) => {
      if (String(url) === '/api/session-roles' && !init?.method) {
        counter.n++
        if (delay) await new Promise(r => setTimeout(r, delay))
        return new Response(JSON.stringify({ roles }), { status: 200 })
      }
      return base(url as string, init)
    }
    return () => { ;(globalThis as Record<string, unknown>).fetch = base }
  }

  it('still mutes a fresh worker while a role write is pending', async () => {
    __resetRoleChecksForTest()
    setMuteWorkers(true)
    const c = { n: 0 }
    const restore = withRolesFetch({ 'pw-managed': 'worker' }, c)
    setSessionRole('other-session', 'leader') // leaves a write pending
    const row = { id: 'pw-managed', conversationId: 'pw-conv' }
    let prev = notifyFleetTransitions(null, [{ ...row, state: 'working' }], 'en')
    prev = notifyFleetTransitions(prev, [{ ...row, state: 'waiting' }], 'en')
    prev = notifyFleetTransitions(prev, [{ ...row, state: 'waiting' }], 'en')
    await new Promise(r => setTimeout(r, 30))
    restore()
    setSessionRole('other-session', null)
    setMuteWorkers(false)
    await new Promise(r => setTimeout(r, 10))
    expect(captured).toHaveLength(0)
    expect(sounds).toBe(0)
  })

  it('shares one GET across sessions and does not re-ask for a session already checked', async () => {
    __resetRoleChecksForTest()
    setMuteWorkers(true)
    const c = { n: 0 }
    const restore = withRolesFetch({}, c, 10)
    const rows = ['a', 'b', 'c'].map(id => ({ id: `s-${id}`, conversationId: `c-${id}` }))
    let prev = notifyFleetTransitions(null, rows.map(r => ({ ...r, state: 'working' })), 'en')
    prev = notifyFleetTransitions(prev, rows.map(r => ({ ...r, state: 'waiting' })), 'en')
    prev = notifyFleetTransitions(prev, rows.map(r => ({ ...r, state: 'waiting' })), 'en')
    await new Promise(r => setTimeout(r, 60))
    expect(c.n).toBe(1)
    // later transitions of the same sessions do not ask again
    prev = notifyFleetTransitions(prev, rows.map(r => ({ ...r, state: 'working' })), 'en')
    prev = notifyFleetTransitions(prev, rows.map(r => ({ ...r, state: 'working' })), 'en')
    prev = notifyFleetTransitions(prev, rows.map(r => ({ ...r, state: 'waiting' })), 'en')
    prev = notifyFleetTransitions(prev, rows.map(r => ({ ...r, state: 'waiting' })), 'en')
    await new Promise(r => setTimeout(r, 60))
    restore()
    setMuteWorkers(false)
    expect(c.n).toBe(1)
  })

  it('drops a delivery whose session left waiting while the role was being fetched', async () => {
    __resetRoleChecksForTest()
    setMuteWorkers(true)
    const c = { n: 0 }
    const restore = withRolesFetch({}, c, 30)
    const row = { id: 'late-managed', conversationId: 'late-conv' }
    let prev = notifyFleetTransitions(null, [{ ...row, state: 'working' }], 'en')
    prev = notifyFleetTransitions(prev, [{ ...row, state: 'waiting' }], 'en')
    prev = notifyFleetTransitions(prev, [{ ...row, state: 'waiting' }], 'en')
    // the session resumed work before the GET answered
    prev = notifyFleetTransitions(prev, [{ ...row, state: 'working' }], 'en')
    prev = notifyFleetTransitions(prev, [{ ...row, state: 'working' }], 'en')
    await new Promise(r => setTimeout(r, 80))
    restore()
    expect(readNayAlerts().filter(a => a.sessionId === 'late-managed')).toEqual([])
    expect(readNayAlerts()).toEqual([])
  })

  for (const conversationRole of ['leader', 'worker'] as const) {
    const managedRole = conversationRole === 'leader' ? 'worker' : 'leader'
    const muted = conversationRole === 'worker'

    it(`uses conversation ${conversationRole} over managed ${managedRole} for every delivery channel`, () => {
      setSessionRole('mute-worker-managed', managedRole)
      setSessionRole('mute-worker-conversation', conversationRole)
      setMuteWorkers(true)
      const row = { id: 'mute-worker-managed', conversationId: 'mute-worker-conversation' }
      let prev = notifyFleetTransitions(null, [{ ...row, state: 'working' }], 'en')
      for (const state of ['waiting', 'waiting-approval', 'working']) {
        prev = notifyFleetTransitions(prev, [{ ...row, state }], 'en')
        prev = notifyFleetTransitions(prev, [{ ...row, state }], 'en')
        expect(readNayAlerts()).toHaveLength(muted || state === 'working' ? 0 : 1)
      }
      expect(captured).toHaveLength(muted ? 0 : 3)
      expect(bells).toHaveLength(muted ? 0 : 3)
      expect(sounds).toBe(muted ? 0 : 9)
    })

    it(`uses conversation ${conversationRole} over managed ${managedRole} when a snoozed alert returns`, async () => {
      setSessionRole('mute-worker-managed', managedRole)
      setSessionRole('mute-worker-conversation', conversationRole)
      setMuteWorkers(false)
      const row = { id: 'mute-worker-managed', conversationId: 'mute-worker-conversation' }
      let prev = notifyFleetTransitions(null, [{ ...row, state: 'working' }], 'en')
      prev = notifyFleetTransitions(prev, [{ ...row, state: 'waiting-approval' }], 'en')
      notifyFleetTransitions(prev, [{ ...row, state: 'waiting-approval' }], 'en')
      expect(readNayAlerts()).toHaveLength(1)
      expect(sounds).toBe(3)
      snoozeAlert(readNayAlerts()[0]!.key, 60_000, 0)
      setMuteWorkers(true)
      releaseDue(60_000)
      await Promise.resolve()
      expect(readNayAlerts()).toHaveLength(muted ? 0 : 1)
      expect(sounds).toBe(muted ? 3 : 6)
      expect(bells).toHaveLength(1)
    })
  }

  for (const muteOnReturn of [false, true]) {
    it(`a snoozed worker approval ${muteOnReturn ? 'stays silent when muted' : 'returns with sound when unmuted'}`, async () => {
      setSessionRole('mute-worker-conversation', 'worker')
      setMuteWorkers(false)
      const row = { id: 'mute-worker-managed', conversationId: 'mute-worker-conversation' }
      let prev = notifyFleetTransitions(null, [{ ...row, state: 'working' }], 'en')
      prev = notifyFleetTransitions(prev, [{ ...row, state: 'waiting-approval' }], 'en')
      notifyFleetTransitions(prev, [{ ...row, state: 'waiting-approval' }], 'en')
      expect(captured[0]?.title).toContain('Needs Approval')
      expect(bells).toHaveLength(1)
      expect(readNayAlerts()).toHaveLength(1)
      expect(sounds).toBe(3)
      const alert = readNayAlerts()[0]!
      expect(alert.kind).toBe('approval')
      snoozeAlert(alert.key, 60_000, 0)
      expect(readNayAlerts()).toEqual([])
      setMuteWorkers(muteOnReturn)
      releaseDue(60_000)
      await Promise.resolve()
      expect(readNayAlerts()).toHaveLength(muteOnReturn ? 0 : 1)
      expect(sounds).toBe(muteOnReturn ? 3 : 6)
      expect(bells).toHaveLength(1)
    })
  }

  it('still notifies leaders and untyped sessions', async () => {
    setSessionRole('mute-leader', 'leader')
    setMuteWorkers(true)
    let prev = notifyFleetTransitions(null, [
      { id: 'mute-leader', state: 'working' },
      { id: 'mute-untyped', state: 'working' },
    ], 'en')
    prev = notifyFleetTransitions(prev, [
      { id: 'mute-leader', state: 'waiting' },
      { id: 'mute-untyped', state: 'waiting' },
    ], 'en')
    notifyFleetTransitions(prev, [
      { id: 'mute-leader', state: 'waiting' },
      { id: 'mute-untyped', state: 'waiting' },
    ], 'en')
    await new Promise(r => setTimeout(r, 20)) // an untyped session asks the server for its role first
    expect(captured).toHaveLength(2)
    expect(bells).toHaveLength(2)
    expect(readNayAlerts()).toHaveLength(2)
    expect(sounds).toBe(6)
  })
})


describe('account switches announce continuation instead of a generic exit', () => {
  const originalFetch = globalThis.fetch
  const originalDocument = globalThis.document
  let bells: string[]
  const source = { id: 'switch-source', conversationId: 'switch-conversation', state: 'working', harness: 'claude' }

  beforeEach(() => {
    bells = []
    ;(globalThis as Record<string, unknown>).document = { visibilityState: 'visible' }
    globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
      if (String(url) === '/api/notifications' && init?.method === 'POST') {
        bells.push(JSON.parse(String(init.body)).code)
      }
      return new Response(null, { status: 204 })
    }) as typeof fetch
  })
  afterEach(() => {
    globalThis.fetch = originalFetch
    if (originalDocument === undefined) delete (globalThis as Record<string, unknown>).document
    else globalThis.document = originalDocument
  })

  for (const ok of [true, false]) {
    it(`${ok ? 'successful switch' : 'single failure with fallback'} keeps the exit out of the bell`, async () => {
      // Both outcomes return a new live row for the exact same conversation, even when ok=false.
      let respond!: (response: Response) => void
      const notificationFetch = globalThis.fetch
      globalThis.fetch = ((url: unknown, init?: RequestInit) =>
        String(url).startsWith('/api/fleet/switch-account')
          ? new Promise<Response>(resolve => { respond = resolve })
          : notificationFetch(url as string, init)) as typeof fetch
      let prev = notifyFleetTransitions(null, [source], 'en')
      const request = postSwitch(source.id, 'other-account', false, 'en')
      for (let poll = 0; poll < 3; poll++) {
        prev = notifyFleetTransitions(prev, [{ ...source, state: 'exited' }], 'en')
      }
      expect(bells).toEqual([])
      respond(Response.json({ ok, id: ok ? 'target-account' : 'previous-account', message: 'Continued' }))
      expect(await request).toMatchObject({ ok })
      const rows = [
        { ...source, state: 'exited' },
        { ...source, id: ok ? 'target-account' : 'previous-account', state: 'waiting' },
      ]
      prev = notifyFleetTransitions(prev, rows, 'en')
      prev = notifyFleetTransitions(prev, rows, 'en')
      notifyFleetTransitions(prev, rows, 'en')
      expect(prev[source.id]).toBe('exited')
      expect(bells).not.toContain('session.exited')
      expect(captured).toHaveLength(0)
    })
  }

  it('defers an exit during the request, then keeps it after double failure', async () => {
    let respond!: (response: Response) => void
    const notificationFetch = globalThis.fetch
    globalThis.fetch = ((url: unknown, init?: RequestInit) =>
      String(url).startsWith('/api/fleet/switch-account')
        ? new Promise<Response>(resolve => { respond = resolve })
        : notificationFetch(url as string, init)) as typeof fetch
    let prev = notifyFleetTransitions(null, [source], 'en')
    const request = postSwitch(source.id, 'other-account', false, 'en')
    expect(getReopening().has(source.id)).toBe(true)
    const ended = [{ ...source, state: 'exited' }]
    prev = notifyFleetTransitions(prev, ended, 'en')
    prev = notifyFleetTransitions(prev, ended, 'en')
    expect(bells).toEqual([])
    expect(prev[source.id]).toBe('working')
    respond(Response.json({ ok: false, message: 'Both starts failed', ended: true, endedId: source.id }))
    expect(await request).toMatchObject({ ended: true })
    expect(getReopening().has(source.id)).toBe(false)
    prev = notifyFleetTransitions(prev, ended, 'en')
    notifyFleetTransitions(prev, ended, 'en')
    expect(bells).toEqual(['session.exited'])
  })


  for (const state of ['working', 'waiting', 'waiting-approval', 'idle', 'exited', 'lost', 'unknown', 'closed', 'missing']) {
    it(`cross-harness handoff to a ${state} successor only suppresses a live continuation`, () => {
      const linked = { ...source, handoffTo: 'cross-harness-target' }
      let prev = notifyFleetTransitions(null, [linked], 'en')
      const target = { id: linked.handoffTo, conversationId: 'new-conversation', harness: 'codex', state }
      const rows = [{ ...linked, state: 'exited' }, ...(state === 'missing' ? [] : [target])]
      prev = notifyFleetTransitions(prev, rows, 'en')
      const live = ['working', 'waiting', 'waiting-approval', 'idle'].includes(state)
      expect(bells.filter(code => code === 'session.exited')).toEqual(live ? [] : ['session.exited'])
      prev = notifyFleetTransitions(prev, rows, 'en')
      notifyFleetTransitions(prev, rows, 'en')
      expect(bells.filter(code => code === 'session.exited')).toEqual(live ? [] : ['session.exited'])
    })
  }

  for (const success of [true, false]) {
    it(`retains an exit through source removal during a switch, then ${success ? 'suppresses continuation' : 'announces failure'}`, async () => {
      let respond!: (response: Response) => void
      const notificationFetch = globalThis.fetch
      globalThis.fetch = ((url: unknown, init?: RequestInit) =>
        String(url).startsWith('/api/fleet/switch-account')
          ? new Promise<Response>(resolve => { respond = resolve })
          : notificationFetch(url as string, init)) as typeof fetch
      let prev = notifyFleetTransitions(null, [source], 'en')
      const request = postSwitch(source.id, 'other-account', false, 'en')
      prev = notifyFleetTransitions(prev, [{ ...source, state: 'exited' }], 'en')
      prev = notifyFleetTransitions(prev, [], 'en')
      // A removed source may reappear before the request finishes; it is still the same pending end.
      prev = notifyFleetTransitions(prev, [{ ...source, state: 'exited' }], 'en')
      prev = notifyFleetTransitions(prev, [], 'en')
      expect(bells).toEqual([])
      respond(Response.json(success
        ? { ok: true, id: 'successor', message: 'Continued' }
        : { ok: false, ended: true, endedId: source.id, message: 'Failed' }))
      await request
      const rows = success ? [{ ...source, id: 'successor', state: 'waiting' }] : []
      prev = notifyFleetTransitions(prev, rows, 'en')
      notifyFleetTransitions(prev, rows, 'en')
      expect(bells).toEqual(success ? [] : ['session.exited'])
    })
  }

  it('keeps a plain kill even with an unrelated live session in the same folder', () => {
    let prev = notifyFleetTransitions(null, [source], 'en')
    const rows = [
      { ...source, state: 'exited' },
      { ...source, id: 'unrelated', conversationId: 'different-conversation' },
    ]
    prev = notifyFleetTransitions(prev, rows, 'en')
    notifyFleetTransitions(prev, rows, 'en')
    expect(bells).toEqual(['session.exited'])
  })

  it('keeps an exit when the linked continuation has also ended', () => {
    let prev = notifyFleetTransitions(null, [source], 'en')
    const rows = [{ ...source, state: 'exited' }, { ...source, id: 'failed-continuation', state: 'exited' }]
    prev = notifyFleetTransitions(prev, rows, 'en')
    notifyFleetTransitions(prev, rows, 'en')
    expect(bells).toEqual(['session.exited'])
  })
})

describe('authoritative session ends do not need a second SSE change', () => {
  for (const state of ['working', 'waiting']) {
    it(`announces a kill while ${state} on the first exit, exactly once after vanishing`, () => {
      const source = { id: 'killed', state, title: 'Killed worker', cwd: '/repo/task', harness: 'codex' }
      let prev = notifyFleetTransitions(null, [source], 'en')
      prev = notifyFleetTransitions(prev, [{ ...source, state: 'exited' }], 'en')
      expect(captured).toHaveLength(1)
      expect(captured[0]!.title).toContain('Session Closed')
      expect(captured[0]!.body).toContain('Killed worker')
      prev = notifyFleetTransitions(prev, [], 'en')
      prev = notifyFleetTransitions(prev, [{ ...source, state: 'exited' }], 'en')
      notifyFleetTransitions(prev, [{ ...source, state: 'exited' }], 'en')
      expect(captured).toHaveLength(1)
    })
  }

  it('keeps old exited rows silent on page load and subsequent snapshots', () => {
    const rows = [{ id: 'old', state: 'exited' }]
    let prev = notifyFleetTransitions(null, rows, 'en')
    prev = notifyFleetTransitions(prev, rows, 'en')
    notifyFleetTransitions(prev, rows, 'en')
    expect(captured).toHaveLength(0)
  })

  it('recognizes an end of a newly observed live row before activity confirmation', () => {
    let prev = notifyFleetTransitions(null, [], 'en')
    prev = notifyFleetTransitions(prev, [{ id: 'new', state: 'working' }], 'en')
    notifyFleetTransitions(prev, [{ id: 'new', state: 'exited' }], 'en')
    expect(captured).toHaveLength(1)
  })
})
