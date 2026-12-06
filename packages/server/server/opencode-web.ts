/**
 * opencode-web.ts — `/api/opencode/*`: one door for everything the OpenCode account surface asks of
 * this host. `auth` writes a credential file; `usage` and `plan` read the local OpenCode store and
 * preferences. The whole prefix is one `localShell` entry in `capability-guard.ts`.
 */

import { readJsonLimited } from './limits'
import { handleOpencodeAuthRequest, type OpencodeAuthDeps } from './opencode-auth-web'
import { sealedOpencodeKeys } from './opencode-connections'
import { opencodeUsage, setOpencodePlan } from './opencode-usage'
import { opencodeBalances } from './provider-balance'
import { authDir, readAuth } from './opencode-auth'

export async function handleOpencodeRequest(req: Request, headers: Record<string, string> = {}, deps: OpencodeAuthDeps = {}): Promise<Response> {
  const json = (body: unknown, status = 200) => Response.json(body, { status, headers })
  const path = new URL(req.url).pathname
  if (path === '/api/opencode/auth' || path.startsWith('/api/opencode/auth/')) return handleOpencodeAuthRequest(req, headers, deps)
  if (path === '/api/opencode/usage') {
    if (req.method !== 'GET') return json({ error: 'Method not allowed' }, 405)
    return json(await opencodeUsage())
  }
  // The balance a configured provider (DeepSeek) still has, read from the provider with the key OpenCode
  // holds. Amounts and codes only — the key never leaves `provider-balance.ts`.
  if (path === '/api/opencode/balance') {
    if (req.method !== 'GET') return json({ error: 'Method not allowed' }, 405)
    const fresh = new URL(req.url).searchParams.get('fresh') === '1'
    // The agentistics-sealed connection's key first (opened through the engine's spawn seam, for this call only),
    // then OpenCode's own auth.json.
    return json({ balances: await opencodeBalances(() => readAuth(authDir()), fresh, providers => sealedOpencodeKeys(deps.hp ?? null, providers)) })
  }
  if (path === '/api/opencode/plan') {
    if (req.method !== 'PUT') return json({ error: 'Method not allowed' }, 405)
    if (!(req.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) return json({ error: 'Expected application/json' }, 415)
    const body = await readJsonLimited<{ plan?: unknown }>(req, 1024)
    if (!body.ok) return json({ error: 'Invalid request' }, 400)
    const plan = body.value?.plan === 'auto' ? null : body.value?.plan
    if (!(await setOpencodePlan(plan))) return json({ error: 'bad_plan', message: 'Unknown plan.' }, 400)
    return json({ ok: true })
  }
  return json({ error: 'Not found' }, 404)
}
