/**
 * The React reads of the optional host slot (`lib/cloudSlot.ts`) that need a component of their own.
 * With an empty slot every one of these adds nothing: no route, no gate, no basename, and the aside
 * foot is the app's own block.
 */
import type { ReactNode } from 'react'
import { Navigate, Route, useLocation } from 'react-router-dom'
import { cloudSlot } from '../lib/cloudSlot'
import { CloudAsideBlock } from './cloud/CloudChrome'

/** The aside foot's last block: the host's when it provides one, the app's own otherwise. */
export function AsideFootBlock({ lang, collapsed }: { lang: 'pt' | 'en'; collapsed: boolean }) {
  const Foot = cloudSlot.AsideFoot
  return Foot ? <Foot lang={lang} collapsed={collapsed} /> : <CloudAsideBlock lang={lang} collapsed={collapsed} />
}

/** The host's standing notice above the page frame; nothing on a local install. */
export function hostPageBanner(lang: 'pt' | 'en', pathname: string): ReactNode {
  const PageBanner = cloudSlot.PageBanner
  return PageBanner ? <PageBanner lang={lang} pathname={pathname} /> : null
}

/** An address this person has no page for goes where the host says; otherwise the children render. */
export function CloudGate({ children }: { children: ReactNode }) {
  const location = useLocation()
  const to = cloudSlot.redirect?.(location.pathname) ?? null
  return to && to !== location.pathname ? <Navigate to={to} replace /> : <>{children}</>
}

/** The layout element, wrapped in the gate only when the host asks for redirects. */
export function gated(layout: ReactNode): ReactNode {
  return cloudSlot.redirect ? <CloudGate>{layout}</CloudGate> : layout
}

/** `BrowserRouter` props: a basename only when the host serves the app under a folder. */
export function routerProps(): { basename?: string } {
  return cloudSlot.basename ? { basename: cloudSlot.basename } : {}
}

/** The host's routes under the app's layout. Called as a child of `<Routes>`/`<Route>`. */
export function hostRoutes(): ReactNode[] {
  return (cloudSlot.routes ?? []).map(r => <Route key={r.path} path={r.path} element={r.element} />)
}

/** The host's settings pages, under `settings/`. */
export function hostSettingsRoutes(): ReactNode[] {
  return (cloudSlot.settings ?? []).map(x => <Route key={x.section.id} path={x.section.id} element={x.element} />)
}
