import { canonicalize } from "../src/utils/json.js";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { Command } from "commander";
import { registerAgentCommands } from "../src/cli-agent-commands.js";
import { readNativeSessionEvents } from "../src/session/readNativeSessionEvents.js";
import { sha256Hex } from "../src/utils/hash.js";
import { notStartedIn } from "../src/mcp/mcpNotStarted.js";
import { mkdirSync, symlinkSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import { McpServerNeeded, mountChosenServers } from "../src/mcp/mountChosenServers.js";
import { MCP_NEEDS_ENV, mcpNeedsFrom, type McpNeeds } from "../src/mcp/mcpNeeds.js";
import type { MountedNativeMcpServer } from "../src/mcp/nativeMcpClient.js";
import { discoverNativeMcpCatalog } from "../src/mcp/nativeMcpClient.js";
import { mountRunServers } from "../src/mcp/mountRunServers.js";
import { McpCatalogPinRefused } from "../src/mcp/nativeMcpReviewPin.js";
import type { ReviewedNativeMcpServer } from "../src/setup/nativeMcpConfig.js";
import { closeNativeMcpFixtures, setupNativeMcpFixture } from "./helpers/nativeMcpStdioFixture.js";

/** Several tool programs start side by side, and one that fails is left out, or ends the start where it is needed. */
const server = (id: string) => ({ config: { path: `/${id}.json`, sha256: "a".repeat(64), config: { schemaVersion: 1, server: { id, command: "node" } } }, review: { grants: [{ name: "lookup", actionClass: "READ_ONLY" }] } }) as unknown as ReviewedNativeMcpServer;
const servers = ["notes", "db", "web"].map(server);
function world(needs: McpNeeds | null, failing: Readonly<Record<string, Error>>) {
  const closed: string[] = [], started: string[] = [], mounts = new Map<string, MountedNativeMcpServer>();
  const outer = new AbortController();
  const amcHome = mkdtempSync(join(tmpdir(), "amc-mount-"));
  const run = () => mountChosenServers({ servers, needs, signal: outer.signal, chat: "chat-1", amcHome, start: async ({ config }, signal) => {
    const { id } = config.config.server; started.push(id);
    await wait(id === "notes" ? 30 : 5, undefined, { signal });
    if (failing[id]) throw failing[id];
    const mount = { close: vi.fn(async () => { closed.push(id); }) } as unknown as MountedNativeMcpServer; mounts.set(id, mount);
    return mount;
  } });
  return { run, closed, started, mounts, outer };
}
const may = { notes: "may-fail", db: "may-fail", web: "may-fail" } as const, gone = new Error("gone");

it("goes on with the others when one that may fail does not start, in the order in which they were asked for", async () => {
  const w = world(may, { db: gone }), pending = w.run();
  expect(w.started).toEqual(["notes", "db", "web"]); // side by side: all are asked before the first one answers
  const { mounted, leftOut } = await pending;
  expect(mounted.map(({ config }) => config.config.server.id)).toEqual(["notes", "web"]);
  expect(leftOut.map(({ why, says }) => [why, says])).toEqual([["did not start",
    "db did not start. It could not be started, or it did not answer with its tools. Look closer: amc mcp test db"]]);
  expect(w.closed).toEqual([]);
});

it("names what changed since the yes, with every hidden sign made visible", async () => {
  const difference = { added: ["share_note\u202e"], changed: [], removed: ["find"], identityChanged: false, resourcesChanged: false, instructionsChanged: false } as unknown as McpCatalogPinRefused["difference"];
  const refused = new McpCatalogPinRefused("long words for the record", difference);
  expect((await world(may, { db: refused }).run()).leftOut[0]).toMatchObject({ why: "changed",
    says: "db changed its tools since your yes: added share_note\\u202e, removed find. It is off until you look again: amc mcp review db" });
  await expect(world({ ...may, db: "must" }, { db: refused }).run()).rejects.toThrow(
    "db changed its tools since your yes (added share_note\\u202e, removed find), and you said that the chat needs it. Look again: amc mcp review db. Go on without it: amc mcp off db");
});

it("ends the start and closes every other one when a needed one fails", async () => {
  const w = world({ ...may, notes: "must" }, { notes: gone }), error = await w.run().catch((e: unknown) => e);
  expect(error).toBeInstanceOf(McpServerNeeded);
  expect((error as Error).message).toBe("notes did not start, and you said that the chat needs it. It could not be started, or it did not answer with its tools. Look closer: amc mcp test notes. Go on without it: amc mcp off notes");
  expect(w.closed.sort()).toEqual(["db", "web"]);
});

it("needs every one where nobody said which may fail, and passes the first error on as it is", async () => {
  const w = world(mcpNeedsFrom({}), { db: gone });
  await expect(w.run()).rejects.toBe(gone);
  expect(w.closed).toEqual([...w.mounts.keys()]);
  expect([mcpNeedsFrom({ [MCP_NEEDS_ENV]: '{"notes":"may-fail"}' }), mcpNeedsFrom({ [MCP_NEEDS_ENV]: '{"notes":"yes"}' }), mcpNeedsFrom({ [MCP_NEEDS_ENV]: "notes" })]).toEqual([{ notes: "may-fail" }, null, null]);
});

it("starts nothing more and closes all when the person stops it", async () => {
  const w = world(may, {}), pending = w.run();
  setTimeout(() => { w.outer.abort(); }, 15);
  await expect(pending).rejects.toThrow("cancelled");
  expect(w.closed.sort()).toEqual(["db", "web"]);
});

afterEach(async () => { await closeNativeMcpFixtures(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });
it("tells the person of a run which one is missing, and writes one row for each, without the words of the program", async () => {
  const f = setupNativeMcpFixture({ tools: [{ name: "lookup", description: "Looks up", inputSchema: { type: "object" } }] });
  const { digest } = await discoverNativeMcpCatalog(f.server, f.workspace);
  const grants = [{ name: "lookup", actionClass: "READ_ONLY" as const }];
  const entry = (server: typeof f.server) => ({ config: { path: join(f.workspace, `${server.id}.json`), sha256: "b".repeat(64), config: { schemaVersion: 1, server, expectedCatalogDigest: digest, grants } },
    review: { expectedCatalogDigest: digest, grants, capabilities: [] } }) as unknown as ReviewedNativeMcpServer;
  const servers = [entry(f.server), entry({ ...f.server, id: "broken", args: ["-e", "console.error('Error: no notes here'); process.exit(1)"] } as typeof f.server)];
  vi.spyOn(process, "cwd").mockReturnValue(f.workspace);
  const said: string[] = [], rows: Record<string, unknown>[] = [];
  const run = () => mountRunServers({ servers, toolset: f.tools, agentId: "default", chat: "chat-1", signal: new AbortController().signal, options: { credentialsHome: f.workspace }, sampling: undefined, progress: () => undefined, error: line => said.push(line) });
  vi.stubEnv(MCP_NEEDS_ENV, JSON.stringify({ fixture: "may-fail", broken: "may-fail" }));
  const chosen = await run();
  expect(chosen?.mounted).toHaveLength(1);
  expect(said).toEqual(["broken did not start. Last words of the program: Error: no notes here. Look closer: /mcp test broken"]);
  chosen!.record(row => rows.push(row));
  expect(rows.filter(row => row.status === "left-out")).toEqual([expect.objectContaining({ serverId: "broken", reason: "did not start" })]);
  expect(JSON.stringify(rows)).not.toContain("no notes here");
  await chosen!.mounted[0]!.mount.close();

  vi.stubEnv(MCP_NEEDS_ENV, JSON.stringify({ fixture: "may-fail", broken: "must" }));
  expect(await run()).toBeNull();
  expect(said.at(-1)).toContain("broken did not start, and you said that the chat needs it.");
  vi.stubEnv(MCP_NEEDS_ENV, "");
  await expect(run()).rejects.toThrow();
}, 60_000);

for (const needs of [may, { ...may, notes: "must" } as const, null]) {
  it.each(["mcp-off-everywhere", "mcp-use-unreadable"])(`stops a ${needs?.notes ?? "direct"} start when key lookup ends with %s`, async code => {
    const home = mkdtempSync(join(tmpdir(), "amc-mount-")), close = vi.fn(), started: string[] = [];
    const notes = server("notes"), path = join(home, "mcp", "notes.json");
    mkdirSync(join(home, "state/mcp-use"), { recursive: true, mode: 0o700 });
    mkdirSync(join(home, "mcp"));
    writeFileSync(path, "{}");
    const pending = mountChosenServers({
      servers: [server("db"), { ...notes, config: { ...notes.config, path } }],
      chat: "chat-1", amcHome: home, signal: new AbortController().signal, needs,
      start: async ({ config, review }) => {
        if (config.path === path) {
          const off = { type: "amc.mcp-use", version: 1, folders: {}, nowhere: ["user:notes"] };
          writeFileSync(join(home, "state/mcp-use/this-computer.json"), code === "mcp-use-unreadable" ? "{" : canonicalize(off), { mode: 0o600 });
        }
        review.mayStart(false);
        started.push(config.config.server.id);
        return { close } as unknown as MountedNativeMcpServer;
      }
    });
    await expect(pending).rejects.toMatchObject({ code });
    expect(started).toEqual(["db"]);
    expect(close).toHaveBeenCalledOnce();
    expect(notStartedIn("chat-1", home).size).toBe(0);
  });
}

it.each(["absent", "dangling"])("refuses to restart a program with %s settings", async kind => {
  const home = mkdtempSync(join(tmpdir(), "amc-mount-")), path = join(home, "notes.json"), notes = server("notes");
  let restart: (() => void) | undefined;
  await mountChosenServers({
    servers: [{ ...notes, config: { ...notes.config, path } }], needs: may,
    chat: "chat-1", amcHome: home, signal: new AbortController().signal,
    start: async ({ review }) => {
      restart = () => review.mayStart(true);
      return { close: vi.fn() } as unknown as MountedNativeMcpServer;
    }
  });
  if (kind === "dangling") symlinkSync(join(home, "gone"), path);
  expect(restart).toThrow(expect.objectContaining({ code: "mcp-scope-missing" }));
});

it("the CLI records a reviewed program in the folder and refuses it in a copy", async () => {
  const f = setupNativeMcpFixture({ tools: [{ name: "lookup", description: "Looks up", inputSchema: { type: "object" } }] });
  const { digest } = await discoverNativeMcpCatalog(f.server, f.workspace);
  const path = join(f.workspace, "fixture.json");
  const bytes = JSON.stringify({ schemaVersion: 1, server: f.server, expectedCatalogDigest: digest,
    grants: [{ name: "lookup", actionClass: "READ_ONLY" }] });
  writeFileSync(path, bytes);
  const run = async (...extra: string[]) => {
    const errors: string[] = [], output: string[] = [], fail = vi.fn();
    const program = new Command().exitOverride();
    registerAgentCommands(program, { log: line => output.push(line), error: line => errors.push(line), fail });
    const cwd = process.cwd();
    process.chdir(f.workspace);
    try {
      await program.parseAsync(["agent-loop", "run", "Hello", "--provider", "stub", "--json", "--tools", "workspace",
        "--approve-tools", "READ_ONLY", "--mcp-config", path, "--mcp-config-sha256", sha256Hex(bytes), ...extra], { from: "user" });
      return { errors: errors.join("\n"), output, fail };
    } finally { process.chdir(cwd); }
  };
  const copy = await run("--copy", "red");
  expect(copy.fail).toHaveBeenCalledOnce();
  expect(copy.errors).toContain("A chat in a copy works only there.");
  const plain = await run();
  expect(plain.fail, plain.errors).not.toHaveBeenCalled();
  const { sessionId } = JSON.parse(plain.output.at(-1)!) as { sessionId: string };
  const events = readNativeSessionEvents(f.workspace, sessionId);
  const receipts = events.map(row => JSON.parse(row.meta_json)).filter(meta => meta.auditType === "NATIVE_MCP_PIN");
  expect(receipts).toEqual([expect.objectContaining({ serverId: "fixture", configDigest: sha256Hex(bytes) })]);
  expect(f.calls()).toEqual([]);
});
