import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { chatImageUrl, ChatImage } from './ChatImage'
import { setAttachmentsDir } from '../../lib/attachmentUrl'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act } from 'react'
import ReactMarkdown from 'react-markdown'

test('chat images use same-origin routes and refuse unsafe addresses', () => {
  setAttachmentsDir('/home/me/.agentistics/attachments')
  expect(chatImageUrl('/home/me/.agentistics/attachments/orbi.png', 's')).toBe('/api/fleet/attachment?path=%2Fhome%2Fme%2F.agentistics%2Fattachments%2Forbi.png')
  expect(chatImageUrl('/api/fleet/attachment/by-name?name=orbi.png', 's')).toBe('/api/fleet/attachment/by-name?name=orbi.png')
  expect(chatImageUrl('http://localhost:47291/api/fleet/attachment/by-name?name=orbi.png', 's')).toBe('/api/fleet/attachment/by-name?name=orbi.png')
  expect(chatImageUrl('/repo/a.png', 's')).toContain('/api/fleet/media?id=s&path=')
  expect(chatImageUrl('/repo/a.png', 's', '/repo')).toBe('/api/fleet/tree/media?id=s&path=a.png')
  expect(chatImageUrl('/repo2/a.png', 's', '/repo')).toContain('/api/fleet/media?id=s&path=')
  expect(chatImageUrl('a.png', 's')).toContain('/api/fleet/tree/media?id=s&path=')
  expect(chatImageUrl('javascript:alert(1)', 's')).toBeNull()
  expect(chatImageUrl('//untrusted.example/image.png', 's', '/repo')).toBeNull()
  expect(chatImageUrl('/api/fleet/tasks', 's', '/repo')).toBeNull()
  expect(renderToStaticMarkup(<ChatImage src="javascript:alert(1)" alt="orbi.png" pt sessionId="s" />)).toContain('imagem não disponível')
  setAttachmentsDir(null)
})

test('a failed image becomes readable text without a link to the failed request', async () => {
  GlobalRegistrator.register({ url: 'http://localhost/', settings: { enableImageFileLoading: false } })
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  const { createRoot } = await import('react-dom/client')
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => root.render(<ChatImage src="missing.png" alt="missing.png" pt sessionId="s" />))
  const img = host.querySelector('img')
  expect(host.innerHTML).toContain('<img')
  if (img) await act(async () => img.dispatchEvent(new Event('error')))
  expect(host.querySelector('img')).toBeNull()
  expect(host.textContent).toContain('imagem não disponível')
  expect(host.querySelector('a')).toBeNull()
  await act(async () => root.render(<ChatImage src="available.png" alt="available.png" pt sessionId="s" />))
  expect(host.querySelector('img')?.getAttribute('src')).toBe('/api/fleet/tree/media?id=s&path=available.png')
  await act(async () => root.unmount())
  host.remove()
  await GlobalRegistrator.unregister()
})

test('the owner’s original Markdown renders an attachment route, not a filesystem URL', () => {
  setAttachmentsDir('/home/mithrandir/.agentistics/attachments')
  const html = renderToStaticMarkup(<ReactMarkdown components={{ img: ({ src, alt }) => <ChatImage src={src} alt={alt} pt sessionId="s" /> }}>{'![ORBI r4 ampliada](/home/mithrandir/.agentistics/attachments/orbi-r4-ampliada.png)'}</ReactMarkdown>)
  expect(html).toContain('/api/fleet/attachment?path=')
  expect(html).not.toContain('src="/home/mithrandir/')
  setAttachmentsDir(null)
})

test('workspace image Markdown in a transcript routes through the session tree', () => {
  for (const source of ['image.png', '/work/project/image.png']) {
    const html = renderToStaticMarkup(<ReactMarkdown components={{ img: ({ src, alt }) => <ChatImage src={src} alt={alt} pt sessionId="s" cwd="/work/project" /> }}>{`![proof](${source})`}</ReactMarkdown>)
    expect(html).toContain('src="/api/fleet/tree/media?id=s&amp;path=image.png"')
    expect(html).toContain('alt="proof"')
  }
})

test('local Markdown paths are decoded once and traversal remains forbidden', () => {
  for (const [src, path] of [
    ['gráfico.png', 'gr%C3%A1fico.png'],
    ['meu print.png', 'meu%20print.png'],
    ['gr%C3%A1fico.png', 'gr%C3%A1fico.png'],
    ['100%broken.png', '100%25broken.png'],
  ] as const) {
    expect(chatImageUrl(src, 's', '/repo')).toBe(`/api/fleet/tree/media?id=s&path=${path}`)
  }
  for (const src of ['%2e%2e/secret.png', 'dir%2f%2e%2e%2fsecret.png', '%2f%2fevil.test/x.png', '%2fapi%2ffleet/tasks']) {
    expect(chatImageUrl(src, 's', '/repo')).toBeNull()
  }
  const html = renderToStaticMarkup(<ReactMarkdown components={{ img: ({ src, alt }) => <ChatImage src={src} alt={alt} pt sessionId="s" cwd="/repo" /> }}>{'![proof](gráfico.png)'}</ReactMarkdown>)
  expect(html).toContain('path=gr%C3%A1fico.png')
  expect(html).not.toContain('%25C3')
})
