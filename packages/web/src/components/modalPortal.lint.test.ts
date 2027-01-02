/**
 * THE ONE RULE, held for the next modal too: a full-screen overlay (or anything claiming `aria-modal`)
 * is drawn through `ModalPortal` / `ConfirmModal`, or portals itself to <body>. Rendered in place it is
 * trapped under whatever stacking context opened it (see `ModalPortal.tsx`).
 */
import { expect, test } from 'bun:test'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import ts from 'typescript'

const SRC = join(import.meta.dir, '..')

/** Not modals: a maximized panel, a pane-local prompt, or a surface that is not drawn over the app. */
const ALLOWED: Record<string, string> = {
  'App.tsx': 'the boot splash (nothing under it yet); the app\'s own chart window is wrapped',
  'components/RootErrorBoundary.tsx': 'the crash screen replaces the app',
  'components/sessions/ShellBand.tsx': 'the shell maximized in place: a panel, not a modal',
  'components/sessions/SessionActions.tsx': 'the invisible click-catcher of a row menu',
  'components/sessions/RepoFileEditor.tsx': 'a prompt over the editor pane only (position absolute)',
  'components/nay/NayDock.tsx': 'the Nay window (its own tier, over everything by design)',
  'components/a11y/MagnifierButton.tsx': 'an accessibility popover at the very top tier',
  'components/a11y/LensMenu.tsx': 'an accessibility popover at the very top tier',
}

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e =>
  e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.tsx') && !e.name.includes('.test.') ? [join(dir, e.name)] : [])

const OVERLAY = /aria-modal|position: 'fixed',\s*inset: 0|style=\{(overlay|o)\}|fullOnMobile\(isMobile, card\)\.o/

function offenders(path: string): string[] {
  const sf = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const out: string[] = []
  const covered = (node: ts.Node) => {
    for (let n: ts.Node | undefined = node; n; n = n.parent) {
      if (ts.isJsxElement(n) && n.openingElement.tagName.getText(sf) === 'ModalPortal') return true
      // `const dialog = (…); return <ModalPortal>{dialog}</ModalPortal>` and `createPortal(…, document.body)`.
      if (ts.isFunctionDeclaration(n) && /createPortal\(|<ModalPortal/.test(n.getText(sf))) return true
    }
    return false
  }
  const walk = (n: ts.Node) => {
    if ((ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) && OVERLAY.test(n.getText(sf)) && !/pointerEvents: 'none'/.test(n.getText(sf)) && !covered(n)) {
      out.push(`${relative(SRC, path)}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`)
      return
    }
    ts.forEachChild(n, walk)
  }
  walk(sf)
  return out
}

test('every full-screen overlay goes through the one modal layer', () => {
  const found = files(SRC).flatMap(offenders).filter(o => !ALLOWED[o.split(':')[0]!])
  expect(found).toEqual([])
})
