/**
 * cloudSlotIslands — how a host module built APART from this bundle fills the slot.
 *
 * Such a module carries its own React, so an element or component of its own cannot live inside this
 * app's tree (hooks of another instance). It hands over ISLANDS instead: `mount(el, props, ctx)` into a
 * `<div>` this app owns, the same shape as an engine surface. `localHostSlot` is the filter the boot
 * applies to a slot that came from the STORED host module path: it keeps only what such a module may
 * add (areas `x-*`, routes under `/org`, `x-*` settings pages, the aside foot, one sentence) and drops
 * everything that could hide or change one of the app's own screens. A bundled host that sets the global
 * ahead of the app is not filtered.
 */
import { useEffect, useRef, useState, type FunctionComponent, type ReactNode } from 'react'
import { useLocation, useNavigate, useOutletContext } from 'react-router-dom'
import type { Area, AreaIcon, AreaPage } from './appAreas'
import { sanitizeCloudSlot, type CloudSlot } from './cloudSlot'

type Lang = 'pt' | 'en'

/** What an island is handed on every mount and update. */
export interface IslandProps {
  lang: Lang
  pathname: string
  collapsed?: boolean
}

export interface IslandContext {
  /** Live: reads the app's current language. */
  readonly lang: Lang
  /** Goes to an app page; `false` (and nothing happens) for anything else than the paths of `islandPathOk`. */
  navigate(path: string): boolean
  onLangChange(fn: (lang: Lang) => void): () => void
}

export interface HostIsland {
  island: 1
  mount(el: HTMLElement, props: IslandProps, ctx: IslandContext): unknown
  /** `el` tells apart two mounts of the same island. */
  update?(props: IslandProps, el: HTMLElement): unknown
  unmount(el: HTMLElement): unknown
}

export function isIsland(v: unknown): v is HostIsland {
  if (!v || typeof v !== 'object') return false
  const i = v as Record<string, unknown>
  return i.island === 1 && typeof i.mount === 'function' && typeof i.unmount === 'function'
    && (i.update === undefined || typeof i.update === 'function')
}

/** PURE. May an island send the app here? A relative path under the host's own pages, or Settings → Cloud. */
export function islandPathOk(path: unknown): path is string {
  if (typeof path !== 'string' || path.length > 512 || /[\\\s\u0000-\u001f\u007f]/.test(path)) return false
  const p = path.split(/[?#]/)[0]!
  if (!p.startsWith('/') || p.includes('%') || p.includes('//')) return false
  if (p.split('/').some(s => s === '.' || s === '..')) return false
  return p === '/org' || p.startsWith('/org/') || p === '/settings/cloud' || /^\/settings\/x-[a-z0-9-]+$/.test(p)
}

const FAILED: Record<Lang, string> = {
  pt: 'Não foi possível carregar esta interface.',
  en: 'This interface could not be loaded.',
}

interface HostProps { lang?: Lang; collapsed?: boolean; compact?: boolean }

const components = new WeakMap<HostIsland, FunctionComponent<HostProps>>()

/** The React component that carries an island (one per island, so its identity is stable). */
export function islandComponent(island: HostIsland): FunctionComponent<HostProps> {
  let found = components.get(island)
  if (found) return found
  found = function Island(props: HostProps) {
    const outlet = useOutletContext<{ lang?: string } | undefined>()
    const lang: Lang = props.lang ?? (outlet?.lang === 'pt' ? 'pt' : 'en')
    const { pathname } = useLocation()
    const navigate = useNavigate()
    const [failed, setFailed] = useState(false)
    const holder = useRef<HTMLDivElement>(null)
    const el = useRef<HTMLElement | null>(null)
    const now = useRef<IslandProps>({ lang, pathname })
    now.current = { lang, pathname, ...(props.collapsed === undefined ? {} : { collapsed: props.collapsed }) }
    const go = useRef(navigate)
    go.current = navigate
    const told = useRef('')
    const langs = useRef(new Set<(l: Lang) => void>())

    useEffect(() => {
      const host = holder.current
      if (!host) return
      // A fresh child per mount: a StrictMode double mount never hands the island a container twice.
      const node = document.createElement('div')
      host.appendChild(node)
      let dead = false
      const ctx: IslandContext = {
        get lang() { return now.current.lang },
        navigate(path) {
          if (dead || !islandPathOk(path)) return false
          go.current(path)
          return true
        },
        onLangChange(fn) {
          langs.current.add(fn)
          return () => { langs.current.delete(fn) }
        },
      }
      const drop = () => {
        try { island.unmount(node) } catch { /* the island's own fault; the node goes either way */ }
        node.remove()
      }
      const fail = () => { if (!dead) setFailed(true) }
      try {
        const r = island.mount(node, now.current, ctx)
        if (r && typeof (r as Promise<unknown>).then === 'function') (r as Promise<unknown>).then(() => { if (dead) drop() }, fail)
      } catch { fail() }
      el.current = node
      told.current = JSON.stringify(now.current)
      return () => {
        dead = true
        el.current = null
        langs.current.clear()
        drop()
      }
    }, [])

    useEffect(() => {
      const node = el.current
      const next = JSON.stringify(now.current)
      if (!node || next === told.current) return
      const before = JSON.parse(told.current) as IslandProps
      told.current = next
      try {
        if (before.lang !== now.current.lang) for (const fn of [...langs.current]) fn(now.current.lang)
        island.update?.(now.current, node)
      } catch { setFailed(true) }
    }, [lang, pathname, props.collapsed])

    return <>
      {failed && <p role="alert" style={{ color: 'var(--text-secondary)', margin: 0, padding: 12, fontSize: 12.5 }}>{FAILED[lang]}</p>}
      <div ref={holder} data-host-island hidden={failed} style={{ minWidth: 0 }} />
    </>
  }
  components.set(island, found)
  return found
}

export function islandElement(island: HostIsland): ReactNode {
  const Island = islandComponent(island)
  return <Island />
}

// ── The filter for a slot that came from the stored host module ──

const ICONS: Record<AreaIcon, true> = {
  home: true, terminal: true, clipboard: true, gauge: true, chart: true, git: true, lock: true, settings: true, building: true,
}
const ID = /^x-[a-z0-9-]+$/
const ROUTE = /^org(\/(\*|:?[A-Za-z0-9_-]+))*$/

const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0
const underOrg = (p: unknown): p is string => str(p) && /^\/org(\/[A-Za-z0-9_-]+)*$/.test(p)

function localPage(p: unknown): AreaPage | null {
  const x = p as Partial<AreaPage> | null
  if (!x || !str(x.id) || !str(x.labelPt) || !str(x.labelEn) || !underOrg(x.path)) return null
  const also = x.also ?? []
  if (!Array.isArray(also) || !also.every(underOrg)) return null
  return {
    id: x.id, path: x.path, labelPt: x.labelPt, labelEn: x.labelEn,
    ...(also.length ? { also: [...also] } : {}), ...(x.beta === true ? { beta: true } : {}),
  }
}

function localArea(a: unknown): Area | null {
  const x = a as Partial<Area> | null
  if (!x || !str(x.id) || !ID.test(x.id) || !str(x.labelPt) || !str(x.labelEn) || !Array.isArray(x.pages)) return null
  const pages = x.pages.map(localPage)
  if (pages.includes(null) || (x.root !== undefined && !underOrg(x.root))) return null
  return {
    id: x.id, labelPt: x.labelPt, labelEn: x.labelEn, pages: pages as AreaPage[],
    icon: typeof x.icon === 'string' && Object.hasOwn(ICONS, x.icon) ? x.icon : 'building',
    ...(x.root !== undefined ? { root: x.root } : {}), ...(x.beta === true ? { beta: true } : {}),
  }
}

/** PURE. What a host module loaded from the stored path may put in the slot (see the header). */
export function localHostSlot(raw: unknown): CloudSlot {
  const slot = sanitizeCloudSlot(raw)
  const out: CloudSlot = {}

  const areas = (slot.areas ?? []).flatMap(x => {
    const area = localArea(x?.area)
    return area ? [{ area, ...(str(x.before) ? { before: x.before } : {}) }] : []
  })
  if (areas.length) out.areas = areas

  const routes = (slot.routes ?? []).flatMap(r =>
    r && str(r.path) && ROUTE.test(r.path) && isIsland(r.element) ? [{ path: r.path, element: islandElement(r.element) }] : [])
  if (routes.length) out.routes = routes

  const settings = (slot.settings ?? []).flatMap(x => {
    const s = x?.section
    return s && str(s.id) && ID.test(s.id) && str(s.labelPt) && str(s.labelEn) && isIsland(x.element)
      ? [{ section: { id: s.id, labelPt: s.labelPt, labelEn: s.labelEn, group: 'personal' as const }, element: islandElement(x.element) }]
      : []
  })
  if (settings.length) out.settings = settings

  if (isIsland(slot.AsideFoot)) out.AsideFoot = islandComponent(slot.AsideFoot)

  const copy = slot.copy
  if (typeof copy === 'function') {
    out.copy = (id, lang) => {
      if (id !== 'footer.history') return null
      try {
        const v: unknown = copy(id, lang)
        return typeof v === 'string' ? v : null
      } catch { return null }
    }
  }

  if (out.areas?.some(x => x.area.id === 'x-org')) out.plainChrome = p => p === '/org' || p.startsWith('/org/')
  return out
}
