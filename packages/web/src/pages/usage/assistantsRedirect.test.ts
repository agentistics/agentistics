import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { matchRoutes } from 'react-router-dom'

/** The old Settings → AI assistants address must keep landing on Usage → Assistants (bookmarks, old links). */
test('/settings/harnesses redirects to /usage/accounts#assistentes', () => {
  const source = readFileSync(join(import.meta.dir, '..', '..', 'AppRouter.tsx'), 'utf8')
  const route = source.match(/<Route path="harnesses" element=\{<Navigate to=\{\{([^}]*)\}\} replace \/>\} \/>/)
  expect(route).not.toBeNull()
  expect(route![1]).toContain("pathname: '/usage/accounts'")
  expect(route![1]).toContain("hash: '#assistentes'")
  const routes = [...source.matchAll(/<Route path="(harnesses)"/g)].map(m => ({ path: `settings/${m[1]}` }))
  expect(matchRoutes(routes, '/settings/harnesses')?.at(-1)?.route.path).toBe('settings/harnesses')
})
