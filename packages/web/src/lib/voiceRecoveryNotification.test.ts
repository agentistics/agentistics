import { expect, test } from 'bun:test'
import { voiceRecoveredNotification } from './voiceRecovery'
import { resolveNotification, type AppNotification } from './notifications'

test('a recovered audio notice stores facts and resolves in PT and EN after restoration', () => {
  const payload = voiceRecoveredNotification({ sessionId: 'session-a', durationMs: 65_000 })
  expect(payload.code).toBe('voice.recovered')
  expect('title' in payload || 'message' in payload).toBe(false)
  expect(payload.meta).toEqual({ localAction: true, id: 'session-a', durationMs: 65_000 })
  const n: AppNotification = JSON.parse(JSON.stringify({ id: 'voice', ts: 0, read: false, ...payload }))
  expect(resolveNotification(n, 'pt')).toEqual({
    title: 'Áudio recuperado (1:05)',
    message: 'Ele está guardado, sem enviar, na conversa dele.',
  })
  expect(resolveNotification(n, 'en')).toEqual({
    title: 'Recovered audio (1:05)',
    message: 'It is kept as an unsent clip in its chat.',
  })
})
