import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Command } from "commander";
import { afterEach, expect, test, vi } from "vitest";
import { registerMcpScopeCommands } from "../src/mcp/mcpScopesCli.js";
import { mountNativeMcpServer, nativeMcpToolName, type MountedNativeMcpServer } from "../src/mcp/nativeMcpClient.js";
import { resolveNativeMcpServer, reviewNativeMcpConfigurations } from "../src/setup/nativeMcpConfig.js";
import { readNativeSessionEvents } from "../src/session/readNativeSessionEvents.js";
import { closeNativeMcpFixtures, setupNativeMcpFixture } from "./helpers/nativeMcpStdioFixture.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

afterEach(async () => { await closeNativeMcpFixtures(); vi.unstubAllEnvs(); });

test("the browser and database recipe signs, restricts and records both tools through the native pipeline", async () => {
  const recipe = readFileSync("examples/mcp-browser-and-database/README.md", "utf8");
  const commands = recipe.split("\n").filter(line => line.startsWith("amc mcp add "));
  expect(recipe).toContain("@playwright/mcp@0.0.87 @bytebase/dbhub@2.2.0");
  expect(recipe).toContain("--mcp project:browser --mcp project:database");
  const calls = [
    { id: "browser", tool: "browser_snapshot", entry: "node_modules/@playwright/mcp/cli.js", args: {} },
    { id: "database", tool: "search_objects", entry: "node_modules/@bytebase/dbhub/dist/index.js", args: { object_type: "table" } }
  ];
  expect(commands).toHaveLength(calls.length);
  const cwd = process.cwd(), exitCode = process.exitCode;
  const fixture = setupNativeMcpFixture({ tools: [...calls.map(c => c.tool), "unreviewed"].map(name => ({
    name, description: "Stub", inputSchema: { type: "object", properties: { object_type: { type: "string" } } }
  })) }, []);
  const { workspace, tools, server } = fixture;
  const mounts: MountedNativeMcpServer[] = [];
  vi.stubEnv("AMC_HOME", join(workspace, "home"));
  try {
    trustFolderForTest(workspace);
    process.chdir(workspace);
    for (const [index, { id, tool, entry }] of calls.entries()) {
      const args = commands[index]!.split(" ").slice(2);
      expect(args.slice(0, 11)).toEqual(["add", id, "--scope", "project", "--tool", tool, "--action-class", "READ_ONLY", "--", "node", entry]);
      expect(args.slice(11)).toEqual(id === "browser" ? ["--isolated", "--headless"] : ["--transport", "stdio", "--demo"]);
      // Exercise the documented CLI, substituting local stdio fixtures for both packages.
      mkdirSync(dirname(entry), { recursive: true });
      writeFileSync(entry, `process.argv.splice(2, Infinity, ...${JSON.stringify(server.args.slice(1))});\n` + readFileSync(server.args[0]!, "utf8"));
      args.splice(args.indexOf("--"), 0, "--yes");
      const mcp = new Command("mcp");
      registerMcpScopeCommands(mcp);
      await mcp.parseAsync(args, { from: "user" });
      expect(process.exitCode ?? 0).toBe(0);
    }
    const paths = calls.map(({ id }) => join(workspace, ".amc", "mcp", id + ".json"));
    const reviews = reviewNativeMcpConfigurations(paths, undefined, workspace, "READ_ONLY");
    for (const [index, { config, review }] of reviews.entries()) {
      const { id, tool, args } = calls[index]!;
      const name = nativeMcpToolName(id, tool);
      expect(config.config.pin?.launch).toBeDefined();
      const mounted = await mountNativeMcpServer({ server: await resolveNativeMcpServer(config.config, { workspace }),
        workspace, agentId: "default", toolset: tools, ...review });
      mounts.push(mounted);
      expect(mounted.toolNames).toEqual([name]);
      const result = await tools.seam.execute({ callId: id, toolName: name, rawArguments: JSON.stringify(args),
        sessionId: "native-mcp-fixture", turn: 1, step: 1, parentToken: null, dispatch: "native", signal: new AbortController().signal });
      expect(result.outcome, String(result.content)).toBe("OK");
    }
    expect(fixture.calls().map(c => [c.name, c.args])).toEqual(calls.map(c => [c.tool, c.args]));
    const rows = readNativeSessionEvents(workspace, "native-mcp-fixture").map(row => JSON.parse(row.meta_json));
    for (const { id, tool } of calls) expect(rows).toContainEqual(expect.objectContaining({
      auditType: "TOOL_CALL_ALLOWED", toolName: nativeMcpToolName(id, tool), callId: id
    }));
  } finally {
    process.chdir(cwd);
    process.exitCode = exitCode;
    for (const mount of mounts.reverse()) await mount.close();
  }
}, 60_000);
