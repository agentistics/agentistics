import { describe, expect, it } from 'bun:test'
import { AGENTISTICS_REQUEST_HEADER, AGENTISTICS_REQUEST_VALUE, withAgentisticsRequest } from './agentisticsRequest'

describe('withAgentisticsRequest — the S8 header on every state-changing call', () => {
  it('adds X-Agentistics-Request: 1 to POST, PUT, PATCH and DELETE (any case)', () => {
    for (const method of ['POST', 'put', 'Patch', 'DELETE']) {
      const init = withAgentisticsRequest({ method })
      expect((init.headers as Record<string, string>)[AGENTISTICS_REQUEST_HEADER]).toBe(AGENTISTICS_REQUEST_VALUE)
    }
    expect(AGENTISTICS_REQUEST_HEADER).toBe('X-Agentistics-Request')
    expect(AGENTISTICS_REQUEST_VALUE).toBe('1')
  })

  it('leaves a read untouched — the same object back', () => {
    const get = { method: 'GET', headers: { accept: 'x' } }
    expect(withAgentisticsRequest(get)).toBe(get)
    const none = {}
    expect(withAgentisticsRequest(none)).toBe(none)
    expect(withAgentisticsRequest(undefined)).toEqual({})
  })

  it('keeps the caller\'s headers, whatever form they came in, and the rest of init', () => {
    const signal = AbortSignal.timeout(1000)
    const a = withAgentisticsRequest({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal })
    expect(a.headers as Record<string, string>).toEqual({ 'Content-Type': 'application/json', 'X-Agentistics-Request': '1' })
    expect(a.body).toBe('{}')
    expect(a.signal).toBe(signal)
    const b = withAgentisticsRequest({ method: 'DELETE', headers: new Headers({ authorization: 'Bearer t' }) })
    expect(b.headers as Record<string, string>).toEqual({ authorization: 'Bearer t', 'X-Agentistics-Request': '1' })
    const c = withAgentisticsRequest({ method: 'PATCH', headers: [['content-type', 'application/json']] })
    expect(c.headers as Record<string, string>).toEqual({ 'content-type': 'application/json', 'X-Agentistics-Request': '1' })
  })

  it('does not mutate the init it was given', () => {
    const headers = { 'Content-Type': 'application/json' }
    const init = { method: 'POST', headers }
    withAgentisticsRequest(init)
    expect(headers).toEqual({ 'Content-Type': 'application/json' })
    expect(init.headers).toBe(headers)
  })
})
