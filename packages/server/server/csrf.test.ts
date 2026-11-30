/**
 * csrf.test.ts — the provenance gate for unsafe methods, and the body-type rule beside it. The
 * cookie-less case matters as much as the cross-site one: `agentop member` and `ci-push`
 * authenticate with a Bearer token and must not be blocked by a defence aimed at browsers.
 */
import { describe, expect, it } from 'bun:test'
import { bodyRefusal, bodyTypeVerdict, csrfVerdict, isUploadRoute, ownOriginsOf, provenFirstParty, requestHasBody } from './csrf'

const own = (host: string, protocol = 'http:') => ownOriginsOf({ protocol, host, tls: false, trustProxy: false, forwardedProto: null })

const base = {
  ownOrigins: own('metrics.example.com', 'https:'),
  hasCookie: true,
  allowlist: [] as string[],
}

describe('ownOriginsOf', () => {
  it('is the scheme the request arrived on, plus host and port', () => {
    expect(own('localhost:47292')).toEqual(['http://localhost:47292'])
    expect(own('LOCALHOST:47292', 'https:')).toEqual(['https://localhost:47292'])
  })
  it('adds https only when TLS is declared in front of the server', () => {
    expect(ownOriginsOf({ protocol: 'http:', host: 'h.example:443', tls: true, trustProxy: false, forwardedProto: null }))
      .toEqual(['http://h.example:443', 'https://h.example:443'])
  })
  it('reads X-Forwarded-Proto only behind a trusted proxy', () => {
    expect(ownOriginsOf({ protocol: 'http:', host: 'h.example', tls: false, trustProxy: false, forwardedProto: 'https' }))
      .toEqual(['http://h.example'])
    expect(ownOriginsOf({ protocol: 'http:', host: 'h.example', tls: false, trustProxy: true, forwardedProto: 'https, http' }))
      .toEqual(['http://h.example', 'https://h.example'])
    expect(ownOriginsOf({ protocol: 'http:', host: 'h.example', tls: false, trustProxy: true, forwardedProto: 'gopher' }))
      .toEqual(['http://h.example'])
  })
  it('is empty with no host', () => {
    expect(own('')).toEqual([])
  })
})

describe('csrfVerdict', () => {
  it('always allows safe methods', () => {
    expect(csrfVerdict({ ...base, method: 'GET', origin: 'https://evil.tld', secFetchSite: 'cross-site' }).ok).toBe(true)
    expect(csrfVerdict({ ...base, method: 'HEAD', origin: null, secFetchSite: null }).ok).toBe(true)
    expect(csrfVerdict({ ...base, method: 'OPTIONS', origin: null, secFetchSite: null }).ok).toBe(true)
  })

  it('allows a same-origin POST', () => {
    expect(csrfVerdict({ ...base, method: 'POST', origin: 'https://metrics.example.com', secFetchSite: 'same-origin' }).ok).toBe(true)
  })

  it('rejects a cross-site POST carrying a cookie', () => {
    expect(csrfVerdict({ ...base, method: 'POST', origin: 'https://evil.tld', secFetchSite: 'cross-site' }).ok).toBe(false)
  })

  it('rejects Sec-Fetch-Site: cross-site even when Origin looks right', () => {
    expect(csrfVerdict({ ...base, method: 'POST', origin: 'https://metrics.example.com', secFetchSite: 'cross-site' }).ok).toBe(false)
  })

  it('rejects a cross-site DELETE and PATCH too', () => {
    expect(csrfVerdict({ ...base, method: 'DELETE', origin: 'https://evil.tld', secFetchSite: 'cross-site' }).ok).toBe(false)
    expect(csrfVerdict({ ...base, method: 'PATCH', origin: 'https://evil.tld', secFetchSite: 'cross-site' }).ok).toBe(false)
  })

  it('allows a cookie-less POST from a non-browser client (agentop, ci-push)', () => {
    expect(csrfVerdict({ ...base, hasCookie: false, method: 'POST', origin: null, secFetchSite: null }).ok).toBe(true)
  })

  it('rejects a cookie-bearing POST with no Origin and no Sec-Fetch-Site', () => {
    const v = csrfVerdict({ ...base, method: 'POST', origin: null, secFetchSite: null })
    expect(v.ok).toBe(false)
    expect(v.ok === false && v.reason).toBe('missing_origin')
  })

  it('rejects an Origin for a different host when Sec-Fetch-Site is absent', () => {
    const v = csrfVerdict({ ...base, method: 'POST', origin: 'https://evil.tld', secFetchSite: null })
    expect(v.ok).toBe(false)
    expect(v.ok === false && v.reason).toBe('origin_mismatch')
  })

  it('allows an explicitly allowlisted cross-origin POST', () => {
    const v = csrfVerdict({
      ...base,
      allowlist: ['https://ops.example.com'],
      method: 'POST',
      origin: 'https://ops.example.com',
      secFetchSite: 'cross-site',
    })
    expect(v.ok).toBe(true)
  })

  it('refuses a Sec-Fetch-Site value it does not know (a duplicated header joins into one)', () => {
    const v = csrfVerdict({ ...base, method: 'POST', origin: 'https://metrics.example.com', secFetchSite: 'same-origin, same-site' })
    expect(v.ok).toBe(false)
    expect(v.ok === false && v.reason).toBe('bad_fetch_site')
  })
})

describe('csrfVerdict — the scheme is part of the origin', () => {
  const local = { ...base, ownOrigins: own('127.0.0.1:47291') }
  it('refuses the other scheme on the same host and port', () => {
    expect(csrfVerdict({ ...local, method: 'POST', origin: 'https://127.0.0.1:47291', secFetchSite: 'same-site' }).ok).toBe(false)
    expect(csrfVerdict({ ...local, method: 'POST', origin: 'https://127.0.0.1:47291', secFetchSite: null }).ok).toBe(false)
    expect(csrfVerdict({ ...local, method: 'POST', origin: 'https://127.0.0.1:47291', secFetchSite: 'none' }).ok).toBe(false)
  })
  it('accepts it when the operator declared TLS in front of the server', () => {
    const tls = { ...local, ownOrigins: ownOriginsOf({ protocol: 'http:', host: '127.0.0.1:47291', tls: true, trustProxy: false, forwardedProto: null }) }
    expect(csrfVerdict({ ...tls, method: 'POST', origin: 'https://127.0.0.1:47291', secFetchSite: null }).ok).toBe(true)
  })
  it('accepts the exact own origin over the scheme it arrived on', () => {
    expect(csrfVerdict({ ...local, method: 'POST', origin: 'http://127.0.0.1:47291', secFetchSite: null }).ok).toBe(true)
  })
})

describe('csrfVerdict — none never outweighs an Origin', () => {
  const local = { ...base, ownOrigins: own('127.0.0.1:47291') }
  const v = (origin: string | null, hasCookie = true) =>
    csrfVerdict({ ...local, hasCookie, method: 'POST', origin, secFetchSite: 'none' })
  it('refuses none with another origin or Origin: null, cookie or not', () => {
    for (const hasCookie of [true, false]) {
      expect(v('http://127.0.0.1:47292', hasCookie).ok).toBe(false)
      expect(v('http://localhost:3000', hasCookie).ok).toBe(false)
      expect(v('null', hasCookie).ok).toBe(false)
    }
  })
  it('accepts none with no Origin, or with exactly this server', () => {
    expect(v(null).ok).toBe(true)
    expect(v('http://127.0.0.1:47291').ok).toBe(true)
  })
})

describe('csrfVerdict — same-site needs the exact own origin', () => {
  const local = { ...base, ownOrigins: own('localhost:47292') }
  const post = (origin: string | null, extra: Partial<typeof local> = {}) =>
    csrfVerdict({ ...local, ...extra, method: 'POST', origin, secFetchSite: 'same-site' })

  it('refuses same-site with no Origin', () => {
    const v = post(null)
    expect(v.ok).toBe(false)
    expect(v.ok === false && v.reason).toBe('same_site')
  })

  it('refuses same-site from another port of the same host', () => {
    expect(post('http://localhost:5173').ok).toBe(false)
    expect(post('http://localhost:47291').ok).toBe(false)
    expect(post('http://localhost').ok).toBe(false)
  })

  it('refuses same-site from a *.localhost subdomain', () => {
    expect(post('http://evil.localhost:47292').ok).toBe(false)
    expect(post('http://app.localhost:3000').ok).toBe(false)
  })

  it('refuses a 127.0.0.1 Origin against a localhost host (and the reverse)', () => {
    expect(post('http://127.0.0.1:47292').ok).toBe(false)
    expect(csrfVerdict({ ...base, ownOrigins: own('127.0.0.1:47292'), method: 'POST', origin: 'http://localhost:47292', secFetchSite: 'same-site' }).ok).toBe(false)
  })

  it('refuses same-site for PUT, PATCH and DELETE as well', () => {
    for (const method of ['PUT', 'PATCH', 'DELETE']) {
      expect(csrfVerdict({ ...local, method, origin: 'http://localhost:3000', secFetchSite: 'same-site' }).ok).toBe(false)
    }
  })

  it('accepts same-site when the Origin is exactly this server', () => {
    expect(post('http://localhost:47292').ok).toBe(true)
    expect(post('http://LOCALHOST:47292').ok).toBe(true)
  })

  it('accepts same-site from an exact operator-allowlisted origin', () => {
    expect(post('https://ops.localhost:8443', { allowlist: ['https://ops.localhost:8443'] }).ok).toBe(true)
    expect(post('https://ops.localhost:8444', { allowlist: ['https://ops.localhost:8443'] }).ok).toBe(false)
  })
})

describe('csrfVerdict — browser provenance is checked with or without a cookie', () => {
  const noCookie = { ...base, ownOrigins: own('127.0.0.1:47291'), hasCookie: false }
  const v = (origin: string | null, secFetchSite: string | null, method = 'POST') =>
    csrfVerdict({ ...noCookie, method, origin, secFetchSite })

  it('refuses another local port (same-site)', () => {
    expect(v('http://127.0.0.1:5173', 'same-site').ok).toBe(false)
    expect(v(null, 'same-site').ok).toBe(false)
  })
  it('refuses cross-site from any local origin (there is no dev widening)', () => {
    expect(v('http://localhost:5173', 'cross-site').ok).toBe(false)
    expect(v('http://127.0.0.1:3000', 'cross-site').ok).toBe(false)
    expect(v('http://localhost:3000', null).ok).toBe(false)
  })
  it('refuses cross-site, Origin null and a foreign Origin with no Sec-Fetch-Site', () => {
    expect(v('https://evil.tld', 'cross-site').ok).toBe(false)
    expect(v('null', 'cross-site').ok).toBe(false)
    expect(v('null', null).ok).toBe(false)
    expect(v('http://localhost:47291', null).ok).toBe(false)
    expect(v('http://127.0.0.1:3000', null, 'DELETE').ok).toBe(false)
  })
  it('accepts this server\'s own pages and a client with no browser headers', () => {
    expect(v('http://127.0.0.1:47291', 'same-origin').ok).toBe(true)
    expect(v('http://127.0.0.1:47291', 'same-site').ok).toBe(true)
    expect(v('http://127.0.0.1:47291', null).ok).toBe(true)
    expect(v(null, null).ok).toBe(true)
  })
})

describe('bodyTypeVerdict — JSON, or a proven multipart upload / bodiless write (S8)', () => {
  const b = { method: 'POST', pathname: '/api/tasks', hasBody: true, hasBrowserHeaders: false, hasAuthorization: false, proven: false }
  const simple = ['text/plain', 'text/plain;charset=UTF-8', 'application/x-www-form-urlencoded', null, '']

  it('refuses the bodies a page can send without a preflight, proven or not', () => {
    for (const proven of [false, true]) {
      for (const hasBrowserHeaders of [false, true]) {
        for (const contentType of simple) {
          const r = bodyTypeVerdict({ ...b, proven, hasBrowserHeaders, contentType })
          expect(r.ok).toBe(false)
          expect(r.ok === false && r.reason).toBe('content_type')
        }
      }
    }
  })
  it('refuses multipart off the upload routes, proven or not', () => {
    for (const proven of [false, true]) {
      const r = bodyTypeVerdict({ ...b, proven, pathname: '/api/exec', contentType: 'multipart/form-data; boundary=x' })
      expect(r.ok === false && r.reason).toBe('content_type')
    }
  })
  it('accepts JSON (any parameters, any case), proven or not', () => {
    expect(bodyTypeVerdict({ ...b, contentType: 'application/json' }).ok).toBe(true)
    expect(bodyTypeVerdict({ ...b, hasBrowserHeaders: true, contentType: 'Application/JSON; charset=utf-8' }).ok).toBe(true)
  })
  it('accepts multipart on the upload routes only from a proven request', () => {
    const mp = 'multipart/form-data; boundary=x'
    expect(bodyTypeVerdict({ ...b, pathname: '/api/fleet/attach', proven: true, contentType: mp }).ok).toBe(true)
    expect(bodyTypeVerdict({ ...b, pathname: '/api/tasks/t-1/files', proven: true, contentType: mp }).ok).toBe(true)
    const unproven = bodyTypeVerdict({ ...b, pathname: '/api/fleet/attach', hasBrowserHeaders: true, contentType: mp })
    expect(unproven.ok === false && unproven.reason).toBe('multipart_unproven')
    expect(bodyTypeVerdict({ ...b, pathname: '/api/tasks/t-1/files', contentType: mp }).ok).toBe(false)
  })
  it('accepts a bodiless write only from a proven request', () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const r = bodyTypeVerdict({ ...b, method, hasBody: false, contentType: null })
      expect(r.ok === false && r.reason).toBe('bodyless_unproven')
      expect(bodyTypeVerdict({ ...b, method, hasBody: false, contentType: null, proven: true }).ok).toBe(true)
    }
  })
  it('leaves safe methods and Bearer clients without browser headers alone', () => {
    expect(bodyTypeVerdict({ ...b, method: 'GET', contentType: 'text/plain' }).ok).toBe(true)
    expect(bodyTypeVerdict({ ...b, method: 'HEAD', hasBody: false, contentType: null }).ok).toBe(true)
    expect(bodyTypeVerdict({ ...b, hasAuthorization: true, contentType: 'text/plain' }).ok).toBe(true)
    expect(bodyTypeVerdict({ ...b, hasAuthorization: true, hasBody: false, contentType: null }).ok).toBe(true)
    expect(bodyTypeVerdict({ ...b, hasAuthorization: true, hasBrowserHeaders: true, contentType: 'text/plain' }).ok).toBe(false)
  })
})

describe('provenFirstParty', () => {
  const p = { origin: null as string | null, secFetchSite: null as string | null, ownOrigins: own('127.0.0.1:47291'), allowlist: [] as string[], customHeader: null as string | null }
  it('is same-origin, the own Origin, an allowlisted Origin, or X-Agentistics-Request: 1', () => {
    expect(provenFirstParty(p)).toBe(false)
    expect(provenFirstParty({ ...p, secFetchSite: 'same-origin' })).toBe(true)
    expect(provenFirstParty({ ...p, origin: 'http://127.0.0.1:47291' })).toBe(true)
    expect(provenFirstParty({ ...p, origin: 'https://ops.example', allowlist: ['https://ops.example'] })).toBe(true)
    expect(provenFirstParty({ ...p, customHeader: '1' })).toBe(true)
    expect(provenFirstParty({ ...p, customHeader: ' 1 ' })).toBe(true)
  })
  it('is not a foreign Origin, a same-site/cross-site/none fetch, nor any other header value', () => {
    expect(provenFirstParty({ ...p, origin: 'http://evil.localhost:47291' })).toBe(false)
    expect(provenFirstParty({ ...p, origin: 'null' })).toBe(false)
    for (const s of ['same-site', 'cross-site', 'none']) expect(provenFirstParty({ ...p, secFetchSite: s })).toBe(false)
    for (const v of ['0', 'true', 'yes', '']) expect(provenFirstParty({ ...p, customHeader: v })).toBe(false)
  })
})

describe('bodyRefusal — the 415 says why, in English and Portuguese', () => {
  it('carries the code, the reason and two sentences naming the header', () => {
    for (const reason of ['content_type', 'multipart_unproven', 'bodyless_unproven'] as const) {
      const r = bodyRefusal(reason)
      expect(r.error).toBe('unsupported_media_type')
      expect(r.reason).toBe(reason)
      expect(r.sentence).toContain('X-Agentistics-Request: 1')
      expect(r.sentencePt).toContain('X-Agentistics-Request: 1')
      expect(r.sentencePt).toContain('pedido')
    }
  })
})

/**
 * THE MATRIX — method × Sec-Fetch-Site × Origin × cookie × Content-Type × custom header, through
 * the same two steps index.ts runs (`csrfVerdict`, then `bodyTypeVerdict`). The oracle below is the
 * spec (2026-11-30 §6.1) written out independently of the module.
 */
describe('the S8 gate — the full matrix', () => {
  const ownOrigins = own('localhost:47292')
  const OWN = 'http://localhost:47292'
  const ALLOWED = 'https://ops.example.com'
  const allowlist = [ALLOWED]
  const methods = ['POST', 'PUT', 'PATCH', 'DELETE']
  const sites = [null, 'same-origin', 'same-site', 'cross-site', 'none']
  const origins = [null, OWN, 'http://evil.example', 'http://app.localhost:47292', ALLOWED]
  const types = ['application/json', 'text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'none']
  const paths = ['/api/exec', '/api/fleet/attach']

  type Case = { method: string; site: string | null; origin: string | null; cookie: boolean; type: string; custom: boolean; path: string }
  const gate = (c: Case): 'ok' | 403 | 415 => {
    const csrf = csrfVerdict({ method: c.method, origin: c.origin, secFetchSite: c.site, ownOrigins, hasCookie: c.cookie, allowlist })
    if (!csrf.ok) return 403
    const body = bodyTypeVerdict({
      method: c.method,
      pathname: c.path,
      contentType: c.type === 'none' ? null : c.type,
      hasBody: c.type !== 'none',
      hasBrowserHeaders: c.origin !== null || c.site !== null,
      hasAuthorization: false,
      proven: provenFirstParty({ origin: c.origin, secFetchSite: c.site, ownOrigins, allowlist, customHeader: c.custom ? '1' : null }),
    })
    return body.ok ? 'ok' : 415
  }
  const oracle = (c: Case): 'ok' | 403 | 415 => {
    const trusted = c.origin === OWN || c.origin === ALLOWED
    // Provenance, cookie or not.
    let provenance: boolean
    if (c.site === 'same-origin') provenance = true
    else if (c.site === 'cross-site') provenance = c.origin === ALLOWED
    else if (c.site === 'same-site') provenance = trusted
    else if (c.site === 'none') provenance = c.origin === null || trusted
    else provenance = c.origin === null ? !c.cookie : trusted
    if (!provenance) return 403
    // Body rule.
    const firstParty = c.custom || c.site === 'same-origin' || trusted
    if (c.type === 'application/json') return 'ok'
    if (c.type === 'none') return firstParty ? 'ok' : 415
    if (c.type.startsWith('multipart/') && c.path === '/api/fleet/attach' && c.method === 'POST') return firstParty ? 'ok' : 415
    return 415
  }

  it('agrees with the spec on every combination', () => {
    let n = 0
    const wrong: string[] = []
    for (const method of methods) for (const site of sites) for (const origin of origins)
      for (const cookie of [false, true]) for (const type of types) for (const custom of [false, true]) for (const path of paths) {
        const c = { method, site, origin, cookie, type, custom, path }
        n++
        if (gate(c) !== oracle(c)) wrong.push(`${JSON.stringify(c)} gate=${gate(c)} spec=${oracle(c)}`)
      }
    expect(wrong).toEqual([])
    expect(n).toBe(4 * 5 * 5 * 2 * 5 * 2 * 2)
  })

  it('refuses the headline attacks', () => {
    // A cookie-less `fetch(…/api/exec, {method:'POST', mode:'no-cors', credentials:'omit'})` from another site.
    expect(gate({ method: 'POST', site: 'cross-site', origin: 'http://evil.example', cookie: false, type: 'text/plain', custom: false, path: '/api/exec' })).toBe(403)
    // The same from a `*.localhost` page: Chromium calls that cross-site to `localhost`.
    expect(gate({ method: 'POST', site: 'cross-site', origin: 'http://app.localhost:47292', cookie: false, type: 'text/plain', custom: false, path: '/api/exec' })).toBe(403)
    expect(gate({ method: 'POST', site: 'same-site', origin: 'http://app.localhost:47292', cookie: false, type: 'application/json', custom: false, path: '/api/exec' })).toBe(403)
    // A browser that sends no Sec-Fetch-Site but a foreign Origin.
    expect(gate({ method: 'DELETE', site: null, origin: 'http://evil.example', cookie: false, type: 'none', custom: false, path: '/api/exec' })).toBe(403)
    // A non-browser client sending a simple body, or a bodiless write without the header.
    expect(gate({ method: 'POST', site: null, origin: null, cookie: false, type: 'text/plain', custom: true, path: '/api/exec' })).toBe(415)
    expect(gate({ method: 'DELETE', site: null, origin: null, cookie: false, type: 'none', custom: false, path: '/api/exec' })).toBe(415)
    expect(gate({ method: 'POST', site: null, origin: null, cookie: false, type: 'multipart/form-data; boundary=x', custom: false, path: '/api/fleet/attach' })).toBe(415)
  })

  it('passes what the product itself sends', () => {
    // The SPA: same-origin, JSON / bodiless / an upload.
    for (const type of ['application/json', 'none', 'multipart/form-data; boundary=x']) {
      expect(gate({ method: 'POST', site: 'same-origin', origin: OWN, cookie: true, type, custom: false, path: '/api/fleet/attach' })).toBe('ok')
    }
    // A browser without Sec-Fetch-Site (older Safari) still sends its own Origin.
    expect(gate({ method: 'DELETE', site: null, origin: OWN, cookie: false, type: 'none', custom: false, path: '/api/exec' })).toBe('ok')
    // The CLI / MCP / VS Code host: no browser headers, the custom header.
    expect(gate({ method: 'POST', site: null, origin: null, cookie: false, type: 'application/json', custom: true, path: '/api/exec' })).toBe('ok')
    expect(gate({ method: 'DELETE', site: null, origin: null, cookie: false, type: 'none', custom: true, path: '/api/exec' })).toBe('ok')
    expect(gate({ method: 'POST', site: null, origin: null, cookie: false, type: 'multipart/form-data; boundary=x', custom: true, path: '/api/fleet/attach' })).toBe('ok')
  })
})

describe('isUploadRoute', () => {
  it('names exactly the two multipart routes, POST only', () => {
    expect(isUploadRoute('POST', '/api/fleet/attach')).toBe(true)
    expect(isUploadRoute('post', '/api/tasks/abc/files')).toBe(true)
    expect(isUploadRoute('PUT', '/api/fleet/attach')).toBe(false)
    expect(isUploadRoute('POST', '/api/fleet/attachx')).toBe(false)
    expect(isUploadRoute('POST', '/api/tasks/files')).toBe(false)
    expect(isUploadRoute('POST', '/api/exec')).toBe(false)
  })
})

describe('requestHasBody', () => {
  it('reads Content-Length and chunked transfer', () => {
    expect(requestHasBody(new Headers())).toBe(false)
    expect(requestHasBody(new Headers({ 'content-length': '0' }))).toBe(false)
    expect(requestHasBody(new Headers({ 'content-length': '12' }))).toBe(true)
    expect(requestHasBody(new Headers({ 'transfer-encoding': 'chunked' }))).toBe(true)
    expect(requestHasBody(new Headers({ 'content-length': 'junk' }))).toBe(true)
  })
})

describe('csrfVerdict — the Origin fallback compares the port', () => {
  const local = { ...base, ownOrigins: own('localhost:47292') }
  it('refuses an Origin on another port when Sec-Fetch-Site is absent', () => {
    const v = csrfVerdict({ ...local, method: 'POST', origin: 'http://localhost:5173', secFetchSite: null })
    expect(v.ok).toBe(false)
    expect(v.ok === false && v.reason).toBe('origin_mismatch')
    expect(csrfVerdict({ ...local, method: 'POST', origin: 'http://localhost', secFetchSite: null }).ok).toBe(false)
  })
  it('accepts the exact own origin when Sec-Fetch-Site is absent', () => {
    expect(csrfVerdict({ ...local, method: 'POST', origin: 'http://localhost:47292', secFetchSite: null }).ok).toBe(true)
  })
  it('keeps accepting same-origin and cookie-less clients on a local host', () => {
    expect(csrfVerdict({ ...local, method: 'POST', origin: 'http://localhost:47292', secFetchSite: 'same-origin' }).ok).toBe(true)
    expect(csrfVerdict({ ...local, hasCookie: false, method: 'DELETE', origin: null, secFetchSite: null }).ok).toBe(true)
  })
})
