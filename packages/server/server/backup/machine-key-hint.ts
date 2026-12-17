/**
 * backup/machine-key-hint.ts — PURE: what a restore says about the Cloud connection.
 *
 * The files that tie a computer to Agentistics Cloud (`cloud-*.machine.sealed`, `<vault>/cloud-machine/`)
 * are sealed by a key bound to THIS computer, so a backup never carries them (backup-plan.ts) and a
 * restore on another computer finds no connection. Without a sentence that would be a silent failure.
 *
 * Cloud is internal until launch: the hint is shown ONLY when a Cloud URL is configured on the restoring
 * machine (the restored preferences can bring it), so nobody who never configured the Cloud reads about it.
 */

export type HintLang = 'en' | 'pt'

export interface MachineKeyHintInput {
  lang: HintLang
  /** `resolveCloudUrl(...).ok` on the restoring machine, read AFTER the preferences were restored. */
  cloudConfigured: boolean
  /** This machine already holds a Cloud connection (a `cloud-credential` file, either format). */
  connectedHere: boolean
}

/** The terminal command the hint names (the screen's "Connect this computer" button does not exist here). */
export const CONNECT_COMMAND = 'agentop cloud login'

const SENTENCE = {
  en: 'The Cloud connection is tied to the computer it was made on, so it was not restored. '
    + 'Run "agentop cloud login" to connect this one. Nothing else was lost.',
  pt: 'A conexão com a Cloud fica presa ao computador em que foi feita, por isso não foi restaurada. '
    + 'Rode "agentop cloud login" para conectar este. Nada mais foi perdido.',
} as const

/**
 * The omitted-secrets rows a restore may LIST. A row that names the Cloud (its path or its command) is
 * dropped when no Cloud URL is configured: the list is user-visible and Cloud is hidden until launch.
 */
export function visibleOmittedSecrets<T extends { path: string; restoreWith: string }>(rows: readonly T[], cloudConfigured: boolean): T[] {
  return cloudConfigured ? [...rows] : rows.filter(r => !/cloud/i.test(r.path) && !/cloud/i.test(r.restoreWith))
}

/** The sentence to print after a restore, or null when it must stay silent. */
export function machineKeyRestoreHint(i: MachineKeyHintInput): string | null {
  if (!i.cloudConfigured || i.connectedHere) return null
  return SENTENCE[i.lang]
}

/** PURE. The whole "these were not in the backup" block a restore prints, Cloud lines gated as above. */
export function omittedSecretsBlock(i: MachineKeyHintInput & { header: string; rows: readonly { path: string; restoreWith: string }[] }): string[] {
  const out = [i.header, ...visibleOmittedSecrets(i.rows, i.cloudConfigured).map(r => `  ${r.path.padEnd(38)} ${r.restoreWith}`)]
  const hint = machineKeyRestoreHint(i)
  if (hint) out.push('', hint)
  return out
}
