import React from 'react'
import ReactDOM from 'react-dom/client'
import AppRouter from './AppRouter'
import { FinaleHost } from './components/FinaleHost'
import { RootErrorBoundary } from './components/RootErrorBoundary'
import { installHistoryPopGuard } from './lib/historyPopGuard'
import { applyTextScale, readLocalTextScale } from './lib/textScale'
import { applyGlass } from './lib/glass'
import { bootWithHostSlot } from './lib/cloudSlotBoot'
import { applyCursors, readLocalCursors } from './lib/cursors'
import { surfaceLoader } from './lib/engineSurfaces'
import { isLivePath, startBootLivePrefetch } from './lib/liveBootPrefetch'
import './index.css'
import './styles/cursors.css'

// The text size zooms the whole UI; applied before the first render so a reload never paints at
// 100% and then jumps. App re-applies it once the personal preference arrives.
applyTextScale(document.documentElement, readLocalTextScale())
// Before the first paint, like the text scale: `cursors.css` matches nothing until this is written.
applyCursors(readLocalCursors())
applyGlass()
// Opening /tasks/live is itself the Live request: start it before React runs (LIVE.12S).
try { startBootLivePrefetch(location.pathname, localStorage) } catch { /* storage blocked: the screen asks for itself */ }
// …and so is its route chunk: the router's lazy import used to start only once the shell had its data.
if (isLivePath(location.pathname)) void import('./pages/TasksPage').catch(() => { /* the router's own import retries */ })

/**
 * IN DEV, EVICT ANY SERVICE WORKER THAT IS STILL CONTROLLING THIS PAGE.
 *
 * `vite.config.ts` stopped REGISTERING one in dev, and that was not enough: a worker installed
 * before that change keeps serving its cached bundle until something unregisters it. The symptom is
 * the worst kind — code that is provably correct on disk, tested green, and visibly absent in the
 * browser. It cost three rounds of "this did not change" on work that had shipped, so the app
 * cleans up after itself rather than asking somebody to remember DevTools.
 *
 * Dev only, and it also drops the caches the worker left behind: unregistering alone leaves the
 * Cache Storage entries it was serving from. Production is untouched — there the worker is the
 * feature.
 */
if (import.meta.env.DEV && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.getRegistrations()
    .then(regs => Promise.all(regs.map(r => r.unregister())))
    .then(async done => {
      if (!done.some(Boolean)) return
      if ('caches' in window) {
        const keys = await caches.keys()
        await Promise.all(keys.map(k => caches.delete(k)))
      }
      // One reload, and only after a worker was actually removed — otherwise this is a loop.
      location.reload()
    })
    .catch(() => { /* nothing to clean up, or the browser refused; the page still works */ })
}

/**
 * A CHUNK FROM A BUILD THAT NO LONGER EXISTS RELOADS ONCE, INSTEAD OF SHOWING A STACK TRACE.
 *
 * Reported as an error screen appearing "em diversas telas diferentes", with
 * `ReferenceError: Cannot access 'W' before initialization` inside a lazily-loaded chunk. Nothing
 * in the source explains it — the import graph has no cycle that reaches it, and the same screen is
 * clean under Chromium AND under WebKit. What does explain it is the situation this app is in all
 * day: the server is rebuilt while a phone has the page open. The document holds `index-<old>.js`,
 * asks for a route's chunk minutes later, and the shared chunk that chunk expects has been replaced
 * by a build with different hashes. The pieces load and disagree.
 *
 * `vite:preloadError` fires exactly there, and a reload fixes it because `index.html` is served
 * `no-store` — the next load is a coherent set. Once, guarded by a flag, because a reload loop is
 * strictly worse than the error it replaces: the flag is cleared on any successful navigation, so a
 * genuinely broken deploy still lands on the error screen with its details rather than spinning.
 */
const RELOADED = 'ag-chunk-reloaded'
window.addEventListener('vite:preloadError', event => {
  let already = false
  try { already = sessionStorage.getItem(RELOADED) === '1' } catch { /* private mode */ }
  if (already) return
  try { sessionStorage.setItem(RELOADED, '1') } catch { /* nothing to remember it with */ }
  event.preventDefault()
  location.reload()
})
window.addEventListener('load', () => {
  // Cleared once a load completes, so the guard only ever suppresses a SECOND reload inside one
  // broken sequence rather than the next legitimate one.
  window.setTimeout(() => { try { sessionStorage.removeItem(RELOADED) } catch { /* ignore */ } }, 5_000)
})

/**
 * BEFORE THE FIRST RENDER, OR IT DOES NOTHING. `popstate` listeners on `window` run in the order they
 * were added, and `BrowserRouter` adds its own as it mounts; a Back/Forward that would drop unsaved
 * Studio buffers can only be held by a listener that runs first. See `lib/historyPopGuard.ts`.
 */
installHistoryPopGuard()

/**
 * An optional host slot (`lib/cloudSlotBoot.ts`): with nothing stored this mounts RIGHT NOW,
 * synchronously, with no `import()` and no request — the app as it always was. Only a stored host
 * module path makes the first render wait for it, and never past 1.5 s.
 */
const localStore = (() => { try { return window.localStorage } catch { return null } })()
bootWithHostSlot(() => {
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <RootErrorBoundary>
        <AppRouter />
        <FinaleHost />
      </RootErrorBoundary>
    </React.StrictMode>
  )
}, localStore, { loader: surfaceLoader })
