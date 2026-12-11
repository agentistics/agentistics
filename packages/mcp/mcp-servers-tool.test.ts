import { describe, expect, test } from "bun:test";
import { listQuery, listView, McpServersToolRefusal, removeBody, testBody } from "./mcp-servers-tool";

describe("agentistics_mcp_server* argument shaping", () => {
  test("every verb carries the harness it was asked for", () => {
    for (const harness of ["claude", "opencode", "hermes"]) {
      expect(listQuery({ harness }, "/w")).toContain(`harness=${harness}`);
      expect(removeBody({ harness, name: "a" }, "/w").harness).toBe(harness);
      expect(testBody({ harness, name: "a" }, "/w").harness).toBe(harness);
    }
    expect(() => listQuery({}, "/w")).toThrow(McpServersToolRefusal);
    expect(() => removeBody({ harness: "codex", name: "a" }, "/w")).toThrow(McpServersToolRefusal);
  });

  test("agentistics itself is never removed", () => {
    expect(() => removeBody({ harness: "opencode", name: "Agentistics" }, "/w")).toThrow(McpServersToolRefusal);
  });

  test("there is no add: installing a server is a person's act on the screen", async () => {
    const source = await Bun.file(new URL("./agentistics-mcp.ts", import.meta.url)).text();
    expect(source).not.toContain('"agentistics_mcp_server_add"');
    expect(source).not.toContain("/api/mcp/install");
  });

  test("the listing never carries a config, a header or a key written into an argument", () => {
    const view = JSON.stringify(listView({ canWrite: true, servers: [{
      name: "a", scope: "user", transport: "stdio", command: "x", args: ["--api-key=abcdef", "sk-1234567890abcdef"],
      envKeys: ["K"], config: '{"headers":{"Authorization":"Bearer zzz"}}', run: { state: "idle" },
    }] }));
    expect(view).not.toContain("abcdef");
    expect(view).not.toContain("zzz");
    expect(view).toContain('"state":"idle"');
  });
});
