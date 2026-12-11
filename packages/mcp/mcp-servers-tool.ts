/**
 * mcp-servers-tool.ts — PURE argument shaping for the `agentistics_mcp_server*` MCP tools (COMPAT F5): the list, remove
 * and test the session's MCP panel has, per assistant.
 *
 * THERE IS NO ADD, on purpose: `/api/mcp/install` is a NEVER route for the MCP (it installs code), so a server is added
 * by a person on the screen. The listing carries NAMES only: no env value, no header, no config JSON.
 */

type Args = Record<string, unknown> | undefined;

export class McpServersToolRefusal extends Error {}

// @harness-adapters-only the assistants whose MCP configuration the panel knows how to manage, not every harness.
export const MCP_SERVER_ASSISTANTS = ["claude", "opencode", "hermes"] as const;
type Assistant = (typeof MCP_SERVER_ASSISTANTS)[number];

const OWN = "agentistics";

const assistant = (v: unknown): Assistant => {
  if (typeof v === "string" && (MCP_SERVER_ASSISTANTS as readonly string[]).includes(v)) return v as Assistant;
  throw new McpServersToolRefusal("harness is required: claude, opencode or hermes.");
};

const str = (v: unknown, what: string): string => {
  if (typeof v !== "string" || !v.trim()) throw new McpServersToolRefusal(`${what} is required.`);
  return v.trim();
};

const dirOf = (a: Args, cwd: string): string => typeof a?.projectPath === "string" && a.projectPath ? a.projectPath : cwd;

const scopeOf = (v: unknown): string => {
  if (v === undefined) return "user";
  if (v === "user" || v === "project" || v === "local") return v;
  throw new McpServersToolRefusal("scope must be user, project (or local, claude only).");
};

export function listQuery(a: Args, cwd: string): string {
  return String(new URLSearchParams({ harness: assistant(a?.harness), projectPath: dirOf(a, cwd) }));
}

export function removeBody(a: Args, cwd: string): Record<string, unknown> {
  const harness = assistant(a?.harness);
  const name = str(a?.name, "name");
  if (name.toLowerCase() === OWN) throw new McpServersToolRefusal('"agentistics" is delivered by agentistics itself and cannot be removed.');
  return { harness, name, scope: scopeOf(a?.scope), projectPath: dirOf(a, cwd), lang: "en" };
}

export function testBody(a: Args, cwd: string): Record<string, unknown> {
  return { harness: assistant(a?.harness), name: str(a?.name, "name"), scope: scopeOf(a?.scope), projectPath: dirOf(a, cwd) };
}

/** What an assistant is told about each server: never the config JSON (Claude's carries header values). */
export function listView(payload: unknown): unknown {
  const p = (payload ?? {}) as { servers?: Array<Record<string, unknown>>; canWrite?: boolean };
  const hide = (v: unknown) => typeof v === "string" ? v.replace(/((?:key|token|secret|password)[=:])[^\s&]+/gi, "$1…").replace(/\b(sk|ghp|gho|xox[a-z])[-_][A-Za-z0-9_-]{8,}/g, "…") : v;
  return {
    canWrite: p.canWrite === true,
    servers: (p.servers ?? []).map(s => ({
      name: s.name, scope: s.scope, transport: s.transport,
      ...(s.command ? { command: hide(s.command) } : {}),
      ...(Array.isArray(s.args) ? { args: s.args.map(hide) } : {}),
      ...(s.url ? { url: hide(s.url) } : {}),
      ...(s.envKeys ? { envKeys: s.envKeys } : {}),
      ...(s.builtin ? { builtin: true } : {}),
      ...(s.enabled === false ? { enabled: false } : {}),
      ...(s.run && typeof s.run === "object" ? { state: (s.run as { state?: unknown }).state } : {}),
    })),
  };
}
