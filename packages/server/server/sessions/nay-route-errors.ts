import { readJsonLimited } from '../limits'

/** Room for the conversation's first message (`prompt`), in bytes of the whole JSON body. */
export const NAY_BODY_MAX = 65_536

/**
 * Reads the body of `POST /api/fleet/nay` and starts only when it was understood. A body that could not
 * be read used to count as "no body": the conversation started WITHOUT the question typed for it, and
 * the screen, told it had worked, threw the words away. No body at all is still "use the defaults".
 */
export async function withNayBody(
  req: Request,
  corsHeaders: Record<string, string>,
  start: (body: Record<string, unknown> | null) => Promise<Response>,
): Promise<Response> {
  if (!req.body || req.headers.get('content-length') === '0') return start(null)
  const read = await readJsonLimited<unknown>(req, NAY_BODY_MAX).catch(() => ({ ok: false as const, error: 'invalid_json' as const }))
  const value = read.ok ? read.value : undefined
  const understood = value === null || (typeof value === 'object' && !Array.isArray(value)
    && ['undefined', 'string'].includes(typeof (value as { prompt?: unknown }).prompt))
  if (understood) return start(value as Record<string, unknown> | null)
  const pt = new URL(req.url).searchParams.get('lang') === 'pt'
  const tooLarge = !read.ok && read.error === 'too_large'
  const message = tooLarge
    ? (pt ? 'O texto é grande demais para enviar de uma vez. Encurte e tente de novo.' : 'The text is too long to send at once. Shorten it and try again.')
    : (pt ? 'Não foi possível ler o pedido, e nada foi iniciado. Tente de novo.' : 'The request could not be read, and nothing was started. Try again.')
  return new Response(JSON.stringify({ ok: false, message }), {
    status: tooLarge ? 413 : 400,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

/** The route-level refusal for a persisted own-agent directory that disappeared. */
export function nayWorkingDirConflict(req: Request, folder: unknown, corsHeaders: Record<string, string> = {}): Response {
  const lang = new URL(req.url).searchParams.get('lang') === 'pt' ? 'pt' : 'en'
  const message = lang === 'pt'
    ? `a pasta do agente ${String(folder ?? '')} não existe mais — escolha outra em Configurações → Chat`
    : `the agent folder ${String(folder ?? '')} no longer exists — pick another in Settings → Chat`
  return new Response(JSON.stringify({ ok: false, message }), {
    status: 409,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}
