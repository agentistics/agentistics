import { expect, test } from 'bun:test'
import { outboxEndedReason } from './composerOutbox'

test('the ended-session reason says why Resend is off, in both languages', () => {
  expect(outboxEndedReason(false)).toBe('Session ended — reopen to send')
  expect(outboxEndedReason(true)).toBe('Sessão encerrada — reabra para enviar')
})
