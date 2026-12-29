import { expect, test } from 'bun:test';
import { harnessesTool } from './harnesses-tool.js';

test('availability is attached to every usage row without hiding unavailable usage', () => {
  const rows = [{ harness: 'codex', sessions: 4, totalTokens: 1000 }, { harness: 'claude', sessions: 2, totalTokens: 500 }];
  expect(harnessesTool(rows, { harnesses: {
    codex: { spawnable: false, unavailableReason: 'codex failed to start: update codex' },
    claude: { spawnable: true },
  } })).toEqual([
    { ...rows[0], spawnable: false, unavailableReason: 'codex failed to start: update codex' },
    { ...rows[1], spawnable: true },
  ]);
  expect(rows[0]).not.toHaveProperty('spawnable');
});

test('the catalog marks every usage row and appends the harnesses with no usage yet (all 8 ids reach the tool)', () => {
  const ids = ['claude', 'codex', 'gemini', 'copilot', 'antigravity', 'kimi', 'opencode', 'hermes'];
  const catalog = ids.map(id => ({ id, label: id, installed: id === 'codex', canInstall: true, installKind: id === 'kimi' ? 'link' : 'script', chat: ['claude', 'codex', 'gemini', 'copilot'].includes(id) }));
  const out = harnessesTool([{ harness: 'codex', sessions: 4 }], {}, catalog) as Array<Record<string, unknown>>;
  expect(out.map(r => String(r.harness))).toEqual(['codex', ...ids.filter(id => id !== 'codex')]);
  expect(out[0]).toEqual({ harness: 'codex', sessions: 4, installed: true, installable: true, chat: true });
  expect(out.find(r => r.harness === 'hermes')).toEqual({ harness: 'hermes', label: 'hermes', usage: false, installed: false, installable: true, chat: false });
  expect(out.find(r => r.harness === 'kimi')?.installable).toBe(false);
});

test('servers without host startup health preserve usage rows', () => {
  const rows = [{ harness: 'codex', totalTokens: 1000 }];
  expect(harnessesTool(rows, {})).toEqual(rows);
});

test('the catalog\'s version and update fields reach the tool when present, and only then', () => {
  const catalog = [
    { id: 'hermes', label: 'Hermes', installed: true, canInstall: true, version: '0.9.2', updateAvailable: true, latestVersion: '0.10.0' },
    { id: 'codex', label: 'Codex', installed: true, canInstall: true, version: '0.161.0', updateAvailable: false },
  ];
  const out = harnessesTool([], {}, catalog) as Array<Record<string, unknown>>;
  expect(out.find(r => r.harness === 'hermes')).toMatchObject({ version: '0.9.2', updateAvailable: true, latestVersion: '0.10.0' });
  const codex = out.find(r => r.harness === 'codex')!;
  expect(codex.version).toBe('0.161.0');
  expect(codex).not.toHaveProperty('updateAvailable');
  expect(codex).not.toHaveProperty('latestVersion');
});
