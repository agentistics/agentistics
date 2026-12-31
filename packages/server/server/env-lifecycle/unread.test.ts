/** DOCKER.AMBIENTES — an unreadable process is using the folder, short of one of three positive proofs; each with what it is not. */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { mayUse, parseUnits, type UnitFacts } from './unread'

const UID = 1000, BASE = `/user.slice/user-${UID}.slice/user@${UID}.service`, SVC = `${BASE}/app.slice/x.service`
let dir: string, folder: string, elsewhere: string
beforeEach(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), 'agentistics-unread-'))); folder = join(dir, 'folder'); elsewhere = join(dir, 'other'); mkdirSync(join(folder, 'in'), { recursive: true }); mkdirSync(elsewhere) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))
const hidden = (cgroup: string | null, facts?: Partial<UnitFacts>, otherRun?: (s: string) => boolean) =>
  mayUse({ readable: [], unreadable: [{ pid: 7, cgroup }] }, p => p === folder || p.startsWith(folder + sep), names => new Map(facts ? names.map(n => [n, { mainPid: 7, cgroup: SVC, cwd: elsewhere, ...facts }]) : []), otherRun, UID)

test('nothing known about it: it is using the folder', () => {
  expect([hidden(null), hidden('/'), hidden(`${BASE}/app.slice/tmux.scope`), hidden(SVC)]).toEqual([1, 1, 1, 1])
})
describe('1. the user manager, by the cgroup the kernel gives it', () => {
  test('is not a user of the folder', () => expect(hidden(`${BASE}/init.scope`)).toBe(0))
  test('another cgroup, another user\'s, a deeper one or one that only ends alike is', () => {
    for (const c of ['/init.scope', `${BASE}/app.slice/init.scope`, `${BASE}/init.scope/x`, `/user.slice/user-1.slice/user@1.service/init.scope`, `${BASE}/init.scope (deleted)`]) expect([c, hidden(c)]).toEqual([c, 1])
  })
})
describe('2. the main process of a service that works elsewhere', () => {
  test('is not a user of the folder', () => expect(hidden(SVC, {})).toBe(0))
  test('another pid of the service is', () => expect(hidden(SVC, { mainPid: 8 })).toBe(1))
  test('a cgroup systemd does not confirm is', () => expect(hidden(SVC, { cgroup: `${BASE}/app.slice/y.service` })).toBe(1))
  test('one whose directory is the folder, is in it, is reached by a link, is missing or is not said is', () => {
    symlinkSync(join(folder, 'in'), join(elsewhere, 'link'))
    for (const cwd of [folder, join(folder, 'in'), join(elsewhere, 'link'), join(dir, 'none'), '', '~']) expect([cwd, hidden(SVC, { cwd })]).toEqual([cwd, 1])
  })
  test('a service outside this user\'s manager is never asked about', () => expect(hidden('/system.slice/x.service', { cgroup: '/system.slice/x.service' })).toBe(1))
  test('what systemd prints', () => {
    const text = 'Id=a.service\nMainPID=5\nControlGroup=/a\nWorkingDirectory=!/home/x\n\nId=dead.service\nMainPID=0\nControlGroup=\nWorkingDirectory=\n\nWorkingDirectory=/y=z\nControlGroup=/b\nMainPID=6\nId=b.service\n'
    expect([...parseUnits(text)]).toEqual([['a.service', { mainPid: 5, cgroup: '/a', cwd: '/home/x' }], ['b.service', { mainPid: 6, cgroup: '/b', cwd: '/y=z' }]])
  })
})
describe('3. the scope of another isolated run', () => {
  const scope = `${BASE}/app.slice/agentistics-throwaway-b.scope`, ours = (s: string) => s === 'agentistics-throwaway-b.scope'
  test('is not a user of a run\'s folders', () => expect(hidden(scope, undefined, ours)).toBe(0))
  test('a scope that is not ours, or outside this user\'s manager, is; and so is every scope when the folder is not a run\'s', () => {
    expect([hidden(`${BASE}/app.slice/c.scope`, undefined, ours), hidden('/system.slice/agentistics-throwaway-b.scope', undefined, ours), hidden(scope)]).toEqual([1, 1, 1])
  })
})
