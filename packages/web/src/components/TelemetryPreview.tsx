import React, { useEffect, useState, useRef } from 'react'

export function TelemetryPreview({ pt }: { pt: boolean }) {
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState<unknown>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!open) return
    void fetch('/api/telemetry/usage').then(r => { if (!r.ok) throw new Error(); return r.json() }).then(v => { setValue(v.pending); setFailed(false) }).catch(() => setFailed(true))
  }, [open])
  return <div style={{ minWidth: 0, width: '100%' }}>
    <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} style={{ color: 'var(--anthropic-orange)', background: 'transparent', border: 0, padding: '6px 0', cursor: 'pointer', font: 'inherit', textAlign: 'left' }}>{pt ? 'Ver o que será enviado' : 'See what will be sent'}</button>
    {open && <div role="region" aria-label={pt ? 'Dados anônimos pendentes' : 'Pending anonymous data'}>
      <p style={{ fontSize: 12 }}>{pt ? 'Dias em UTC. O dia de hoje vai parcial, de hora em hora, e cada envio substitui o anterior; o dia encerrado vai uma vez como final. O primeiro envio acontece no dia seguinte ao aviso. Inclui id aleatório, dia, versão, sistema e contagens de telas, comandos e blocos de 5 minutos. Textos, arquivos, projetos e sessões nunca são enviados.' : 'UTC days. Today is sent as a partial day, hourly, and each upload replaces the previous one; a closed day is sent once as final. The first upload happens the day after this notice. Includes a random id, day, version, system and counts of screens, commands and 5-minute blocks. Text, files, projects and sessions are never sent.'}</p>
      <p style={{ fontSize: 12 }}>{failed ? (pt ? 'Não foi possível carregar. Tente novamente.' : 'Could not load. Please try again.') : Array.isArray(value) && value.length === 0 ? (pt ? 'Nada aguardando envio.' : 'Nothing is waiting to be sent.') : ''}</p>
      <pre style={{ maxHeight: 260, overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 11, background: 'var(--bg-elevated)', padding: 10, borderRadius: 6 }}>{value === null ? '…' : JSON.stringify(value, null, 2)}</pre>
    </div>}
  </div>
}

/** Emission into a hidden notification queue is insufficient: acknowledge after visible paint. */
export function UsageNoticeRendered() {
  const anchor = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    let stopped = false, pending = false, shown = false, secondFrame = 0
    const mark = () => {
      const card = anchor.current?.closest('[data-testid="notification-toast"]')
      if (!card || stopped || pending || shown || document.visibilityState !== 'visible') return
      const rect = card.getBoundingClientRect()
      const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + Math.min(30, rect.height / 2))
      // Startup dialogs may dim and cover the toast. A mounted-but-covered notice does not count.
      if (!top || !card.contains(top)) return
      pending = true
      void fetch('/api/telemetry/notice', { method: 'POST' }).then(r => { shown = r.ok }).catch(() => {}).finally(() => { pending = false })
    }
    const frame = requestAnimationFrame(() => { secondFrame = requestAnimationFrame(mark) })
    const timer = setInterval(mark, 1000)
    document.addEventListener('visibilitychange', mark)
    return () => { stopped = true; clearInterval(timer); cancelAnimationFrame(frame); cancelAnimationFrame(secondFrame); document.removeEventListener('visibilitychange', mark) }
  }, [])
  return <span ref={anchor} aria-hidden="true" />
}
