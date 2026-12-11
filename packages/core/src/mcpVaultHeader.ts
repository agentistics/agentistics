/**
 * A `vault://` reference in a REMOTE MCP server's header cannot be resolved: nothing runs between the assistant and
 * the server, so the text itself would be sent as the credential. The server refuses the write and the screen says
 * the same sentence before it is sent.
 */
export const hasVaultHeader = (headers: unknown): boolean =>
  typeof headers === 'object' && headers !== null
  && Object.values(headers).some(v => typeof v === 'string' && v.includes('vault://'))

export const vaultHeaderRefusalText = (lang: 'pt' | 'en'): string => lang === 'pt'
  ? 'Servidores remotos não aceitam referência do cofre no cabeçalho; use um servidor local com a variável vault://'
  : 'Remote servers do not accept a vault reference in a header; use a local server with a vault:// variable'
