import { useEffect, useRef, useState } from 'react'

/** No matchMedia (tests) reads as reduced motion: the value is simply there. */
export const reducedMotion = (): boolean =>
  typeof window === 'undefined' || !window.matchMedia || window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** Counts up once from 0, then from whatever is on screen: a refresh never drops back to zero. */
export function useCountUp(value: number, ms = 1300): number {
  const [shown, set] = useState(() => (reducedMotion() ? value : 0))
  const from = useRef(shown)
  from.current = shown
  useEffect(() => {
    if (reducedMotion()) { set(value); return }
    let raf = 0
    const start = from.current
    const t0 = performance.now()
    const step = (t: number) => {
      const k = Math.min(1, Math.max(0, (t - t0) / ms))
      set(start + (value - start) * (1 - Math.pow(1 - k, 4)))
      if (k < 1) raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [value, ms])
  return shown
}

/** False on the first paint, true right after: bars grow from zero. */
export function useGrown(): boolean {
  const [on, set] = useState(reducedMotion)
  useEffect(() => {
    if (on) return
    const r = requestAnimationFrame(() => requestAnimationFrame(() => set(true)))
    return () => cancelAnimationFrame(r)
  }, [on])
  return on
}
