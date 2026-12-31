import { expect, test } from 'bun:test'
import { harnessNotInstalledMessage } from './spawn-account'

test('the "not installed" refusal points at Usage → Assistants (the screen that exists), in both languages', () => {
  const pt = harnessNotInstalledMessage('codex', 'pt')
  const en = harnessNotInstalledMessage('codex', 'en')
  expect(pt).toContain('Instale em Uso → Assistentes')
  expect(en).toContain('Install it in Usage → Assistants')
  for (const m of [pt, en]) expect(m).not.toMatch(/Ajustes|Settings/)
})
