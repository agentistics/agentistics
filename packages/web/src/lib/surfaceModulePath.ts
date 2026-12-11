/**
 * The one rule a path must pass before it may be handed to `import()` (`engineSurfaces.ts`) or stored
 * as the host module path (`hostSlotSync.ts`): same origin, under `/api/engine/x/`, no dot-segments.
 * Apart from `engineSurfaces.ts` so a reader of the rule never imports the code that loads.
 */
const PREFIX = '/api/engine/x/'

/** PURE. May this path be handed to `import()`? */
export function surfaceModulePathOk(p: unknown): p is string {
  if (typeof p !== 'string' || !p.startsWith(PREFIX) || p.length > 256 || /[\\?#%\s]/.test(p) || p.includes('//')) return false
  const rest = p.slice(PREFIX.length)
  if (rest.split('/').some(s => s === '' || s === '.' || s === '..')) return false
  return /\.m?js$/.test(rest)
}
