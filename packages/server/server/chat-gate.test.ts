import { test, expect } from 'bun:test'
import { chatAllowed, chatDisabledResponse, fleetActNeedsChat, FLEET_CHAT_OPEN_VERBS } from './chat-gate'

test('owner decision 2026-09-29: an absent preference reads as ON where the profile allows chat', () => {
  expect(chatAllowed(true, undefined)).toBe(true)
})

test('turning it on works only where the capability already allows it', () => {
  expect(chatAllowed(true, true)).toBe(true)
})

test('a preference can NEVER re-enable what the exposure profile denied', () => {
  expect(chatAllowed(false, true)).toBe(false)
  expect(chatAllowed(false, undefined)).toBe(false)
  expect(chatAllowed(false, false)).toBe(false)
})

test('turning it off works even where the capability allows it', () => {
  expect(chatAllowed(true, false)).toBe(false)
})

test('the fleet verbs that open, resume, fork or send are the ones the switch closes', () => {
  for (const v of ['prompt', 'sendNow', 'broadcast', 'resume', 'reopenFell', 'fork', 'structured', 'terminal']) expect(fleetActNeedsChat(v), v).toBe(true)
  expect([...FLEET_CHAT_OPEN_VERBS].sort()).toEqual(['broadcast', 'fork', 'prompt', 'reopenFell', 'resume', 'sendNow', 'structured', 'terminal'])
})

test('an approve with free text is a prompt; an approve by option number is not', () => {
  expect(fleetActNeedsChat('approve', 'do something else')).toBe(true)
  expect(fleetActNeedsChat('approve', 7)).toBe(true)
  for (const t of [undefined, null, '']) expect(fleetActNeedsChat('approve', t), String(t)).toBe(false)
  expect(fleetActNeedsChat('kill', 'x')).toBe(false)
})

test('verbs that open and send nothing new are not closed (reading and tidying stay)', () => {
  for (const v of ['approve', 'interrupt', 'kill', 'rename', 'note', 'forget', 'setMode', 'cycleMode', 'setModel', 'rewind', undefined, 7, null]) expect(fleetActNeedsChat(v), String(v)).toBe(false)
})

test('the refusal is a 403 that keeps the `chat_disabled` code the web matches and says why', async () => {
  const res = chatDisabledResponse({ 'X-Test': '1' })
  expect(res.status).toBe(403)
  expect(res.headers.get('X-Test')).toBe('1')
  const body = await res.json() as { ok: boolean; message: string; error: string; reason: string }
  expect(body).toMatchObject({ ok: false, message: 'chat_disabled', error: 'chat_disabled' })
  expect(body.reason).toContain('chatEnabled=false')
})
