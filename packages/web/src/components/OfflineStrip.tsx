/** "The server is not answering", with the retry. The button keeps one line: the sentence is what wraps. */
export function OfflineStrip({ text, lang, isMobile, onRetry }: { text: string; lang: string; isMobile: boolean; onRetry: () => void }) {
  return (
    <div role="status" aria-live="polite" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', lineHeight: 1.4, display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ minWidth: 0 }}>{text}</span>
        <button type="button" onClick={onRetry} style={{
          flexShrink: 0, whiteSpace: 'nowrap', minHeight: isMobile ? 44 : 28, padding: '2px 12px',
          background: 'var(--anthropic-orange-dim)', border: '1px solid var(--anthropic-orange)60', borderRadius: 8,
          color: 'var(--anthropic-orange)', cursor: 'pointer', fontFamily: 'inherit', fontSize: '0.75rem', fontWeight: 600,
        }}>
          {lang === 'pt' ? 'Tentar de novo' : 'Try again'}
        </button>
      </div>
    </div>
  )
}
