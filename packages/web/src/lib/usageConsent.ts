/** The one question about usage counts: who is still to be asked, and what each answer writes. */
export interface UsageConsentPrefs {
  telemetryEnabled?: boolean
  telemetryNoticeDismissed?: boolean
  usageApprovedAt?: string
  usageDeclinedAt?: string
}

/**
 * Answered = said yes (`usageApprovedAt`) or no (`usageDeclinedAt`), turned the switch off, or chose with the old buttons,
 * which wrote the switch AND the dismissal. A dismissal alone is not an answer: the first ping notice marked itself
 * dismissed just by being emitted.
 */
export function shouldAskUsageConsent(p: UsageConsentPrefs): boolean {
  if (p.usageApprovedAt || p.usageDeclinedAt || p.telemetryEnabled === false) return false
  return !(p.telemetryEnabled === true && p.telemetryNoticeDismissed === true)
}

const put = (send: typeof fetch, body: UsageConsentPrefs) =>
  send('/api/preferences', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

/**
 * Records the answer about the usage counts. "No" never touches `telemetryEnabled`: the question is only about what goes
 * ON TOP of the daily signal, and the counts stay off because nothing approves them.
 */
export async function answerUsageConsent(yes: boolean, send: typeof fetch = fetch): Promise<boolean> {
  try {
    if (!yes) return (await put(send, { telemetryNoticeDismissed: true, usageDeclinedAt: new Date().toISOString() })).ok
    if (!(await put(send, { telemetryEnabled: true, telemetryNoticeDismissed: true })).ok) return false
    return (await send('/api/telemetry/approve', { method: 'POST' })).ok
  } catch { return false }
}

/** The Preferences switch, which governs the whole signal: off stops everything, on is also the yes to the counts. */
export async function setUsageSignal(on: boolean, send: typeof fetch = fetch): Promise<boolean> {
  if (on) return answerUsageConsent(true, send)
  try { return (await put(send, { telemetryEnabled: false, telemetryNoticeDismissed: true })).ok } catch { return false }
}
