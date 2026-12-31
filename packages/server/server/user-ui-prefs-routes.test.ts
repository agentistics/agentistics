import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { handleUserUiPrefs, type UserUiPrefsDeps } from './user-ui-prefs-routes'
import { routeCapability } from './capability-guard'

/** Under `/tmp` itself, so outside the run's TMPDIR: removed here. */
const made: string[] = []
afterAll(async () => { for (const d of made) await rm(d, { recursive: true, force: true }) })

/** The machine's preferences file, in memory — the shape the real IO has. */
function world(initialMachine: Record<string, unknown> = {}, localShell?: boolean) {
  let machine: Record<string, unknown> = { chatEnabled: true, theme: 'dark', ui: { taskBoard: { view: 'board' } }, ...initialMachine }
  const deps: UserUiPrefsDeps = {
    readMachine: async () => machine,
    updateMachine: async mutate => { machine = { ...machine, ...mutate(machine) }; return machine },
    ...(localShell !== undefined ? { localShell } : {}),
  }
  const call = async (method: 'GET' | 'PUT', body?: unknown) => {
    const res = await handleUserUiPrefs(new Request('http://x/api/user-prefs', {
      method, headers: { 'Content-Type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }), {}, deps)
    return { status: res.status, body: await res.json() as Record<string, unknown> }
  }
  return { machine: () => machine, call }
}

describe('/api/user-prefs — each key at its own home', () => {
  test('unrelated writes survive a deleted own-agent directory', async () => {
    const w = world({ chatResponder: 'own-agent', chatWorkingDir: '/tmp/nay-directory-that-was-deleted' })
    expect((await w.call('PUT', { lang: 'pt' })).status).toBe(200)
    expect((await w.call('PUT', { theme: 'light' })).status).toBe(200)
    expect(w.machine().lang).toBe('pt')
    expect(w.machine().theme).toBe('light')
  })

  test('Nay persona writes use the shared server validator', async () => {
    const w = world()
    const bad = await w.call('PUT', { chatResponder: 'own-agent', chatWorkingDir: 'relative' })
    expect(bad.status).toBe(400)
    expect(String(bad.body.error)).toContain('existing absolute directory')
    const root = await mkdtemp('/tmp/nay-user-prefs-')
    made.push(root)
    const good = await w.call('PUT', { chatResponder: 'own-agent', chatWorkingDir: `${root}/.` })
    expect(good.status).toBe(200)
    expect(good.body.chatWorkingDir).toBe(root)
  })

  test('a legacy key stays top-level and a new key goes under ui', async () => {
    const w = world()
    await w.call('PUT', { theme: 'light', sessionsAside: { groupBy: 'status' } })
    expect(w.machine().theme).toBe('light')
    expect(w.machine().sessionsAside).toBeUndefined()
    expect(w.machine().ui).toEqual({ taskBoard: { view: 'board' }, sessionsAside: { groupBy: 'status' } })
    expect(w.machine().chatEnabled).toBe(true)
  })

  test('reads existing machine data with no migration', async () => {
    const w = world()
    expect((await w.call('GET')).body).toEqual({ theme: 'dark', taskBoard: { view: 'board' } })
  })

  test('a machine gate cannot ride along — the whole PUT is refused', async () => {
    const w = world()
    const r = await w.call('PUT', { theme: 'light', chatEnabled: false })
    expect(r.status).toBe(400)
    expect(w.machine().theme).toBe('dark')
    expect(w.machine().chatEnabled).toBe(true)
  })
})

describe('host fields behind /api/user-prefs need localShell (VM-EDGE 3.2)', () => {
  test('without localShell, changing chatWorkingDir or chatMcpEnabled is a 403 and nothing is written', async () => {
    const w = world({ chatWorkingDir: '/srv/a' }, false)
    const dir = await w.call('PUT', { chatResponder: 'own-agent', chatWorkingDir: '/tmp' })
    expect(dir.status).toBe(403)
    expect(dir.body).toMatchObject({ error: 'capability_disabled', capability: 'localShell' })
    const mcp = await w.call('PUT', { chatMcpEnabled: true })
    expect(mcp.status).toBe(403)
    expect(w.machine().chatWorkingDir).toBe('/srv/a')
    expect(w.machine().chatMcpEnabled).toBeUndefined()
  })
  test('without localShell, interface choices still write', async () => {
    const w = world({}, false)
    expect((await w.call('PUT', { theme: 'light', sessionsAside: { groupBy: 'status' } })).status).toBe(200)
    expect(w.machine().theme).toBe('light')
  })
  test('without localShell, re-sending the stored host value is not a change', async () => {
    const w = world({ chatMcpEnabled: true }, false)
    expect((await w.call('PUT', { chatMcpEnabled: true, theme: 'light' })).status).toBe(200)
  })
  test('with localShell the host fields write as before', async () => {
    const w = world({}, true)
    expect((await w.call('PUT', { chatMcpEnabled: true })).status).toBe(200)
    expect(w.machine().chatMcpEnabled).toBe(true)
  })
})

describe('routing posture', () => {
  test('no host capability — it writes only the preferences store', () => {
    expect(routeCapability('/api/user-prefs')).toBeNull()
  })
})
