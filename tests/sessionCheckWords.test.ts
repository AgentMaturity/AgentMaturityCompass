import { mkdirSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { otherSessionOpen, targetSessionOpen } from "../src/agent/runReport.js";
import { registerSessionCheckCommand } from "../src/cli-session-check-command.js";
import {
  registerSessionChangesCommand,
  registerSessionChecksCommand,
  registerSessionCommitCommand
} from "../src/cli-session-changes-command.js";
import { sayKeptToPlan } from "../src/cli-session-plan-command.js";
import { projectsOfChats } from "../src/session/chatProjects.js";

const io = vi.hoisted(() => ({
  report: vi.fn(),
  pin: vi.fn(),
  vault: vi.fn(),
  list: vi.fn(),
  kept: vi.fn(),
  changes: vi.fn(),
  git: vi.fn(),
  check: vi.fn(),
  commit: vi.fn(),
  latest: vi.fn()
}));
vi.mock(import("../src/agent/runReport.js"), async original => ({
  ...await original(),
  verifyAgentRun: io.report
}));
vi.mock("../src/cli-session-list-commands.js", () => ({ openVaultForChats: vi.fn(), readChats: io.list, recordNamed: (_workspace: string, typed: string) => typed }));
vi.mock("../src/fleet/paths.js", () => ({ resolveAgentId: () => "agent" }));
vi.mock("../src/session/chatRows.js", async original => ({
  ...await original<object>(),
  LOCKED: "locked",
  assertChatPerson: vi.fn(),
  chatBy: (rows: unknown[]) => rows[0],
  listChats: io.list
}));
vi.mock("../src/session/ledgerHeadAnchor.js", () => ({ anchorNeedsPerson: () => false }));
vi.mock("../src/session/sessionSealVerification.js", () => ({
  captureSessionSealStatus: (_: string, _id: string, work: () => unknown) => ({ result: work() })
}));
vi.mock("../src/trust/monitorPin.js", () => ({ monitorPinStatus: io.pin }));
vi.mock("../src/vault/passphraseFile.js", () => ({ vaultPassphraseFromEnv: () => null }));
vi.mock("../src/vault/vault.js", () => ({ vaultExists: () => true, vaultStatus: io.vault }));
vi.mock("../src/studio/keptToPlan.js", () => ({ KEPT_NOTES: ["read the record"], keptLine: () => "Compared", sessionKeptToPlan: io.kept }));
vi.mock("../src/studio/nativeTaskDescriptors.js", () => ({
  NativeTaskDescriptors: class {
    scan() {
      return [];
    }
  }
}));
vi.mock("../src/studio/nativeTaskDelete.js", () => ({
  earlierParts: (_: unknown, n: number) => (n === 1 ? [{ sessionId: "early" }] : [])
}));
vi.mock("../src/session/latestSession.js", () => ({ summarizeNativeSessions: io.latest }));
vi.mock("../src/session/sessionRewindChangesView.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/session/sessionRewindChangesView.js")>(), changesView: () => ["shown"], allFiles: () => ["open file"] }));
vi.mock("../src/session/sessionRewindChanges.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/session/sessionRewindChanges.js")>(), sessionChanges: io.changes }));
vi.mock("../src/toolhub/gitChanges.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/toolhub/gitChanges.js")>(), openGitChanges: io.git }));
vi.mock("../src/setup/chat-commands/checks.js", () => ({ checksInTerminal: io.check }));
vi.mock("../src/setup/chat-commands/commit.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/setup/chat-commands/commit.js")>(), commitInTerminal: io.commit }));
vi.mock("../src/setup/codingAdoption.js", () => ({ readTypedLine: () => null }));
const exit = process.exitCode;
const good = {
  sessionId: "c",
  ledgerOk: true,
  scope: "complete-ledger",
  unfinalizedSessions: [],
  integrityOk: true,
  trustRoot: { anchored: true },
  headAnchor: { checked: true },
  unsignedRowIds: [],
  sessionChainErrors: [],
  ledgerErrors: [],
  requests: []
};
let workspace: string;
beforeEach(() => {
  vi.clearAllMocks();
  workspace = mkdtempSync(join(process.env.AMC_HOME!, "session-"));
  mkdirSync(join(workspace, ".amc", "jsonl"), { recursive: true });
  vi.spyOn(process, "cwd").mockReturnValue(workspace);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  io.report.mockReturnValue(good);
  io.pin.mockReturnValue({ admission: "not-pinned" });
  io.vault.mockReturnValue({ unlocked: true });
  io.list.mockReturnValue({ rows: [{ sessionId: "c", number: "c", name: "Notes" }], history: { events: [] } });
  io.latest.mockReturnValue([{ agentId: "agent", source: "native", sessionId: "c" }]);
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = exit;
});
async function run(...args: string[]): Promise<string> {
  const cmd = new Command();
  registerSessionCheckCommand(cmd);
  registerSessionChangesCommand(cmd);
  registerSessionChecksCommand(cmd);
  registerSessionCommitCommand(cmd);
  const out = vi.mocked(console.log).mockClear(),
    err = vi.mocked(console.error).mockClear();
  await cmd.parseAsync(args, { from: "user" });
  return [...out.mock.calls, ...err.mock.calls].flat().join(" ").replace(/\s+/g, " ");
}

test("check qualifies a confirmed record and reports other unfinished sessions", async () => {
  io.report.mockReturnValue({ ...good, integrityOk: false, sessionChainErrors: [otherSessionOpen("second")], unfinalizedSessions: ["second"] });
  expect(await run("check")).toMatch(/Notes.*whole.*confirmed.*waits for chat second.*whether an answer is right/);
  expect(process.exitCode).toBe(0);
  io.report.mockReturnValue({ ...good, headAnchor: null });
  expect(await run("check", "c")).toContain("newest entries");
  expect(process.exitCode).toBe(0);
});

test.each([
  [{ integrityOk: false, unsignedRowIds: ["a"] }, "entry has no signature", 1],
  [{ integrityOk: false, requests: [{ status: "mismatch", detail: "changed request" }] }, "A question to the AI cannot be read back from the record.", 1],
  [{ trustRoot: { anchored: false }, unanchoredErasureRecords: ["a"] }, "who deleted", 1],
  [{ ok: false, status: "restored-after-erasure", restoredAfterErasure: ["a"] }, "there again", 3],
  [{ integrityOk: false, requests: [{ status: "payload-pruned" }] }, "were deleted", 1],
  [{ payloadsNotEvaluated: ["x"] }, "Type the command in a terminal, where AMC asks for the passphrase", 3],
  [{ trustRoot: { anchored: false } }, "Half checked", 1],
  [{ status: "verified-with-quarantine", quarantinedSessions: ["second"], scope: "ledger-with-quarantined-sessions" }, "set them aside", 3],
  [{ integrityOk: false }, "Do not rely", 1],
  [{ integrityOk: false, sessionChainErrors: [targetSessionOpen("c")] }, "the chat “Notes” is still open or broke off", 1]
] as const)("check reports %s without a success exit", async (over, expected, code) => {
  io.report.mockReturnValue({ ...good, ...over });
  expect(await run("check")).toContain(expected);
  expect(process.exitCode).toBe(code);
});

test("a unique review prefix selects the review record and a pending chat has nothing to check", async () => {
  io.list.mockReturnValue({
    rows: [{ name: "Pending", number: "pending", sessionId: null }],
    history: { events: [{ event_type: "session/open", session_id: "abcdef1234", meta_json: '{"casebookId":"eval-judge:change-review"}' }] }
  });
  expect(await run("check", "abcdef12")).toContain("the review");
  expect(process.exitCode).toBe(0);
  expect(io.report).toHaveBeenCalledWith(workspace, "abcdef1234", expect.anything(), expect.anything());
  expect(await run("check", "pending")).toContain("nothing to check");
  expect(process.exitCode).toBe(1);
  expect(io.report).toHaveBeenCalledOnce();
});

test("plan output separates unrelated work, earlier files and commands", () => {
  sayKeptToPlan(workspace, null, false);
  expect(console.log).toHaveBeenCalledWith(expect.stringContaining("no work followed"));
  io.kept.mockReturnValue({ named: ["a"], outside: ["b"], before: ["c"], commands: 2 });
  sayKeptToPlan(workspace, "chat", false);
  expect(vi.mocked(console.log).mock.calls.flat().join(" ")).toMatch(/In the plan: +a Not in the plan: +b Changed before.*c 2 commands/);
  sayKeptToPlan(workspace, "chat", true);
  expect(JSON.parse(String(vi.mocked(console.log).mock.calls.at(-1)?.[0]))).toMatchObject({ sessionId: "chat", plan: true, commands: 2 });
});

test("project attribution follows earlier parts and descendants without replacing explicit choices", () => {
  const child = (id: string, next: string) => ({ session_id: id, meta_json: JSON.stringify({ childSessionId: next }) });
  io.list.mockReturnValue({
    notes: ["locked", "missing", "missing"],
    rows: [
      { sessionId: "first", number: 1, project: "Docs" },
      { sessionId: "other", number: 2, project: null }
    ],
    history: {
      events: [
        child("child", "grandchild"),
        child("early", "child"),
        child("child", "other"),
        child("missing", "ignored"),
        { meta_json: "{}" }
      ]
    }
  });
  const result = projectsOfChats(workspace, ["agent", "agent"]);
  expect(Object.fromEntries(result.bySession)).toEqual({
    first: "Docs",
    other: "no project",
    early: "Docs",
    child: "Docs",
    grandchild: "Docs"
  });
  expect(result.notes).toEqual(["missing"]);
  expect(io.list).toHaveBeenCalledOnce();
});

test("changes checks answer numbers, separates Git scope and selects the newest native chat", async () => {
  expect(await run("changes", "--answer", "0")).toContain("number");
  expect(await run("changes", "c", "--git")).toContain("whole folder");
  io.git.mockResolvedValueOnce({ files: [] }).mockResolvedValue({ files: ["a"], more: true });
  expect(await run("changes", "--git")).toContain("Nothing is open");
  expect(await run("changes", "--git")).toContain("more files");
  io.changes.mockReturnValue({ files: ["a"] });
  expect(JSON.parse(await run("changes", "--answer", "2", "--json"))).toEqual({ files: ["a"] });
  expect(io.changes).toHaveBeenCalledWith(workspace, "c", { answer: 2 });
  io.latest.mockImplementationOnce(() => {
    throw new Error("unreadable");
  });
  expect(await run("changes")).toContain("verify --orphans");
});

test("checks and commit use the chosen chat and display escaped tool messages", async () => {
  io.check.mockImplementation(({ say }: { say: (s: string) => void }) => {
    say("failed\x1b");
    return false;
  });
  expect(await run("checks")).toContain("failed\\u001b");
  expect(process.exitCode).toBe(1);
  io.commit.mockImplementation(async (_: string, view: { say: (s: string) => void; question: (s: string) => Promise<string | null> }) => {
    if ((await view.question("words")) === null) view.say("cancelled");
  });
  expect(await run("commit", "named", "-m", "docs")).toContain("cancelled");
  expect(io.commit).toHaveBeenCalledWith("docs", expect.objectContaining({ sessionId: "named" }));
});

test.each([
  ["Event mine event_hash mismatch", "An entry of this record is not the same as when AMC signed it."],
  ["Event mine session chain mismatch", "An entry of this record is missing, or somebody put one in."],
  ["Event other writer signature invalid", "An entry of another chat is not the same as when AMC signed it: “Garden” (gard)."],
  ["Missing blob file for event unknown", "An entry that belongs to no chat of yours is not the same as when AMC signed it."],
  ["Event mine previous hash mismatch", "AMC cannot tell in which chat."]
])("check explains %s without printing the raw finding", async (finding, words) => {
  io.list.mockReturnValue({ rows: [{ sessionId: "c", name: "Notes", number: "c" }, { sessionId: "g", name: "Garden", number: "garden" }],
    history: { events: [{ id: "mine", session_id: "c" }, { id: "other", session_id: "g" }, { id: "unknown", session_id: "program" }] } });
  io.report.mockReturnValue({ ...good, integrityOk: false, ledgerErrors: [finding] });
  const result = await run("check");
  expect(result).toContain(words);
  expect(result).toContain("amc verify --repair");
  expect(result).not.toContain(finding);
  expect(process.exitCode).toBe(1);
});

test.each([
  ["store-shorter", "short", "The newest entries are gone."],
  ["store-different", "changed", "These are not the entries that this computer saw here before."],
  ["unaccepted-move", "This machine recorded 8; the store now ends at 4: here", "The newest entries are gone."],
  ["unaccepted-move", "This machine recorded 8, but the store holds different evidence at that position: here", "These are not the entries that this computer saw here before."],
  ["unaccepted-move", "missing acceptance", "AMC found something in it that does not fit together."]
])("check distinguishes %s with %s", async (status, finding, words) => {
  io.report.mockReturnValue({ ...good, integrityOk: false, ledgerErrors: [finding], headAnchor: { checked: true, status } });
  const result = await run("check");
  expect(result).toContain(words);
  expect(result.includes("amc session accept-head")).toBe(finding !== "missing acceptance");
  expect(process.exitCode).toBe(1);
});

test.each(["terminal", "browser", "program"])("check explains how to finish a waiting %s chat", async begun => {
  const rows = [{ sessionId: "c", name: "Notes", number: "c" }];
  io.list.mockReturnValue({ rows: begun === "program" ? rows : [...rows, { sessionId: "second", name: "Garden", number: "garden", begun }], history: { events: [] } });
  io.report.mockReturnValue({ ...good, integrityOk: false, trustRoot: { anchored: false }, sessionChainErrors: [otherSessionOpen("second")], unfinalizedSessions: ["second"] });
  const result = await run("check");
  expect(result).toContain(begun === "program" ? "waits for chat second." : "waits for the chat “Garden” (gard).");
  expect(result.includes("amc chat --session second")).toBe(begun === "terminal");
  expect(result.includes("amc down")).toBe(begun !== "terminal");
  expect(process.exitCode).toBe(1);
});

test("closed keys leave the check incomplete without accusing a chat of a change", async () => {
  io.vault.mockReturnValue({ unlocked: false });
  io.report.mockReturnValue({ ...good, integrityOk: false, ledgerErrors: ["Event mine payload authentication failed"] });
  const result = await run("check");
  expect(result).toContain("Not checked to the end: the words of the chats here are locked.");
  expect(result).not.toContain("Do not rely");
  expect(process.exitCode).toBe(1);
});

test.each([false, true])("checking a short form distinguishes locked words from a missing source (open %s)", async unlocked => {
  io.vault.mockReturnValue({ unlocked });
  io.report.mockReturnValue({ ...good, integrityOk: false, sessionChainErrors: ["Short form source has missing payload; measured savings are unavailable"] });
  const result = await run("check");
  expect(result.includes("Not checked to the end: the words of the chats here are locked.")).toBe(!unlocked);
  expect(result.includes("Do not rely")).toBe(unlocked);
  expect(process.exitCode).toBe(1);
});
