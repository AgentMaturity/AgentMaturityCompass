import { mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { registerFoldersCommand } from "../src/cli-folders-command.js";
import { folderState } from "../src/workspaces/knownFolders.js";
import { registerSettingHistoryCommands } from "../src/cli-setting-history-commands.js";
import { registerTakeOutCommands } from "../src/cli-take-out-commands.js";
import { registerEvidenceSummaryCommands } from "../src/cli-evidence-summary-commands.js";
import { createZipArchive } from "../src/evidence/zip.js";
import { registerOldChatsCommands } from "../src/cli-old-chats-commands.js";
import { registerSurfaceCommands } from "../src/cli-surface-commands.js";
import { surfaces } from "../src/setup/chat-commands/surfaces.js";
import type { ChatCommandView } from "../src/setup/chat-commands/command.js";

const io = vi.hoisted(() => ({
  trust: vi.fn(),
  studio: vi.fn(),
  spawn: vi.fn(),
  history: vi.fn(),
  person: vi.fn(),
  zip: vi.fn(),
  days: vi.fn(),
  read: vi.fn(),
  bring: vi.fn(),
  list: vi.fn(),
  del: vi.fn(),
  card: vi.fn(),
  cards: vi.fn(),
  origin: vi.fn(),
  open: vi.fn(),
  operator: vi.fn()
}));
// Use the same terminal escape function without loading the interactive question tool.
vi.mock("../src/tools/builtin/askUserTool.js", () => import("../src/utils/terminalEscape.js"));
vi.mock("../src/security/workspaceTrust.js", () => ({ trustedFolders: io.trust }));
vi.mock("../src/setup/openPrivately.js", () => ({ verifiedStudio: io.studio }));
vi.mock("../src/keys/highWater.js", () => ({ workspaceScope: () => "here" }));
vi.mock("../src/net/companyNetwork.js", () => ({ quietly: () => [] }));
vi.mock("node:child_process", () => ({ spawnSync: io.spawn }));
vi.mock("../src/cli-settings-commands.js", () => ({ wantsJson: (cmd: Command) => cmd.opts().json }));
vi.mock("../src/evidence/settingChanges.js", () => ({ settingHistory: io.history }));
vi.mock("../src/settings/keptSettings.js", () => ({ keptSetting: (name: string) => (name === "known" ? {} : undefined) }));
vi.mock("../src/settings/settingsStore.js", () => ({
  SettingsError: class extends Error {
    constructor(_: string, _code: number, message: string) {
      super(message);
    }
  }
}));
vi.mock("../src/session/chatRows.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/session/chatRows.js")>(), assertChatPerson: vi.fn() }));
vi.mock("../src/you/aboutYouPerson.js", () => ({ terminalPerson: io.person }));
vi.mock("../src/budgets/nativeBudgetUsage.js", () => ({ localDayStart: () => 0 }));
vi.mock("../src/you/takeOut.js", () => ({ takeOut: io.zip }));
vi.mock("../src/evidence/daysPage.js", () => ({ daysPage: () => "<html>summary</html>" }));
vi.mock("../src/evidence/daysSummary.js", () => ({ daysSummary: io.days }));
vi.mock("../src/you/personalFile.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/you/personalFile.js")>(), THIS_COMPUTER: "terminal" }));
vi.mock("../src/console/assets/oldChats/read.js", async importOriginal => {
  const original = await importOriginal<typeof import("../src/console/assets/oldChats/read.js")>();
  return { ...original, readOldChats: io.read.mockImplementation(original.readOldChats) };
});
vi.mock("../src/studio/oldChats.js", () => ({
  bringOldChats: io.bring,
  deleteOldChats: io.del,
  MOST_OLD_CHATS: 100,
  oldChats: io.list,
  oldChat: () => ({
    turns: [
      { who: "you", text: "hello" },
      { who: "ai", text: "reply" }
    ]
  }),
  searchOldChats: () => []
}));
vi.mock("../src/fleet/paths.js", () => ({ resolveAgentId: (_: string, id: string) => id ?? "demo" }));
vi.mock("../src/studio/studioBridge.js", () => ({ runningStudioBridgeBase: io.origin }));
vi.mock("../src/surfaces/surfaceCards.js", () => ({ surfaceCard: io.card, surfaceCards: io.cards }));
vi.mock("../src/vault/operatorContext.js", () => ({ interactiveOperator: io.operator }));
vi.mock("../src/auth/authApi.js", () => ({ usersConfigPath: () => import.meta.filename, listVerifiedUsers: () => ({ users: [{}] }) }));
vi.mock("../src/auth/firstPerson.js", () => ({ firstPerson: () => undefined }));
vi.mock("../src/cli/otherNames.js", async importOriginal => ({ ...await importOriginal<typeof import("../src/cli/otherNames.js")>(), asAmcCalls: (args: string[]) => args }));
vi.mock("../src/utils/openExternalUrl.js", () => ({ openExternalUrl: io.open }));
vi.mock("../src/passport/passportStore.js", () => ({ passportPolicyPath: () => import.meta.filename }));
vi.mock("../src/setup/nativeInteractiveNavigation.js", () => ({ when: () => "today" }));
const exit = process.exitCode;
const card = {
  surface: "score",
  agentId: "demo",
  at: 1,
  says: "Evidence",
  facts: [{ label: "Level", value: "2" }],
  brief: "summary",
  steps: [
    { label: "Show", command: "score show" },
    { label: "Page", page: "score" }
  ]
};
let workspace: string;
beforeEach(() => {
  vi.clearAllMocks();
  workspace = mkdtempSync(join(process.env.AMC_HOME!, "reports-"));
  mkdirSync(join(workspace, ".amc"));
  vi.spyOn(process, "cwd").mockReturnValue(workspace);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  io.person.mockReturnValue("pat");
  io.card.mockResolvedValue(card);
  io.cards.mockResolvedValue([card]);
  io.operator.mockReturnValue({ ok: false });
  io.origin.mockReturnValue("http://localhost");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  process.exitCode = exit;
});
async function run(...args: string[]): Promise<string> {
  const cmd = new Command();
  for (const name of ["me", "evidence", "settings"]) cmd.command(name);
  registerOldChatsCommands(cmd.command("sessions"));
  for (const add of [
    registerFoldersCommand,
    registerSettingHistoryCommands,
    registerTakeOutCommands,
    registerEvidenceSummaryCommands,
    registerSurfaceCommands
  ])
    add(cmd);
  const out = vi.mocked(console.log).mockClear(),
    err = vi.mocked(console.error).mockClear();
  await cmd.parseAsync(args, { from: "user" });
  return [...out.mock.calls, ...err.mock.calls].flat().join("\n");
}

test("folders reports missing, stopped and running workspaces in stable order", async () => {
  io.trust
    .mockReturnValueOnce(null)
    .mockReturnValueOnce([])
    .mockReturnValue([
      { scope: "away", folder: workspace + "/z" },
      { scope: "here", folder: workspace }
    ]);
  expect(await run("folders")).toContain("repair-store");
  expect(await run("folders")).toContain("trust no folder");
  io.studio.mockResolvedValueOnce({ base: "http://localhost" }).mockResolvedValue(null);
  expect(JSON.parse(await run("folders", "--json"))).toMatchObject([
    { number: 1, here: true, address: "http://localhost/console/home" },
    { state: "gone", command: null }
  ]);
  expect(await run("folders")).toMatch(/this folder[\s\S]*not started[\s\S]*not there/);
  const odd = join(workspace, "two\nlines");
  mkdirSync(join(odd, ".amc"), { recursive: true });
  expect(await folderState(odd)).toEqual({ state: "stopped", command: null, address: null });
  expect((await folderState(workspace)).command).toContain(workspace);
});

test("folders open validates the selection and leaves credentials and ports behind", async () => {
  io.trust.mockReturnValue([
    { folder: workspace, scope: "here" },
    { folder: workspace + "/z", scope: "away" }
  ]);
  expect(await run("folders", "open", "0")).toContain("no folder");
  expect(await run("folders", "open", "2")).toContain("not there");
  expect(io.spawn).not.toHaveBeenCalled();
  vi.stubEnv("AMC_STUDIO_PORT", "1234");
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "fixture");
  io.spawn.mockReturnValue({ status: 3 });
  await run("folders", "open", "1");
  const opts = io.spawn.mock.calls[0]?.[2] as { cwd: string; env: NodeJS.ProcessEnv };
  expect(opts.cwd).toBe(workspace);
  expect(opts.env.AMC_STUDIO_PORT).toBeUndefined();
  expect(opts.env.AMC_VAULT_PASSPHRASE).toBeUndefined();
  expect(process.exitCode).toBe(3);
});

test("history identifies weaker choices and excludes unreadable records", async () => {
  io.history.mockReturnValue({
    changes: [{ id: "mode", title: "Mode", from: "ask", to: "allow", weaker: true, at: 0, through: "terminal", record: "r1" }],
    unread: 1
  });
  expect(await run("settings", "history")).toMatch(/less strict[\s\S]*terminal.*r1[\s\S]*1 record does not pass/);
  expect(JSON.parse(await run("settings", "history", "mode", "--json"))).toMatchObject({ changes: [{ id: "mode" }], unread: 1 });
  expect(await run("settings", "history", "known")).toContain("Nobody changed");
  expect(await run("settings", "history", "unknown")).toContain("no setting");
});

test("evidence summaries default to the last requested day and never replace a file", async () => {
  const file = join(workspace, "report.html");
  io.days.mockReturnValue({ count: 4 });
  expect(JSON.parse(await run("evidence", "summary", "--json", "--to", "2026-12-01"))).toEqual({ count: 4 });
  expect(io.days).toHaveBeenCalledWith(workspace, "2026-12-01", "2026-12-01");
  expect(await run("evidence", "summary", "--out", file)).toContain("no words of chats");
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(await run("evidence", "summary", "--out", file)).toContain("already");
});

test("personal export needs a known person and warns about readable and omitted data", async () => {
  const path = join(workspace, "me.zip");
  io.person.mockReturnValueOnce(null);
  expect(await run("me", "save", path)).toContain("user verify");
  expect(io.zip).not.toHaveBeenCalled();
  io.zip.mockResolvedValue({ zip: Buffer.from("fixture"), chats: 1, lines: 2, settings: 0, left: ["unreadable"] });
  expect(await run("me", "save", path)).toMatch(/1 chat, 2 sentences.*0 settings.*not locked[\s\S]*unreadable/);
  expect(readFileSync(path, "utf8")).toBe("fixture");
  expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(await run("me", "save", path)).toContain("already");
  expect(io.zip).toHaveBeenCalledTimes(1);
});

test("old chat imports ignore links, merge duplicates and label the result as external", async () => {
  const row = {
    id: "12345678abc",
    source: "one",
    program: "pi",
    at: 1,
    folder: "work",
    title: "Notes",
    turns: [{ who: "you", text: "hello" }]
  };
  expect(await run("sessions", "bring", workspace, "--yes")).toContain("no chat");
  for (const name of ["one.json", "two.jsonl", "skip.txt"]) writeFileSync(join(workspace, name), "fixture");
  symlinkSync("one.json", join(workspace, "link.json"));
  io.read.mockReturnValue([row, { ...row, source: "two", at: 2 }]);
  expect(await run("sessions", "bring", workspace, "--yes")).toContain("2 chats came over");
  expect(io.read).toHaveBeenCalledTimes(2);
  expect(io.bring).toHaveBeenCalledWith("pat", [expect.objectContaining({ source: "two" }), row], { workspace });
  io.list.mockReturnValue({ chats: [{ ...row, turns: 2, cut: true }], problem: null });
  expect(await run("sessions", "brought")).toContain("12345678  Notes");
  expect(await run("sessions", "brought", "12345678")).toMatch(/did not record[\s\S]*too long[\s\S]*hello[\s\S]*reply/);
  expect(await run("sessions", "brought", "absent")).toContain("No old chat");
  expect(await run("sessions", "brought", "wrong", "--delete")).toContain("Name one");
  expect(io.del).not.toHaveBeenCalled();
});

test("look limits non-interactive output to counts and prints available next steps", async () => {
  expect(await run("look")).toContain("amc look score");
  expect(io.cards).toHaveBeenCalledWith({ workspace, agentId: "demo", sees: "counts" });
  io.operator.mockReturnValue({ ok: true });
  expect(JSON.parse(await run("look", "score", "--agent", "agent", "--json"))).toEqual(card);
  expect(io.card).toHaveBeenCalledWith("score", { workspace, agentId: "agent", sees: "all" });
  expect(await run("look", "score")).toMatch(/Level.*2[\s\S]*amc score show[\s\S]*localhost\/console\/score/);
  await expect(run("look", "unknown")).rejects.toThrow("no card");
});

test("chat cards send counts to the AI, run simple steps and reserve interactive steps for a terminal", async () => {
  const lines: string[] = [],
    log = (s: string): void => {
      lines.push(s);
    };
  const pick = vi.fn(),
    amc = vi.fn(),
    question = vi.fn();
  const chat = { workspace, agentId: "demo", provider: "stub", model: null, switches: () => [], pick, amc, question, say: log, log } as unknown as ChatCommandView;
  const score = surfaces.find((one) => one.name === "score")!;
  pick.mockResolvedValueOnce("score").mockResolvedValueOnce("ask");
  question.mockResolvedValue("/why");
  expect(await surfaces[0]!.run("", chat)).toContain("My question: /why");
  expect(io.card).toHaveBeenLastCalledWith("score", { workspace, agentId: "demo", sees: "counts" });
  pick
    .mockResolvedValueOnce({ command: "vault unlock" })
    .mockResolvedValueOnce({ command: "score show" })
    .mockResolvedValueOnce({ page: "score" });
  await score.run("", chat);
  expect(lines.at(-1)).toContain("amc vault unlock");
  expect(amc).not.toHaveBeenCalled();
  amc.mockResolvedValue({ code: 1, stdout: "\x1b[31mfailed" });
  await score.run("", chat);
  expect(amc).toHaveBeenCalledWith(["score", "show"]);
  expect(lines).toContain("failed");
  await score.run("", chat);
  expect(io.open).toHaveBeenCalledWith("http://localhost/console/score");
  pick.mockResolvedValueOnce({ command: "chat" }).mockResolvedValueOnce({ command: "score show" });
  await score.run("", chat);
  expect(lines.at(-1)).toContain("in a chat already");
  amc.mockResolvedValueOnce({ code: 1, stdout: "partial", cancelRequested: true });
  await score.run("", chat);
  expect(lines.at(-1)).toBe("Stopped.");
  expect(lines).not.toContain("partial");
  io.origin.mockReturnValue(null);
  pick.mockResolvedValueOnce({ page: "score" });
  question.mockResolvedValueOnce("n");
  await score.run("", chat);
  expect(lines.at(-1)).toBe("Nothing was started.");
  expect(io.open).toHaveBeenCalledOnce();
});

test.each(["a ZIP", "a folder"])("sessions bring reads Claude chats from %s", async kind => {
  const text = JSON.stringify([{ uuid: "letter", name: "Letters", chat_messages: [{ sender: "human", text: "Hello" }] }]);
  const file = join(workspace, "x.zip");
  writeFileSync(file, createZipArchive([{ path: "conversations.json", bytes: Buffer.from(text) }]));
  const { readOldChats } = await vi.importActual<typeof import("../src/console/assets/oldChats/read.js")>("../src/console/assets/oldChats/read.js");
  io.read.mockImplementationOnce(readOldChats);
  if (kind === "a folder") writeFileSync(join(workspace, "unfinished.zip"), "partial");
  const out = await run("sessions", "bring", kind === "a folder" ? workspace : file, "--yes");
  if (kind === "a folder") expect(out).toContain("unfinished.zip: AMC cannot open this ZIP file");
  expect(out).toContain("Letters · Claude");
  expect(out).toContain("1 chat came over");
  expect(io.bring).toHaveBeenCalledWith("pat", [expect.objectContaining({ source: "letter", turns: [{ who: "you", text: "Hello" }] })], { workspace });
});

async function chooseStep(surface: string, step: { command?: string; page?: string; run?: string }, facts: { label: string; value: string }[] = [], stdout = "Details") {
  const lines: string[] = [], say = (line: string): void => { lines.push(line); };
  const amc = vi.fn().mockResolvedValue({ code: 0, stdout, cancelRequested: false });
  const rules = vi.fn(), pick = vi.fn().mockResolvedValueOnce(step).mockResolvedValue(null);
  const chat = { workspace, agentId: "demo", provider: "stub", model: null, switches: () => [], say, log: say, pick, amc,
    own: { commands: [{ name: "rules", run: rules }] } } as unknown as ChatCommandView;
  io.card.mockResolvedValue({ ...card, surface, steps: [step], facts });
  await surfaces.find(one => one.name === surface)!.run("", chat);
  return { words: lines.join("\n"), amc, rules };
}

test("Vault lists what leaves the computer in this chat and keeps passphrase questions at the terminal", async () => {
  const list = await chooseStep("vault", { command: "leaves" }, [], "Details\n".repeat(40) + "Other programs");
  expect(list.amc).toHaveBeenCalledWith(["leaves"]);
  expect(list.words).toMatch(/Details[\s\S]*Other programs/);
  const open = await chooseStep("vault", { command: "vault unlock" });
  expect(open.amc).not.toHaveBeenCalled();
  expect(open.words).toContain("amc vault unlock");
  expect((await chooseStep("fleet", { command: "approvals --watch" })).amc).not.toHaveBeenCalled();
});

test("Score gives the checked question with no record and leaves key confirmation to the person", async () => {
  const assessment = await import("../src/studio/agentAssessment.js");
  const read = vi.spyOn(assessment, "agentAssessmentStatus");
  const step = { page: "./score?agent=demo" };
  read.mockReturnValueOnce({ latest: { coverage: { matched: 1, total: 3, gap: { title: "Who approved it?" } } } } as ReturnType<typeof read>);
  expect((await chooseStep("score", step)).words).toMatch(/1 of 3.*\n.*Who approved it\?/);
  expect(read).toHaveBeenCalledWith(workspace, "demo");
  read.mockReturnValueOnce({ state: "untrusted", agentId: "demo", comparison: null, latest: null });
  expect((await chooseStep("score", step)).words).toContain("measure again");
  const confirm = await chooseStep("score", { command: "trust pin-monitor" });
  expect(confirm.amc).not.toHaveBeenCalled();
  expect(confirm.words).toMatch(/compare[\s\S]*amc trust pin-monitor/i);
  expect(confirm.words).toContain("number saved outside this folder");
  expect(confirm.words).toContain("ask the owner");
  expect(confirm.words).toContain("AMC accepts only records signed with this key");
});

test("Enforce uses the rules of this chat and Shield points to its AI chooser", async () => {
  const show = await chooseStep("enforce", { command: "rules show" });
  expect(show.rules).toHaveBeenCalledWith("", expect.objectContaining({ agentId: "demo" }));
  expect(show.amc).not.toHaveBeenCalled();
  const choose = await chooseStep("shield", { command: "assurance run --agent demo --pack security-starter --ai <company/name>" });
  expect(choose.words).toMatch(/\/model.*\/shield/);
  expect(choose.amc).not.toHaveBeenCalled();
});

test("A4 explains how to start the plan and opens the new agent page", async () => {
  const { words, amc } = await chooseStep("a4", { page: "./a4?new=1", command: "a4 guide" });
  expect(words).toMatch(/job.*plan/);
  expect(io.open).toHaveBeenCalledWith("http://localhost/console/a4?new=1");
  expect(amc).not.toHaveBeenCalled();
});

test("a passport made in the folder points to the saved file without opening a page", async () => {
  const step = { page: "./passport", run: "passport-file" };
  const saved = await chooseStep("passport", step, [{ label: "The file in this folder", value: "demo.amcpass" }]);
  expect(saved.words).toMatch(/already saved.*demo\.amcpass/);
  expect(saved.words).toContain(".sigstore.json");
  expect(io.open).not.toHaveBeenCalled();
  await chooseStep("passport", step);
  expect(io.open).toHaveBeenCalledWith("http://localhost/console/passport");
});

test("Fleet shows each agent's name and last activity and Watch offers the chat commands", async () => {
  const inventory = await import("../src/fleet/inventory.js");
  const read = vi.spyOn(inventory, "buildFleetInventory");
  read.mockResolvedValueOnce({ lastSeenKnown: true, agents: [
    { agentName: "Desk", agentId: "desk", lastSeenTs: 1 }, { agentName: null, agentId: "study", lastSeenTs: null }
  ] } as unknown as Awaited<ReturnType<typeof read>>);
  const fleet = await chooseStep("fleet", { command: "fleet status --inventory" });
  expect(fleet.words).toMatch(/Desk.*today[\s\S]*study.*no work/i);
  const history = await chooseStep("watch", { command: "sessions list --chats --agent demo" });
  expect(history.amc).toHaveBeenCalledWith(["sessions", "list", "--chats", "--agent", "demo"]);
  expect(history.words).toMatch(/Details[\s\S]*\/resume.*\/recap/);
});

test("Comply names failed and unanswered points separately without writing a report", async () => {
  const engine = await import("../src/compliance/complianceEngine.js");
  const read = vi.spyOn(engine, "generateComplianceReport");
  const step = { command: "compliance report --agent demo --framework EU_AI_ACT" };
  read.mockReturnValueOnce({ configTrusted: true, categories: [{ category: "Risk management", status: "MISSING" },
    { category: "Human oversight", status: "NOT_EVALUATED" }] } as ReturnType<typeof read>);
  const result = await chooseStep("comply", step);
  expect(result.amc).not.toHaveBeenCalled();
  expect(read).toHaveBeenCalledWith({ workspace, agentId: "demo", window: "30d", framework: "EU_AI_ACT" });
  expect(result.words).toMatch(/Failed.*Risk management[\s\S]*Not checked.*Human oversight/);
  read.mockReturnValueOnce({ configTrusted: false } as ReturnType<typeof read>);
  expect((await chooseStep("comply", step)).words).toContain("cannot check the list");
});
