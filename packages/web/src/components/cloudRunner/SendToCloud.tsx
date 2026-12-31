/** RN.12 · "Send to the Cloud" (design §3.3) for one local session. Gated by the caller's `cloudLaunched()`. */
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { keysProblemKey, type CloudRunnerClient, type VaultName } from '../../lib/cloudRunner'
import { type CRKey, type CRLang } from '../../lib/cloudRunnerText'
import { SendToCloudDialog } from './Dialogs'
import { defaultCloudClient } from './RunOnCloud'

export function SendToCloud({ lang, sessionId, onClose, client = defaultCloudClient }: {
  lang: CRLang; sessionId: string; onClose: () => void; client?: CloudRunnerClient
}) {
  const [keys, setKeys] = useState<VaultName[]>([])
  const [result, setResult] = useState<CRKey | null>(null)
  const [keysProblem, setKeysProblem] = useState<CRKey | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let live = true
    void client.listKeys().then(k => {
      if (!live) return
      setKeys(k.ok ? k.value : [])
      setKeysProblem(k.ok ? null : keysProblemKey(k.error))
    }).catch(() => { if (live) setKeysProblem('keysFailed') })
    return () => { live = false }
  }, [client, attempt])
  // The session row does not say how the assistant signs in, and this computer's sign-in never travels
  // to the Cloud — so a model API key is always asked for, and nothing is claimed about the session.
  // Portalled: opened from the phone's session drawer, the dialog would otherwise be boxed inside it.
  return createPortal(<SendToCloudDialog lang={lang} needsKey keys={keys} keysProblem={keysProblem} onRetryKeys={() => setAttempt(n => n + 1)} result={result} onClose={onClose}
    onSend={keyId => void client.sendToCloud(sessionId, keyId).then(r => {
      if (r.ok) onClose()
      else setResult(r.error === 'not_available' ? 'notAvailable' : 'failed')
    })} />, document.body)
}
