import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import YAML from "yaml";
import { expect, test, vi } from "vitest";
import { broughtChange, rulesAt, rulesInFile } from "../../src/rules/ruleImport.js";
import { ruleSentences, sentenceChange } from "../../src/rules/proposalChange.js";
import { canAlways, canOpenSites, signAlways, signNeed, signSites, staysOffHere } from "../../src/rules/alwaysHere.js";
import { changeFor, shellLine, showLines, signChange, tryLines } from "../../src/rules/rulesCli.js";
import type { ToolsConfig } from "../../src/toolhub/toolsSchema.js";
import { ownHome, at } from "../settings/home.js";

const rules = vi.hoisted(() => {
  const config = { tools: { allowedTools: [{ name: "bash" }] } };
  const current = { never: [{ words: "git clean", entry: "clean" }], always: ["git push"], skip: ["pwd"], byHand: ["hand"], exact: [], starts: [], notes: [], asks: null };
  const preview = { words: ["One change"], also: ["Check first"], weaker: ["Runs a command"], digest: "reviewed" };
  const save = vi.fn((input: { checkOwner: () => void }) => { input.checkOwner(); return preview; });
  const sentence = { id: "one", file: "AGENTS.md", line: 7, text: "Never run git reset", targets: ["git reset"] };
  return { config, current, save, sentence, edit: vi.fn(() => (_doc: unknown, list: unknown) => list), trust: vi.fn(() => ({ loaded: true })), fixed: vi.fn(() => false), alone: vi.fn((): string | null => null) };
});
vi.mock("../../src/studio/regulatedWorkspace.js", () => ({ regulatedWorkspace: () => false }));
vi.mock("../../src/toolhub/toolhubValidators.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/toolhub/toolhubValidators.js")>(), loadVerifiedToolsConfigSnapshot: () => ({ signatureValid: true, config: rules.config, digestSha256: "hash" }) }));
vi.mock("../../src/security/workspaceTrust.js", () => ({ folderContentVerdict: rules.trust }));
vi.mock("../../src/rules/ruleCoverage.js", () => ({
  buildRuleCoverage: () => ({ files: [{ path: "AGENTS.md", sha256: "seen" }], sentences: [{ ...rules.sentence, id: "two" }, { ...rules.sentence, id: "three", notChecked: "condition" }] }),
  ruleId: () => "two", workspaceRuleStatements: () => ({ statements: [{ ruleWord: "ask before", targetKind: "command", targets: ["git push", "git fetch"] }] })
}));
vi.mock("../../src/rules/ruleProposal.js", () => ({ PROPOSE_CAP: 10, proposeRuleEntries: () => ({ status: "assessed", notHandled: { overCap: 0 }, sentences: [
  { ...rules.sentence, result: "proposed", patterns: ["git reset"] }, { ...rules.sentence, kind: "host" }
] }) }));
vi.mock("../../src/rules/commandRules.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/rules/commandRules.js")>(),
  commandRulesView: () => rules.current, entryFor: (list: string, text: string) => ({ list, text }), editCommandRule: rules.edit, closingFirst: vi.fn(), letLookAround: vi.fn()
}));
vi.mock("../../src/rules/closedNames.js", () => ({ closedNames: () => ({ own: ["private"], byHand: [] }), globsFor: (_: string, text: string) => [text], editClosedNames: rules.edit }));
vi.mock("../../src/rules/keptNames.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/rules/keptNames.js")>(), closedIn: () => [], LOOKING: [] }));
vi.mock("../../src/rules/goalNeeds.js", () => ({ goalNeeds: () => [], letGoalsRun: rules.save }));
vi.mock("../../src/rules/onlyLooks.js", () => ({ onlyLooks: (_workspace: string, command: string) => command === "pwd" }));
vi.mock("../../src/rules/ruleControls.js", () => ({ redacted: (s: string) => s }));
vi.mock("../../src/rules/listChange.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/rules/listChange.js")>(), ListRefusal: (await import("../../src/rules/listRefusal.js")).ListRefusal, planFixesList: rules.fixed, changeList: rules.save }));
vi.mock("../../src/rules/commandQuestions.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/rules/commandQuestions.js")>(), askRefusal: () => null, keepsQuestion: () => null, CLOSE_NAMES_FIRST: "close" }));
vi.mock("../../src/rules/callRule.js", () => ({ OWN_YES_TOOLS: new Set(["bash"]), commandsFenced: () => true }));
vi.mock("../../src/rules/commandsOn.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/rules/commandsOn.js")>(), commandsRefusal: () => null, rulesNow: () => ({ approvals: {} }), letCommandsRun: rules.save, ownYesView: vi.fn(), FENCED: "Commands run in a fence." }));
vi.mock("../../src/rules/pagesOn.js", () => ({ letPagesOpen: rules.save }));
vi.mock("../../src/rules/openFolders.js", () => ({ editFolders: rules.edit }));
vi.mock("../../src/rules/ownYes.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/rules/ownYes.js")>(), oneIsEnough: () => false, ownYesOn: () => false, namedOwnerRefusal: () => null, ownYesRefusal: rules.alone }));
vi.mock("../../src/rules/commandSites.js", () => ({ editCommandSites: rules.edit, aboutSites: vi.fn(), PACKAGES_RUN: "Packages run" }));
vi.mock("../../src/vault/operatorContext.js", () => ({ AGENT_ENV_MARKERS: [], interactiveOperator: () => ({ ok: true }) }));
vi.mock("../../src/you/personalFile.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/you/personalFile.js")>(), THIS_COMPUTER: "terminal" }));
vi.mock("../../src/rules/listView.js", () => ({ rulesView: () => ({
  rows: [{ title: "Read", sentence: "Yes" }], commands: { rules: rules.current }, folders: { open: [{ agent: "desk", path: "notes" }] },
  reach: { sets: [{ on: true, title: "Packages" }] }, problem: null
}) }));
vi.mock("../../src/rules/tryCall.js", () => ({ tryCall: () => ({ rows: [{ what: "git", is: "asks", sentence: "It asks first. Confirm." }] }), changeTried: () => "preview" }));

ownHome();
test("rules from other programs keep denials and questions, omit grants and explain unsupported lines", () => {
  const root = at.project;
  const json = JSON.stringify({ permissions: { deny: ["Bash(git reset:*)", "Bash(git reset:*)", "Read(**/private)", "Read(~/outside)", "WebFetch", "Bash(ls)"],
    ask: ["Bash(git fetch *)", "Bash(git push *)"], allow: ["Bash(pwd)"] } });
  const got = rulesInFile(root, "settings.json", json);
  expect(got.rules.map(rule => rule.id)).toEqual(["never git reset", "closed private", "always git fetch"]);
  expect(got).toMatchObject({ allowed: 1, had: 1 });
  expect(got.without).toHaveLength(3);
  expect(() => rulesInFile(root, "bad", "{")).toThrow(/cannot read/);
  expect(() => rulesInFile(root, "bad", "a".repeat(262145))).toThrow(/256 KB/);
  const lines = ['# Comment', 'prefix_rule(pattern=["git","fetch",],decision="prompt")', "prefix_rule(pattern=['git','reset'],decision='forbidden')",
    'prefix_rule(pattern=["pwd"])', 'prefix_rule(pattern=[["a","b"]],decision="prompt")', 'run("ignored")'];
  mkdirSync(join(at.home, "rules"));
  writeFileSync(join(at.home, "rules", "desk.rules"), lines.join("\n"));
  writeFileSync(join(at.home, "settings.json"), json);
  const found = rulesAt(root, at.home);
  expect(found.map(one => one.file)).toEqual(["settings.json", "desk.rules"]);
  expect(found[1]?.rules.map(one => one.id)).toEqual(["always git fetch", "never git reset"]);
  expect(found[1]?.without).toHaveLength(2);
  expect(found[1]?.allowed).toBe(1);
  expect(() => broughtChange(root, found, ["gone"])).toThrow(/changed/);
  const picked = broughtChange(root, [got], ["closed private", "always git fetch"]);
  expect(picked.from).toEqual([{ file: "settings.json", sha256: got.sha256, rules: 2 }]);
  picked.edit(YAML.parseDocument("{}"), rules.config as unknown as ToolsConfig);
  expect(rules.edit).toHaveBeenCalledWith(root, { name: "private", on: true });
  expect(rules.edit).toHaveBeenCalledWith(root, { list: "always", text: "git fetch", on: true });
  mkdirSync(join(at.home, ".amc"));
  writeFileSync(join(at.home, ".amc/tools.yaml"), "");
  expect(rulesAt(root, at.home)[0]).toMatchObject({ allowed: 1, had: 2, file: ".amc/tools.yaml" });
});

test("instruction proposals require trust and bind each selected line to the file the owner read", () => {
  rules.trust.mockReturnValueOnce({ loaded: false });
  expect(ruleSentences(at.project).refusal).toContain("Trust");
  const offered = ruleSentences(at.project);
  expect(offered.ready).toMatchObject([{ list: "never", commands: ["git reset"] }, { list: "always", commands: ["git fetch"] }]);
  expect(offered.without.map(one => one.why).join(" ")).toMatch(/web site.*condition/);
  expect(() => sentenceChange(at.project, [{ id: "one", sha256: "old" }])).toThrow(/changed/);
  const choice = sentenceChange(at.project, [offered.ready[0]!]);
  expect(choice.from).toEqual([{ file: "AGENTS.md", line: 7, sha256: "seen" }]);
  choice.edit(YAML.parseDocument("{}"), rules.config as unknown as ToolsConfig);
  expect(rules.edit).toHaveBeenCalledWith(at.project, { list: "never", text: "git reset", on: true });
});

test("terminal rules distinguish previews, confirmation and removal", async () => {
  const root = at.project, say = vi.fn(), ask = vi.fn(async () => true), list = rules.config as unknown as ToolsConfig;
  expect(showLines(root)).toEqual(expect.arrayContaining(["Never: git clean", "Always asks: git push", "More folders to read: notes (agent desk)", "Commands may reach: Packages"]));
  expect(tryLines(root, "git push")[0]).toBe("It asks first. Confirm.");
  expect(shellLine("ask", "git push")).toBe("amc rules ask 'git push'");
  expect(() => changeFor(root, { remove: "absent" })).toThrow(/No rule/);
  changeFor(root, { remove: "git clean" }).edit(YAML.parseDocument("{}"), list);
  expect(rules.edit).toHaveBeenCalledWith(root, { list: "never", text: "clean", on: false });
  const change = changeFor(root, { list: "always", text: "git fetch" });
  expect(change.tried?.(list, list)).toBe("preview");
  expect(await signChange(root, change, say, async () => false)).toBeNull();
  await signChange(root, change, say, ask);
  expect(ask.mock.calls).toEqual([["Less strict: Runs a command Sign this change?"]]);
  expect(rules.save.mock.calls.at(-1)?.[0]).toMatchObject({ approve: "reviewed", confirmed: ["Runs a command"] });
});

test("a chat asks before signing and warns when a second person must agree", async () => {
  const root = at.project, say = vi.fn(), yes = async () => true;
  expect(canAlways(root, { command: "pwd", workdir: "other" })).toBe(false);
  expect(canAlways(root, { command: "pwd", workdir: "." })).toBe(true);
  rules.fixed.mockReturnValueOnce(true);
  expect(canOpenSites(root)).toBe(false);
  rules.alone.mockReturnValueOnce("Your organisation asks two people for commands.");
  expect(await staysOffHere(root, {})).toContain("two people for commands. An owner opens this on the page What an AI may do.");
  expect(await staysOffHere(root, {})).toBeNull();
  expect(await signAlways(root, "pwd", say, async () => false)).toBe(false);
  expect(await signSites(root, "npm", say, yes)).toBe(true);
  expect(await signNeed(root, { page: "https://example.org" }, say, yes)).toBe(true);
  expect(await signNeed(root, {}, say, yes)).toBe(true);
  expect(say).toHaveBeenCalledWith("Less strict: Runs a command");
});

test.each([-1, 0, 1, 2])("rules allow asks once per change and signs only after all answers are yes (no at %i)", async refusal => {
  const weaker = ["Runs a command", "Reads a file", "Contacts a site"];
  rules.save.mockClear().mockReturnValueOnce({ words: [], also: [], weaker, digest: "reviewed" });
  const prompts: string[] = [];
  const result = await signChange(at.project, changeFor(at.project, { list: "skip", text: "git fetch" }), vi.fn(),
    async prompt => prompts.push(prompt) - 1 !== refusal);
  expect(prompts).toEqual(["Less strict: Runs a command Allow this?", "Less strict: Reads a file Allow this?",
    "Less strict: Contacts a site Sign this change?"].slice(0, refusal < 0 ? 3 : refusal + 1));
  expect(rules.save.mock.calls[0]![0]).not.toHaveProperty("approve");
  if (refusal >= 0) {
    expect(result).toBeNull();
    expect(rules.save).toHaveBeenCalledTimes(1);
  } else {
    expect(rules.save).toHaveBeenCalledTimes(2);
    expect(rules.save.mock.calls[1]![0]).toMatchObject({ approve: "reviewed", confirmed: weaker });
  }
});

test("the keys are opened after the change is shown, and never for one that cannot be signed", async () => {
  const order: string[] = [], say = (line: string): void => { order.push(line); }, open = async (): Promise<void> => { order.push("keys"); };
  const change = changeFor(at.project, { list: "skip", text: "git fetch" });
  rules.save.mockImplementationOnce(() => { throw new Error("Commands are off in this folder."); });
  await expect(signChange(at.project, change, say, async () => true, open)).rejects.toThrow("Commands are off in this folder.");
  expect(order).toEqual([]);
  expect(await signChange(at.project, change, say, async () => { order.push("question"); return false; }, open)).toBeNull();
  expect(order.slice(-3)).toEqual(["Check first", "keys", "question"]);
});
