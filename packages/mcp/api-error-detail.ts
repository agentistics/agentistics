/**
 * The one sentence an MCP tool shows for a refused API call (B.2 S1, QA S1). A guard refusal and a `sentence` keep their
 * code and words; a criteria refusal (`criteria_open` / `criteria_unverified`) names EVERY open key, so an agent can act
 * on all of them — the raw body used to be cut at 400 characters and kept only the first two. Pure.
 */
export function apiErrorDetailOf(raw: string): string {
  let detail = raw.slice(0, 400)
  try {
    const body = JSON.parse(raw)
    const g = body?.guard
    const code = body?.message ?? body?.code ?? body?.error
    const open: Array<{ key?: unknown; kind?: unknown; state?: unknown; subtaskId?: unknown }> = Array.isArray(body?.openCriteria) ? body.openCriteria : []
    if (g && typeof g.message === 'string') detail = `${g.code ?? 'refused'}: ${g.message}`
    else if ((code === 'criteria_open' || code === 'criteria_unverified') && (open.length || Array.isArray(body?.missing))) {
      const keys = open.length
        ? open.map(o => `${String(o.key)} ${String(o.state ?? 'open')} (${String(o.kind ?? '?')})${o.subtaskId ? ` @${String(o.subtaskId)}` : ''}`)
        : (body.missing as unknown[]).map(String)
      const head = code === 'criteria_open' ? 'criteria still open' : 'criteria not yet verified'
      detail = `${code}: ${head} — ${keys.join('; ')}`
    } else if (typeof body?.sentence === 'string') detail = `${body.code ?? body.error ?? 'refused'}: ${body.sentence}`
  } catch { /* not JSON: keep the raw text */ }
  return detail
}
