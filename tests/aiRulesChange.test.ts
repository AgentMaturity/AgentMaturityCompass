import "./helpers/mockFence.js";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import YAML from "yaml";
import * as plans from "../src/catalog/compiler/activate.js";
import { configWeakenings } from "../src/domains/operatingProfiles/operatingProfileActivation.js";
import { WHAT } from "../src/governor/workingRules.js";
import { opsPolicyPath, privateChatsAllowed, readVerifiedOpsPolicy, replaceOpsPolicyAsync } from "../src/ops/policy.js";
import * as changes from "../src/rules/listChange.js";
import { changeWords, patternWords, weakerWords } from "../src/rules/ruleWords.js";
import { sinceThen } from "../src/rules/sinceThen.js";
import { startingToolsConfig } from "../src/setup/startingRules.js";
import { loadVerifiedToolsConfigSnapshot, signToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { toolsConfigSchema } from "../src/toolhub/toolsSchema.js";
import { sha256Hex } from "../src/utils/hash.js";
import { lockVault } from "../src/vault/vault.js";
import { agentCall, OWNER_ONE, switchOn } from "./helpers/agentCall.js";
import { everything, folder, listText, press, refused, removeFolders, sign, view } from "./helpers/aiRules.js";

beforeAll(() => { vi.stubEnv("AMC_VAULT_PASSPHRASE", "ai-rules"); });
afterEach(() => { vi.restoreAllMocks(); });
afterAll(() => { vi.unstubAllEnvs(); removeFolders(); });

const off = (...names: string[]) => ({ names, on: false }), on = (...names: string[]) => ({ names, on: true });
const CHANGED = [409, "RULES_CHANGED", "It changed while you were reading. Open it again."];
const row = async (dir: string, id: string) => (await view(dir)).rows.find((one) => one.id === id)!;
const line = (dir: string, name: string) => loadVerifiedToolsConfigSnapshot(dir).config!.tools.allowedTools.find((tool) => tool.name === name);

describe("an owner switches a tool off and on again", () => {
  it("says first what changes and writes nothing, then signs exactly that, and the agent has the tool no longer", async () => {
    const dir = folder(), before = everything(join(dir, ".amc")), first = listText(dir);
    expect(await row(dir, "change")).toEqual({ id: "change", title: "Change files", on: true, sentence: "Yes, after a yes from one person. Secret files stay closed.",
      action: { names: ["fs.write", "fs.edit"], on: false } });
    const { status, data } = await press(dir, off("fs.write", "fs.edit"));
    expect([status, data]).toEqual([200, { signed: false, digest: expect.any(String), weaker: [],
      words: ["Switched off: Write files. No agent can use it here.", "Switched off: Edit files. No agent can use it here."], also: ["Rules for one agent stay as they are when they are stricter."] }]);
    expect(everything(join(dir, ".amc")), "looking writes nothing").toEqual(before);
    expect(refused(await press(dir, off("fs.write", "fs.edit"), { approve: "a".repeat(64) }))).toEqual(CHANGED);
    expect(listText(dir), "a wrong fingerprint signs nothing").toBe(first);

    const signed = await sign(dir, off("fs.write", "fs.edit"));
    expect(signed.listDigest).toBe(sha256Hex(listText(dir)));
    expect(loadVerifiedToolsConfigSnapshot(dir).signatureValid).toBe(true);
    expect(await row(dir, "change")).toMatchObject({ on: false, sentence: "No. An AI cannot change files here.", action: { names: ["fs.write", "fs.edit"], on: true } });
    expect((await agentCall({ workspace: dir, tool: "fs.write", args: { path: "a.txt", content: "a" }, voters: [OWNER_ONE] })).asked).toEqual([]);
    expect(refused(await press(dir, off("fs.write")))).toEqual([409, "NOTHING_TO_CHANGE", "There is nothing to change. The list says this already."]);

    const back = await press(dir, on("fs.write", "fs.edit"));
    expect(back.data).toMatchObject({ weaker: ["Agents may use one more tool: Write files.", "Agents may use one more tool: Edit files."],
      words: ["Switched on: Write files. Yes, after a yes from one person.", "Switched on: Edit files. Yes, after a yes from one person."] });
    const [one, two] = back.data!.weaker, approve = back.data!.digest;
    expect(refused(await press(dir, on("fs.write", "fs.edit"), { approve, confirmed: [one] })))
      .toEqual([409, "CONFIRM_WEAKER", `This makes AMC less strict. Confirm each point first: ${two}`]);
    await sign(dir, on("fs.write", "fs.edit"));
    expect((await agentCall({ workspace: dir, tool: "fs.write", args: { path: "a.txt", content: "a" }, voters: [OWNER_ONE] })).outcome).toBe("OK");
  }, 240_000);

  it("keeps the owner's remarks, and a tool that comes back has all its limits", async () => {
    const dir = folder(), path = join(dir, ".amc/tools.yaml"), list = startingToolsConfig();
    const mine = toolsConfigSchema.parse({ tools: { ...list.tools, allowedTools: [...list.tools.allowedTools.filter(tool => tool.name !== "grep"),
      { name: "grep", actionClass: "READ_ONLY", allow: { paths: ["./docs/**"] }, deny: { paths: ["**/closed/**"] }, maxBytes: 77, why: "only the docs" }] } });
    writeFileSync(path, `# The rules of Mia, looked at in December.\n${YAML.stringify(mine).replace("denyByDefault: true", "denyByDefault: true # never change this")}# the end\n`);
    signToolsConfig(dir);
    const before = listText(dir), limits = line(dir, "grep");
    await sign(dir, off("grep"));
    expect(listText(dir)).toContain("# The rules of Mia, looked at in December.\n");
    expect(listText(dir)).toContain("denyByDefault: true # never change this\n");
    expect(listText(dir).endsWith("# the end\n")).toBe(true);
    expect(line(dir, "grep")).toBeUndefined();
    await sign(dir, on("grep"));
    // Its own limits, and the files that the other tools close today.
    expect(line(dir, "grep")).toEqual({ ...limits, deny: { paths: [...limits!.deny!.paths!, ...line(dir, "fs.read")!.deny!.paths!.filter((glob) => !/\.(amc|git)\//.test(glob))] } });
    await sign(dir, off("grep"));
    expect(YAML.parse(listText(dir))).toEqual({ tools: { ...YAML.parse(before).tools, allowedTools: YAML.parse(before).tools.allowedTools.filter(({ name }: { name: string }) => name !== "grep") } });
  }, 240_000);

  it("a tool that never stood here gets the folders and closed files of the file tool that does", async () => {
    const dir = folder();
    await sign(dir, on("apply_patch", "todo"));
    expect(line(dir, "apply_patch")).toMatchObject({ allow: { paths: ["./**"] }, deny: line(dir, "fs.write")!.deny });
    expect(line(dir, "todo")).toEqual({ name: "todo", actionClass: "READ_ONLY", allow: {}, deny: {} });
    expect(refused(await press(dir, on("terminal_open")))).toEqual([409, "NOT_POSSIBLE", "Open a terminal needs more than a switch. Write it into .amc/tools.yaml, then run amc tools sign."]);
    expect(refused(await press(dir, on("no.such.tool")))).toEqual([409, "NOT_POSSIBLE", "AMC does not have this tool."]);
  }, 240_000);
});

describe("AMC signs nothing", () => {
  it("in a list that somebody changed without a signature", async () => {
    const dir = folder(), text = `${listText(dir)}# changed\n`, words = "Somebody changed the list of tools without a signature. AMC runs no tool until an owner has looked at .amc/tools.yaml and signed it: amc tools sign.";
    writeFileSync(join(dir, ".amc/tools.yaml"), text);
    expect(refused(await press(dir, off("ls")))).toEqual([409, "RULES_NOT_TRUSTED", words]);
    expect(await view(dir)).toMatchObject({ problem: words, rows: [], tools: [] });
    expect(listText(dir)).toBe(text);
  }, 240_000);

  it("where a signed plan fixes the list", async () => {
    const dir = folder(), plan = (pipeline: object) => vi.spyOn(plans, "loadActiveCompiledPolicy").mockReturnValue({ runtimePolicy: { toolPipeline: pipeline } } as never);
    plan({ toolsConfigSha256: "a".repeat(64) });
    const words = "A signed plan fixes the list of tools here. So change .amc/tools.yaml yourself, sign it with amc tools sign, then make a new plan: amc catalog compile.";
    expect(refused(await press(dir, off("ls")))).toEqual([409, "PLAN_FIXES_LIST", words]);
    plan({});
    expect(changes.planFixesList(dir), "a plan that says nothing about the list").toBe(false);
    vi.restoreAllMocks();
    vi.spyOn(changes, "planFixesList").mockReturnValue(true);
    const seen = await view(dir);
    expect(seen.problem).toBe(words);
    expect(seen.rows.filter(({ action }) => action !== null).map(({ id }) => id), "no switch that would be refused").toEqual(["programs"]);
  }, 240_000);

  it("without a key that can sign, and for the second of two owners in the same moment", async () => {
    const dir = folder(), before = listText(dir), approve = (await press(dir, off("ls"))).data!.digest;
    vi.stubEnv("AMC_NO_SIGN", "1");
    expect(refused(await press(dir, off("ls"), { approve }))).toEqual([409, "RULES_NOT_TRUSTED", "AMC runs without signing here, so it changed nothing."]);
    vi.stubEnv("AMC_NO_SIGN", undefined);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    lockVault(dir);
    expect(refused(await press(dir, off("ls"), { approve }))).toEqual([423, "VAULT_LOCKED", "The vault is locked. Unlock it, then try again."]);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "ai-rules");
    expect(listText(dir)).toBe(before);
    const both = await Promise.all([press(dir, off("ls"), { approve }), press(dir, off("ls"), { approve })]);
    expect(both.map((answer) => answer.status).sort()).toEqual([201, 409]);
    expect(refused(both.find((answer) => answer.status === 409)!)).toEqual(CHANGED);
  }, 240_000);

  it("when an alias in the file would change a second line too", async () => {
    const dir = folder(), text = `tools:\n  version: 1\n  denyByDefault: true\n  allowedTools:\n    - name: fs.read\n      actionClass: READ_ONLY\n      deny: &closed\n        paths: ["**/.env"]\n    - name: grep\n      actionClass: READ_ONLY\n      deny: *closed\n`;
    writeFileSync(join(dir, ".amc/tools.yaml"), text);
    signToolsConfig(dir);
    const { tools } = loadVerifiedToolsConfigSnapshot(dir).config!, meant = { tools: { ...tools, allowedTools: [{ ...tools.allowedTools[0]!, deny: { paths: ["**/.env", "**/x"] } }, tools.allowedTools[1]!] } };
    await expect(changes.changeList({ workspace: dir, ownerId: "owner-1", checkOwner: () => undefined, edit: (document) => {
      document.addIn(["tools", "allowedTools", 0, "deny", "paths"], "**/x");
      return meant;
    } })).rejects.toMatchObject({ code: "NOT_POSSIBLE" });
    expect(listText(dir)).toBe(text);
  }, 240_000);
});

describe("what changed since a chat began", () => {
  it("names every change in words, with the tools that came and went", async () => {
    const dir = folder();
    await sign(dir, off("todo"));
    const began = sha256Hex(listText(dir));
    expect(sinceThen(dir, began)).toEqual({ known: true, words: [], came: [], gone: [] });
    await sign(dir, off("ls"));
    await sign(dir, on("todo"));
    const said = { known: true, words: ["Switched off: List a folder. No agent can use it here.", "Switched on: Track tasks. Yes, without a question."], came: ["todo"], gone: ["ls"] };
    expect(sinceThen(dir, began)).toEqual(said);
    const unknown = { known: false, words: ["AMC cannot say what changed. Look at the rules first."], came: [], gone: [] };
    expect(sinceThen(dir, "b".repeat(64))).toEqual(unknown);
    switchOn(dir, ["test.send"]); // a list that somebody signed by hand leaves no row
    expect(sinceThen(dir, began)).toEqual(unknown);
  }, 240_000);
});

describe("the page says what really happens", () => {
  it("in six rows and one line for each tool", async () => {
    const list = startingToolsConfig(), server = { kind: "mcp", server: { id: "notes", name: "Notes", version: "1", transport: "stdio", configSha256: "c".repeat(64) } } as const;
    const dir = folder(toolsConfigSchema.parse({ tools: { ...list.tools, allowedTools: [...list.tools.allowedTools, { name: "git.push", actionClass: "DEPLOY" },
      { name: "notes_find", actionClass: "READ_ONLY", context: server }] } }));
    const seen = await view(dir);
    expect(seen.rows.map(({ title, sentence }) => `${title}. ${sentence}`)).toEqual([
      "Read files. Yes, without a question. Secret files stay closed.",
      "Change files. Yes, after a yes from one person. Secret files stay closed.",
      "Run commands. No. Commands are off in this folder.",
      "Open web pages. No. An AI cannot open web pages here.",
      "Ask helpers. Yes, without a question. A helper only reads, unless its chat lets it do more.",
      "Use tool programs. Only tried out in this folder, also after a yes. 1 tool is switched on."
    ]);
    const tool = (name: string) => seen.tools.find((one) => one.name === name);
    expect(tool("fs.write")).toMatchObject({ label: "Write files", kind: WHAT.WRITE_LOW, on: true, action: { names: ["fs.write"], on: false } });
    expect(tool("fs.write")!.details[0]).toBe("Works in the whole folder.");
    expect(tool("notes_find")).toMatchObject({ now: "Only tried out in this folder, also after a yes.", action: { page: "integrations", label: "Change this in Connections" } });
    expect(tool("git.push")).toMatchObject({ why: "Only for programs that work through ToolHub." });
    expect(tool("todo")).toMatchObject({ on: true, now: "Yes, without a question.", action: { names: ["todo"], on: false } });
    expect(tool("bash")).toMatchObject({ on: false, action: { commands: true, label: "Let agents run commands" }, why: null });
    await sign(dir, off("todo"));
    await sign(dir, off("delegate"));
    const reduced = await view(dir);
    expect(reduced.rows.find(row => row.title === "Ask helpers")!.sentence).toBe("No. An AI does its work alone here.");
    expect(reduced.tools.find(one => one.name === "todo")).toMatchObject({ on: false, now: "No. This tool is off.", action: { names: ["todo"], on: true } });
    expect(refused(await press(dir, off("notes_find")))).toEqual([409, "NOT_POSSIBLE", "notes_find belongs to a tool program. Change this in Connections."]);
  }, 240_000);

  it("private chats stay allowed until the owner closes them", async () => {
    const dir = folder(), close = async (value: boolean | undefined) => {
      const { bytes, sha256 } = readVerifiedOpsPolicy(dir), document = YAML.parseDocument(bytes.toString("utf8"));
      document.setIn(["opsPolicy", "retention", "privateChats"], value);
      await replaceOpsPolicyAsync(dir, Buffer.from(document.toString()), sha256);
    };
    expect(privateChatsAllowed(dir)).toBe(true);
    const open = readVerifiedOpsPolicy(dir).policy;
    await close(false);
    expect([privateChatsAllowed(dir), (await view(dir)).privateChats]).toEqual([false, false]);
    const closed = readVerifiedOpsPolicy(dir).policy;
    expect(configWeakenings.opsPolicy(open, closed)).toEqual([]);
    await close(true);
    expect(configWeakenings.opsPolicy(closed, readVerifiedOpsPolicy(dir).policy)).toHaveLength(1);
    writeFileSync(opsPolicyPath(dir), `${readFileSync(opsPolicyPath(dir), "utf8")}# changed\n`);
    expect(privateChatsAllowed(dir), "a file nobody signed").toBe(false);
  }, 240_000);
});

describe("the words of a change", () => {
  const list = startingToolsConfig(), withTool = (tool: object) => toolsConfigSchema.parse({ tools: { ...list.tools, allowedTools: [...list.tools.allowedTools, tool] } });
  const bash = { name: "bash", actionClass: "WRITE_HIGH", deny: { argvRegexDenylist: ["(^|\\s)sudo(\\s|$)", "^git\\s+push(\\s|$)"] } };

  it("a new version alone, or an example alone, is not less strict", () => {
    expect(changes.lessStrict(list, { tools: { ...list.tools, version: 4 } })).toEqual([]);
    const example = withTool({ ...bash, ruleExamples: [{ rule: "(^|\\s)sudo(\\s|$)", match: ["sudo ls"] }] });
    expect(changes.lessStrict(withTool(bash), example)).toEqual([]);
    expect(changes.lessStrict(example, withTool(bash))).toEqual([]);
  });

  it("each point that is less strict is a sentence, and an unknown point is shown as it is", () => {
    const before = withTool(bash), after = withTool({ ...bash, deny: { argvRegexDenylist: ["(^|\\s)sudo(\\s|$)"] }, maxBytes: 5 }), points = changes.lessStrict(before, after);
    expect(points.map((point) => weakerWords(point, before, after))).toEqual(["Run a command: no longer closed: git push."]);
    const more = withTool({ ...bash, requireExecTicket: false, allow: { binariesAllowlist: ["node"] } }), was = withTool({ ...bash, requireExecTicket: true, allow: { binariesAllowlist: ["git"] } });
    expect(changes.lessStrict(was, more).map((point) => weakerWords(point, was, more))).toEqual(["Run a command: it may start more: node.", "tools: allowedTools[bash].requireExecTicket true -> false"]);
    const fence = { kind: "os-native" as const, writableDirectories: ["."] }, open = { ...fence, writableDirectories: [".", "out"], egress: { allowHosts: ["example.org"] }, maxProcesses: 512 };
    const said = "Commands can change files in this folder.", all = `${said} They can also change files in: out. They can start up to 512 programs at once. They can reach: example.org. A command can also send something to a site that is open, not only load from it.`;
    for (const [nativeSandbox, words] of [[fence, said], [open, all]] as const) {
      const fenced = withTool({ ...bash, nativeSandbox: { ...nativeSandbox, writableDirectories: [...nativeSandbox.writableDirectories] } });
      expect(changes.lessStrict(withTool(bash), fenced).map((point) => weakerWords(point, withTool(bash), fenced))).toEqual([words]);
      expect(changeWords(withTool(bash), fenced).words).toEqual([words]);
    }
    expect([patternWords("^npm\\s+run\\s+a\\.b(\\s|$)"), patternWords("(a|b)+")]).toEqual(["npm run a.b", "(a|b)+"]);
  });
});
