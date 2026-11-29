import { expect, test } from 'bun:test'
import { HARNESS_CATALOG, HARNESS_ORDER, HERMES_MANAGED_SUBDIR, harnessInstallKind, libcFromLoaders } from './index'

test('the catalog covers every harness, each with a bin, an official https page and kept data', () => {
  expect(Object.keys(HARNESS_CATALOG).sort()).toEqual([...HARNESS_ORDER].sort())
  expect(HARNESS_ORDER).toHaveLength(8)
  for (const id of HARNESS_ORDER) {
    const e = HARNESS_CATALOG[id]
    expect(e.bin).toMatch(/^[a-z]+$/)
    expect(e.docUrl).toMatch(/^https:\/\//)
    expect(e.keptData.length).toBeGreaterThan(0)
  }
  expect(HARNESS_CATALOG.antigravity.bin).toBe('agy')
})

test('hermes is the one harness agentistics installs itself, under its own directory', () => {
  expect(HARNESS_ORDER.filter(id => harnessInstallKind(id, 'linux') === 'managed')).toEqual(['hermes'])
  expect(HERMES_MANAGED_SUBDIR).toBe('harnesses/hermes')
  expect(HARNESS_CATALOG.hermes.keptData).toEqual(['~/.hermes'])
})

test('linux on musl: only the harnesses whose installer cannot run there turn into the official link', () => {
  expect(HARNESS_ORDER.filter(id => harnessInstallKind(id, 'linux', 'musl') === 'link')).toEqual(['hermes'])
  for (const id of HARNESS_ORDER) {
    expect(harnessInstallKind(id, 'linux', 'glibc')).toBe(harnessInstallKind(id, 'linux'))
    expect(harnessInstallKind(id, 'darwin', 'musl')).toBe(harnessInstallKind(id, 'darwin'))
  }
})

test('libc from the dynamic loaders in /lib', () => {
  expect(libcFromLoaders(['ld-musl-x86_64.so.1'])).toBe('musl')
  expect(libcFromLoaders(['ld-linux-aarch64.so.1'])).toBe('glibc')
  expect(libcFromLoaders([])).toBe('unknown')
  expect(libcFromLoaders(null)).toBe('unknown')
})
