/**
 * cloud/words-reminder.ts — the "write down your 24 words" notification, raised from the daemon that already runs
 * (`agentop server`) so it reaches the web app's bell. The rule is the pure `wordsToastDue`; this is the IO around it.
 * Throttled (the Cloud is asked at most every 6 hours), best effort, and silent when nothing is pending.
 */
import { cloudAsk, type CloudAsk } from './backup-destination'
import { wordsToastDue, type WordsNotice } from './backup-mode'

const EVERY_MS = 6 * 3_600_000
let lastCheck = 0

export async function remindUnsavedWords(log: (l: string) => void, o: { ask?: CloudAsk; now?: () => number; notify?: (code: string, meta: Record<string, unknown>) => void } = {}): Promise<boolean> {
  const now = (o.now ?? Date.now)()
  if (now - lastCheck < EVERY_MS) return false
  lastCheck = now
  const ask = o.ask ?? cloudAsk
  const st = await ask({ op: 'cloud-keys-status' }).catch(() => null)
  if (!st || !st.ok || st.wordsPending !== true) return false
  const notice = String(st.wordsNotice) as WordsNotice
  const last = typeof st.wordsToastAt === 'string' ? Date.parse(st.wordsToastAt) : NaN
  if (!wordsToastDue({ notice, lastToastMs: Number.isFinite(last) ? last : null, nowMs: now })) return false
  const notify = o.notify ?? ((code, meta) => { void import('../sse').then(m => m.broadcastNotification({ type: 'warning', code, meta })).catch(() => {}) })
  notify('backup.cloud_words_unsaved', {})
  await ask({ op: 'cloud-keys-words-toasted' }).catch(() => null)
  log(`[backup] reminder: the 24 recovery words were not confirmed yet (${notice})`)
  return true
}

/** Test seam: forget the throttle. */
export const __resetWordsReminder = (): void => { lastCheck = 0 }
