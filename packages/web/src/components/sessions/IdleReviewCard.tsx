/**
 * IdleReviewCard — the compact offer that used to be `IdleSessionsBanner`'s full-width strip above
 * the workspace body. There the header's own hanging tabs ("Filtros", the metrics percentage tab)
 * covered its right end, where its buttons were — reported as the buttons being unreachable. It now
 * lives INSIDE the sessions list, as its first element (right under the aside's tabs), in `SessionsAside.tsx`.
 *
 * Mounting it there — rather than in `SessionsPage.tsx`, which is where the candidates are actually
 * computed (`useIdleSessions`) — is what covers BOTH surfaces the brief asks for with one change:
 * `SessionsAside` is the SAME component for the desktop sidebar (mounted from `App.tsx`) and the
 * mobile "Sessions" tab (mounted from `SessionsPage.tsx` itself), each behind its own `useFleet()`
 * poll. Reading `lib/idleReviewStore.ts` instead of taking props is what lets both mounts show the
 * one true count without either of them running `useIdleSessions` a second time.
 */
import { Moon } from 'lucide-react'
import { OfferCard } from './OfferCard'
import { requestIdleReview } from '../../lib/idleReviewRequest'
import { idleCardText } from '../../lib/idleExecution'
import { dismissIdleReview, snoozeIdleReview, useIdleReviewCard } from '../../lib/idleReviewStore'
import { fmtGB } from '../../hooks/useIdleSessions'

export function IdleReviewCard({ lang, tap }: { lang: 'pt' | 'en'; tap?: number }) {
  const pt = lang === 'pt'
  const { count, freedBytes, visible } = useIdleReviewCard()
  if (!visible) return null

  return (
    <OfferCard icon={<Moon size={13} color="var(--text-tertiary)" />} tap={tap}
      primary={{ label: pt ? 'Revisar' : 'Review', onClick: requestIdleReview }}
      secondary={{ label: pt ? 'Adiar 1h' : 'Snooze 1h', onClick: snoozeIdleReview }}
      onClose={dismissIdleReview} closeLabel={pt ? 'Dispensar' : 'Dismiss'}>
      {idleCardText(count, freedBytes !== null ? fmtGB(freedBytes) : null, lang)}
    </OfferCard>
  )
}
