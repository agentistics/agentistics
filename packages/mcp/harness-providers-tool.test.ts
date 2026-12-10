import { describe, expect, it } from "bun:test";
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { HpToolRefusal, compactCatalog, connectBody, connectCall,connectFields, customBody, idBody, looksLikeKey, modelsBody, oauthFinishBody, readQuery, vaultOnly } from "./harness-providers-tool";

const proof = { id: "sess1", token: "t" };
const KEY = "sk-ant-api03-ABCDEFGH12345678abcdefgh";

it('real MCP handler selects opencode through readQuery and reads both REST doors', async () => {
  const auth = { installed: true, connected: [{ id: 'deepseek', label: 'DeepSeek' }], agentistics: [{ id: 'deepseek', label: 'DeepSeek' }, { id: 'openrouter', label: 'OpenRouter' }] };
  const balance = { balances: [{ provider: 'deepseek', amounts: [{ currency: 'USD', total: 110, granted: 10, toppedUp: 100 }], at: 42, available: true }, { provider: 'openrouter', amounts: [], at: 42, error: 'key_unavailable' }] };
  const paths: string[] = [];
  const api = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch(req) {
    const path = new URL(req.url).pathname;
    paths.push(path);
    if (path === '/api/opencode/auth') return Response.json(auth);
    if (path === '/api/opencode/balance') return Response.json(balance);
    return Response.json({ tools: [] });
  } });
  const transport = new StdioClientTransport({ command: process.execPath, args: [`${import.meta.dir}/agentistics-mcp.ts`],
    env: { ...process.env, AGENTISTICS_API: `http://127.0.0.1:${api.port}` } as Record<string, string>, stderr: 'pipe' });
  const client = new Client({ name: 'opencode-provider-door', version: '1' });
  try {
    await client.connect(transport);
    const result = await client.callTool({ name: 'agentistics_harness_providers', arguments: { what: 'opencode' } });
    expect(result.isError).not.toBe(true);
    const body = JSON.parse((result.content as { text: string }[])[0]!.text);
    expect(body).toEqual({ installed: true, providers: [
      { id: 'deepseek', label: 'DeepSeek', balance: { amounts: balance.balances[0]!.amounts, at: 42, available: true } },
      { id: 'openrouter', label: 'OpenRouter', balance: { amounts: [], at: 42, status: 'key_unavailable' } },
    ] });
    expect(paths.filter(p => p.startsWith('/api/opencode/'))).toEqual(['/api/opencode/auth', '/api/opencode/balance']);
    expect(paths).not.toContain('/api/harness-providers');
  } finally { await client.close(); api.stop(true); }
}, 20000);

describe("harness provider MCP tools — vault:// only", () => {
  it("r5 refuses embedded prefixes, AWS ids and UUID tokens", () => {
    for (const key of ["prod sk-proj-Ab1-abcdefgh1234567890", "production AKIA1234567890ABCDEF backup", "prod 550e8400-e29b-41d4-a716-446655440000 proxy", "prod ABcd1234EFgh5678/JKlm9012NOpq3456 proxy"]) {
      expect(() => customBody({ name: key, baseUrl: "http://localhost:4000" }, undefined)).toThrow(HpToolRefusal);
    }
  });
  it("r4 refuses keys in custom names and model text without echo", () => {
    for (const over of [{ name: KEY }, { models: [KEY] }, { id: KEY }]) {
      expect(() => customBody({ name: "Proxy", baseUrl: "https://l/v1", ...over }, undefined)).toThrow(HpToolRefusal);
    }
    for (const over of [{ default: KEY }, { enabled: [KEY] }]) {
      expect(() => modelsBody({ connectionId: "a", harness: "opencode", ...over }, undefined)).toThrow(HpToolRefusal);
    }
  });
  it("r4 accepts real model ids with words, separators and version digits", () => {
    for (const model of ["accounts/fireworks/models/qwen3-235b-a22b", "anthropic/claude-sonnet-4.6", "meta-llama/llama-3.3-70b-instruct", "claude-3-5-sonnet-20241022", "openrouter/auto:free"]) {
      expect(modelsBody({ connectionId: "a", harness: "opencode", enabled: [model], default: model }, undefined).default).toBe(model);
      expect(customBody({ name: "Proxy", baseUrl: "https://l/v1", models: [model] }, undefined).models).toEqual([model]);
    }
  });
  it("r4 every modifying body declares mcp even without proof", () => {
    expect(idBody({ connectionId: "a" }, undefined).origin).toBe("mcp");
    expect(modelsBody({ connectionId: "a", harness: "hermes" }, undefined).origin).toBe("mcp");
  });
  it("refuses a raw key wherever it is put", () => {
    expect(() => connectBody({ providerId: "anthropic", key: KEY }, proof)).toThrow(HpToolRefusal);
    expect(() => connectBody({ providerId: "anthropic", fields: { key: KEY } }, proof)).toThrow(HpToolRefusal);
    expect(() => connectBody({ providerId: "azure", fields: { apiKey: KEY } }, proof)).toThrow(HpToolRefusal);
    expect(() => connectBody({ providerId: "x", fields: { secret: { value: KEY } } }, proof)).toThrow(HpToolRefusal);
    // an unmarked field holding something key-shaped
    expect(() => connectBody({ providerId: "x", fields: { thing: KEY } }, proof)).toThrow(HpToolRefusal);
    expect(() => customBody({ name: "L", baseUrl: "https://l/v1", key: KEY }, proof)).toThrow(HpToolRefusal);
    try { connectBody({ providerId: "anthropic", key: KEY }, proof); } catch (e) { expect(String(e)).not.toContain(KEY); }
  });

  it("passes a vault reference and plain fields, with origin mcp and the session proof", () => {
    const b = connectBody({ providerId: "azure", methodId: "api:0", key: "vault://azure", fields: { resourceName: "my-company" }, useIn: ["opencode", "nope"] }, proof);
    expect(b).toEqual({ providerId: "azure", harness: "opencode", methodId: "api:0", fields: { resourceName: "my-company", key: { vaultRef: "vault://azure" } }, origin: "mcp", useIn: ["opencode"], session: proof });
    expect(customBody({ name: "L", baseUrl: "https://l/v1", key: "vault://lite" }, proof)).toMatchObject({ key: { vaultRef: "vault://lite" }, origin: "mcp", session: proof });
  });

  it("refuses a malformed vault reference", () => {
    expect(() => vaultOnly("vault://../x", "key")).toThrow(HpToolRefusal);
    expect(() => vaultOnly("vault://", "key")).toThrow(HpToolRefusal);
    expect(vaultOnly({ vaultRef: "vault://a/b" }, "key")).toEqual({ vaultRef: "vault://a/b" });
  });

  it("key-shaped detection", () => {
    expect(looksLikeKey("apiKey", "x")).toBe(true);
    expect(looksLikeKey("region", "eastus")).toBe(false);
    expect(looksLikeKey("resourceName", "my-company-ai")).toBe(false);
    expect(looksLikeKey("x", "abcdEFGH1234ijklMNOP5678")).toBe(true);
    expect(connectFields(undefined, [])).toEqual({});
  });

  it("validates the other bodies", () => {
    // Opaque protocol flow ids are not free-form provider/model text.
    expect(oauthFinishBody({ flowId: "abcdef0123456789abcdef0123456789" }, proof).flowId).toBe("abcdef0123456789abcdef0123456789");
    expect(() => customBody({ name: "L", baseUrl: "ftp://x" }, proof)).toThrow(HpToolRefusal);
    expect(() => modelsBody({ connectionId: "a", harness: "claude" }, proof)).toThrow(HpToolRefusal);
    expect(modelsBody({ connectionId: "a", harness: "hermes", enabled: ["m"], default: "m" }, undefined)).toEqual({ connectionId: "a", harness: "hermes", enabled: ["m"], default: "m", origin: "mcp" });
    expect(readQuery({ what: "catalog", harness: "hermes", query: "deep" })).toEqual({ kind: "catalog", query: "harness=hermes&query=deep" });
    expect(readQuery({})).toEqual({ kind: "harnesses", query: "" });
    expect(() => readQuery({ what: "models" })).toThrow(HpToolRefusal);
  });

  it("connectionId extends an existing connection and takes only the assistant", () => {
    expect(connectCall({ connectionId: "openrouter", harness: "hermes" }, proof)).toEqual({
      path: "/api/harness-providers/extend",
      body: { connectionId: "openrouter", harness: "hermes", origin: "mcp", session: proof },
    });
    expect(connectCall({ providerId: "azure", key: "vault://azure" }, proof).path).toBe("/api/harness-providers/connect");
    expect(() => connectCall({ connectionId: "openrouter" }, proof)).toThrow(HpToolRefusal);
    for (const extra of [{ key: "vault://openrouter" }, { fields: {} }, { providerId: "openrouter" }]) {
      expect(() => connectCall({ connectionId: "openrouter", harness: "hermes", ...extra }, proof)).toThrow(HpToolRefusal);
    }
  });

  it("compacts the catalog but keeps the real total", () => {
    const providers = Array.from({ length: 323 }, (_, i) => ({ id: `p${i}`, name: `P${i}`, sharedId: null, modelCount: 3, connected: false, methods: [{ id: "api", type: "api", label: "Key", fields: [{ key: "key", label: "Key", secret: true }] }], models: [{ id: "m" }] }));
    const c = compactCatalog({ ok: true, value: { harness: "opencode", source: "serve", providers } }) as any;
    expect(c.total).toBe(323);
    expect(c.providers).toHaveLength(60);
    expect(c.more).toBe(263);
    expect(c.providers[0].methods[0].fields[0]).toEqual({ key: "key", label: "Key", secret: true });
  });
});
