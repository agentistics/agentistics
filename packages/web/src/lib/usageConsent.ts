/** The one question about usage counts: who is still to be asked, and what each answer writes. */
export interface UsageConsentPrefs {
  telemetryEnabled?: boolean
  telemetryNoticeDismissed?: boolean
  usageApprovedAt?: string
}

/**
 * Answered = said yes (`usageApprovedAt`), turned it off, or chose with the old buttons, which wrote the switch AND the
 * dismissal. A dismissal alone is not an answer: the first ping notice marked itself dismissed just by being emitted.
 */
export function shouldAskUsageConsent(p: UsageConsentPrefs): boolean {
  if (p.usageApprovedAt || p.telemetryEnabled === false) return false
  return !(p.telemetryEnabled === true && p.telemetryNoticeDismissed === true)
}

/** Records the answer. Only "yes" reaches the approve route; "no" turns the switch off. */
export async function answerUsageConsent(yes: boolean, send: typeof fetch = fetch): Promise<boolean> {
  try {
    const saved = await send('/api/preferences', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ telemetryEnabled: yes, telemetryNoticeDismissed: true }) })
    if (!saved.ok) return false
    return yes ? (await send('/api/telemetry/approve', { method: 'POST' })).ok : true
  } catch { return false }
}
