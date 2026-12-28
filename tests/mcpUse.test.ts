import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mcpForChat } from "../src/mcp/mcpForChat.js";
import { mcpInUse, mcpKeptOff, mcpKeptOffAt } from "../src/mcp/mcpUse.js";
import { canonicalize } from "../src/utils/json.js";
import { isGovernancePath } from "../src/vault/operatorContext.js";
import { lockVault } from "../src/vault/vault.js";
import { mcpFolders } from "./helpers/mcpFolder.js";

/** `amc mcp on` and `off`: which tool programs each new chat of a folder starts. */
let f: ReturnType<typeof mcpFolders>;
beforeEach(() => { f = mcpFolders(); Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true }); });
afterEach(() => { f.end(); });

const list = () => join(f.home, "state", "mcp-use", "this-computer.json");
const chat = (workspace: string, began?: Parameters<typeof mcpForChat>[0]["began"]) =>
  mcpForChat({ workspace, credentialsHome: f.home, without: null, began, typed: { paths: [], pins: undefined }, approvalClass: "WRITE_HIGH" });

it("switches a server on with the yes, and off and on again without a new look, in this folder only", async () => {
  const a = f.folder("a"), b = f.folder("b");
  expect(await f.add(a, "notes")).toMatch(/After your yes, each new chat in this folder starts notes\. To stop that: amc mcp off notes[\s\S]*notes is on in this folder\. Start a chat: amc chat/);
  expect(mcpInUse(a)).toEqual({ "user:notes": "on" });
  expect(mcpInUse(b)).toEqual({});
  // Another folder has no yes yet, so nothing can be switched on there.
  const early = await f.amc(b, "on", "notes");
  expect(early).toMatchObject({ code: 1, err: "notes is not allowed in this folder yet. Look at its tools first: amc mcp review notes" });

  expect((await f.amc(a, "off", "notes")).out).toBe("notes is off in this folder. Your yes to its tools stays. On again: amc mcp on notes");
  expect((await f.amc(a, "list")).out).toContain("notes · only for you · allowed in this folder · off (amc mcp on notes)");
  expect(chat(a)).toMatchObject({ kept: [], args: [], says: [] });
  expect((await f.amc(a, "on", "notes", "--must")).out).toBe("notes is on in this folder, and a chat does not start without it. Start a chat: amc chat");
  expect((await f.amc(a, "list")).out).toContain("allowed in this folder · on, a chat needs it");
  expect(chat(a).needs).toEqual({ notes: "must" });
  await f.amc(a, "on", "notes");
  expect(chat(a).needs).toEqual({ notes: "may-fail" });
  expect(f.rows(a).rows.map(row => row.status).filter(status => /switched|needed/.test(String(status)))).toEqual(["switched-on", "switched-off", "needed", "switched-on"]);
  expect(isGovernancePath("mcp on")).toBe(true);
}, 60_000);

it("switches off with a locked vault and says that the row is missing, but never on", async () => {
  const folder = f.folder("a");
  await f.add(folder, "notes");
  vi.stubEnv("AMC_VAULT_PASSPHRASE", ""); lockVault(folder);
  const off = await f.amc(folder, "off", "notes");
  expect(off).toMatchObject({ code: 0, err: "AMC could not write that into its record (is the vault unlocked? amc vault unlock)." });
  expect(mcpInUse(folder)).toEqual({});
  expect(await f.amc(folder, "on", "notes")).toMatchObject({ code: 1, err: expect.stringContaining("nothing was switched on") });
  expect(mcpInUse(folder)).toEqual({});
}, 60_000);

it("starts nothing from a list that it cannot read, and refuses an AI that wants to switch", async () => {
  const folder = f.folder("a");
  await f.add(folder, "notes");
  const good = readFileSync(list(), "utf8");
  vi.stubEnv("CLAUDECODE", "1");
  expect(await f.amc(folder, "off", "notes")).toMatchObject({ code: 1, err: expect.stringContaining("An AI started this AMC") });
  expect(readFileSync(list(), "utf8")).toBe(good);
  vi.stubEnv("CLAUDECODE", "");
  writeFileSync(list(), "{");
  expect(chat(folder)).toMatchObject({ kept: [], args: [], says: ["AMC cannot read which tool programs are on, so none starts by itself. See them: amc mcp list"] });
  expect((await f.amc(folder, "list")).err).toContain(list());
  expect((await f.amc(folder, "on", "notes")).err).toContain("Move the file state/mcp-use/this-computer.json");
}, 60_000);

it("leaves out what has no yes or changed, whatever the list says, and ends the start for one that is needed", async () => {
  const folder = f.folder("a");
  await f.add(folder, "notes"); await f.add(folder, "db");
  await f.amc(folder, "add", "later", "--", "node", "program.cjs", "later");
  const use = JSON.parse(readFileSync(list(), "utf8")) as { folders: Record<string, Record<string, string>> };
  Object.values(use.folders)[0]!["user:later"] = "on"; Object.values(use.folders)[0]!["user:gone"] = "on";
  mkdirSync(join(f.home, "state", "mcp-use"), { recursive: true }); writeFileSync(list(), canonicalize(use), { mode: 0o600 });
  const saved = join(f.home, "mcp", "db.json"), before = readFileSync(saved, "utf8");
  writeFileSync(saved, before.replace('"schemaVersion"', ' "schemaVersion"'));
  const now = chat(folder);
  expect(now.kept.map(({ name }) => name)).toEqual(["user:notes"]);
  expect(now.args).toHaveLength(4);
  expect(now.says).toEqual(["db changed since your yes. It is off until you look again: amc mcp review user:db",
    "gone is not saved any more, so it stays out of this chat. Take it off the list: amc mcp off user:gone", expect.stringMatching(/^later stays out of this chat: .*amc mcp review later/)]);
  expect(f.rows(folder).rows.filter(row => row.status === "left-out").map(row => row.serverId)).toEqual(["db", "gone", "later"]);
  // The way out that the line names works, also for one that is not saved any more.
  expect(await f.amc(folder, "off", "user:gone")).toMatchObject({ code: 0, out: "gone is off in this folder." });
  expect(chat(folder).says.join(" ")).not.toContain("gone");

  writeFileSync(saved, before);
  await f.amc(folder, "on", "db", "--must");
  writeFileSync(saved, before.replace('"schemaVersion"', ' "schemaVersion"'));
  expect(chat(folder).stop).toBe("db changed since your yes. It is off until you look again: amc mcp review user:db. AMC did not start the chat, because you said that the chat needs it. Go on without it: amc mcp off user:db");
  expect((await f.amc(folder, "review", "user:db", "--yes")).out).toContain("db is on in this folder");
  expect(chat(folder)).toMatchObject({ stop: null, kept: [{ name: "user:db" }, { name: "user:notes" }] });
  expect((await f.amc(folder, "off", "user:db")).code).toBe(0);
  expect(chat(folder).kept.map(({ name }) => name)).toEqual(["user:notes"]);
}, 90_000);

it("goes on with the servers that a chat began with, and in a copy when one of them is gone", async () => {
  const folder = f.folder("a");
  await f.add(folder, "notes");
  const { kept } = chat(folder);
  await f.add(folder, "db"); await f.amc(folder, "off", "notes");
  expect(chat(folder, kept)).toMatchObject({ kept, copy: false, needs: { notes: "may-fail" } });
  expect(chat(folder, []).args).toEqual([]);
  expect(chat(folder, null).args).toEqual([]);
  await f.amc(folder, "remove", "notes", "--scope", "user");
  expect(chat(folder, kept)).toMatchObject({ kept: [], copy: true, says: [expect.stringContaining("notes is not saved any more"), "This chat began with other tool programs, so it goes on in a copy. The first one stays as it is."] });
}, 60_000);

it("checks the current list for project names and settings files before each start", () => {
  const file = join(f.temp("project"), "notes.json");
  writeFileSync(file, "{}");
  mkdirSync(join(f.home, "state", "mcp-use"), { recursive: true });
  const check = () => [mcpKeptOff("project:notes", f.home), mcpKeptOffAt(file, f.home)];
  expect(check()).toEqual([null, null]);
  for (const bytes of ["", "{", " ".repeat(262145), canonicalize({ type: "amc.mcp-use", version: 2, folders: {} })]) {
    writeFileSync(list(), bytes);
    expect(check().map(one => one?.code)).toEqual(["mcp-use-unreadable", "mcp-use-unreadable"]);
  }
  writeFileSync(list(), canonicalize({ type: "amc.mcp-use", version: 1, folders: {} }));
  expect(check()).toEqual([null, null]);
});

it("keeps a personal server off in an open chat and through a second name for its settings", async () => {
  const folder = f.folder("later");
  await f.add(folder, "notes");
  const { kept } = chat(folder);
  expect(kept.map(one => one.name)).toEqual(["user:notes"]);
  const saved = join(f.home, "mcp", "notes.json"), alias = join(folder, "other.json");
  symlinkSync(saved, alias);
  expect((await f.amc(folder, "off", "user:notes", "--everywhere")).code).toBe(0);
  expect(mcpKeptOffAt(alias, f.home)?.code).toBe("mcp-off-everywhere");
  expect(chat(folder, kept)).toMatchObject({ kept: [], args: [], copy: true });
  writeFileSync(list(), "{");
  expect(chat(folder, kept)).toMatchObject({ kept: [], args: [], copy: true });
});
