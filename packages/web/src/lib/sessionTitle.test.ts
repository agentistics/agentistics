import { describe, expect, it } from 'bun:test'
import { derivedTitle, effectiveTitle, folderName, titleFromMessage } from './sessionTitle'
import { effortLabel } from './effortLabel'

describe('folderName', () => {
  it('takes the last segment, with or without a trailing slash', () => {
    expect(folderName('/home/u/agentistics')).toBe('agentistics')
    expect(folderName('/home/u/agentistics/')).toBe('agentistics')
    expect(folderName('C:\\Users\\u\\proj')).toBe('proj')
    expect(folderName('')).toBe('')
  })
})

describe('titleFromMessage', () => {
  it('uses the first non-empty line, whitespace collapsed', () => {
    expect(titleFromMessage('\n\n  fix   the   login \nthen the rest')).toBe('fix the login')
  })
  it('cuts a long line at a word, with an ellipsis, within 61 characters', () => {
    const t = titleFromMessage('word '.repeat(40))
    expect(t.endsWith('…')).toBe(true)
    expect(t.length).toBeLessThanOrEqual(61)
  })
  it('is empty for an empty message', () => {
    expect(titleFromMessage('   \n ')).toBe('')
  })
})

describe('derivedTitle / effectiveTitle', () => {
  const base = { harnessLabel: 'Claude Code', cwd: '/home/u/app', pt: true }
  it('prefers the message', () => {
    expect(derivedTitle({ ...base, prompt: 'Corrigir o login' })).toBe('Corrigir o login')
  })
  it('falls back to assistant · folder', () => {
    expect(derivedTitle({ ...base, prompt: '' })).toBe('Claude Code · app')
  })
  it('is never empty', () => {
    expect(derivedTitle({ prompt: '', harnessLabel: '', cwd: '', pt: true })).toBe('Nova sessão')
    expect(derivedTitle({ prompt: '', harnessLabel: '', cwd: '', pt: false })).toBe('New session')
  })
  it('a typed title wins; an empty or blank one gives the derived back', () => {
    expect(effectiveTitle(' mine ', 'derived')).toBe('mine')
    expect(effectiveTitle('   ', 'derived')).toBe('derived')
  })
})

describe('effortLabel', () => {
  it('speaks plain words in both languages', () => {
    expect(effortLabel('low', 'pt')).toBe('Baixo')
    expect(effortLabel('medium', 'pt')).toBe('Médio')
    expect(effortLabel('high', 'pt')).toBe('Alto')
    expect(effortLabel('xhigh', 'pt')).toBe('Muito alto')
    expect(effortLabel('max', 'pt')).toBe('Máximo')
    expect(effortLabel('xhigh', 'en')).toBe('Very high')
  })
  it('shows an unknown level as the CLI spells it', () => {
    expect(effortLabel('turbo', 'pt')).toBe('turbo')
  })
})
