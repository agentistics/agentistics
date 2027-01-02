/**
 * ModalPortal — THE one rule for where a modal is drawn.
 *
 * A `position: fixed` overlay rendered where it was opened from is only as high as its highest
 * ancestor with a stacking context: "Nova sessão", opened from the left aside (z 200), stayed UNDER
 * the top bar (z 300) with its own z 400, and took "Instalar Hermes?" (z 2000) down with it. So every
 * modal leaves the tree it was opened in and lands on `<body>`, in a layer of its own:
 *
 *   - never lower than `DIALOG_FLOOR_Z`, so it covers the top bar, the tabs, the panels and the Nay button;
 *   - a modal opened from inside another is always above it, whatever number each one asked for
 *     (the depth travels by React context, which crosses portals).
 *
 * The layer is a 0×0 fixed box: it creates the stacking context without becoming the containing block
 * of the overlay inside it. React events still bubble through the React tree; native outside-click
 * listeners see a node on `<body>` — they use `inModalLayerAbove`.
 */
import { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { DIALOG_FLOOR_Z } from '../lib/zLayers'

const Depth = createContext(0)
const never = () => () => {}

export const MODAL_LAYER_ATTR = 'data-modal-layer'

export function ModalPortal({ z = DIALOG_FLOOR_Z, children }: { z?: number; children: ReactNode }) {
  const parent = useContext(Depth)
  // The server renderer has no portals; its snapshot keeps the overlay in place there.
  const client = useSyncExternalStore(never, () => true, () => false)
  const level = Math.max(z, DIALOG_FLOOR_Z, parent + 1)
  if (!client || typeof document === 'undefined') return <>{children}</>
  return createPortal(
    <Depth.Provider value={level}>
      <div {...{ [MODAL_LAYER_ATTR]: level }} style={{ position: 'fixed', top: 0, left: 0, width: 0, height: 0, zIndex: level }}>
        {children}
      </div>
    </Depth.Provider>,
    document.body,
  )
}

/**
 * For "a press outside closes me" listeners: true when the press landed in a modal drawn over `own`.
 * The modal may well be `own`'s own child in React, and answering it must not unmount it.
 */
export function inModalLayerAbove(target: EventTarget | null, own: Node | null): boolean {
  const layer = (target as Element | null)?.closest?.(`[${MODAL_LAYER_ATTR}]`)
  return !!layer && !(own && layer.contains(own))
}
