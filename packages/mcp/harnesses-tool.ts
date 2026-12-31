/** One row of the server's harness catalog (`GET /api/chat-harnesses?all=1`), the fields this tool reports. */
export interface CatalogRow { id: string; label?: string; installed?: boolean; canInstall?: boolean; installKind?: string; chat?: boolean; version?: string; updateAvailable?: boolean; latestVersion?: string }

const catalogFields = (c: CatalogRow) => ({
  installed: c.installed === true,
  // `link` = agentistics cannot install it on this OS; the person installs from the official page.
  installable: c.canInstall === true && c.installKind !== 'link',
  chat: c.chat === true,
  ...(c.version ? { version: c.version } : {}),
  ...(c.updateAvailable ? { updateAvailable: true } : {}),
  ...(c.latestVersion ? { latestVersion: c.latestVersion } : {}),
})

/**
 * Attach host startup health without dropping or rewriting any usage rows. With the CATALOG (the one list every
 * surface reads), each usage row also says whether it is installed / installable / has a Nay chat driver, and every
 * catalog harness with no usage yet is appended (`usage: false`) — so "which assistants can I install" has one answer.
 */
export function harnessesTool(
  rows: unknown,
  body: { harnesses?: Record<string, { spawnable: boolean; unavailableReason?: string }> },
  catalog?: unknown,
): unknown {
  if (!Array.isArray(rows)) return rows;
  const list: CatalogRow[] = Array.isArray(catalog) ? catalog.filter((c): c is CatalogRow => !!c && typeof c.id === 'string') : [];
  const byId = new Map(list.map(c => [c.id, c]));
  const used = rows.map(row => {
    const c = byId.get(row.harness);
    return { ...row, ...body.harnesses?.[row.harness], ...(c ? catalogFields(c) : {}) };
  });
  const seen = new Set(rows.map(r => r?.harness));
  const unused = list.filter(c => !seen.has(c.id))
    .map(c => ({ harness: c.id, ...(c.label ? { label: c.label } : {}), usage: false, ...catalogFields(c), ...body.harnesses?.[c.id] }));
  return [...used, ...unused];
}
