import { describe, expect, it } from 'bun:test'
import { handoffPanelResponse } from './handoff-panel-response'

describe('handoffPanelResponse', () => {
  it('a session with no leader answers 200 { absent: true }, never 404', async () => {
    for (const none of [null, undefined]) {
      const res = handoffPanelResponse(none, { 'X-T': '1' })
      expect(res.status).toBe(200)
      expect(res.headers.get('X-T')).toBe('1')
      expect(await res.json()).toEqual({ absent: true })
    }
  })
  it('a panel is passed through', async () => {
    expect(await handoffPanelResponse({ version: 1 }, {}).json()).toEqual({ version: 1 })
  })
  it('index.ts serves the route through it', async () => {
    const src = await Bun.file(new URL('../index.ts', import.meta.url)).text()
    expect(src).toContain('handoffPanelResponse(out, CORS_HEADERS)')
  })
})
