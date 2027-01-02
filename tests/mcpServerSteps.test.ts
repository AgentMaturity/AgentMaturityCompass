/** What the owner does with a saved tool program on the page: try, switch, remove. And who cannot. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { credentialRef } from "../src/credentials/credentialRef.js";
import { taskConnections } from "../src/studio/nativeTaskConnections.js";
import { serversForChat } from "../src/mcp/chatServers.js";
import { mcpInUse } from "../src/mcp/mcpUse.js";
import { loadVerifiedToolsConfigSnapshot } from "../src/toolhub/toolhubValidators.js";
import { openLedger } from "../src/ledger/ledger.js";
import { lockVault, unlockVault } from "../src/vault/vault.js";
import { mcpFolders } from "./helpers/mcpFolder.js";
import { mcpPage, PAGE_PASSWORD } from "./helpers/mcpPage.js";
import { publicTaskHttpFixture } from "./helpers/publicTaskHttpFixture.js";

let f: ReturnType<typeof mcpFolders>;
afterEach(() => f.end());

const toolsOf = (folder: string) => loadVerifiedToolsConfigSnapshot(folder).config!.tools.allowedTools.map(({ name, context }) => context?.kind === "mcp" ? `mcp:${context.server.id}` : name);

test("remove in the terminal takes everything of one program in this folder, and nothing else", async () => {
  f = mcpFolders(); const folder = f.folder("first"), second = f.folder("second"), before = toolsOf(folder);
  vi.stubEnv("NOTES_TOKEN", "a-made-up-value");
  await f.add(folder, "notes", "--env-ref", "TOKEN=NOTES_TOKEN"); await f.add(folder, "db");
  const looked = await f.amc(second, "review", "db", "--yes");
  expect(looked.code, looked.err).toBe(0);
  await f.amc(folder, "on", "notes"); await f.amc(folder, "on", "db");
  const elsewhere = toolsOf(second), gone = await f.amc(folder, "remove", "notes", "--scope", "user");
  expect([gone.code, gone.err]).toEqual([0, ""]);
  expect(gone.out).toContain("1 tool left the signed list of this folder.");
  expect(gone.out).toContain("Its saved keys are still there, because something else may use them: NOTES_TOKEN.");
  expect(toolsOf(folder)).toEqual([...before, ...(before.includes("tool_search") ? [] : ["tool_search"]), "mcp:db"]);
  expect(toolsOf(second)).toEqual(elsewhere);
  expect(mcpInUse(folder, f.home)).toEqual({ "user:db": "on" });
  expect(f.rows(folder).rows.at(-1)).toMatchObject({ serverId: "notes", status: "taken-away" });
  expect((await f.amc(folder, "remove", "notes", "--scope", "user")).code).toBe(1);
}, 60_000);

test("two programs with one name: the one that stays keeps its tools", async () => {
  f = mcpFolders(); const folder = f.folder("twice");
  await f.add(folder, "notes"); await f.add(folder, "notes", "--scope", "project", "--force"); // the later yes holds the list
  await f.amc(folder, "remove", "notes", "--scope", "user");
  expect(toolsOf(folder)).toContain("mcp:notes");
  await f.amc(folder, "remove", "notes", "--scope", "project");
  expect(toolsOf(folder)).not.toContain("mcp:notes");
}, 60_000);

test("the vault is locked, the folder has not said yes, or the owner sits somewhere else", async () => {
  f = mcpFolders(); const folder = f.folder("first"), second = f.folder("second");
  await f.add(folder, "notes"); writeFileSync(join(folder, "program.log"), "");
  const page = mcpPage(folder), [{ sha256 }] = await page.list(), there = mcpPage(second);
  expect((await there.post("user%3Anotes/try", { sha256 })).data).toEqual({ state: "not-allowed" });
  expect((await there.post("user%3Anotes/switch", { sha256, to: "on" })).error).toBe("Look at its tools and allow them first. Then you can switch it on.");
  for (const other of [mcpPage(folder, { from: "10.0.0.9" }), mcpPage(folder, { demo: true })]) {
    for (const [step, body] of [["user%3Anotes/try", { sha256 }], ["plan", { saved: "user:notes", sha256 }]] as const) {
      expect(await other.post(step, body)).toMatchObject({ status: 403, code: "OWNER_HERE_ONLY", error: "Open AMC on the computer where it runs, as its owner. Tool programs start there." });
    }
  }
  lockVault(folder); vi.stubEnv("AMC_VAULT_PASSPHRASE", "");
  expect((await page.post("user%3Anotes/remove", { sha256, password: PAGE_PASSWORD })).error).toBe("The vault is locked, so AMC cannot sign its record. Nothing was removed. Unlock it, then try again.");
  expect((await page.post("user%3Anotes/try", { sha256 })).code).toBe("VAULT_LOCKED");
  expect((await page.post("user%3Anotes/switch", { sha256, to: "must" })).code).toBe("VAULT_LOCKED");
  // Off takes something away, so it never waits for the vault.
  expect((await page.post("user%3Anotes/switch", { sha256, to: "off" })).data).toEqual({ use: "off" });
  expect([mcpInUse(folder, f.home), f.log(folder)]).toEqual([{}, [""]]);
  unlockVault(folder, "mcp-folders-fixture");
  expect((await page.post("user%3Anotes/switch", { sha256, to: "on" })).data).toEqual({ use: "on" });
  expect((await page.post("user%3Anotes/remove", { sha256, password: PAGE_PASSWORD })).data).toMatchObject({ removed: true, tools: 1 });
}, 60_000);

test("the owner tries, switches and removes a program on the page, and nobody else can", async () => {
  f = mcpFolders();
  const studio = await publicTaskHttpFixture("success", "sqlite", { otherAsOperator: true });
  try {
    const { workspace, identities, request } = studio, { password } = identities.owner!;
    await f.add(workspace, "notes"); await f.add(workspace, "db");
    writeFileSync(join(workspace, "program.log"), "");
    const saved = async (id: string) => (await request("/api/v1/mcp/servers")).body.data.servers.find((one: { id: string }) => one.id === id);
    const notes = await saved("notes"), { sha256 } = notes;
    expect(notes).toMatchObject({ use: "on", state: "reviewed", keys: [], runs: expect.stringMatching(/program\.cjs notes$/), path: join(process.env.AMC_HOME!, "mcp", "notes.json") });
    const step = (what: string, body: object, more: { identity?: string; headers?: Record<string, string | undefined> } = {}, name = "user:notes") =>
      request(`/api/v1/mcp/servers/${encodeURIComponent(name)}/${what}`, { body, ...more });

    // Nobody else, from nowhere else, and not from a page of somebody else.
    for (const [what, body] of [["try", { sha256 }], ["switch", { sha256, to: "off" }], ["remove", { sha256, password }], ["sign-out", { sha256 }]] as const) {
      expect((await step(what, body, { identity: "other" })).status, what).toBe(403);
      expect((await step(what, body, { headers: { "x-forwarded-for": "10.0.0.9" } })).status, what).toBe(403);
      expect((await step(what, body, { headers: { origin: undefined } })).status, what).toBe(403);
      expect((await step(what, body, { headers: { "x-amc-native-csrf": undefined } })).status, what).toBe(403);
      expect((await fetch(`${studio.base}/api/v1/mcp/servers/user%3Anotes/${what}`, { method: "POST", body: JSON.stringify(body),
        headers: { cookie: identities.owner!.cookie, "content-type": "application/json", origin: "http://notes.example" } })).status, what).toBe(403);
      expect((await step(what, { ...body, sha256: "0".repeat(64) })).body).toMatchObject({ code: "MCP_CHANGED", error: "It changed while you were reading. Open it again." });
      expect((await step(what, body, {}, "user:../notes")).status, what).toBe(400);
      expect((await step(what, body, {}, "user:shop")).body, what).toMatchObject({ code: "MCP_UNKNOWN" });
    }
    expect(f.log(workspace)).toEqual([""]);
    expect(await saved("notes")).toEqual(notes);

    expect((await step("try", { sha256 })).body.data).toMatchObject({ state: "works", tools: 1 });
    const twice = await Promise.all([step("try", { sha256 }), step("try", { sha256 })]);
    expect(twice.map(({ status }) => status).sort()).toEqual([200, 409]);
    writeFileSync(join(workspace, "notes.broken"), "");
    expect((await step("try", { sha256 })).body.data).toEqual({ state: "failed", why: "Error: the file with the notes is gone" });

    expect((await step("switch", { sha256, to: "must" })).body.data).toEqual({ use: "must" });
    expect((await saved("notes")).use).toBe("must");
    expect((await step("switch", { sha256, to: "off" })).body.data).toEqual({ use: "off" });
    vi.stubEnv("CLAUDECODE", "1");
    expect((await step("switch", { sha256, to: "on" })).body).toMatchObject({ ok: false, code: "AGENT_PROCESS" });
    vi.stubEnv("CLAUDECODE", undefined);

    expect((await step("remove", { sha256 })).status).toBe(400);
    expect((await step("remove", { sha256, password: "wrong" })).status).toBe(403);
    expect(existsSync(notes.path)).toBe(true);
    const gone = await step("remove", { sha256, password });
    expect(gone.body.data, JSON.stringify(gone.body)).toEqual({ removed: true, tools: 1, keys: [], signedOut: false });
    expect([existsSync(notes.path), toolsOf(workspace).includes("mcp:notes"), toolsOf(workspace).includes("mcp:db")]).toEqual([false, false, true]);

    const ledger = openLedger(workspace, { readonly: true });
    try {
      const events = ledger.getAllEvents(), rows = events.map(({ meta_json }) => JSON.parse(meta_json) as Record<string, unknown>).filter(({ auditType }) => auditType === "MCP_SERVER_STEP");
      expect(rows.map(({ step: did, server, username }) => [did, server, username])).toEqual([["try", "user:notes"], ["try", "user:notes"], ["try", "user:notes"],
        ["need", "user:notes"], ["switch off", "user:notes"], ["remove", "user:notes"]].map(row => [...row, identities.owner!.username]));
      expect(JSON.stringify(events)).not.toContain(password);
    } finally { ledger.close(); }
  } finally { await studio.close(); }
}, 120_000);

test.each(["off", "damaged"])("the page checks a personal program before each request while %s", async state => {
  f = mcpFolders();
  const folder = f.folder("page"), page = mcpPage(folder);
  await f.add(folder, "notes");
  const [{ sha256 }] = await page.list();
  const step = (name: string, fields: object = {}) => page.post("user%3Anotes/" + name, { sha256, ...fields });
  const damaged = state === "damaged";
  if (damaged) writeFileSync(join(f.home, "state/mcp-use/this-computer.json"), "{");
  else {
    expect((await step("switch", { to: "off-everywhere" })).data).toEqual({ use: "nowhere" });
    expect(await step("switch", { to: "on" })).toMatchObject({ status: 409, code: "MCP_OFF_EVERYWHERE", error: expect.stringContaining("In my folders") });
  }
  expect(await page.list()).toMatchObject([{ use: damaged ? "unknown" : "nowhere" }]);
  const before = f.rows(folder).rows, log = f.log(folder);
  for (const result of [await step("offers"), await step("take", { request: "summary", given: {} }), await step("take", { page: "notes://intro" })]) {
    expect(result).toMatchObject({ status: 409, code: damaged ? "MCP_USE_UNREADABLE" : "MCP_OFF_EVERYWHERE" });
  }
  expect(f.log(folder)).toEqual(log);
  expect(f.rows(folder).rows).toEqual(before);
  expect((await step("try")).data).toMatchObject({ state: "works" });
  expect(f.log(folder).slice(log.length).filter(line => line === "notes start")).toHaveLength(1);
  if (!damaged) expect((await step("switch", { to: "back" })).data).toEqual({ use: "on" });
}, 60000);

test("a page chat opens the password store only for a tool in its signed list for this folder", async () => {
  f = mcpFolders();
  const folder = f.folder("own"), other = f.folder("other");
  const paths = { amcHome: f.home, file: join(f.home, ".credentials.yaml") };
  const connections = (workspace: string) => taskConnections(workspace, { ...process.env, BW_SESSION: "vault" }, paths, () => 100_000);
  const chat = connections(folder), store = chat.openKeyStore();
  try {
    vi.stubEnv("NOTES_TOKEN", "stand-in");
    await f.add(folder, "notes", "--env-ref", "TOKEN=NOTES_TOKEN");
    vi.stubEnv("NOTES_TOKEN", undefined);
    await store.setProgram(credentialRef("NOTES_TOKEN"), { from: "bitwarden", argv: ["/bin/echo"] });
    const list = serversForChat(folder, ["user:notes"], f.home);
    expect(chat.childEnvironment("chatgpt").BW_SESSION).toBeUndefined();
    expect(chat.childEnvironment("chatgpt", undefined, list).BW_SESSION).toBe("vault");
    expect(connections(other).childEnvironment("chatgpt", undefined, list).BW_SESSION).toBeUndefined();
    const path = join(f.home, "mcp", "notes.json");
    writeFileSync(path, readFileSync(path, "utf8") + "\n");
    expect(chat.childEnvironment("chatgpt", undefined, list).BW_SESSION).toBeUndefined();
  } finally { await store.close(); }
}, 60_000);

test("a tool can receive its own stored session under the name used by a password program", async () => {
  f = mcpFolders();
  const folder = f.folder("personal");
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(f.home, ".credentials.yaml"));
  vi.stubEnv("BW_SESSION", "ambient");
  const chat = taskConnections(folder, process.env, { amcHome: f.home, file: join(f.home, ".credentials.yaml") }, () => 100_000);
  const store = chat.openKeyStore();
  try {
    await store.set(credentialRef("MY_BW_SESSION"), "saved");
    await f.add(folder, "db");
    const marker = join(folder, "session.txt");
    const source = readFileSync(join(folder, "program.cjs"), "utf8");
    writeFileSync(join(folder, "check.cjs"), 'require("node:fs").writeFileSync(' + JSON.stringify(marker) + ', process.env.BW_SESSION ?? "none");\n' + source);
    const added = await f.amc(folder, "add", "notes", "--yes", "--env-ref", "BW_SESSION=MY_BW_SESSION", "--", "node", "check.cjs", "notes");
    expect(added.code, added.err).toBe(0);
    expect(readFileSync(marker, "utf8")).toBe("saved");
    writeFileSync(marker, "");
    const tried = await f.amc(folder, "test", "notes");
    expect(tried.code, tried.out + tried.err).toBe(0);
    expect(readFileSync(marker, "utf8")).toBe("saved");
    const refused = await f.amc(folder, "add", "other", "--yes", "--env-ref", "TOKEN=BW_SESSION", "--", "node", "program.cjs", "other");
    expect(refused.code).not.toBe(0);
    expect(refused.err).toContain("An MCP credential reference is not configured. Set it through AMC credentials and retry.");
    expect(refused.err).not.toContain("ambient");
    expect(f.log(folder)).not.toContain("other start");
  } finally { await store.close(); }
}, 60_000);
