/** RN.12 · every door into the Cloud screens sits behind `cloudLaunched()`; a new ungated one fails here. */
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const src = join(import.meta.dir, '..', '..')
const read = (p: string) => readFileSync(join(src, p), 'utf8')

test('the Cloud routes exist only once launched', () => {
  const routes = read('AppRouter.tsx').split('\n').filter(l => l.includes('path="cloud-sessions'))
  expect(routes.length).toBe(2)
  for (const line of routes) expect(line.trim().startsWith('{cloudLaunched() && <Route ')).toBe(true)
})

test('the send item, the Run on computer and the aside are gated', () => {
  expect(read('components/sessions/SessionActions.tsx')).toContain('const sendItem = cloudLaunched() &&')
  expect(read('components/sessions/NewSessionModal.tsx')).toContain('const cloudOffered = cloudLaunched() &&')
  expect(read('components/sessions/NewSessionModal.tsx')).toContain('useCloudRunOn(lang, cloudLaunched())')
  expect(read('components/cloud/launchGated.tsx')).toMatch(/CloudAsideBlock = [^\n]*\(cloudLaunched\(\)\n/)
})

test('no release note mentions the Cloud runner', () => {
  expect(read('lib/cloudRunnerText.ts')).not.toContain('whatsNew')
})

test('what waits for this computer is asked only by the Cloud sessions page, itself routed only once launched', () => {
  const users = [...new Bun.Glob('**/*.{ts,tsx}').scanSync(src)].filter(f => !/\.test\./.test(f) && /useIncoming|IncomingSessions|cloud\/handoffs/.test(read(f))).sort()
  expect(users).toEqual(['components/cloudRunner/IncomingSessions.tsx', 'lib/cloudRunner.ts', 'pages/CloudSessionsPage.tsx'])
})
