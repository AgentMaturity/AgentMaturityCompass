import { describe, expect, it } from "vitest";
import { compareNativeMcpCatalogPins, createNativeMcpCatalogPin, mcpCanonicalJson } from "../src/mcp/nativeMcpCatalogPin.js";
import { sha256Hex } from "../src/utils/hash.js";

const tool = (name: string, description = "Look up a record.") => ({
  name, description, inputSchema: { type: "object", properties: { query: { type: "string" } } },
  outputSchema: null, annotations: null, execution: null,
});
const protocol = { negotiatedVersion: "2026-07-28", mode: "stateless" as const, serverInfo: { name: "fixture", version: "1" } };
const catalog = { protocol, tools: [tool("stable"), tool("description"), tool("schema"), tool("removed")],
  resources: [], resourceTemplates: [] };

describe("native MCP catalog pins", () => {
  it("keeps the existing lexical serialization and nesting bound", () => {
    expect(mcpCanonicalJson({ 2: "b", 10: "a", omitted: undefined, a: [null, true] }))
      .toBe('{"10":"a","2":"b","a":[null,true]}');
    let nested: unknown = true;
    for (let depth = 0; depth < 65; depth++) nested = [nested];
    expect(() => mcpCanonicalJson(nested)).toThrow("MCP value nesting limit exceeded");
  });

  it("pins the entire canonical definition for each tool", () => {
    const original = tool("__proto__");
    const after = { ...original, inputSchema: { properties: { query: { type: "string" } }, type: "object" } };
    const pin = createNativeMcpCatalogPin({ ...catalog, tools: [original] }, null);
    expect(pin.tools).toEqual([{ name: "__proto__", sha256: sha256Hex(mcpCanonicalJson(original)) }]);
    expect(compareNativeMcpCatalogPins(pin, createNativeMcpCatalogPin({ ...catalog, tools: [after] }, null))).toBeNull();
    expect(compareNativeMcpCatalogPins(pin, createNativeMcpCatalogPin({ ...catalog, tools: [{ ...after,
      outputSchema: { type: "object" }, annotations: { readOnlyHint: true }, execution: { taskSupport: "required" },
    }] }, null))).toMatchObject({ changed: ["__proto__"] });
  });

  it("reports added, removed, and changed tool names without including unchanged names", () => {
    const reviewed = createNativeMcpCatalogPin(catalog, null);
    const live = createNativeMcpCatalogPin({ ...catalog, tools: [tool("z-added"), tool("stable"), tool("a-added"),
      { ...tool("schema"), inputSchema: { type: "object", additionalProperties: false } }, tool("description", "Find a record.")] }, null);
    expect(compareNativeMcpCatalogPins(reviewed, live)).toEqual({ added: ["a-added", "z-added"], removed: ["removed"],
      changed: ["description", "schema"], identityChanged: false, resourcesChanged: false, instructionsChanged: false });
    expect(catalog.tools.map(({ name }) => name)).toEqual(["stable", "description", "schema", "removed"]);
  });

  it("reports identity, resource listing, and full instruction drift independently of tools", () => {
    const reviewed = createNativeMcpCatalogPin(catalog, null);
    const live = createNativeMcpCatalogPin({ ...catalog, protocol: { ...protocol, serverInfo: { ...protocol.serverInfo, version: "2" } },
      resources: [{ uri: "file:///record", name: "record" }] }, sha256Hex("full instructions"));
    expect(compareNativeMcpCatalogPins(reviewed, live)).toEqual({ added: [], removed: [], changed: [],
      identityChanged: true, resourcesChanged: true, instructionsChanged: true });
  });
});
