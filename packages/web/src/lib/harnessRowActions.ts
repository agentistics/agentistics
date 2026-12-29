/**
 * harnessRowActions.ts — PURE. Which verbs one row of Usage → Assistants offers.
 *
 * One answer for every harness in the catalog, with or without a Nay chat driver: a harness agentistics cannot
 * install here gets the official link (never a dead Install button), a harness whose sign-in state cannot be read
 * (`authKnown: false`) is offered sign-in through Contas instead of being stuck on "needs sign-in".
 */
import type { HarnessChatStatus } from '../hooks/useChatHarnesses'

export type HarnessPrimaryAction = 'install' | 'update' | 'sign-in' | 'link' | null

export interface HarnessRowActions {
  primary: HarnessPrimaryAction
  /** A secondary "sign in" (Contas) for a harness whose sign-in state agentistics cannot read. */
  signIn: boolean
  uninstall: boolean
}

type Row = Pick<HarnessChatStatus, 'installed' | 'installUnverified' | 'canInstall' | 'authReady' | 'ready' | 'updateAvailable' | 'installKind' | 'authKnown'>

export function harnessRowActions(h: Row): HarnessRowActions {
  if (h.installUnverified) return { primary: null, signIn: false, uninstall: false }
  const uninstall = h.installed && h.canInstall === true
  if (!h.installed) {
    const installable = h.canInstall === true && h.installKind !== 'link'
    return { primary: installable ? 'install' : 'link', signIn: false, uninstall: false }
  }
  if (h.authKnown === false) return { primary: h.updateAvailable ? 'update' : null, signIn: true, uninstall }
  // An update that is waiting is the row's state (pill, header, notice), so it is the button too; sign-in stays in the "⋯" menu.
  if (!h.authReady && !h.updateAvailable) return { primary: 'sign-in', signIn: false, uninstall }
  return { primary: h.updateAvailable ? 'update' : null, signIn: false, uninstall }
}
