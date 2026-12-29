import { mkdirSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { Command } from "commander";
import { beforeEach, afterEach, test, expect, vi } from "vitest";
import { registerRulesCommands } from "../src/cli-rules-commands.js";
import { registerFenceCommands } from "../src/cli-fence-commands.js";
import { ListRefusal } from "../src/rules/listRefusal.js";
import { UNANSWERED, unanswered } from "./helpers/terminalAnswers.js";

const io = vi.hoisted(() => ({
  view: vi.fn(),
  person: vi.fn(),
  prompt: vi.fn(),
  sign: vi.fn(),
  propose: vi.fn(),
  bring: vi.fn(),
  folder: vi.fn(),
  server: vi.fn(),
  site: vi.fn(),
  reached: vi.fn(),
  command: vi.fn(),
  probe: vi.fn(),
  empty: vi.fn()
}));
vi.mock("inquirer", () => ({ default: { createPromptModule: () => io.prompt } }));
vi.mock("../src/rules/listChange.js", () => import("../src/rules/listRefusal.js"));
vi.mock("../src/rules/listView.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/rules/listView.js")>(),
  rulesView: io.view }));
vi.mock("../src/rules/rulesCli.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/rules/rulesCli.js")>(),
  personRefusal: io.person,
  showLines: () => ["ask first"],
  tryLines: () => ["would ask"],
  signChange: io.sign,
  changeFor: (_: string, one: unknown) => one,
  RULE_WORDS: { ask: "always", never: "never", only: "only", allow: "allow" },
  NOT_SIGNED: "Nothing signed"
}));
vi.mock("../src/rules/ruleControls.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/rules/ruleControls.js")>(),
  redacted: (s: string) => s, cut: (s: string) => s, shownSpan: (s: string) => s }));
vi.mock("../src/rules/ruleCoverage.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/rules/ruleCoverage.js")>(),
  LEGEND: "legend", NOT_TRUSTED_LINE: "untrusted", notReadLine: () => "omitted" }));
vi.mock("../src/rules/ruleProposal.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/rules/ruleProposal.js")>(),
  proposeRuleEntries: io.propose, PROPOSE_CAP: 10 }));
vi.mock("../src/rules/openFolders.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/rules/openFolders.js")>(),
  editFolders: io.folder }));
vi.mock("../src/rules/ruleImport.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/rules/ruleImport.js")>(),
  rulesAt: io.bring,
  broughtChange: (_: string, _found: unknown, picked: string[]) => ({ picked })
}));
vi.mock("../src/rules/tryCall.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/rules/tryCall.js")>(),
  tryCall: (_: string, { text }: { text: string }) => ({ text }) }));
vi.mock("../src/fleet/paths.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/fleet/paths.js")>(),
  resolveAgentId: (_: string, name: string) => name }));
vi.mock("../src/rules/commandServers.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/rules/commandServers.js")>(),
  editCommandServers: io.server, serversNow: () => ({ on: true, reach: [5432] }) }));
vi.mock("../src/rules/commandSites.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/rules/commandSites.js")>(),
  aboutSites: vi.fn(),
  editCommandSites: io.site,
  pickedSites: (names: string[]) => ({ names }),
  sitesNow: () => ["example.org"],
  siteLines: () => ["example.org"]
}));
vi.mock("../src/sandbox/personCommand.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/sandbox/personCommand.js")>(),
  assertPersonAtTerminal: vi.fn(), runPersonCommand: io.command }));
vi.mock("../src/sandbox/commandDownloads.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/sandbox/commandDownloads.js")>(),
  commandDownloads: () => ({ bytes: 50, sentence: "50 bytes", folder: "downloads" }),
  emptyCommandDownloads: io.empty
}));
vi.mock("../src/sandbox/egress/reachedList.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/sandbox/egress/reachedList.js")>(),
  NoSuchChat: class extends Error {}, reachedList: io.reached }));
vi.mock("../src/sandbox/fenceTry.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/sandbox/fenceTry.js")>(),
  tryFence: io.probe }));
vi.mock("../src/you/aboutYouPerson.js", () => ({ terminalPerson: () => "owner" }));
const code = process.exitCode;
let root: string;
const lines: string[] = [];
beforeEach(() => {
  root = mkdtempSync(join(process.env.AMC_HOME!, "rules-"));
  mkdirSync(join(root, ".amc"));
  vi.clearAllMocks();
  lines.length = 0;
  vi.spyOn(process, "cwd").mockReturnValue(root);
  vi.spyOn(console, "log").mockImplementation((s: string) => {
    lines.push(s);
  });
  vi.spyOn(console, "error").mockImplementation((s: string) => {
    lines.push(s);
  });
  vi.spyOn(process.stderr, "write").mockReturnValue(true);
  io.person.mockReturnValue(null);
  io.sign.mockResolvedValue({ signed: true });
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = code;
});
async function run(...args: string[]) {
  const p = new Command().exitOverride();
  registerRulesCommands(p);
  registerFenceCommands(p.command("sandbox"));
  await p.parseAsync(args, { from: "user" });
  return lines.at(-1)!;
}
test("show and try do not sign and folders disclose a closed grant", async () => {
  io.view.mockReturnValue({ digest: "one", folders: { open: [{ path: "docs", agent: "shop", problem: "moved" }] } });
  expect(await run("rules", "show")).toBe("ask first");
  expect(await run("rules", "try", "echo", "ok")).toBe("would ask");
  expect(JSON.parse(await run("rules", "try", "echo", "ok", "--json"))).toEqual({ text: "echo ok" });
  expect(await run("rules", "folders")).toContain("Closed now: moved");
  io.view.mockReturnValue({ digest: null });
  expect(JSON.parse(await run("rules", "folders", "--json")).code).toBe("RULES_NOT_TRUSTED");
  expect(io.sign).not.toHaveBeenCalled();
});
test("a question without an answer ends every change in one plain sentence", async () => {
  for (const words of ["rules never echo", "rules folders add docs", "sandbox sites add example.org", "sandbox servers on"]) {
    process.exitCode = 0;
    io.sign.mockRejectedValueOnce(unanswered());
    expect(await run(...words.split(" ")), words).toBe(UNANSWERED);
    expect(process.exitCode, words).toBe(1);
  }
  io.sign.mockRejectedValueOnce(unanswered());
  expect(JSON.parse(await run("rules", "never", "echo", "--json"))).toMatchObject({ ok: false, message: UNANSWERED });
});
test("changes require a person and distinguish exact commands from prefixes", async () => {
  io.person.mockReturnValueOnce("No person here");
  expect(JSON.parse(await run("rules", "never", "echo", "--json")).code).toBe("NOT_POSSIBLE");
  expect(io.sign).not.toHaveBeenCalled();
  await run("rules", "only", "--exact", "echo", "hi");
  expect(io.sign.mock.calls[0]?.[1]).toEqual({ list: "exact", text: "echo hi" });
  await run("rules", "ask", "echo");
  expect(io.sign.mock.calls[1]?.[1]).toEqual({ list: "always", text: "echo" });
  await run("rules", "remove", "echo");
  expect(io.sign.mock.calls[2]?.[1]).toEqual({ remove: "echo" });
  await run("rules", "folders", "add", "docs", "--agent", "shop");
  expect(io.folder).toHaveBeenCalledWith(root, { path: join(root, "docs"), agent: "shop", on: true });
});
test("bringing rules asks once for an accepted rule and honors a no", async () => {
  const rule = { id: "a", from: "one", list: "never", text: "echo" };
  io.bring.mockReturnValue([{ file: "source", rules: [rule, rule], had: 1, allowed: 1, without: [] }]);
  io.prompt.mockResolvedValueOnce({ yes: true }).mockResolvedValue({ yes: false });
  await run("rules", "bring", "source");
  expect(io.prompt).toHaveBeenCalledOnce();
  expect(io.sign.mock.calls[0]?.[1]).toEqual({ picked: ["a"] });
  expect(JSON.parse(await run("rules", "bring", "source", "--json")).code).toBe("NOT_SIGNED");
  expect(io.sign).toHaveBeenCalledOnce();
});
test("a proposal identifies its policy and reminds the reader to verify each command", async () => {
  io.propose.mockReturnValue({
    status: "assessed",
    toolsFile: { path: "tools.yaml", digestSha256: "abcd" },
    omitted: [],
    folderTrusted: false,
    sentences: [
      { kind: "command", file: "AMC.md", line: 2, id: "rule", text: "Avoid echo", targets: ["echo"], patterns: ["^echo"], reasons: [] }
    ],
    notHandled: { refused: 0, setAsideWord: 0, overCap: 0, notChecked: { no_target: 0, not_prohibition: 0, path: 0, condition: 0 } },
    entry: { addedPatterns: ["^echo"], yaml: "name: bash", noteKept: true }
  });
  expect(await run("rules", "propose")).toMatch(/digest abcd[\s\S]*AMC.md:2[\s\S]*deny pattern \^echo[\s\S]*amc tools sign/);
  io.propose.mockImplementationOnce(() => {
    throw new Error("read\nfailed");
  });
  expect(JSON.parse(await run("rules", "propose", "--json"))).toMatchObject({ status: "error", reason: "read failed" });
  expect(io.sign).not.toHaveBeenCalled();
});
test("server and site grants keep the selected direction and port", async () => {
  expect(await run("sandbox", "servers")).toContain("5432");
  await run("sandbox", "servers", "on");
  await run("sandbox", "servers", "off");
  await run("sandbox", "servers", "add", "5432");
  await run("sandbox", "servers", "remove", "5432");
  expect(io.server.mock.calls.map((call) => call[1])).toEqual([
    { on: true },
    { on: false },
    { on: true, port: 5432 },
    { on: false, port: 5432 }
  ]);
  expect(await run("sandbox", "sites")).toBe("example.org");
  await run("sandbox", "sites", "add", "npm");
  await run("sandbox", "sites", "remove", "npm");
  expect(io.site).toHaveBeenLastCalledWith(root, { on: false, names: ["npm"] });
});
test("commands preserve argument boundaries and a failed fence check returns an error", async () => {
  const once = vi.spyOn(process, "once").mockReturnValue(process);
  io.command.mockResolvedValue({ text: "done", exitCode: 7 });
  expect(await run("sandbox", "try", "--", "echo", "two words")).toBe("done");
  expect(io.command).toHaveBeenCalledWith(expect.objectContaining({ command: "echo 'two words'" }));
  expect(process.exitCode).toBe(7);
  once.mockRestore();
  io.probe.mockResolvedValue({ good: false, sentence: "failed", tries: [{ result: "not-stopped", title: "check", sentence: "open" }] });
  await run("sandbox", "try");
  expect(lines.join(" ")).toContain("NOT STOPPED");
  expect(process.exitCode).toBe(1);
});
test("record gaps and blocked download cleanup are visible", async () => {
  io.reached.mockReturnValue({
    checked: false,
    sentence: "partial",
    gaps: ["missing"],
    sites: [{ site: "example.org", port: 8443, what: "Read", lastAt: 0 }],
    more: 1,
    allowed: [{ since: 0, sites: [] }]
  });
  await run("sandbox", "reached", "--session", "chat");
  expect(lines.join(" ")).toMatch(/missing[\s\S]*example.org:8443[\s\S]*no web site/);
  expect(process.exitCode).toBe(1);
  expect(await run("sandbox", "downloads")).toContain("downloads empty");
  io.empty.mockRejectedValue(new ListRefusal("NOT_POSSIBLE", "busy"));
  expect(await run("sandbox", "downloads", "empty")).toBe("busy");
});

test("JSON includes verified records and a missing session is reported without a stack", async () => {
  const list = { checked: true, sites: [], allowed: [], more: 0, gaps: [], sentence: "none" };
  io.reached.mockReturnValueOnce(list);
  expect(JSON.parse(await run("sandbox", "reached", "--json"))).toEqual(list);
  expect(JSON.parse(await run("sandbox", "sites", "--json"))).toEqual(["example.org"]);
  const { NoSuchChat } = await import("../src/sandbox/egress/reachedList.js");
  io.reached.mockImplementationOnce(() => {
    throw Object.assign(new NoSuchChat(), { message: "missing record" });
  });
  expect(await run("sandbox", "reached", "--session", "missing")).toBe("missing record");
  expect(process.exitCode).toBe(1);
});
test("a single shell command stays intact and a missing exit code counts as failure", async () => {
  const once = vi.spyOn(process, "once").mockReturnValue(process);
  io.command.mockResolvedValueOnce({ text: "", exitCode: null });
  await run("sandbox", "try", "echo hello");
  once.mockRestore();
  expect(io.command).toHaveBeenCalledWith(expect.objectContaining({ command: "echo hello" }));
  expect(process.exitCode).toBe(1);
  expect(lines).toEqual([]);
});
