import { describe, expect, it } from 'bun:test'
import { getReopening, markReopening, reopenSession, withReopening, reopeningLabel } from './reopeningStore'

describe('reopeningStore', () => {
  it('marks while the request runs and clears when it ends, even on a throw', async () => {
    let during = false
    await withReopening(['a', 'b'], async () => { during = getReopening().has('a') && getReopening().has('b') })
    expect(during).toBe(true)
    expect(getReopening().size).toBe(0)
    await expect(withReopening(['c'], async () => { throw new Error('x') })).rejects.toThrow()
    expect(getReopening().has('c')).toBe(false)
  })
  it('ignores empty ids and speaks both languages', () => {
    markReopening('')
    expect(getReopening().size).toBe(0)
    expect(reopeningLabel(true)).toBe('Reabrindo…')
    expect(reopeningLabel(false)).toBe('Reopening…')
  })
})

describe('every reopen surface shows the in-progress state', () => {
  const read = (p: string) => Bun.file(new URL(p, import.meta.url)).text()
  it('chat button, picker, aside row and recent-sessions button render the busy label', async () => {
    expect(await read('../components/sessions/SessionChat.tsx')).toContain('reopening ? reopeningLabel(pt)')
    expect(await read('../components/sessions/SessionPickModal.tsx')).toContain("busy && kind === 'reopen' ? reopeningLabel(pt)")
    const aside = await read('../components/nav/SessionsAside.tsx')
    expect(aside).toContain('useReopening().has(session.id)')
    expect(aside).toContain("reopenSession(id, act)")
    expect(await read('../components/RecentSessions.tsx')).toContain("primary.kind === 'resume' && !!busy")
  })
  it('both resume dispatchers go through withReopening', async () => {
    expect(await read('../components/SessionActions.tsx')).toContain("action === 'resume' ? withReopening([row.id], call)")
    // The workspace dispatcher also reopens on "back to chat", which mints a new row the same way.
    expect(await read('../components/sessions/SessionActions.tsx'))
      .toContain("action === 'resume' || action === 'structured' ? withReopening([row.id], call)")
  })
})


it('the shared single-session reopen dispatches resume with the busy state and returns its new id', async () => {
  const out = await reopenSession('old', async req => {
    expect(req).toEqual({ id: 'old', action: 'resume' })
    expect(getReopening().has('old')).toBe(true)
    return { ok: true, id: 'new', message: 'Opened' }
  })
  expect(out.id).toBe('new')
  expect(getReopening().has('old')).toBe(false)
})
