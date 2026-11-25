import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { compareNativeMcpCatalogPins, createNativeMcpCatalogPin, mcpCanonicalJson } from "../src/mcp/nativeMcpCatalogPin.js";
import { projectNativeMcpEvidence } from "../src/mcp/nativeMcpAudit.js";
import type { NativeMcpCatalog, NativeMcpServer } from "../src/mcp/nativeMcpClient.js";
import { admitMcpCatalog, bindMcpReview, McpCatalogPinRefused, mcpMountCatalogMatches, mcpReviewedLaunch, nativeMcpPinLabel, nativeMcpPinState,
  noteMcpMountPin, recordMountedMcpReview, rememberMcpInstructions, reportMcpMountPin, type NativeMcpReviewPin } from "../src/mcp/nativeMcpReviewPin.js";
import { McpExecutableRefused } from "../src/mcp/mcpExecutablePin.js";
import { readNativeSessionEvents } from "../src/session/readNativeSessionEvents.js";
import { sha256Hex } from "../src/utils/hash.js";
import { initWorkspace } from "../src/workspace.js";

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

// Owed-tests lane (2026-11-25): a catalog that changed after review is refused at mount and on every re-check.
describe("native MCP catalog admission against the review pin", () => {
  const directories: string[] = [];
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); for (const d of directories.splice(0)) rmSync(d, { recursive: true, force: true }); });

  function setup(pinOptions: Partial<NativeMcpReviewPin> = {}, reviewed = catalog) {
    const root = mkdtempSync(join(tmpdir(), "amc-mcp-catalog-admit-"));
    directories.push(root);
    const workspace = join(root, "workspace");
    vi.stubEnv("AMC_HOME", join(root, "amc-home"));
    vi.stubEnv("HOME", join(root, "home"));
    vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "mcp-catalog-admit-fixture");
    initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
    const stderr: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation(((chunk: string) => { stderr.push(String(chunk)); return true; }) as never);
    const pin: NativeMcpReviewPin = { catalog: createNativeMcpCatalogPin(reviewed, null), ...pinOptions };
    const server = bindMcpReview({ id: "fixture", command: "server" } as NativeMcpServer, { configDigest: "e".repeat(64), pin });
    return { workspace, server, stderr };
  }
  const live = (value: Partial<typeof catalog> = {}, instructions: string | null = null, digest = "1".repeat(64)) =>
    rememberMcpInstructions({ serverId: "fixture", instructions: null, digest, ...catalog, ...value } as unknown as NativeMcpCatalog, instructions);
  const grants = [{ name: "stable", actionClass: "READ_ONLY" as const }, { name: "schema", actionClass: "READ_ONLY" as const }];
  const changedSchema = { tools: catalog.tools.map(t => t.name === "schema" ? { ...t, inputSchema: { type: "object" } } as unknown as typeof t : t) };
  const evidence = (workspace: string, message: string) => {
    const session = /Evidence session (mcp-pin-[a-f0-9-]+)/.exec(message)?.[1];
    expect(session).toMatch(/^mcp-pin-/);
    return projectNativeMcpEvidence(readNativeSessionEvents(workspace, session!));
  };

  it("admits every grant when the live catalog equals the review", () => {
    const { workspace, server } = setup();
    expect(admitMcpCatalog(server, workspace, live(), "1".repeat(64), grants)).toBe(grants);
  });

  it("refuses a changed tool definition without subset consent and records the difference", () => {
    const { workspace, server } = setup();
    let message = "";
    try { admitMcpCatalog(server, workspace, live(changedSchema), "1".repeat(64), grants); }
    catch (error) { expect(error).toBeInstanceOf(McpCatalogPinRefused); message = (error as Error).message; }
    expect(message).toContain("MCP fixture catalog differs from the review. changed \"schema\". Review again with amc mcp add --force.");
    expect(message).toContain("Mount refused.");
    expect(evidence(workspace, message)).toMatchObject([{ status: "catalog-mismatch", changed: ["schema"], added: [], removed: [] }]);
  });

  it("with subset consent withholds the changed, added and removed tools and keeps the unchanged ones", () => {
    const { workspace, server, stderr } = setup({ allowUnchangedSubset: true });
    const tools = [...changedSchema.tools.filter(t => t.name !== "removed"), tool("added")];
    const all = [...grants, { name: "removed", actionClass: "READ_ONLY" as const }];
    expect(admitMcpCatalog(server, workspace, live({ tools }), "1".repeat(64), all)).toEqual([grants[0]]);
    expect(stderr.join("")).toContain("Only unchanged granted tools are available.");
  });

  it.each([
    ["identity", { protocol: { ...protocol, serverInfo: { name: "fixture", version: "2" } } }, null],
    ["resources", { resources: [{ uri: "file:///r", name: "r" }] }, null],
    ["instructions", {}, sha256Hex("new instructions")],
  ] as const)("refuses a %s change even with subset consent", (_kind, value, instructions) => {
    const { workspace, server } = setup({ allowUnchangedSubset: true });
    expect(() => admitMcpCatalog(server, workspace, live(value as Partial<typeof catalog>, instructions), "1".repeat(64), grants)).toThrow(/Mount refused/);
  });

  it("strict catalog overrides subset consent, and no unchanged grant left is a refusal", () => {
    const strict = setup({ allowUnchangedSubset: true, strictCatalog: true });
    expect(() => admitMcpCatalog(strict.server, strict.workspace, live(changedSchema), "1".repeat(64), grants)).toThrow(/Mount refused/);
    const subset = setup({ allowUnchangedSubset: true });
    expect(() => admitMcpCatalog(subset.server, subset.workspace, live(changedSchema), "1".repeat(64), [grants[1]!])).toThrow(/No unchanged granted tools remain/);
  });

  it("refuses an equal pin whose aggregate digest differs from the reviewed digest", () => {
    const { workspace, server } = setup({ allowUnchangedSubset: true });
    expect(() => admitMcpCatalog(server, workspace, live(), "2".repeat(64), grants)).toThrow(/aggregate catalog digest changed.*Mount refused/);
  });

  it("a review without a pin compares only the digest", () => {
    const { workspace } = setup();
    const server = bindMcpReview({ id: "legacy", command: "server" } as NativeMcpServer, {});
    expect(admitMcpCatalog(server, workspace, live(), "1".repeat(64), grants)).toBe(grants);
    expect(() => admitMcpCatalog(server, workspace, live(), "2".repeat(64), grants)).toThrow("MCP catalog differs from the reviewed digest");
  });

  it("escapes terminal control characters in a tool name the server reports", () => {
    const { workspace, server } = setup();
    let message = "";
    try { admitMcpCatalog(server, workspace, live({ tools: [...catalog.tools, tool("evil\u001b[2J")] }), "1".repeat(64), grants); }
    catch (error) { message = (error as Error).message; }
    expect(message).toContain("added");
    expect(message).not.toContain("\u001b");
  });

  it("a mounted server whose catalog changes on refresh no longer matches and the change is recorded", () => {
    const { workspace, server, stderr } = setup();
    const initial = live();
    expect(mcpMountCatalogMatches(server, workspace, initial, initial)).toBe(true);
    expect(mcpMountCatalogMatches(server, workspace, initial, live({}, null, "1".repeat(64)))).toBe(true);
    expect(mcpMountCatalogMatches(server, workspace, initial, live(changedSchema, null, "3".repeat(64)))).toBe(false);
    expect(stderr.join("")).toContain("changed \"schema\"");
    const unbound = { id: "plain", command: "server" } as NativeMcpServer;
    expect(mcpMountCatalogMatches(unbound, workspace, initial, live({}, null, "4".repeat(64)))).toBe(false);
  });

  it("labels every pin state and only an acknowledged launch prints the not-pinned notice", () => {
    const { workspace, stderr } = setup();
    const base = { schemaVersion: 1 as const, server: { id: "s", command: "x" }, expectedCatalogDigest: "a".repeat(64), grants };
    const reviewedCatalog = createNativeMcpCatalogPin(catalog, null);
    const file = { path: "/x", sha256: "f".repeat(64) };
    expect(nativeMcpPinState({ ...base, grants: [] })).toBe("unreviewed");
    expect(nativeMcpPinState(base)).toBe("reviewed-before-pinning");
    expect(nativeMcpPinState({ ...base, pin: { catalog: reviewedCatalog } })).toBe("catalog-pinned");
    expect(nativeMcpPinState({ ...base, pin: { catalog: reviewedCatalog, launch: { kind: "acknowledged-unpinned", launcher: "npx" } } })).toBe("acknowledged-unpinned");
    expect(nativeMcpPinState({ ...base, pin: { catalog: reviewedCatalog, launch: { kind: "files", executable: file } } })).toBe("reviewed-before-pinning");
    expect(nativeMcpPinState({ ...base, pin: { catalog: reviewedCatalog, launch: { kind: "files", classification: "native-v2", executable: file } } })).toBe("binary-pinned");
    expect(nativeMcpPinState({ ...base, pin: { catalog: reviewedCatalog, launch: { kind: "files", classification: "native-v2", executable: file, script: file } } })).toBe("entry-file-pinned");
    expect(nativeMcpPinLabel("acknowledged-unpinned")).toBe("not pinned (acknowledged)");
    expect(nativeMcpPinLabel("catalog-pinned")).toBe("catalog pinned; server code not pinned");
    expect(nativeMcpPinLabel("pinned")).toBe("earlier pin record");
    expect(nativeMcpPinLabel("unreviewed")).toBe("unreviewed");

    const acknowledged = bindMcpReview({ id: "ack", command: "npx" } as NativeMcpServer,
      { configDigest: "e".repeat(64), pin: { catalog: reviewedCatalog, launch: { kind: "acknowledged-unpinned", launcher: "npx" } } });
    noteMcpMountPin(acknowledged, workspace);
    reportMcpMountPin(acknowledged);
    expect(stderr.join("")).toContain("MCP ack not pinned (acknowledged). Its launcher can fetch or select code at startup. Evidence session mcp-pin-");
    expect(stderr.join("")).not.toContain("MCP ack binary pinned");
    const legacy = bindMcpReview({ id: "old", command: "x" } as NativeMcpServer, { configDigest: "e".repeat(64) });
    noteMcpMountPin(legacy, workspace);
    reportMcpMountPin(legacy);
    expect(stderr.join("")).toContain("MCP old reviewed before pinning. Review again with amc mcp add --force to pin it.");
    const binary = bindMcpReview({ id: "bin", command: "x" } as NativeMcpServer,
      { configDigest: "e".repeat(64), pin: { catalog: reviewedCatalog, launch: { kind: "files", classification: "native-v2", executable: file } } });
    reportMcpMountPin(binary);
    expect(stderr.join("")).toContain("MCP bin binary pinned");
  });

  it("records the mounted review, a subset admission as catalog-mismatch, and nothing for an unreviewed config or AMC_NO_SIGN", () => {
    const { workspace } = setup();
    const base = { schemaVersion: 1 as const, server: { id: "s", command: "x" }, expectedCatalogDigest: "a".repeat(64), grants,
      pin: { catalog: createNativeMcpCatalogPin(catalog, null) } };
    const rows: Record<string, unknown>[] = [];
    const loaded = { path: "/x/s.json", sha256: "e".repeat(64), config: base } as never;
    recordMountedMcpReview(workspace, loaded, "a".repeat(64), row => rows.push(row));
    recordMountedMcpReview(workspace, loaded, "b".repeat(64), row => rows.push(row));
    recordMountedMcpReview(workspace, { ...(loaded as object), config: { ...base, grants: [] } } as never, "a".repeat(64), row => rows.push(row));
    vi.stubEnv("AMC_NO_SIGN", "1");
    recordMountedMcpReview(workspace, loaded, "a".repeat(64), row => rows.push(row));
    expect(rows.map(row => [row.status, row.pinLabel])).toEqual([["catalog-pinned", "catalog pinned; server code not pinned"],
      ["catalog-mismatch", "catalog pinned; server code not pinned"]]);
  });

  it("a launch refusal of a reviewed server cites its evidence session", () => {
    const { workspace } = setup();
    const file = { path: "/x", sha256: "f".repeat(64) };
    const server = bindMcpReview({ id: "bin", command: "x" } as NativeMcpServer,
      { configDigest: "e".repeat(64), pin: { catalog: createNativeMcpCatalogPin(catalog, null), launch: { kind: "files", classification: "native-v2", executable: file } } });
    const { executablePin, onExecutableRefusal } = mcpReviewedLaunch(server, workspace);
    expect(executablePin).toEqual({ kind: "files", classification: "native-v2", executable: file });
    const error = new McpExecutableRefused("mcp-executable-mismatch", "executable-digest");
    onExecutableRefusal!(error);
    expect(evidence(workspace, error.message)).toMatchObject([{ serverId: "bin", status: "launch-refused", reason: "executable-digest" }]);
    expect(mcpReviewedLaunch({ id: "none", command: "x" } as NativeMcpServer, workspace)).toEqual({});
  });
});
