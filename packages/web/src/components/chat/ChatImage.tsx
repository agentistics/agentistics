import { useState } from 'react'
import { attachmentUrl, isAttachmentPath, repoMediaUrl, sessionMediaUrl } from '../../lib/attachmentUrl'

/** Local files always go through a guarded same-origin reader, never a browser filesystem URL. */
export function chatImageUrl(src: string, sessionId?: string, cwd?: string): string | null {
  if (!src || /^(?:javascript|data|file):/i.test(src) || src.startsWith('//')) return null
  if (/^https?:\/\//i.test(src)) {
    try {
      const parsed = new URL(src)
      if (/^\/api\/fleet\/attachment(?:\/by-name)?$/.test(parsed.pathname)) return parsed.pathname + parsed.search
      return src
    } catch { return null }
  }
  if (/^\/api\/fleet\/attachment(?:\/by-name)?\?/.test(src)) return src
  // React Markdown percent-encodes local destinations. Decode once before routing so
  // the query encoder does not turn %20 into %2520; literal malformed % is safe too.
  try { src = decodeURIComponent(src.replace(/%(?![\da-f]{2})/gi, '%25')) } catch { return null }
  if (/^(?:javascript|data|file):/i.test(src) || src.startsWith('//') || /^\/api\//.test(src)) return null
  if (src.split(/[\\/]/).includes('..')) return null
  if (isAttachmentPath(src)) return attachmentUrl(src)
  if (!sessionId || /^\/api\//.test(src)) return null
  const root = cwd?.replace(/\/+$/, '')
  if (root && src.startsWith(`${root}/`)) return repoMediaUrl(sessionId, src.slice(root.length + 1))
  return src.startsWith('/') ? sessionMediaUrl(sessionId, src) : repoMediaUrl(sessionId, src)
}

export function ChatImage({ src = '', alt = '', pt, sessionId, cwd }: { src?: string; alt?: string; pt: boolean; sessionId?: string; cwd?: string }) {
  const url = chatImageUrl(src, sessionId, cwd)
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  if (!url || failedUrl === url) return <span>{alt || src.split('/').pop() || (pt ? 'Imagem' : 'Image')} — {pt ? 'imagem não disponível' : 'image unavailable'}</span>
  return <img src={url} alt={alt} style={{ maxWidth: '100%', height: 'auto' }} onError={() => setFailedUrl(url)} />
}
