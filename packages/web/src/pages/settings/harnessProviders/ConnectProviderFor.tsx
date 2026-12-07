/**
 * ConnectProviderFor — the provider wizard opened from OUTSIDE its own screen, for one assistant (a start refused
 * for lack of a provider offers it in place, so what was typed in the new-session window survives).
 */
import React, { useEffect, useState } from 'react'
import ConnectProviderModal from './ConnectProviderModal'
import { HP_HARNESSES, type HpHarness, type Lang } from './hpModel'

export default function ConnectProviderFor({ harness, lang, onClose, onSaved }: {
  harness: HpHarness
  lang: Lang
  onClose: () => void
  onSaved: () => void
}) {
  const [available, setAvailable] = useState<readonly HpHarness[]>([harness])
  useEffect(() => {
    let gone = false
    void fetch('/api/harness-providers').then(r => r.json()).then((s: { harnesses?: { harness: HpHarness; available: boolean }[] }) => {
      if (!gone) setAvailable(HP_HARNESSES.filter(h => h === harness || s.harnesses?.some(x => x.harness === h && x.available)))
    }).catch(() => {})
    return () => { gone = true }
  }, [harness])
  return <ConnectProviderModal lang={lang} start={{ harness, needsDefault: true }} available={available} onClose={onClose} onSaved={onSaved} />
}
