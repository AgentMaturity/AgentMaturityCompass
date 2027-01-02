/** The tool programs that a person brings from Codex, from one project and from a folder's .mcp.json: on the page's addresses and with `amc mcp bring`. */
import { existsSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { manyActs, manyStart, manyTools } from "../src/console/assets/connections/serverMany.js";
import * as pageCalls from "../src/console/assets/mine/common.js";
import { readWorkspaceAgentDefinitions } from "../src/agent/agentDefinitions.js";
import { ensureSigningKeys } from "../src/crypto/keys.js";
import { Command } from "commander";
import inquirer from "inquirer";
import { registerBringCommand, trustedWords } from "../src/cli-bring-command.js";
import { catalogHere } from "../src/cli-skills-commands.js";
import { programsToBring } from "../src/mcp/mcpBringCli.js";
import { countsWithTrust, noRecordsHere, nothingSignedYet, trustPaper } from "../src/security/folderTrustPrompt.js";
import { governedSkillCatalog } from "../src/skills/skillTiers.js";
import { workspaceSkillRoots } from "../src/skills/skillTurn.js";
import { folderContentVerdict } from "../src/security/workspaceTrust.js";
import type { ChatCommandView } from "../src/setup/chat-commands/command.js";
import { trust } from "../src/setup/chat-commands/trust.js";
import { mcp } from "../src/setup/chat-commands/mcp.js";
import { answerAtTerminal, UNANSWERED, unanswered } from "./helpers/terminalAnswers.js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { handleBringRoute } from "../src/api/bringRouter.js";
import type { NativeTaskApiContext } from "../src/api/nativeTasksRouter.js";
import { askCodex } from "../src/importers/bringCodexTools.js";
import { bringPlaces, findPrograms } from "../src/importers/bringFinder.js";
import { revokeWorkspaceTrust, trustWorkspace } from "../src/security/workspaceTrust.js";
import { localMcpProgram, mcpFolders } from "./helpers/mcpFolder.js";
import { startNotes, toldInChat } from "../src/setup/nativeChatDefaults.js";
import { changeSettings } from "../src/settings/settingsStore.js";
import { THIS_COMPUTER } from "../src/you/personalFile.js";
import { waitingMcp } from "../src/mcp/mcpForChat.js";
import { mcpPage, PAGE_PASSWORD, pageOwner } from "./helpers/mcpPage.js";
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

test("amc mcp bring copies nothing when its question gets no answer", async () => {
  claudeAndFolder(); trustWorkspace(folder, "command");
  vi.spyOn(process, "stdin", "get").mockReturnValue({ isTTY: true } as never);
  const ask = vi.spyOn(inquirer, "prompt").mockRejectedValue(unanswered());
  expect(await f.amc(folder, "bring", "mine")).toMatchObject({ code: 1, err: UNANSWERED });
  expect(ask).toHaveBeenCalledOnce();
  expect(existsSync(join(folder, ".amc", "mcp"))).toBe(false);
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

async function bring(...args: string[]) {
  process.chdir(folder);
  const log = vi.mocked(console.log);
  log.mockClear();
  f.said.mockClear();
  process.exitCode = undefined;
  const program = new Command().exitOverride();
  registerBringCommand(program);
  await program.parseAsync(["node", "amc", "bring", ...args]);
  return { out: log.mock.calls.flat().join("\n"), err: f.said.mock.calls.flat().join("\n"), code: Number(process.exitCode ?? 0) };
}

const helper = (name: string) => `---\nname: ${name}\ndescription: Checks ${name}.\ntools: Read\n---\nCheck the ${name} file.\n`;
const simpleSkill = "---\nname: notes\ndescription: Makes notes.\n---\nWrite a note.\n";
const fromFolder = () => {
  putFiles(folder, {
    ".pi/skills/notes/SKILL.md": simpleSkill,
    ".mcp.json": JSON.stringify({ mcpServers: { team: server("team") } }),
    "AGENTS.md": "Instructions for an AI."
  });
};

test("amc bring lists a trusted folder through a pipe and shows only the names under env", async () => {
  trustWorkspace(folder, "command");
  fromFolder();
  putFiles(f.home, { ".claude/settings.json": JSON.stringify({ env: { NOTES_KEY: madeUpKeys.env, "invalid name": "hidden" } }) });
  const ask = vi.spyOn(inquirer, "prompt").mockRejectedValue(new Error("No terminal"));
  const { out, code } = await bring();
  expect(code).toBe(0);
  expect(out).toContain("Skills and commands: 1 waits for your yes.");
  expect(out).toContain("amc skills review");
  expect(out).toContain("Tool programs: 1 can come along.");
  expect(out).toContain("AGENTS.md goes along");
  expect(out).toContain("Values for commands: NOTES_KEY does not come along");
  expect(out).not.toMatch(/invalid name|hidden/);
  noKeyIn(out);
  expect(ask).not.toHaveBeenCalled();
  expect(await mcpPage(folder).list()).toEqual([]);
});

test("amc bring points to trust before a project skill or program comes along", async () => {
  folder = f.temp("not-trusted");
  fromFolder();
  const { out } = await bring();
  expect(out).toContain("amc trust workspace");
  expect(out).not.toMatch(/amc skills review|amc mcp bring|AGENTS.md goes along/);
  expect(folderContentVerdict(folder).loaded).toBe(false);
  expect(existsSync(join(folder, ".amc"))).toBe(false);
});

test("amc bring leaves an empty folder empty and refuses a change started by an AI", async () => {
  folder = f.temp("empty");
  expect((await bring()).out).toContain("AMC found nothing");
  vi.stubEnv("CLAUDECODE", "1");
  for (const what of ["skills", "helpers"]) {
    const { err, code } = await bring(what);
    expect(code).toBe(1);
    expect(err).toContain(`Bringing ${what} needs you at your own terminal`);
    expect(err).toContain("agent marker CLAUDECODE");
  }
  expect(existsSync(join(folder, ".amc"))).toBe(false);
});

test("a person reads two helpers first and saves them together, then the same helpers stay out of the questions", async () => {
  trustWorkspace(folder, "command");
  putFiles(f.home, { ".claude/agents/notes.md": helper("notes"), ".claude/agents/letters.md": helper("letters") });
  answerAtTerminal([]);
  const ask = vi.spyOn(inquirer, "prompt").mockResolvedValue({ go: true });
  const sign = vi.spyOn(await import("../src/vault/operatorContext.js"), "askBeforeSigning");
  expect((await bring("helpers")).out).toContain("Saved letters, notes.");
  expect(sign).toHaveBeenCalledTimes(1);
  expect(ask.mock.invocationCallOrder[1]!).toBeLessThan(sign.mock.invocationCallOrder[0]!);
  for (const name of ["notes", "letters"]) expect(readFileSync(join(folder, ".amc", "agents", name + ".md"), "utf8")).toContain(`Check the ${name} file.`);
  const again = await bring("helpers");
  expect(again.out).toContain("You have it in AMC already, as notes.");
  expect(again.out).toContain("There is no helper to bring.");
  expect(ask).toHaveBeenCalledTimes(2);
});

function chat() {
  const lines: string[] = [], ask = vi.fn(async (_question: string) => "no");
  const view = { workspace: folder, say: (words: string) => { lines.push(words); }, question: ask, servers: { home: f.home, now: [], named: [] } } as unknown as ChatCommandView;
  return { ask, speak: async (command = trust) => { lines.length = 0; await command.run("", view); return lines.join("\n"); } };
}

test("/trust says what counts before the yes, leaves a no alone and asks only for an untrusted folder", async () => {
  folder = f.temp("new");
  ensureSigningKeys(folder);
  fromFolder();
  putFiles(folder, { ".env": `NOTES_KEY=${madeUpKeys.env}\n` });
  answerAtTerminal([]);
  const { ask, speak } = chat();
  const no = await speak();
  expect(no).toContain("instruction file AGENTS.md");
  expect(no).toContain("AMC may use the keys for AI companies that stand in its file .env.");
  expect(no).toContain("- Its own skills and commands, in .amc and .agents, count at once, also ones that come later.\n- Hooks, tool programs and skills from other programs still wait for a yes of their own. So does a skill that comes or changes while a chat is open.");
  expect(no).toContain("Nothing was changed.");
  noKeyIn(no);
  expect(folderContentVerdict(folder).loaded).toBe(false);
  ask.mockResolvedValueOnce("yes");
  const yes = await speak();
  expect(yes).toContain("You trust this folder on this computer.");
  expect(yes).toContain("These wait for a yes of their own:");
  expect(folderContentVerdict(folder).loaded).toBe(true);
  for (const place of [".amc", ".agents", ".claude"]) putFiles(folder, { [`${place}/skills/later-${place.slice(1)}/SKILL.md`]: `---\nname: later-${place.slice(1)}\ndescription: Came later.\n---\nWrite a note.\n` });
  const { skills, held } = catalogHere(folder), later = (list: readonly { readonly name: string }[]): string[] => list.map(({ name }) => name).filter(name => name.startsWith("later")).sort();
  expect([later(skills), later(held)], "what the words before the yes said").toEqual([["later-agents", "later-amc"], ["later-claude"]]);
  for (const place of [".amc", ".agents", ".claude"]) putFiles(folder, { [`${place}/agents/helper-${place.slice(1)}.md`]: `---\nname: helper-${place.slice(1)}\ndescription: Came later.\n---\nRead the notes.\n` });
  expect([...readWorkspaceAgentDefinitions(folder).definitions.keys()], "later helpers count in .amc only").toEqual(["helper-amc"]);
  expect(await speak()).not.toContain("This happens when");
  expect(ask).toHaveBeenCalledTimes(2);
});

test("/trust refuses an AI without asking a question", async () => {
  folder = f.temp("ai");
  vi.stubEnv("CLAUDECODE", "1");
  const { ask, speak } = chat();
  expect(await speak()).toContain("agent marker CLAUDECODE");
  expect(ask).not.toHaveBeenCalled();
  expect(folderContentVerdict(folder).loaded).toBe(false);
});

test("with no allowed programs /mcp points to a folder's own list when there is one", async () => {
  trustWorkspace(folder, "command");
  const { speak } = chat();
  expect(await speak(mcp)).toContain("amc mcp add notion");
  fromFolder();
  expect(await speak(mcp)).toContain("amc mcp bring");
});

test("only a folder with no signer can start its first record, never the person's home", () => {
  const fresh = f.temp("fresh");
  expect(nothingSignedYet(fresh)).toBe(true);
  putFiles(fresh, { ".amc/skills/notes/SKILL.md": simpleSkill });
  expect(nothingSignedYet(fresh)).toBe(true);
  expect(nothingSignedYet(folder)).toBe(false);
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(f.home, "controls"));
  expect(noRecordsHere(f.home)).toContain("your home folder");
  expect(nothingSignedYet(f.home)).toBe(false);
});

test("the question before trust names the address for AI questions without showing a value from .env", async () => {
  const fresh = f.temp("address");
  putFiles(fresh, { ".env": `NOTES_KEY=${madeUpKeys.env}\n` });
  vi.spyOn(await import("../src/llm/workspaceAis.js"), "broughtAis").mockReturnValue({ digest: "e".repeat(64), hosts: ["models.example.org"] });
  const counts = countsWithTrust(fresh);
  expect(counts).toEqual(["AMC may use the keys for AI companies that stand in its file .env.", "Questions for AIs, or web searches, go to: models.example.org."]);
  noKeyIn(counts.join("\n"));
});

test("the words before trust say which skills count at once and which wait, and that is what happens", () => {
  const gift = f.temp("gift");
  putFiles(gift, { ".amc/skills/notes/SKILL.md": simpleSkill, ".claude/skills/letters/SKILL.md": simpleSkill.replace("notes", "letters") });
  ensureSigningKeys(gift);
  const before = trustPaper(gift);
  expect(before).toEqual(expect.arrayContaining([
    "- An AI that works here gets these from the next question on: skill notes.",
    "- Its own skills and commands, in .amc and .agents, count at once, also ones that come later.",
    "- Hooks, tool programs and skills from other programs still wait for a yes of their own. So does a skill that comes or changes while a chat is open."
  ]));
  expect(before.join()).not.toContain("No chat answers here");
  trustWorkspace(gift, "command");
  putFiles(gift, { ".amc/skills/later/SKILL.md": simpleSkill.replace("notes", "later"), ".amc/hooks.json": "{}" });
  const { skills, held } = governedSkillCatalog(workspaceSkillRoots(gift));
  expect(skills.map(({ name }) => name)).toEqual(expect.arrayContaining(["notes", "later"]));
  expect(held.map(({ name, state }) => [name, state])).toEqual([["letters", "unreviewed"]]);
  expect(trustPaper(gift)).toContain("- This folder has hooks. No chat answers here until you read and accept them.");
});

function toolPrograms(...names: string[]) {
  trustWorkspace(folder, "command");
  const mcpServers = Object.fromEntries(names.map(id => [id, { command: "node", args: ["program.cjs", id], ...(id === "locked" && { env: { NOTES_KEY: madeUpKeys.env } }) }]));
  putFiles(folder, { "program.cjs": localMcpProgram, ".mcp.json": JSON.stringify({ mcpServers }) });
}

async function chooseAll(answers: string[]) {
  const terminal = answerAtTerminal(answers);
  const { all } = await programsToBring(folder, "folder", false);
  vi.spyOn(inquirer, "prompt").mockResolvedValueOnce({ chosen: all });
  const result = await f.amc(folder, "bring", "--from", "folder");
  return { ...result, questions: terminal.asked() };
}

test("Enter after the copy leaves the program off with the command for later", async () => {
  toolPrograms("notes");
  const result = await chooseAll([""]);
  expect(result).toMatchObject({ code: 0, questions: 1, out: expect.stringContaining("Look at its tools later: amc mcp review notes") });
  expect(existsSync(join(folder, "program.log"))).toBe(false);
});

test("the program without its key waits and a program that cannot start leaves the others to be allowed", async () => {
  toolPrograms("broken", "locked", "notes");
  putFiles(folder, { "broken.broken": "gone" });
  const result = await chooseAll(["yes", "yes"]);
  expect(result.out).toContain("Save its key: amc credentials set MCP_LOCKED_NOTES_KEY_");
  expect(result.out).toContain("amc mcp review locked");
  expect(result.err).toContain("broken");
  noKeyIn(result.out, result.err);
  expect(f.log(folder).filter(line => line.endsWith(" start"))).toEqual(["broken start", "notes start"]);
  expect(await mcpPage(folder).list()).toContainEqual(expect.objectContaining({ id: "notes", use: "on" }));
});

test("both programs are allowed with the same yes even where the first one changed the signed rules", async () => {
  toolPrograms("letters", "notes");
  const result = await chooseAll(["yes", "yes"]);
  expect(result).toMatchObject({ code: 0, questions: 2 });
  expect((await mcpPage(folder).list()).map(({ id, use }) => [id, use]).sort()).toEqual([["letters", "on"], ["notes", "on"]]);
  vi.stubEnv("AMC_BRING_GOES_ON", "1");
  expect(await trustedWords(folder)).not.toContain("These wait for a yes of their own:");
  expect((await bring()).out).toContain("Tool programs: 2 are in AMC.");
});

test("the page checks one password, names the program that stopped, and allows only the tools ticked for each one", async () => {
  toolPrograms("broken", "letters", "notes", "plans");
  putFiles(folder, { "broken.broken": "gone" });
  expect((await f.amc(folder, "bring", "--from", "folder", "--yes")).code).toBe(0);
  const page = mcpPage(folder);
  vi.spyOn(pageCalls, "change").mockImplementation(async (_api, path: string, body: object) => {
    const response = await page.post(path.slice("mcp/servers/".length), body);
    if (response.status !== 200) throw Object.assign(new Error(response.error), { code: response.code, status: response.status });
    return response.data;
  });
  vi.spyOn(pageCalls, "get").mockImplementation(async () => (await page.get("")).data);
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("history", { replaceState: vi.fn() });
  try {
    const state = { mcp: (await page.get("")).data, add: { all: [] as { id: string }[], marks: {} as Record<string, boolean> }, gone: "" };
    const set = (next: object) => Object.assign(state, next);
    const toast = vi.fn(), api = { state, me: pageOwner, set, draw: set, toast };
    await manyActs.manyBegin("", null, api);
    expect(String(manyStart(state.add))).toContain("Look at their tools");
    const look = (password: string) => manyActs.manyLook("", { querySelector: () => ({ value: password }) }, api);
    await look("wrong");
    expect(toast.mock.calls.at(-1)?.[0]).toContain("not your password");
    expect(existsSync(join(folder, "program.log"))).toBe(false);
    await look(PAGE_PASSWORD);
    expect(String(manyTools(state.add))).toMatch(/Not looked at[\s\S]*broken[\s\S]*That did not work/);
    expect(f.log(folder).filter(line => line.endsWith(" start")).sort()).toEqual(["broken start", "letters start", "notes start", "plans start"]);
    manyActs.manyAll("", null, api);
    const plans = state.add.all.findIndex(one => one.id === "plans");
    state.add.marks[`${plans}-tick0`] = false;
    await manyActs.manyAllow("", null, api);
    expect(state.gone).toContain("plans stays as it was, because you ticked no tool.");
    expect((await page.list()).filter(one => one.use === "on").map(one => one.id).sort()).toEqual(["letters", "notes"]);
  } finally { vi.unstubAllGlobals(); }
});

/** What amc bring hands to each command after a yes. Each command asks its own questions in its own tests. */
async function stepsOf(action: () => ReturnType<typeof bring>) {
  const child = f.temp("commands"), script = join(child, "amc.cjs"), file = join(child, "steps"), before = process.argv;
  writeFileSync(script, `require("node:fs").appendFileSync(${JSON.stringify(file)}, JSON.stringify([process.env.AMC_BRING_GOES_ON, ...process.argv.slice(2)]) + "\\n");`);
  process.argv = [process.execPath, script];
  try {
    const result = await action();
    const steps = existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map(line => JSON.parse(line) as string[]) : [];
    return { ...result, steps };
  } finally { process.argv = before; }
}

test("amc bring asks separately before trusting the project and goes through the list once after trust", async () => {
  folder = f.temp("project");
  fromFolder();
  ensureSigningKeys(folder);
  answerAtTerminal([]);
  const ask = vi.spyOn(inquirer, "prompt").mockResolvedValueOnce({ go: true }).mockResolvedValue({ go: false });
  const declined = await stepsOf(() => bring());
  expect(ask).toHaveBeenCalledTimes(2);
  expect(declined.out).toContain("This happens when you trust this folder:");
  expect(declined.out).toContain("Nothing was changed. The files of this folder do not count.");
  expect(declined.steps.every(step => step.includes("--status"))).toBe(true);
  expect(folderContentVerdict(folder).loaded).toBe(false);
  trustWorkspace(folder, "command");
  vi.stubEnv("AMC_BRING_GOES_ON", "1");
  const continued = await stepsOf(() => bring());
  expect(ask).toHaveBeenCalledTimes(2);
  expect(continued.steps).toEqual([["1", "skills", "review"], ["1", "mcp", "bring"]]);
  expect(continued.out.match(/Now that you trust it/g)).toHaveLength(1);
});

test("a Codex skill copied from the terminal still waits for its own review", async () => {
  trustWorkspace(folder, "command");
  putFiles(f.home, { ".codex/skills/notes/SKILL.md": simpleSkill });
  expect((await bring()).out).toContain("1 of Codex can be copied");
  answerAtTerminal([]);
  const ask = vi.spyOn(inquirer, "prompt").mockResolvedValueOnce({ go: false }).mockResolvedValueOnce({ go: true });
  expect((await stepsOf(() => bring("skills"))).out).not.toContain("Copied notes.");
  const copied = await stepsOf(() => bring("skills"));
  expect(copied.out).toContain("Copied notes.");
  expect(copied.steps).toEqual([[null, "skills", "review"]]);
  expect(ask).toHaveBeenCalledTimes(2);
  expect(await trustedWords(folder)).toContain("amc skills review");
});

test("Bring reports the folder counts promised in the API and opens hooks and rules after trust", async () => {
  const { bringOperations } = await import("../src/studio/bringOpenapi.js");
  folder = f.temp("settings");
  putFiles(folder, {
    ".claude/settings.json": JSON.stringify({ permissions: { deny: ["Bash(cat:*)"] }, hooks: { Stop: [{ hooks: [{ type: "command", command: "true" }] }] } }),
    ".claude/agents/letters.md": helper("letters"),
    ".claude/skills/notes/SKILL.md": simpleSkill,
    ".claude/commands/tell.md": "Write a note."
  });
  ensureSigningKeys(folder);
  const before = (await send("GET")).data.here;
  expect(before).toEqual({ trusted: false, hooks: 0, rules: 0, helpers: 1, skills: 1, commands: 1, settings: true });
  expect(bringOperations()["/api/v1/bring"]).toHaveProperty(["get", "responses", "200", "content", "application/json", "schema", "properties", "data", "properties", "here", "required"],
    expect.arrayContaining(Object.keys(before)));
  trustWorkspace(folder, "command");
  expect((await send("GET")).data.here).toEqual({ ...before, trusted: true, hooks: 1, rules: 1, settings: false });
});

test("Bring refuses a changed list before copying or asking another program for anything", async () => {
  trustWorkspace(folder, "command");
  fromFolder();
  const choice = { from: "folder", items: tools(await program("folder")) };
  const { digest } = (await send("POST", "/preview", choice)).data;
  putFiles(folder, { ".mcp.json": JSON.stringify({ mcpServers: { team: server("changed") } }) });
  const refusal = { status: 409, error: "It changed while you were reading. Open it again." };
  expect(await send("POST", "/apply", { ...choice, digest })).toMatchObject(refusal);
  expect(await send("POST", "/codex", {})).toMatchObject(refusal);
  expect(await mcpPage(folder).list()).toEqual([]);
  expect(f.rows(folder).text).not.toMatch(/BRING_ASKED|BRING_APPLIED/);
});

test("Bring tells the person to paste a long answer in parts", async () => {
  const answer = await send("POST", "/pasted", { text: "x".repeat(200_001) });
  expect(answer).toMatchObject({ status: 400, error: "AMC takes up to 200,000 characters at once. Paste the answer in parts." });
});
