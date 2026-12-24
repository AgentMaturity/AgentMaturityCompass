import { existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import YAML from "yaml";
import { fence } from "./helpers/mockFence.js";
import { names } from "./helpers/hiddenNames.js";
import { agentCall, OWNER_ONE } from "./helpers/agentCall.js";
import { everything, folder, listText, press, refused, removeFolders, sign, view } from "./helpers/aiRules.js";
import { HOOK_PROGRAMS } from "./helpers/hookPrograms.js";
import { clearPiDigestCache } from "../src/adapters/pi/piInstall.js";
import { commandsKeepNames } from "../src/rules/closedNames.js";
import { nativeShellSandboxPolicy } from "../src/sandbox/nativeSandboxPolicy.js";
import { fencedCommandTool } from "../src/setup/starterProfiles.js";
import { fileToolRows, startingToolsConfig } from "../src/setup/startingRules.js";
import { SECRET_PATHS } from "../src/toolhub/closedPaths.js";
import { initToolsConfig, validateToolRequest } from "../src/toolhub/toolhubValidators.js";
import { toolsConfigSchema, type ToolDefinition, type ToolsConfig } from "../src/toolhub/toolsSchema.js";

const rows = (dir: string): readonly ToolDefinition[] => (YAML.parse(listText(dir)) as ToolsConfig).tools.allowedTools;
const row = (dir: string, name: string): ToolDefinition => rows(dir).find((tool) => tool.name === name)!;
const opens = (dir: string, tool: string, path: string): boolean => validateToolRequest({ workspace: dir, tool: row(dir, tool), args: { path } }).ok;
const close = (name: string, on = true) => ({ closed: { name, on } });
const withCommands = (list = startingToolsConfig()): string => folder({ tools: { ...list.tools, version: 2, allowedTools: [...list.tools.allowedTools, fencedCommandTool()] } });
const hidden = (dir: string): readonly string[] | undefined => row(dir, "bash").nativeSandbox?.hiddenNames;

beforeEach(() => { vi.stubEnv("AMC_VAULT_PASSPHRASE", "closed-names"); Object.assign(fence, { there: true, commands: [], end: {} }); names.hides = false; });
afterEach(() => { vi.unstubAllEnvs(); removeFolders(); clearPiDigestCache(); });

test("one name closes the file for every file tool, in capital letters, through a link and also when it comes later", async () => {
  const dir = folder();
  expect(["fs.read", "fs.write", "fs.edit"].map((tool) => opens(dir, tool, "data/customers.csv"))).toEqual([true, true, true]);
  const signed = await sign(dir, close("customers.csv"));
  expect([signed.words, signed.weaker]).toEqual([["Closed from now on: customers.csv."], []]);
  mkdirSync(join(dir, "data"));
  for (const path of ["data/customers.csv", "customers.csv"]) writeFileSync(join(dir, path), "a customer\n");
  symlinkSync(join(dir, "customers.csv"), join(dir, "plain.csv"));
  for (const tool of ["fs.read", "fs.write", "fs.edit"]) for (const path of ["customers.csv", "data/customers.csv", "data/CUSTOMERS.csv", "plain.csv", "customers.csv/inside"]) expect(opens(dir, tool, path), `${tool} ${path}`).toBe(false);
  expect(opens(dir, "fs.read", "customers.csv.txt")).toBe(true);
  const call = await agentCall({ workspace: dir, tool: "fs.read", args: { path: "data/customers.csv" }, voters: [OWNER_ONE] });
  expect([call.outcome === "OK", call.content.includes("a customer")]).toEqual([false, false]);
  expect((await view(dir)).closed).toMatchObject({ own: ["customers.csv"], open: 0, differ: false, commands: "off", notes: [] });
}, 60_000);

test("opening a name again is less strict, and AMC's own names stay", async () => {
  const dir = folder();
  mkdirSync(join(dir, "keys"));
  for (const name of ["*.sqlite", "keys", "docs/private/"]) await sign(dir, close(name));
  expect((await view(dir)).closed!.own).toEqual(["*.sqlite", "keys/", "docs/private/"]);
  expect([opens(dir, "fs.read", "a/b.SQLITE"), opens(dir, "fs.read", "keys/one"), opens(dir, "fs.read", "docs/private/a.md"), opens(dir, "fs.read", "docs/a.md")]).toEqual([false, false, false, true]);
  const again = await sign(dir, close("*.sqlite", false));
  expect([again.words, again.weaker]).toEqual([["No longer closed: *.sqlite."], ["These files are no longer closed: *.sqlite."]]);
  expect([opens(dir, "fs.read", "a/b.sqlite"), (await view(dir)).closed!.own]).toEqual([true, ["keys/", "docs/private/"]]);
  for (const name of [".env", "*.pem", ".ssh/", ".git/"]) expect(refused(await press(dir, close(name, false)))).toEqual([409, "NOT_POSSIBLE", "AMC keeps these closed."]);
}, 60_000);

test("another program under AMC's hooks meets the same names", () => {
  const program = HOOK_PROGRAMS["Claude Code"]!, dir = realpathSync.native(program.workspace()), { tools } = startingToolsConfig();
  mkdirSync(join(dir, "workspace"), { recursive: true });
  for (const file of ["customers.csv", "notes.txt"]) writeFileSync(join(dir, "workspace", file), "plain\n");
  initToolsConfig(dir, { tools: { ...tools, allowedTools: tools.allowedTools.map((tool) => ({ ...tool, ...(tool.deny?.paths ? { deny: { paths: [...tool.deny.paths, "**/customers.csv"] } } : {}) })) } });
  expect(program.ask(dir, program.read(join(dir, "workspace", "notes.txt")))).toMatchObject({ decision: "allow" });
  expect(program.ask(dir, program.read(join(dir, "workspace", "customers.csv"))).decision).not.toBe("allow");
}, 60_000);

test("there is one built-in list, and an older list gets the names that are missing", async () => {
  expect(fileToolRows().map((tool) => SECRET_PATHS.every((glob) => tool.deny!.paths!.includes(glob)))).toEqual([true, true, true]);
  const nine = ["**/*.env", "**/.envrc", "**/id_dsa*", "**/id_ecdsa*", "**/.git-credentials", "**/credentials.json", "**/.credentials.json", "**/auth.json", "**/token.json"];
  const { tools } = startingToolsConfig();
  const dir = folder({ tools: { ...tools, allowedTools: tools.allowedTools.map((tool) => tool.deny?.paths ? { ...tool, deny: { paths: tool.deny.paths.filter((glob) => !nine.includes(glob)) } } : tool) } });
  expect([(await view(dir)).closed!.open, opens(dir, "fs.read", "token.json")]).toEqual([9, true]);
  const { words, weaker } = await sign(dir, { closed: { all: "usual" } });
  expect([words, weaker]).toEqual([["Closed from now on: *.env, .envrc, id_dsa*, id_ecdsa*, .git-credentials, credentials.json, .credentials.json, auth.json, token.json."], []]);
  expect([(await view(dir)).closed!.open, opens(dir, "fs.write", "token.json")]).toEqual([0, false]);
  expect((await press(dir, { closed: { all: "usual" } })).code).toBe("NOTHING_TO_CHANGE");
}, 60_000);

test("tools that close different files stay as they are until the owner chooses, and nothing opens then", async () => {
  const { tools } = startingToolsConfig(), more: Record<string, string> = { "fs.read": "**/a.csv", "fs.edit": "./b/**" };
  const dir = folder({ tools: { ...tools, allowedTools: tools.allowedTools.map((tool) => more[tool.name] ? { ...tool, deny: { paths: [...tool.deny!.paths!, more[tool.name]!] } } : tool) } });
  expect((await view(dir)).closed).toMatchObject({ own: ["a.csv"], byHand: ["./b/**"], differ: true });
  await sign(dir, close("c.csv"));
  expect([opens(dir, "fs.write", "a.csv"), opens(dir, "fs.write", "c.csv"), (await view(dir)).closed!.differ]).toEqual([true, false, true]);
  const { weaker } = await sign(dir, { closed: { all: "same" } });
  expect([weaker, (await view(dir)).closed!.differ]).toEqual([[], false]);
  for (const tool of ["fs.read", "fs.write", "fs.edit"]) for (const path of ["a.csv", "b/one", "c.csv"]) expect(opens(dir, tool, path), `${tool} ${path}`).toBe(false);
}, 60_000);

test("a file tool that comes back closes what the others close today", async () => {
  const dir = folder();
  await sign(dir, { names: ["fs.write", "fs.edit"], on: false });
  await sign(dir, close("customers.csv"));
  await sign(dir, { names: ["fs.write", "apply_patch"], on: true });
  expect(["fs.write", "apply_patch"].map((name) => row(dir, name).deny!.paths!.includes("**/customers.csv"))).toEqual([true, true]);
  expect((await view(dir)).closed!.differ).toBe(false);
}, 60_000);

test("AMC refuses a name that closes everything, a place outside and a key, and writes nothing", async () => {
  const dir = folder(), before = everything(dir), key = `sk-ant-api03-${"a1B2".repeat(22)}`;
  const said = async (name: string) => refused(await press(dir, close(name))).at(-1);
  for (const name of ["*", "**", "./", "**/*", "*.*", "/"]) expect(await said(name), name).toBe("This would close the whole folder.");
  for (const name of ["/etc/passwd", "~/notes", "../other", "a/../../b", "C:\\x"]) expect(await said(name), name).toBe("Name a file or a folder in this workspace.");
  for (const name of ["a?b", "{a,b}", "a/**/b", "a*b*c*d*e", "a\u0007"]) expect(await said(name), name).toBe("Write a name with letters, numbers and a star, for example *.sqlite.");
  expect(await said(" ")).toBe("Write a name first, for example customers.csv.");
  expect(await said("a".repeat(129))).toBe("Shorten the name.");
  const answer = await press(dir, close(key));
  expect([refused(answer).at(-1), JSON.stringify(answer).includes(key)]).toEqual(["This looks like a key or a password. AMC does not write it into a rule.", false]);
  expect(everything(dir)).toEqual(before);
  const none = folder({ tools: { ...startingToolsConfig().tools, allowedTools: [{ name: "ls", actionClass: "READ_ONLY" } as ToolDefinition] } });
  expect([(await view(none)).closed, refused(await press(none, close("a.csv"))).at(-1)]).toEqual([null, "No tool for files is on here, so there is nothing to close."]);
}, 60_000);

test("commands keep to the same names after every change, and letting them open one is less strict", async () => {
  names.hides = true;
  const dir = withCommands();
  expect((await view(dir)).closed).toMatchObject({ commands: "open", notes: [expect.stringContaining("Commands can still read them."), expect.stringContaining("tests, fail once")] });
  await sign(dir, close("customers.csv"));
  expect([hidden(dir), commandsKeepNames(YAML.parse(listText(dir)) as ToolsConfig)]).toEqual([undefined, false]);
  const on = await sign(dir, { closed: { commands: true } });
  expect([on.words.length, on.words[0], on.weaker]).toEqual([1, expect.stringMatching(/^Commands may not read or change these files: \.env, .*customers\.csv\.$/), []]);
  const same = () => { expect(new Set(hidden(dir))).toEqual(new Set(row(dir, "fs.read").deny!.paths!.filter((glob) => !/\.(amc|git)\//.test(glob)))); };
  same();
  expect([(await view(dir)).closed!.commands, (YAML.parse(listText(dir)) as ToolsConfig).tools.version, nativeShellSandboxPolicy(dir, 1_000)]).toMatchObject(["closed", 4, { hiddenNames: hidden(dir) }]);
  await sign(dir, close("*.sqlite"));
  same();
  expect(hidden(dir)).toContain("**/*.sqlite");
  const away = await sign(dir, close("customers.csv", false));
  same();
  expect(away.weaker).toEqual(["These files are no longer closed: customers.csv.", "Commands may read and change these files again: customers.csv."]);
  expect(commandsKeepNames(YAML.parse(listText(dir)) as ToolsConfig)).toBe(true);
  const off = await sign(dir, { closed: { commands: false } });
  expect([off.weaker, hidden(dir)]).toEqual([[expect.stringMatching(/^Commands may read and change these files again: \.env/)], undefined]);
}, 60_000);

test("commands that are switched on from now on keep the names, and the form says what that means", async () => {
  names.hides = true;
  const dir = folder();
  await sign(dir, close("customers.csv"));
  const about = (await view(dir)).commands!.about.join(" ");
  for (const words of ["A command cannot open secret files such as .env.", "What Git has kept can still be read"]) expect(about).toContain(words);
  expect(about).not.toContain("also secret ones");
  await sign(dir, { commands: true, ownYes: false });
  expect([hidden(dir)!.includes("**/customers.csv"), hidden(dir)!.includes("**/.env"), (await view(dir)).closed!.commands]).toEqual([true, true, "closed"]);
}, 60_000);

test("a pattern by hand and a terminal are named, because commands cannot keep to them", async () => {
  names.hides = true;
  const { tools } = startingToolsConfig(), hand = "./only/here/**";
  const dir = withCommands({ tools: { ...tools, allowedTools: [...tools.allowedTools.map((tool) => tool.deny?.paths ? { ...tool, deny: { paths: [...tool.deny.paths, hand] } } : tool), { name: "terminal_open", actionClass: "WRITE_HIGH" } as ToolDefinition] } });
  await sign(dir, { closed: { commands: true } });
  expect((await view(dir)).closed!.notes).toEqual(["Commands may not read them either.", expect.stringContaining("What Git has kept"), `Commands can still read what somebody closed by hand: ${hand}.`, "An open terminal can still read them."]);
  expect(commandsKeepNames(YAML.parse(listText(dir)) as ToolsConfig)).toBe(false);
}, 60_000);

test("while the fence cannot close names, AMC does not say that it does, and starts no command that would need it", async () => {
  const dir = withCommands();
  expect((await view(dir)).closed).toMatchObject({ commands: "cannot", notes: ["Commands can still read them. Look at each command before you say yes."] });
  expect(refused(await press(dir, { closed: { commands: true } })).at(-1)).toBe("The fence cannot close files for commands here.");
  expect((await view(folder())).commands!.about.join(" ")).toContain("also secret ones such as .env.");
  const list = (nativeSandbox: object, version: number) => ({ tools: { ...startingToolsConfig().tools, version, allowedTools: [{ ...fencedCommandTool(), nativeSandbox: { ...fencedCommandTool().nativeSandbox, ...nativeSandbox } }] } });
  expect(toolsConfigSchema.safeParse(list({ hiddenNames: ["**/.env"] }, 3)).error?.issues[0]?.message).toContain("version: 4");
  const by = folder(list({ hiddenNames: ["**/.env"] }, 4) as unknown as ToolsConfig);
  const call = await agentCall({ workspace: by, tool: "bash", args: { command: "ls" }, voters: [OWNER_ONE, { userId: "ben", roles: ["OWNER"] }] });
  expect([fence.commands, call.outcome === "OK"]).toEqual([[], false]);
  names.hides = true;
  const remote = { backend: "container", container: { cli: "/usr/bin/docker", image: `x@sha256:${"a".repeat(64)}` } };
  expect(() => nativeShellSandboxPolicy(folder(list({ hiddenNames: ["**/.env"], remote }, 4) as unknown as ToolsConfig), 1_000)).toThrow("AMC cannot do that where this command would run");
}, 60_000);

test("the switch for commands goes on together with the fence that closes names", async () => {
  // When src/sandbox/hiddenNames.ts is here, set FENCE_HIDES_NAMES in src/sandbox/fenceFields.ts to true.
  const real = await vi.importActual<typeof import("../src/sandbox/fenceFields.js")>("../src/sandbox/fenceFields.js");
  expect(real.FENCE_HIDES_NAMES).toBe(existsSync("src/sandbox/hiddenNames.ts"));
});
