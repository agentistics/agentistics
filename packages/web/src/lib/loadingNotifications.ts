import { startupStripText, type StartupStripState } from './startupLoad'
import { journalBackfillText, type JournalBackfillSummary } from './journalBackfill'

export interface LoadingNotification {
  type: 'info' | 'success' | 'warning'
  code: string
  meta: Record<string, unknown>
}

/** Store facts, not the language active before the saved preferences arrive. */
export function startupLoadingNotification(s: StartupStripState): LoadingNotification | null {
  if (!s.partial && !(s.deferredRepos && s.deferredRepos > 0)) return null
  return {
    type: 'info',
    code: 'loading.startup.running',
    meta: { ...s, notificationKey: 'loading.startup', loadingKind: 'startup', state: 'running' },
  }
}

export function journalLoadingNotification(b: JournalBackfillSummary | null | undefined): LoadingNotification | null {
  if (!b) return null
  if (b.state === 'done') return loadingDoneNotification('journal')
  return {
    type: b.state === 'failed' ? 'warning' : 'info',
    code: 'loading.journal.running',
    meta: { ...b, notificationKey: 'loading.journal', loadingKind: 'journal' },
  }
}

/** Dynamic progress copy, resolved from stored facts in the viewer's current language. */
export function loadingNotificationDetail(code: string, meta: Record<string, unknown> | undefined, lang: 'pt' | 'en'): string | null {
  if (code === 'loading.startup.running') {
    return startupStripText({
      partial: meta?.partial === true,
      partialReason: meta?.partialReason === 'snapshot' ? 'snapshot' : 'quick',
      projects: typeof meta?.projects === 'number' ? meta.projects : undefined,
      deferredRepos: typeof meta?.deferredRepos === 'number' ? meta.deferredRepos : undefined,
    }, lang)
  }
  if (code === 'loading.journal.running') {
    // Notifications have no inline retry button, unlike the journal strip.
    if (meta?.state === 'failed') return lang === 'pt' ? 'A importação do histórico falhou.' : 'The history import failed.'
    const state = meta?.state
    return journalBackfillText({
      state: state === 'pending' || state === 'paused' || state === 'interrupted' ? state : 'running',
      written: typeof meta?.written === 'number' ? meta.written : 0,
      harness: typeof meta?.harness === 'string' ? meta.harness : null,
      done: typeof meta?.done === 'number' ? meta.done : null,
      total: typeof meta?.total === 'number' ? meta.total : null,
    }, lang)
  }
  return null
}

/**
 * The "finished" notice of a load. It carries a CODE and no text: the finish usually lands right
 * after the page opens, before the person's saved language has arrived (`lang` is still the default
 * `en`), and a title/message baked in at that moment stayed English forever (2.267.4). The text is
 * resolved at render time from `NOTIFICATION_TEXT`, so it follows the language whenever it is read.
 */
export function loadingDoneNotification(kind: 'startup' | 'journal'): { type: 'success'; code: string; meta: Record<string, unknown> } {
  return { type: 'success', code: `loading.${kind}.done`, meta: { notificationKey: `loading.${kind}`, loadingKind: kind, state: 'done' } }
}
