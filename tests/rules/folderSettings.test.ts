import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import YAML from "yaml";
import { expect, test, vi } from "vitest";
import type { ToolsConfig } from "../../src/toolhub/toolsSchema.js";
import type { ListEdit } from "../../src/rules/listChange.js";
import { fenceOf } from "../../src/rules/fenceEdit.js";
import { editFenceLimits, editKeysInFiles, fenceLimitsView } from "../../src/rules/fenceLimits.js";
import { fenceChange, fenceExtras, fenceWeaker, keysChange } from "../../src/rules/fenceWords.js";
import { commandServersView, editCommandServers, serversNow } from "../../src/rules/commandServers.js";
import { aboutSites, closedSetFor, commandSitesView, gitBeginsAbove, editCommandSites, pickedSites, siteLines, sitesNow, wantedSites } from "../../src/rules/commandSites.js";
import { commandsOff, staysClosed } from "../../src/rules/commandsWanted.js";
import { editFolders, foldersView } from "../../src/rules/openFolders.js";
import { folderChange, folderWeaker } from "../../src/rules/folderWords.js";
import { editMyChecks, findChecks, myChecksView } from "../../src/rules/myChecks.js";
import { aboutChecks, checkChange, checkWeaker } from "../../src/rules/checkWords.js";
import { at, ownHome } from "../settings/home.js";

const fixture = vi.hoisted(() => ({ signed: vi.fn(), refused: vi.fn(), plan: vi.fn(), allowed: vi.fn() }));
vi.mock("../../src/toolhub/toolhubValidators.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/toolhub/toolhubValidators.js")>(), loadVerifiedToolsConfigSnapshot: fixture.signed, commandVerdict: () => ({ ok: true }) }));
vi.mock("../../src/toolhub/checkSuggestions.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/toolhub/checkSuggestions.js")>(), suggestChecks: () => ({ suggestions: [
  { id: "test", command: "npm test", source: "package", shownScript: "vitest", preflight: { ok: true } }, { command: "build" }
] }) }));
vi.mock("../../src/catalog/compiler/activate.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/catalog/compiler/activate.js")>(), loadActiveCompiledPolicy: fixture.plan }));
vi.mock("../../src/rules/commandsOn.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/rules/commandsOn.js")>(), commandsRefusal: () => null }));
vi.mock("../../src/rules/toolSwitch.js", () => ({ closedByCompany: () => false }));
vi.mock("../../src/fleet/paths.js", () => ({ agentExists: () => true, normalizeAgentId: (name: string) => name }));
vi.mock("../../src/governor/agentRules.js", () => ({ readAgentRules: () => ({ state: "none" }) }));
vi.mock("../../src/toolhub/openFolders.js", () => ({ closedFolder: () => null }));
vi.mock("../../src/sandbox/localPorts.js", () => ({ amcPorts: () => [3456] }));
vi.mock("../../src/sandbox/egress/reachedList.js", () => ({ reachedList: () => ({ checked: true, sites: [] }) }));
vi.mock("../../src/residency/checkEgress.js", () => ({ networkToolRefused: fixture.refused }));
vi.mock("../../src/managed/managedFloor.js", () => ({ managedShellEgressHosts: (_: unknown, sites: string[]) => sites.filter(site => site !== "closed.org") }));
ownHome();
const base = { tools: { version: 2, allowedTools: [{ name: "bash", actionClass: "WRITE_HIGH", nativeSandbox: {} }] } } as unknown as ToolsConfig;
const off = { tools: { ...base.tools, allowedTools: [] } };
function apply(list: ToolsConfig, edit: ListEdit) {
  const doc = YAML.parseDocument(YAML.stringify(list));
  const result = edit(doc, list) as ToolsConfig;
  expect(YAML.parse(doc.toString())).toEqual(result);
  return result;
}

test("server rules require the local Mac fence and never open AMC's own port", () => {
  const edit = (on: boolean, port?: number) => editCommandServers(at.project, { on, port }, "darwin");
  expect(() => fenceOf(off)).toThrow(/off/);
  expect(() => editCommandServers(at.project, { on: true }, "linux")).toThrow(/Mac/);
  expect(() => edit(true, 65536)).toThrow(/65535/);
  expect(() => apply(base, edit(true, 9000))).toThrow(/First/);
  const open = apply(base, edit(true));
  expect(open.tools.version).toBe(4);
  expect(() => apply(open, edit(true, 3456))).toThrow(/own ports/);
  const ports = apply(apply(open, edit(true, 9000)), edit(true, 5000));
  fixture.signed.mockReturnValue({ config: ports, signatureValid: true });
  expect(serversNow(at.project).reach).toEqual([5000, 9000]);
  expect(() => apply(ports, edit(true, 5000))).toThrow(/already/);
  expect(commandServersView(apply(ports, edit(false, 9000)), "darwin")).toEqual({ on: true, reach: [5000], refusal: null });
  expect(commandServersView(apply(ports, edit(false)), "linux").on).toBe(false);
});

test("the fence describes time, process and file protections separately", () => {
  const root = at.project, numbers = { usual: 1, longest: 7, programs: 17 };
  expect(() => editFenceLimits(root, { numbers: { ...numbers, usual: 9 } })).toThrow(/higher/);
  expect(() => editFenceLimits(root, { home: "open" }, "linux")).toThrow(/Linux/);
  const timed = apply(base, editFenceLimits(root, { numbers }));
  const closed = apply(timed, editFenceLimits(root, { home: "closed" }, "darwin"));
  const web = apply(closed, editFenceLimits(root, { afterWeb: { asks: false, closes: true } }));
  const guarded = apply(web, editKeysInFiles(true));
  expect(fenceLimitsView(guarded, "darwin")).toEqual({ names: [], numbers, home: "closed", afterWeb: { asks: false, closes: true }, keys: "refused" });
  expect(fenceLimitsView(off).numbers).toBeNull();
  expect(keysChange(web, guarded)[0]).toContain("refuses");
  expect(keysChange(guarded, apply(guarded, editKeysInFiles(false)))[0]).toContain("password");
  const old = base.tools.allowedTools[0]!, next = guarded.tools.allowedTools[0]!;
  expect(fenceChange(old, next).join(" ")).toMatch(/home folder.*7 minutes.*17 programs/);
  expect(fenceExtras(fenceOf(guarded).fence)).toContain("no web site");
  expect(fenceWeaker("maxProcesses", old, next)).toContain("17 programs");
  expect(fenceWeaker("times", old, next)).not.toContain("programs");
  expect(fenceWeaker("homeReading", next, old)).toContain("again");
});

test("Git commands need the parent repository only below its root", () => {
  fixture.signed.mockReturnValue({ config: base, signatureValid: true });
  const repo = join(at.project, "repo"), child = join(repo, "app"), link = join(at.project, "linked");
  mkdirSync(child, { recursive: true });
  mkdirSync(join(repo, ".git"));
  symlinkSync(repo, link, "junction");

  expect(gitBeginsAbove(at.project, "git status")).toBe(false);
  expect(gitBeginsAbove(repo, "git status")).toBe(false);
  expect(gitBeginsAbove(child, "git status")).toBe(true);
  expect(gitBeginsAbove(child, "git diff --no-index a b")).toBe(false);
  for (const command of ["git diff", "git diff --no-indexx a", "git diff --no-index a b && git status"]) {
    expect(gitBeginsAbove(child, command), command).toBe(true);
  }
  expect(gitBeginsAbove(join(link, "app"), "git status")).toBe(true);
  for (const command of ["echo git status", "git init && git status", "git clone local copy && git status"]) {
    expect(gitBeginsAbove(child, command)).toBe(false);
  }
  fixture.signed.mockReturnValueOnce({ config: base, signatureValid: false });
  expect(gitBeginsAbove(child, "git status")).toBe(false);

  writeFileSync(join(child, ".git"), "gitdir: ../.git/worktrees/app\n");
  expect(gitBeginsAbove(child, "git status")).toBe(false);
  const nested = join(child, "src");
  mkdirSync(nested);
  expect(gitBeginsAbove(nested, "git status")).toBe(true);
});

test("package sites are grouped and custom ports stay explicit", () => {
  const root = at.project;
  fixture.signed.mockReturnValue({ config: base, signatureValid: true });
  expect(closedSetFor(root, "npm install")).toMatchObject({ id: "npm" });
  expect(closedSetFor(root, "echo hello")).toBeNull();
  const sites = pickedSites(["NPM", "example.org:443", ".docs.org:8443"]);
  const list = apply(base, editCommandSites(root, { ...sites, on: true }));
  fixture.signed.mockReturnValue({ config: list, signatureValid: true });
  expect(aboutSites(base, list)).toContain("package");
  expect(closedSetFor(root, "npm install")).toBeNull();
  expect(commandSitesView(root, list).own).toEqual(["example.org", ".docs.org:8443"]);
  const block = { site: "elsewhere.org", port: 443, stopped: 1, by: "command" as const, letThrough: 0, firstAt: 1, lastAt: 2, what: "fetch" };
  const wanted = wantedSites(root, [block, block, { ...block, site: "example.org" }, { ...block, site: "page.org", by: "web-tool" }]);
  expect(wanted).toEqual(["elsewhere.org"]);
  const refused = [".example.org", "*.example.org", "intranet.local", "127.0.0.1", "other.example:8443", "elsewhere.org\n", ""];
  expect(wantedSites(root, refused.map(site => ({ ...block, site })))).toEqual([]);
  expect(wantedSites(root, [0, 1.5, 65536].map(port => ({ ...block, port })))).toEqual([]);
  expect(wantedSites(root, [{ ...block, port: 8443 }])).toEqual(["elsewhere.org:8443"]);
  expect(siteLines({ ...sitesNow(root), wanted }).join(" ")).toMatch(/registry.npmjs.org.*example.org.*elsewhere.org/);
  expect(fenceOf(apply(list, editCommandSites(root, { on: false, ...sites }))).fence.egress).toBeUndefined();
  for (const name of ["*", ".com", "closed.org", "example.org:0"]) expect(() => apply(base, editCommandSites(root, { on: true, names: [name] }))).toThrow();
});

test("a missing signature never looks like commands turned off and web access respects the chat", async () => {
  const here = at.project, page = "https://example.org/read";
  fixture.signed.mockReturnValueOnce({ signatureValid: false, config: off }).mockReturnValueOnce({ signatureValid: true, config: off });
  expect(commandsOff(here)).toBe(false);
  expect(commandsOff(here)).toBe(true);
  fixture.signed.mockReturnValue({ signatureValid: true, config: { tools: { allowedTools: [{ name: "web_fetch", allow: { hostAllowlist: ["example.org"] } }] } } });
  expect(await staysClosed(here, { page }, false)).toContain("began without");
  expect(await staysClosed(here, { page }, true)).toContain("open already");
  expect(await staysClosed(here, { page: "bad" }, true)).toContain("whole address");
  expect(await staysClosed(here, { page: "https://me@example.org" }, true)).toContain("password");
  fixture.plan.mockReturnValueOnce({ runtimePolicy: { toolPipeline: { toolsConfigSha256: "a".repeat(64) } } });
  expect(await staysClosed(here, { command: "pwd" }, false)).toContain("signed plan");
  expect(fixture.plan).toHaveBeenCalledWith(here);
  expect(await staysClosed(here, {}, false)).toBeNull();
});

test("additional folders are read-only and permissions belong to the named agent", () => {
  const edit = (agent: string, on = true, path = at.home) => editFolders(at.project, { path, agent, on });
  expect(() => apply(base, edit("desk", true, "relative"))).toThrow(/whole path/);
  expect(() => apply(base, edit(""))).toThrow(/no agent/);
  const first = apply(base, edit("desk")), both = apply(first, edit("second"));
  expect(() => apply(first, edit("desk"))).toThrow(/already/);
  expect(foldersView(at.project, both).open.map(row => row.agent)).toEqual(["desk", "second"]);
  const one = first.tools.allowedTools.at(-1), two = both.tools.allowedTools.at(-1);
  expect(folderChange(one, two)[0]).toContain("second may read");
  expect(folderWeaker(one, two)).toContain("keys stay closed");
  expect(folderChange(two, one)[0]).toContain("second can no longer");
  expect(apply(apply(both, edit("second", false)), edit("desk", false)).tools.allowedTools).toEqual(base.tools.allowedTools);
});

test("checks sort by layer and edits preserve identity, time limits and watch notices", () => {
  const change = (list: ToolsConfig, edit: Parameters<typeof editMyChecks>[1]) => apply(list, editMyChecks(at.project, edit));
  expect(findChecks(at.project)).toMatchObject({ found: [{ command: "npm test", script: "vitest" }], refused: ["build"] });
  const testRun = { command: "npm test", title: "Suite" };
  const list = change(base, { keep: [testRun, { command: "lint", kind: "static", minutes: 1 }] });
  expect(myChecksView(base).tells).toBe(false);
  expect(myChecksView(list).tells).toBe(true);
  expect(myChecksView(list).checks.map(check => check.command)).toEqual(["lint", "npm test"]);
  expect(checkChange(base, list).join(" ")).toMatch(/looks at the text.*1 minute.*runs the tests.*2 minutes/);
  expect(aboutChecks(base, list)).toContain("same rules");
  const edited = change(list, { instead: "test", keep: [{ ...testRun, minutes: 3, fix: "Read output" }] });
  expect(myChecksView(edited).checks[1]).toMatchObject({ id: "test", seconds: 180 });
  expect(checkWeaker("tools: afterEdits.checks", list, edited)).toContain("Read output");
  const watch = change(change(edited, { before: true }), { watch: { name: "./src", on: true } });
  expect(myChecksView(watch)).toMatchObject({ watch: ["src"], before: true });
  expect(checkWeaker("tools: afterEdits.watch", watch, list)).toContain("src");
  expect(checkWeaker("tools: afterEdits.baseline", watch, list)).toContain("before the first");
  expect(myChecksView(change(watch, { tests: true })).watch).toContain("tests/**");
  expect(myChecksView(change(watch, { tests: false })).watch).toEqual([]);
  expect(() => change(list, { watch: { name: "../outside", on: true } })).toThrow(/inside/);
  expect(() => change(list, { keep: [testRun] })).toThrow(/already/);
  expect(() => change(off, { keep: [testRun] })).toThrow(/off/);
  expect(change(change(list, { remove: "lint" }), { remove: "test" })).toEqual(base);
});

test("the name limit and duplicate checks keep the signed selection intact", () => {
  const edit = (name: string, on = true) => editFenceLimits(at.project, { name, on });
  const named = apply(base, edit("PROJECT_VALUE"));
  expect(fenceLimitsView(named).names).toEqual([{ name: "PROJECT_VALUE", set: false }]);
  expect(() => apply(named, edit("PROJECT_VALUE"))).toThrow("already");
  expect(() => apply(named, edit("OTHER_VALUE", false))).toThrow("do not get");
  expect(() => edit("NODE_OPTIONS")).toThrow("changes how programs start");
  const full = Array.from({ length: 31 }, (_, i) => "ITEM_" + i).reduce((list, name) => apply(list, edit(name)), named);
  expect(() => apply(full, edit("ANOTHER"))).toThrow("32 names at most");
  expect(fenceLimitsView(apply(named, edit("PROJECT_VALUE", false))).names).toEqual([]);
});
