const opaquePiece = (p: string): boolean => p.length >= 12 && /[A-Z]/.test(p) && /[a-z]/.test(p) && /\d/.test(p)

/** Key-shaped text cannot be smuggled through an MCP provider name or model id. Never echoes the value. */
export function harnessProviderTextIsKey(value: string): boolean {
  // Versioned model paths (anthropic/claude-sonnet-4.6) contain digits too. Look for a credential prefix or an
  // opaque, mixed letter/digit segment, rather than treating the whole word-separated model path as a token.
  // `sk-`/`sk_` only at a token boundary: `task-runner`, `desk-proxy`, `Disk-cache` are names, not keys.
  if (/(?:^|[^A-Za-z0-9])sk[-_][A-Za-z0-9_-]+|(?:gh[pousr]_|github_pat_|AIza|xox[baprs]-)[A-Za-z0-9_-]+/.test(value)) return true
  if (/\bAKIA[A-Z0-9]{16}\b/.test(value)) return true
  if (/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i.test(value)) return true
  // A mixed-case base64 token may contain slashes too; splitting paths must not open that credential channel.
  // A base64 token that happens to hold a slash still has an OPAQUE piece between its slashes (mixed case + digit, 12+);
  // a public model path (`thinkingmachines/Qwen/Qwen3.5-9B`, `huggingface/LiquidAI/LFM2…`) is short names joined by slashes.
  if ((value.match(/[A-Za-z0-9_+=/]{24,}/g) ?? []).some(s => s.includes('/') && s.split('/').some(opaquePiece))) return true
  // Slashes delimit public model paths (accounts/fireworks/models/…), never merge them into an opaque token.
  return (value.match(/[A-Za-z0-9_+=]{24,}/g) ?? []).some(segment => /[A-Za-z]/.test(segment) && /\d/.test(segment))
}
