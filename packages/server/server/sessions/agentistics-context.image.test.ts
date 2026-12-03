import { expect, test } from 'bun:test'
import { briefingText, briefingSkills } from '../briefing'

test('all harnesses receive the same actionable inline image convention', () => {
  for (const text of [briefingText('en'), briefingText('pt'), briefingSkills().find(s => s.name === 'agentistics-session-flow')!.body]) {
    expect(text).toContain('session working directory')
    expect(text).toContain('![alt](image.png)')
    expect(text).toContain('![alt](/absolute/path/in/workspace/image.png)')
    expect(text).not.toContain('curl')
  }
})
