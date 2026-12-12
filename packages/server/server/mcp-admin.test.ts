import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { vaultHeaderRefusalText } from '@agentistics/core'
import { forgetMcpCliProbe, installMcp, replaceMcp } from './mcp-admin'

// These are the Claude writers used by POST /api/mcp/install and /api/mcp/replace.
// Intercept every subprocess: neither the CLI probe nor a write may reach the real machine.
let calls: string[][]
let spawn: ReturnType<typeof spyOn>
beforeEach(() => {
  calls = []
  forgetMcpCliProbe()
  spawn = spyOn(Bun, 'spawn').mockImplementation(((argv: string[]) => {
    calls.push(argv)
    return { exited: Promise.resolve(0), exitCode: 0, stdout: new Blob(['ok']).stream(), stderr: new Blob([]).stream() }
  }) as never)
})
afterEach(() => { spawn.mockRestore(); forgetMcpCliProbe() })

const remote = (value: string) => ({ type: 'http', url: 'https://example.invalid/mcp', headers: { Authorization: value } })
const shapes = (config: object) => [config, { remote: config }, { mcpServers: { remote: config } }]
const writes = () => calls.filter(argv => argv[1] === 'mcp')

describe('Claude MCP route writers refuse remote vault headers before changing configuration', () => {
  for (const lang of ['pt', 'en'] as const) {
    for (const value of ['vault://test-token', 'Bearer vault://test-token']) {
      test(`install refuses all paste shapes (${lang}, ${value.startsWith('Bearer')})`, async () => {
        for (const shape of shapes(remote(value))) {
          expect(await installMcp({ paste: JSON.stringify(shape), name: 'remote', scope: 'user', lang }))
            .toEqual({ ok: false, message: vaultHeaderRefusalText(lang) })
        }
        expect(writes()).toEqual([])
      })

      test(`replace refuses before removing the original (${lang}, ${value.startsWith('Bearer')})`, async () => {
        for (const shape of shapes(remote(value))) {
          expect(await replaceMcp({
            paste: JSON.stringify(shape), name: 'remote', scope: 'user', lang,
            original: JSON.stringify({ command: 'existing' }),
          })).toEqual({ ok: false, message: vaultHeaderRefusalText(lang) })
        }
        expect(writes()).toEqual([])
      })
    }
  }

  test('a later remote server refuses the whole batch before adding an earlier local server', async () => {
    expect(await installMcp({
      paste: JSON.stringify({ mcpServers: { local: { command: 'local' }, remote: remote('vault://test-token') } }),
      scope: 'user', lang: 'en',
    })).toEqual({ ok: false, message: vaultHeaderRefusalText('en') })
    expect(writes()).toEqual([])
  })

  test('ordinary remote headers and local vault environment references remain writable', async () => {
    for (const config of [remote('ordinary-header'), { command: 'local', env: { TOKEN: 'vault://test-token' } }]) {
      expect(await installMcp({ paste: JSON.stringify(config), name: 'server', scope: 'user', lang: 'en' }))
        .toEqual({ ok: true, names: ['server'] })
      expect(await replaceMcp({
        paste: JSON.stringify(config), name: 'server', scope: 'user', lang: 'en', original: '{"command":"old"}',
      })).toEqual({ ok: true, names: ['server'] })
    }
    expect(writes()).toHaveLength(6)
  })
})
