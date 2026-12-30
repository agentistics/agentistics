import { useEffect, useState } from 'react'
import type { Deliveries, Delivery } from '../lib/overviewScope'

/** The board's deliveries, asked again whenever `stamp` (the data payload) changes. */
export function useDeliveries(stamp: unknown): Deliveries {
  const [state, set] = useState<Deliveries>(null)
  useEffect(() => {
    let on = true
    fetch('/api/tasks/deliveries')
      .then(async r => {
        const body = r.ok ? await r.json() as { deliveries?: unknown } : null
        if (!on) return
        set(Array.isArray(body?.deliveries) ? body.deliveries as Delivery[] : 'unavailable')
      })
      // A failed refresh keeps the list already on screen.
      .catch(() => { if (on) set(prev => prev ?? 'unavailable') })
    return () => { on = false }
  }, [stamp])
  return state
}
