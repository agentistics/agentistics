import { AlertTriangle } from 'lucide-react'

/**
 * Inline, local-only composer warning. It intentionally receives no matched value or excerpt:
 * the secret must not be echoed back into the DOM, logs or telemetry while the person decides.
 */
export function ComposerSecretWarning({
  pt,
  count,
  onSendAnyway,
  onRemove,
  onStore,
}: {
  pt: boolean
  count: number
  onSendAnyway: () => void
  onRemove: () => void
  onStore: () => void
}) {
  return (
    <div role="alert" data-composer-secret-warning style={{
      display: 'flex', alignItems: 'flex-start', gap: 8, flexWrap: 'wrap',
      margin: '0 0 8px', padding: '9px 10px', borderRadius: 10,
      border: '1px solid var(--accent-red)', background: 'color-mix(in srgb, var(--accent-red) 8%, transparent)',
    }}>
      <AlertTriangle size={15} aria-hidden style={{ flexShrink: 0, color: 'var(--accent-red)', marginTop: 2 }} />
      <span style={{ flex: '1 1 220px', minWidth: 0, fontSize: 11.5, lineHeight: 1.5, color: 'var(--text-primary)' }}>
        {pt
          ? `Parece haver ${count === 1 ? 'um segredo' : 'segredos'} nesta mensagem. O valor não foi enviado nem registrado.`
          : `This message appears to contain ${count === 1 ? 'a secret' : 'secrets'}. The value was not sent or recorded.`}
      </span>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', width: '100%', paddingLeft: 23 }}>
        <button type="button" onClick={onRemove} data-composer-secret-remove style={buttonStyle('transparent')}>
          {pt ? 'Remover' : 'Remove it'}
        </button>
        <button type="button" onClick={onStore} data-composer-secret-store style={buttonStyle('transparent')}>
          {pt ? 'Guardar no cofre' : 'Store in the Vault'}
        </button>
        <button type="button" onClick={onSendAnyway} data-composer-secret-send style={buttonStyle('orange')}>
          {pt ? 'Enviar mesmo assim' : 'Send anyway'}
        </button>
      </div>
    </div>
  )
}

const buttonStyle = (kind: 'transparent' | 'orange') => ({
  border: kind === 'orange' ? 'none' : '1px solid var(--border)', borderRadius: 7,
  padding: '5px 9px', background: kind === 'orange' ? 'var(--anthropic-orange)' : 'transparent',
  color: kind === 'orange' ? '#fff' : 'var(--text-primary)', fontFamily: 'inherit', fontSize: 11.5,
  cursor: 'pointer',
})
