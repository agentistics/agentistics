import { describe, expect, it } from 'bun:test'
import { CANCEL_PX, IDLE, LOCK_PX, MIN_MS, elapsedMs, formatClock, isApplePlatform, isRecordShortcut, micErrorMessage, recordShortcutLabel, recording, reduce, type RecEvent, type RecState } from './voiceRecorder'

/** Run a sequence of events, collecting every effect. */
function run(events: RecEvent[], from: RecState = IDLE): { state: RecState; effects: string[] } {
  let s = from
  const effects: string[] = []
  for (const e of events) {
    const out = reduce(s, e)
    s = out.state
    if (out.effect !== 'none') effects.push(out.effect)
  }
  return { state: s, effects }
}

describe('voice recorder state machine', () => {
  it('idle → arming → holding → release sends (the plain hold)', () => {
    const r = run([{ type: 'press', x: 100, y: 500 }, { type: 'arm', at: 0 }, { type: 'release', at: 3000 }])
    expect(r.effects).toEqual(['start', 'send'])
    expect(r.state).toEqual(IDLE)
  })

  it('a short tap never records — it teaches the gesture', () => {
    const r = run([{ type: 'press', x: 0, y: 0 }, { type: 'release', at: 100 }])
    expect(r.effects).toEqual(['hint'])
    expect(r.state.phase).toBe('idle')
  })

  it('under a second is too short and is not sent', () => {
    const r = run([{ type: 'press', x: 0, y: 0 }, { type: 'arm', at: 0 }, { type: 'release', at: MIN_MS - 1 }])
    expect(r.effects).toEqual(['start', 'too-short'])
    const ok = run([{ type: 'press', x: 0, y: 0 }, { type: 'arm', at: 0 }, { type: 'release', at: MIN_MS }])
    expect(ok.effects).toEqual(['start', 'send'])
  })

  it('dragging UP past the padlock locks; releasing then sends nothing', () => {
    const r = run([
      { type: 'press', x: 100, y: 500 }, { type: 'arm', at: 0 },
      { type: 'move', x: 100, y: 500 - LOCK_PX + 1 },
    ])
    expect(r.state.phase).toBe('holding')
    const locked = run([{ type: 'move', x: 100, y: 500 - LOCK_PX }, { type: 'release', at: 5000 }], r.state)
    expect(locked.state.phase).toBe('locked')
    expect(locked.effects).toEqual([])
    expect(locked.state.dx).toBe(0)
    expect(locked.state.dy).toBe(0)
  })

  it('sliding LEFT cancels; sliding a little does not', () => {
    const base = run([{ type: 'press', x: 300, y: 500 }, { type: 'arm', at: 0 }]).state
    const near = run([{ type: 'move', x: 300 - CANCEL_PX + 1, y: 500 }], base)
    expect(near.state.phase).toBe('holding')
    expect(near.state.dx).toBe(-CANCEL_PX + 1)
    const gone = run([{ type: 'move', x: 300 - CANCEL_PX, y: 500 }], base)
    expect(gone.effects).toEqual(['cancel'])
    expect(gone.state).toEqual(IDLE)
    // Sliding RIGHT is not cancelling.
    expect(run([{ type: 'move', x: 300 + 200, y: 500 }], base).state.phase).toBe('holding')
  })

  it('locked: pause stops the clock, resume continues it, send sends', () => {
    const locked = run([{ type: 'press', x: 0, y: 500 }, { type: 'arm', at: 0 }, { type: 'move', x: 0, y: 400 }]).state
    const p = run([{ type: 'pause', at: 2000 }], locked)
    expect(p.effects).toEqual(['pause'])
    expect(elapsedMs(p.state, 9000)).toBe(2000)
    const q = run([{ type: 'resume', at: 9000 }], p.state)
    expect(q.effects).toEqual(['resume'])
    expect(elapsedMs(q.state, 10_000)).toBe(3000)
    expect(run([{ type: 'send', at: 10_000 }], q.state).effects).toEqual(['send'])
  })

  it('a paused recording measures its paused length when sent', () => {
    const locked = run([{ type: 'key', at: 0 }]).state
    const paused = run([{ type: 'pause', at: 500 }], locked).state
    // Only 0.5s recorded, even though 5s passed on the wall clock.
    expect(run([{ type: 'send', at: 5000 }], paused).effects).toEqual(['too-short'])
  })

  it('the keyboard starts a LOCKED recording and the same key sends it', () => {
    const start = run([{ type: 'key', at: 0 }])
    expect(start.effects).toEqual(['start'])
    expect(start.state.phase).toBe('locked')
    expect(run([{ type: 'key', at: 4000 }], start.state).effects).toEqual(['send'])
  })

  it('the trash cancels a locked recording', () => {
    const locked = run([{ type: 'key', at: 0 }]).state
    expect(run([{ type: 'discard' }], locked).effects).toEqual(['cancel'])
  })

  it('losing the pointer or the page NEVER sends — a hold becomes locked', () => {
    const holding = run([{ type: 'press', x: 0, y: 0 }, { type: 'arm', at: 0 }]).state
    const r = run([{ type: 'interrupt', at: 5000 }], holding)
    expect(r.effects).toEqual([])
    expect(r.state.phase).toBe('locked')
    // A locked one stays locked; an arming press just ends.
    expect(run([{ type: 'interrupt', at: 1 }], r.state).state.phase).toBe('locked')
    expect(run([{ type: 'press', x: 0, y: 0 }, { type: 'interrupt', at: 1 }]).state.phase).toBe('idle')
  })

  it('ignores events that do not belong to the phase', () => {
    expect(run([{ type: 'arm', at: 0 }]).state).toEqual(IDLE)
    expect(run([{ type: 'send', at: 0 }]).effects).toEqual([])
    const holding = run([{ type: 'press', x: 0, y: 0 }, { type: 'arm', at: 0 }]).state
    expect(run([{ type: 'press', x: 9, y: 9 }], holding).state).toBe(holding)
    expect(recording(holding)).toBe(true)
    expect(recording(IDLE)).toBe(false)
  })
})

describe('formatClock', () => {
  it('reads m:ss and never goes negative', () => {
    expect(formatClock(7_400)).toBe('0:07')
    expect(formatClock(65_000)).toBe('1:05')
    expect(formatClock(-5)).toBe('0:00')
  })
})

describe('micErrorMessage — permission denied / no microphone are said in words', () => {
  it('names what the person can do', () => {
    expect(micErrorMessage('NotAllowedError', true)).toMatch(/Libere o microfone/)
    expect(micErrorMessage('NotAllowedError', false)).toMatch(/Allow the microphone/)
    expect(micErrorMessage('NotFoundError', true)).toMatch(/Nenhum microfone/)
    expect(micErrorMessage('NotReadableError', false)).toMatch(/in use/)
    expect(micErrorMessage('insecure', true)).toMatch(/HTTPS/)
    expect(micErrorMessage('no-recorder', false)).toMatch(/cannot record/)
    expect(micErrorMessage('whatever', false)).toMatch(/could not be opened/)
  })
})

describe('the record shortcut (owner 30/11)', () => {
  const k = (over: Partial<{ key: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }>) =>
    ({ key: 'r', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...over })
  it('is Ctrl+R off Apple and Cmd+R on Apple — never the other one', () => {
    expect(isRecordShortcut(k({ ctrlKey: true }), false)).toBe(true)
    expect(isRecordShortcut(k({ metaKey: true }), false)).toBe(false)
    expect(isRecordShortcut(k({ metaKey: true }), true)).toBe(true)
    expect(isRecordShortcut(k({ ctrlKey: true }), true)).toBe(false)
    expect(isRecordShortcut(k({ key: 'R', ctrlKey: true }), false)).toBe(true)
  })
  it('leaves the hard reload, Alt and plain R to the browser', () => {
    expect(isRecordShortcut(k({ ctrlKey: true, shiftKey: true }), false)).toBe(false)
    expect(isRecordShortcut(k({ ctrlKey: true, altKey: true }), false)).toBe(false)
    expect(isRecordShortcut(k({}), false)).toBe(false)
    expect(isRecordShortcut(k({ key: 't', ctrlKey: true }), false)).toBe(false)
  })
  it('knows an Apple platform and prints the label', () => {
    expect(isApplePlatform('MacIntel', '')).toBe(true)
    expect(isApplePlatform('', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).toBe(true)
    expect(isApplePlatform('Linux x86_64', 'Mozilla/5.0 (X11; Linux x86_64)')).toBe(false)
    expect(recordShortcutLabel(true)).toBe('⌘R')
    expect(recordShortcutLabel(false)).toBe('Ctrl+R')
  })
})
