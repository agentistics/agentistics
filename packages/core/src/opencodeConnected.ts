/**
 * opencodeConnected.ts — PURE. The providers configured for OpenCode, as `GET /api/opencode/auth`
 * lists them (ids and labels only — never a key): its `connected` (OpenCode's `auth.json`) and its
 * `agentistics` (a provider connected in agentistics and injected at spawn; `models` = what that
 * session can run). ONE union for the new-session picker, Usage → Accounts and the MCP.
 */
export interface OpencodeConnected { id: string; label: string; models?: { id: string; label: string }[] }

/** `auth.json` providers first, then agentistics connections; one entry per id, models kept from either. */
export function unionConnected(auth: readonly OpencodeConnected[], agentistics: readonly OpencodeConnected[]): OpencodeConnected[] {
  const out = auth.map(c => ({ ...c }))
  for (const a of agentistics) {
    const hit = out.find(c => c.id === a.id)
    if (hit) { if (a.models?.length) hit.models = a.models } else out.push({ ...a })
  }
  return out
}
