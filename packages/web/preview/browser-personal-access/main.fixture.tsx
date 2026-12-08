// Visual fixture only: the access answers are injected, they establish nothing about the server's authentication.
import { createRoot } from 'react-dom/client'
import { BrowserPanel } from '../../src/components/browser/BrowserPanel'
import type { AskGrant } from '../../src/lib/personalGrant'
import '../../src/index.css'

const params = new URLSearchParams(location.search)
document.documentElement.setAttribute('data-theme', 'dark')
const state = params.get('state') ?? 'person'
const lang = params.get('lang') === 'en' ? 'en' : 'pt'

const ask: AskGrant = async () => state === 'person'
  ? { ok: true, personalGrant: 'fixture-person-aaaaaaaaaaaaa', expiresAt: Date.now() + 60_000 }
  : { ok: false, code: state === 'fallback' ? 'vault-proof-fallback' : 'personal-proof-required', sentence: '' }

createRoot(document.getElementById('root')!).render(
  <div style={{ height: '100dvh', display: 'flex' }}>
    <BrowserPanel lang={lang} onClose={() => {}} onFloat={() => {}} liveOverride={false} autoOpen={false}
      post={async () => ({ status: 200, body: { ok: true } })} askGrant={ask} />
  </div>,
)
