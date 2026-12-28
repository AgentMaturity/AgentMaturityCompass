/** The tool programs that a person brings from Codex, from one project and from a folder's .mcp.json: on the page's addresses and with `amc mcp bring`. */
import { existsSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { handleBringRoute } from "../src/api/bringRouter.js";
import type { NativeTaskApiContext } from "../src/api/nativeTasksRouter.js";
import { askCodex } from "../src/importers/bringCodexTools.js";
import { bringPlaces, findPrograms } from "../src/importers/bringFinder.js";
import { revokeWorkspaceTrust, trustWorkspace } from "../src/security/workspaceTrust.js";
import { mcpFolders } from "./helpers/mcpFolder.js";
import { startNotes, toldInChat } from "../src/setup/nativeChatDefaults.js";
import { changeSettings } from "../src/settings/settingsStore.js";
import { THIS_COMPUTER } from "../src/you/personalFile.js";
import { waitingMcp } from "../src/mcp/mcpForChat.js";
import { mcpPage, pageOwner } from "./helpers/mcpPage.js";
import { codexAnswer, madeUpKeys, putFiles, standInCodex } from "./helpers/otherPrograms.js";
import { callRoute } from "./helpers/routeCall.js";

let f: ReturnType<typeof mcpFolders>, folder: string;
beforeEach(() => {
  f = mcpFolders(); folder = f.folder("bring");
  vi.stubEnv("AMC_CLAUDE_HOME", join(f.home, ".claude"));
  for (const place of Object.values(bringPlaces())) expect(place.startsWith(f.home)).toBe(true);
});
afterEach(() => { f.end(); });

const server = (word: string) => ({ command: "node", args: [`${word}.mjs`], env: { A_KEY: madeUpKeys.env } });
/** Claude Code with one program for all, one for the open folder and one for another folder; and the folder's own file. */
function claudeAndFolder(): void {
  putFiles(f.home, { ".claude/CLAUDE.md": "Hello.\n", ".claude.json": JSON.stringify({ mcpServers: { all: server("all"), same: server("general") },
    projects: { [folder]: { mcpServers: { mine: server("mine"), same: server("special") } }, "/somewhere/else": { mcpServers: { other: server("other") } } } }) });
  putFiles(folder, { ".mcp.json": JSON.stringify({ mcpServers: { team: { type: "http", url: "https://team.example.com/mcp" } } }) });
}
function codex(answer: string | null = codexAnswer()) {
  const made = standInCodex(f.temp("codex"), answer);
  putFiles(f.home, { ".codex/config.toml": "[mcp_servers.tickets]\n" });
  vi.stubEnv("PATH", `${made.bin}:${process.env.PATH}`);
  return made;
}
async function send(method: string, path = "", body?: unknown, workspace = folder) {
  const context = { workspace, nativeTasks: { owner: pageOwner, executionAllowed: () => true } as unknown as NativeTaskApiContext };
  const { status, body: text, json } = await callRoute((pathname, verb, req, res) => handleBringRoute(pathname, verb, req, res, context), workspace, method, `/api/v1/bring${path}`, body);
  return { status, text, data: json?.data, error: json?.error as string | undefined };
}
const program = async (id: string) => (await send("GET")).data.found.find((one: { id: string }) => one.id === id);
const tools = (from: { items: { id: string; kind: string }[] }) => from.items.filter(one => one.kind === "tool").map(one => one.id);
async function copy(from: string) {
  const items = tools(await program(from)), shown = (await send("POST", "/preview", { from, items })).data;
  return { shown, ...(await send("POST", "/apply", { from, items, digest: shown.digest })) };
}
const saved = (root: string, id: string) => JSON.parse(readFileSync(join(root, "mcp", `${id}.json`), "utf8")).server;
const noKeyIn = (...texts: string[]) => { for (const value of Object.values(madeUpKeys)) for (const text of texts) expect(text.includes(value)).toBe(false); };

test("Codex is asked after a press, once, and no value of a setting stays", async () => {
  const { asked } = codex(), before = await program("codex");
  expect(before).toMatchObject({ asks: expect.stringContaining("AMC itself calls nobody."), asked: false, items: [] });
  expect(existsSync(asked)).toBe(false);
  expect((await send("POST", "/codex", {})).data).toEqual({ tools: 2 });
  // Not started in the open folder, and without the passphrase of the vault.
  expect(JSON.parse(readFileSync(asked, "utf8"))).toEqual([["mcp", "list", "--json"], f.home, join(f.home, ".codex"), []]);
  const { shown, data, text } = await copy("codex"), [tickets, board] = shown.items;
  expect(tickets).toMatchObject({ name: "tickets", text: 'npx -y example-tickets "${HERE}"', needsKey: [{ name: "TICKETS_KEY" }, { name: "REGION" }], leftOut: [{ what: "Its setting startup_timeout_sec" }],
    warnings: ["It can fetch its program from the internet when it starts."] });
  expect(board).toMatchObject({ name: "board", needsKey: [{ name: "Authorization" }, { name: "X-Team" }], changed: [expect.stringContaining("switched off in Codex"), expect.stringContaining("the word Bearer")] });
  expect(data).toMatchObject({ brought: 2, left: [] });
  expect(saved(f.home, "board")).toMatchObject({ url: "https://board.example.com/mcp", headerRefs: { Authorization: expect.stringMatching(/^MCP_BOARD_AUTHORIZATION_/) } });
  expect((await f.amc(folder, "list")).out).toMatch(/tickets · only for you · not allowed in this folder yet/);
  const record = f.rows(folder).text;
  expect([record.includes("BRING_ASKED"), record.includes("BRING_APPLIED"), record.includes("tickets")]).toEqual([true, true, false]);
  noKeyIn(JSON.stringify(shown), text, record, JSON.stringify((await send("GET")).data), readFileSync(join(f.home, "mcp", "board.json"), "utf8"));
}, 60_000);

test("a Codex that is not there, answers something else, or never ends copies nothing", async () => {
  const no = "Codex did not give a list that AMC can read. Nothing was copied. Add each one with amc mcp add.", place = bringPlaces().codex;
  for (const answer of ["not json", "{}", '[{"name":"x"}]']) {
    codex(`${answer} ${madeUpKeys.shaped}`.slice(0, answer === "not json" ? undefined : answer.length));
    expect(await send("POST", "/codex", {}), answer).toMatchObject({ status: 409, error: no });
  }
  codex(null);
  await expect(askCodex(place, folder, 1_500)).rejects.toThrow(no);
  // A project cannot put a program of its own in the place of Codex.
  const own = standInCodex(folder, codexAnswer());
  vi.stubEnv("PATH", own.bin);
  expect((await send("POST", "/codex", {})).error).toBe(no);
  expect(existsSync(own.asked)).toBe(false);
  expect((await program("codex")).asked).toBe(false);
}, 60_000);

test("the ones of the open folder stay in this folder, and only a trusted folder shows its .mcp.json", async () => {
  claudeAndFolder();
  revokeWorkspaceTrust(folder);
  writeFileSync(join(folder, ".amc", "amc.config.yaml.sig"), "{}");
  const closed = await program("folder");
  expect([closed.items, closed.stays.at(-1).what, JSON.stringify(closed).includes("team")]).toEqual([[], "Tool programs in .mcp.json", false]);
  trustWorkspace(folder, "command");
  expect(tools(await program("folder"))).toEqual(["tool:team"]);

  const claude = await program("claude-code");
  expect(tools(claude)).toEqual(["tool-here:mine", "tool-here:same", "tool:all", "tool:same"]);
  expect(claude.stays.at(-1)).toEqual({ what: "1 tool program of another folder", why: "Open AMC in that folder to copy it there." });
  const { shown, data } = await copy("claude-code");
  expect(shown.items[0].changed).toEqual(["AMC saves it for this folder only."]);
  expect(data).toMatchObject({ brought: 3, of: 4, left: [{ name: "same" }] });
  expect([saved(join(folder, ".amc"), "same").args, saved(f.home, "all").args]).toEqual([["special.mjs"], ["all.mjs"]]);
  expect(existsSync(join(f.home, "mcp", "mine.json"))).toBe(false);

  const elsewhere = f.folder("elsewhere");
  expect((await send("POST", "/undo", { undo: data.undo }, elsewhere)).error).toContain("belongs to another folder");
  expect((await send("POST", "/undo", { undo: data.undo })).data).toMatchObject({ takenBack: 3, left: [] });
  expect([existsSync(join(folder, ".amc", "mcp", "mine.json")), existsSync(join(f.home, "mcp", "all.json"))]).toEqual([false, false]);
  expect((await copy("folder")).data).toMatchObject({ brought: 1 });
  expect(saved(join(folder, ".amc"), "team").url).toBe("https://team.example.com/mcp");
}, 60_000);

test("amc mcp bring shows what is there, and copies only after a yes", async () => {
  claudeAndFolder(); trustWorkspace(folder, "command");
  const { asked } = codex(), looked = await f.amc(folder, "bring");
  expect(looked).toMatchObject({ code: 0, out: expect.stringContaining("+ mine (Claude Code): node mine.mjs") });
  expect(looked.out).toContain("- same (Claude Code) stays there.");
  expect(looked.out).toContain("+ team (This folder): https://team.example.com/mcp");
  expect(looked.out).toContain("Nothing was copied. Type amc mcp bring in a terminal and choose, or add --yes.");
  expect([looked.err.includes("Ask Codex for its list first."), existsSync(asked), existsSync(join(f.home, "mcp"))]).toEqual([true, false, false]);

  expect(await f.amc(folder, "bring", "mine", "nothing", "--yes")).toMatchObject({ code: 1, err: "There is no nothing to copy. See what is there: amc mcp bring" });
  const one = await f.amc(folder, "bring", "mine", "--yes");
  expect(one).toMatchObject({ code: 0, out: expect.stringMatching(/Copied mine\. It is off until you allow its tools\.\n {2}Save its key: amc credentials set MCP_MINE_A_KEY_\w+\n {2}Look at its tools: amc mcp review mine$/) });
  expect(existsSync(asked)).toBe(false);
  const { ok, copied, found } = JSON.parse((await f.amc(folder, "bring", "--from", "codex", "--yes", "--json")).out);
  expect([ok, copied.map((tool: { id: string }) => tool.id), found.length]).toEqual([true, ["tickets", "board"], 2]);
  noKeyIn(looked.out, one.out, JSON.stringify(found), f.rows(folder).text);

  vi.stubEnv("CLAUDECODE", "1");
  expect((await f.amc(folder, "bring", "all", "--yes")).err).toContain("An AI agent started this command.");
  expect(existsSync(join(f.home, "mcp", "all.json"))).toBe(false);
  rmSync(join(f.home, ".codex"), { recursive: true });
  expect(findPrograms(bringPlaces()).map(one => one.id)).toEqual(["claude-code"]);
}, 60_000);

test("a chat and the servers page count only programs that can be brought or reviewed", async () => {
  trustWorkspace(folder, "command");
  putFiles(folder, { ".mcp.json": JSON.stringify({ mcpServers: { notes: server("notes"), board: server("board"), events: { type: "sse", url: "https://example.org/events" } } }) });
  const page = mcpPage(folder);
  expect((await page.get("")).data.waiting).toEqual({ look: 0, folder: 2 });
  expect(waitingMcp(folder, f.home)).toEqual([expect.stringContaining("names 2 tool programs")]);
  const pick = { from: "folder", items: ["tool:notes"] };
  const { digest } = (await send("POST", "/preview", pick)).data;
  expect((await send("POST", "/apply", { ...pick, digest })).data.brought).toBe(1);
  expect((await page.get("")).data.waiting).toEqual({ look: 1, folder: 1 });
  expect(waitingMcp(folder, f.home)).toEqual([expect.stringContaining("notes waits"), expect.stringContaining("names a tool program")]);
});

test("the page leaves an unread folder count unknown", async () => {
  claudeAndFolder();
  revokeWorkspaceTrust(folder);
  writeFileSync(join(folder, ".amc", "amc.config.yaml.sig"), "{}");
  const page = mcpPage(folder);
  expect((await page.get("")).data.waiting.folder).toBeNull();
  trustWorkspace(folder, "command");
  writeFileSync(join(folder, ".mcp.json"), "{");
  expect((await page.get("")).data.waiting.folder).toBeNull();
  expect(waitingMcp(folder, f.home)).toEqual([expect.stringContaining("has a file .mcp.json")]);
});

test("a program switched off in every folder waits for no review", async () => {
  claudeAndFolder();
  await copy("claude-code");
  const other = f.folder("next");
  expect(waitingMcp(other, f.home)[0]).toContain("all waits");
  expect((await f.amc(folder, "off", "user:all", "--everywhere")).code).toBe(0);
  expect(waitingMcp(other, f.home)).toEqual([]);
});

const plugins = () => join(f.home, ".claude", "plugins");
function installed(items: Record<string, unknown>): void {
  putFiles(plugins(), { "installed_plugins.json": JSON.stringify({ plugins: items }) });
}

test.each([true, false])("a plugin offers command and web tools with just the names of their keys (list %s)", async list => {
  const installPath = join(plugins(), "cache", "notes", "a481ef90642d91c62c572e81b75765b77f457dfa");
  const entries = { notes: { ...server("notes"), args: ["${CLAUDE_PLUGIN_ROOT}/notes.js"] }, hidden: { command: "node", args: ["--token", madeUpKeys.shaped] } };
  putFiles(installPath, { ".mcp.json": JSON.stringify(list ? { mcpServers: entries } : entries),
    ".claude-plugin/plugin.json": JSON.stringify({ name: "notes", mcpServers: { board: { type: "http", url: "https://example.org/mcp", headers: { Authorization: madeUpKeys.env } } } }) });
  installed({ "notes@local": list ? [{ installPath, projectPath: folder }, { installPath, projectPath: "/elsewhere" }] : { installPath } });
  const found = await program("claude-code");
  expect(tools(found)).toHaveLength(3);
  if (list) expect(found.stays).toContainEqual(expect.objectContaining({ what: expect.stringContaining("other folders") }));
  const { shown, data, text } = await copy("claude-code");
  expect(data).toMatchObject({ brought: 2, left: [{ name: "hidden" }] });
  const root = list ? join(folder, ".amc") : f.home;
  expect(saved(root, "notes").args).toEqual([join(installPath, "notes.js")]);
  expect(saved(root, "board").headerRefs.Authorization).toMatch(/^MCP_BOARD_/);
  noKeyIn(JSON.stringify([found, shown]), text, f.rows(folder).text, JSON.stringify(saved(root, "notes")), JSON.stringify(saved(root, "board")));
});

test("a plugin outside the plugins folder offers no tool through an absolute path, parent or link", async () => {
  const outside = join(f.home, "another");
  putFiles(outside, { ".mcp.json": JSON.stringify({ secret: server("secret") }) });
  installed({ other: [outside, plugins() + "/../../another", join(plugins(), "link")].map(installPath => ({ installPath })) });
  symlinkSync(outside, join(plugins(), "link"), "dir");
  const found = await program("claude-code");
  expect(tools(found)).toEqual([]);
  expect(found.stays.filter((one: { why: string }) => one.why.includes("outside"))).toHaveLength(3);
});

test("a package and a damaged plugin each have an explanation and no tools", async () => {
  const bad = join(plugins(), "bad"), packed = join(plugins(), "packed");
  installed({ bad: { installPath: bad }, packed: { installPath: packed } });
  putFiles(bad, { ".mcp.json": "{" });
  putFiles(packed, { ".claude-plugin/plugin.json": JSON.stringify({ mcpServers: "notes.mcpb" }) });
  const found = await program("claude-code");
  expect(tools(found)).toEqual([]);
  expect(JSON.stringify(found.stays)).toMatch(/could not read.*does not open packages/);
  writeFileSync(join(plugins(), "installed_plugins.json"), "{");
  expect(JSON.stringify((await program("claude-code")).stays)).toContain("could not read the list");
});

test("switching Tips off hides the file suggestion when a terminal chat starts", () => {
  trustWorkspace(folder, "command");
  claudeAndFolder();
  const start = () => startNotes(folder, "workspace", toldInChat(folder, "default", null, false), f.home).join("\n");
  expect(start()).toContain("amc mcp bring");
  changeSettings(THIS_COMPUTER, { "start.tips": false }, { workspace: folder });
  expect(start()).not.toContain("amc mcp bring");
});
