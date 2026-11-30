/**
 * cloud/cockpit.ts — PURE: the one line the terminal's control center states about Agentistics Cloud
 * (PV.9d). The asking and the device-flow sign-in are wired in `cli-start.ts`; this module imports nothing.
 */
export type CockpitCloud = { signedIn: boolean; line: string }
type Reply = ({ ok: true } & Record<string, unknown>) | { ok: false; code: string; sentence: string }

/** PURE: the row's words for a `cloud-status` reply (null = the service did not answer). */
export function cockpitCloudLine(reply: Reply | null, lang: 'en' | 'pt'): CockpitCloud {
  const pt = lang === 'pt'
  if (!reply || !reply.ok) return { signedIn: false, line: pt ? 'serviço sem resposta' : 'service not answering' }
  if (!reply.connected) return { signedIn: false, line: pt ? 'fora (enter: entrar)' : 'signed out (enter: sign in)' }
  const m = (reply.machine ?? {}) as { name?: unknown; plan?: { id?: unknown } | null }
  const name = String(m.name ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '').slice(0, 40)
  const plan = m.plan?.id ? ` · ${String(m.plan.id).slice(0, 16)}` : ''
  return { signedIn: true, line: `${pt ? 'conectada' : 'signed in'}${name ? ` · ${name}` : ''}${plan}` }
}

