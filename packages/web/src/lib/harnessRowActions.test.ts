import { describe, expect, test } from 'bun:test'
import { harnessRowActions } from './harnessRowActions'
import { chatHarnessesNeedPolling, type HarnessChatStatus } from '../hooks/useChatHarnesses'

const row = (over: Partial<HarnessChatStatus>): HarnessChatStatus => ({
  id: 'kimi', label: 'Kimi', installed: false, canInstall: true, authReady: false, ready: false,
  models: [], defaultModel: '', setup: {}, chat: false, authKnown: false, ...over,
})

describe('harnessRowActions', () => {
  test('unknown installation offers no install, login, update or uninstall action', () => {
    expect(harnessRowActions(row({ installUnverified: true }))).toEqual({ primary: null, signIn: false, uninstall: false })
  })
  test('not installed: install when agentistics can, otherwise the official link', () => {
    expect(harnessRowActions(row({}))).toEqual({ primary: 'install', signIn: false, uninstall: false })
    expect(harnessRowActions(row({ canInstall: false }))).toEqual({ primary: 'link', signIn: false, uninstall: false })
  })

  test('a chat harness installed but not signed in: sign in is the primary verb', () => {
    expect(harnessRowActions(row({ chat: true, authKnown: true, installed: true }))).toEqual({ primary: 'sign-in', signIn: false, uninstall: true })
  })

  test('ready: no primary verb unless an update is available', () => {
    const ready = row({ chat: true, authKnown: true, installed: true, authReady: true, ready: true })
    expect(harnessRowActions(ready)).toEqual({ primary: null, signIn: false, uninstall: true })
    expect(harnessRowActions({ ...ready, updateAvailable: true }).primary).toBe('update')
  })

  test('an update waiting wins over a missing sign-in: the button agrees with the pill (sign-in stays in the menu)', () => {
    expect(harnessRowActions(row({ chat: true, authKnown: true, installed: true, updateAvailable: true })).primary).toBe('update')
  })

  test('a harness without a chat driver, installed: offered sign-in (Contas) and uninstall, never stuck on "needs sign-in"', () => {
    expect(harnessRowActions(row({ installed: true }))).toEqual({ primary: null, signIn: true, uninstall: true })
    expect(harnessRowActions(row({ installed: true, canInstall: false })).uninstall).toBe(false)
  })
})

describe('polling', () => {
  test('a row whose sign-in state cannot be read never keeps the poll alive', () => {
    expect(chatHarnessesNeedPolling([row({ installed: true })])).toBe(false)
    expect(chatHarnessesNeedPolling([row({ installed: true, chat: true, authKnown: true })])).toBe(true)
  })
})
