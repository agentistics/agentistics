/** Visual QA fixture: real NewSessionModal, fake owner directory. Never an app entry. */
import React from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { NewSessionModal } from '../src/components/sessions/NewSessionModal'
import { clearWizard } from '../src/lib/newSessionWizardStore'
import '../src/index.css'

const lang = new URLSearchParams(location.search).get('lang') === 'en' ? 'en' : 'pt'
document.documentElement.setAttribute('data-theme', 'dark')
clearWizard()
// The real stream server is outside this local visual fixture.
globalThis.EventSource = class extends EventTarget {
  readyState = 1
  onopen = null; onerror = null; onmessage = null
  constructor(_url: string | URL) { super() }
  close() { this.readyState = 2 }
} as unknown as typeof EventSource

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.origin).pathname
  if (path === '/api/cloud/status') return Response.json({ connected: true, remote: false, computers: [
    { id: 'origin', name: 'This computer', thisMachine: true },
    { id: 'laptop', name: 'Laptop', thisMachine: false }, { id: 'desktop', name: 'Work desktop', thisMachine: false },
  ] })
  if (path === '/api/cloud/remote-sessions') return Response.json({ on: true })
  if (path === '/api/fleet/new') return Response.json({
    harnesses: [{ id: 'claude', label: 'Claude Code', installed: true, supportsModel: false, models: [], modelSuggestions: [], efforts: [], modes: ['default', 'plan'] }],
    projects: [{ path: '/home/owner/work/project', label: 'Project', detail: '/home/owner/work/project', source: 'project' }],
  })
  if (path === '/api/cloud/run-intents' && init?.method === 'POST') return Response.json({ ok: false, sentence: lang === 'pt' ? 'Prévia: nenhum pedido foi enviado.' : 'Preview: no request was sent.' }, { status: 409 })
  if (path === '/api/chat-harnesses') return Response.json([])
  if (path === '/api/user-prefs') return Response.json({})
  if (path === '/api/plan-limits') return Response.json({ limits: [], budgets: [], readings: [] })
  if (path === '/api/opencode/auth') return Response.json({ installed: false, connected: [], providers: [] })
  if (path === '/api/engine') return Response.json({ present: false })
  return Response.json(null)
}) as typeof fetch

createRoot(document.getElementById('root')!).render(<MemoryRouter>
  <NewSessionModal lang={lang} onClose={() => {}} onStarted={() => {}} />
</MemoryRouter>)
