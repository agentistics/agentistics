import React from 'react'
import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { Button, ConfirmModal, RecordCardAction, Select, TabSelect } from './primitives'
import { ToggleSwitch } from '../../components/ToggleSwitch'
import { ComposerSendButton } from '../../components/chat/ComposerShell'
import { isWriteMenuEntry } from '../../lib/rowMenu'

test('write intent reaches shared controls while navigation and filters stay visible', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  // Static rendering only reads viewport width; no DOM, server or effects are needed.
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { innerWidth: 1200 } })
  const noop = () => {}
  const html = (node: React.ReactNode) => renderToStaticMarkup(node)
  const options = [{ value: 'one', label: 'One' }]
  try {
    expect(html(<Button write onClick={noop}>Save</Button>)).toContain('data-agx-write="true"')
    expect(html(<Button onClick={noop}>Open details</Button>)).not.toContain('data-agx-write')
    expect(html(<RecordCardAction write label="Delete" onClick={noop}>Delete</RecordCardAction>)).toContain('data-agx-write')
    expect(html(<RecordCardAction label="Open" onClick={noop}>Open</RecordCardAction>)).not.toContain('data-agx-write')
    expect(html(<ToggleSwitch on onToggle={noop} />)).toContain('data-agx-write')
    expect(html(<ToggleSwitch write={false} on onToggle={noop} />)).not.toContain('data-agx-write')
    expect(html(<TabSelect write options={options} value="one" onChange={noop} />)).toContain('data-agx-write')
    expect(html(<TabSelect options={options} value="one" onChange={noop} />)).not.toContain('data-agx-write')
    expect(html(<Select write options={options} value="one" onChange={noop} defaultOpenForTest />)).toContain('data-agx-write')
    expect(html(<Select options={options} value="one" onChange={noop} defaultOpenForTest />)).not.toContain('data-agx-write')
    expect(html(<ConfirmModal open title="Delete" message="" confirmLabel="Delete" cancelLabel="Cancel" onConfirm={noop} onCancel={noop} />).match(/data-agx-write/g)).toHaveLength(1)
    expect(html(<ConfirmModal write={false} open title="Details" message="" confirmLabel="Close" cancelLabel="Back" onConfirm={noop} onCancel={noop} />)).not.toContain('data-agx-write')
    expect(html(<ComposerSendButton label="Send" onClick={noop} disabled={false} sending={false} active />)).toContain('data-agx-write')
    expect(isWriteMenuEntry({ action: 'kill', label: 'End', enabled: true })).toBe(true)
    expect(isWriteMenuEntry({ action: 'forward', label: 'Forward', enabled: true })).toBe(true)
    expect(isWriteMenuEntry({ action: 'destination-id', write: true, label: 'Move here', enabled: true })).toBe(true)
    for (const action of ['__nay_go_to__', '__nay_copy_id__', '__open_beside__', 'state:working', 'submenu:folder']) {
      expect(isWriteMenuEntry({ action, label: action, enabled: true })).toBe(false)
    }
  } finally {
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})
