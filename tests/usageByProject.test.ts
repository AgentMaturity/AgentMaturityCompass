/** `amc session project` and `amc usage --by project`: what a person's projects cost, and nothing about the chats of others. */
import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { registerSessionListCommands } from "../src/cli-session-list-commands.js";
import { registerUsageCommand } from "../src/cli-usage-commands.js";
import { NO_PROJECT, projectsOfChats } from "../src/session/chatProjects.js";
import { NativeTaskDescriptors, nativeTaskId, type NativeTaskDescriptor } from "../src/studio/nativeTaskDescriptors.js";
import { chatMarks, markChats } from "../src/studio/nativeTaskLocalData.js";
import { sha256Hex } from "../src/utils/hash.js";
import { THIS_COMPUTER } from "../src/you/personalFile.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { account, at, COMPUTER_ACCOUNT } from "./helpers/keptChats.js";
import { removeWorkspace, runPlainStubSession, stubWorkspace } from "./observability/helpers/stubSessionWorkspace.js";

vi.setConfig({ testTimeout: 120_000 });
const cwd = process.cwd();
beforeEach(() => {
  clearAgentMarkersForTest();
  at.home = realpathSync(mkdtempSync(join(tmpdir(), "amc-project-home-")));
  vi.stubEnv("AMC_HOME", at.home);
  at.folder = stubWorkspace("amc-project-");
  process.chdir(at.folder);
});
afterEach(() => { process.chdir(cwd); process.exitCode = undefined; vi.restoreAllMocks(); vi.unstubAllEnvs(); for (const folder of [at.folder, at.home]) removeWorkspace(folder); });

async function amc(...args: string[]): Promise<string> {
  const said: string[] = [], keep = (...line: unknown[]): void => { said.push(line.join(" ")); };
  vi.spyOn(console, "log").mockImplementation(keep); vi.spyOn(console, "error").mockImplementation(keep);
  const program = new Command().exitOverride();
  registerSessionListCommands(program.command("session")); registerUsageCommand(program);
  await program.parseAsync(args, { from: "user" });
  return said.join("\n");
}
type Report = { buckets: { key: string; requests: number }[]; totals: { requests: number }; ownChats: { notes: string[]; otherRequests: number } };
const byProject = async () => JSON.parse(await amc("usage", "--by", "project", "--json")) as Report;
const sums = ({ buckets }: Report) => Object.fromEntries(buckets.map(({ key, requests }) => [key, requests]));
/** Makes a finished record a chat of the browser, as Studio writes it. */
function ofBrowser(userId: string, sessionId: string, more: Partial<NativeTaskDescriptor> = {}): string {
  const principalId = `session:LOCAL_USER:${userId}`, clientRequestId = randomUUID(), taskId = nativeTaskId(principalId, clientRequestId), now = Date.now(), descriptors = new NativeTaskDescriptors(at.folder);
  descriptors.lock(() => descriptors.write({ kind: "amc/studio-native-task/v1", taskId, principalId, agentId: "default", demo: false, sessionId, provider: "stub", model: null, tools: "none", toolsDigest: null,
    maxSteps: 2, maxTokens: 64, createdAt: now, updatedAt: now, revision: 1, pendingTurn: false, closed: true, submissions: [{ clientRequestId, bodyHash: sha256Hex(clientRequestId), revision: 1 }], ...more }));
  return taskId;
}

test("the requests of all chats of a project stand together, and the others under no project", async () => {
  const [one, two] = [await runPlainStubSession(at.folder, ["one", "one more"]), await runPlainStubSession(at.folder, "two")];
  await runPlainStubSession(at.folder, "three");
  expect(await amc("session", "project", one, "  North   Clinic ")).toContain("belongs to “North Clinic” now. To see what your projects cost, type: amc usage --by project");
  await amc("session", "project", two, "North Clinic");
  const report = await byProject();
  expect(sums(report)).toEqual({ "North Clinic": 3, [NO_PROJECT]: 1 });
  expect(report.ownChats.otherRequests).toBe(0);
  const text = await amc("usage", "--by", "project");
  expect(text).toContain("Only the chats in your own list count here");
  expect(text).toContain("The project names are your own marks. The signed record does not hold them.");
  await amc("session", "project", one, "");
  expect(sums(await byProject())).toEqual({ "North Clinic": 1, [NO_PROJECT]: 3 });
  expect(await amc("usage", "--by", "nothing")).toContain("--by must be day, session, model, provider, agent or project");
});

test("the part of a chat before another AI took over counts to its project too, and chats of another account do not count at all", async () => {
  const me = account(COMPUTER_ACCOUNT, ["OWNER"]), other = account("somebody-else", ["OPERATOR"], false);
  const [before, after, foreign] = [await runPlainStubSession(at.folder, "before"), await runPlainStubSession(at.folder, "after"), await runPlainStubSession(at.folder, "their secret plan")];
  const mine = ofBrowser(me, after);
  ofBrowser(me, before, { continuedBy: mine });
  const theirs = ofBrowser(other, foreign);
  markChats(me, { [mine]: { project: "Tomatoes" } }); markChats(other, { [theirs]: { project: "Merger" } });
  const report = await byProject();
  expect(sums(report)).toEqual({ Tomatoes: 2 });
  expect(report.totals.requests).toBe(2);
  expect(report.ownChats.otherRequests).toBe(1);
  expect(await amc("usage", "--by", "project")).not.toContain("Merger");
  expect([...projectsOfChats(at.folder, ["default"], { signedIn: other }).bySession]).toEqual([[foreign, "Merger"]]);
});

test("a project name has up to 80 letters, on one line, with secrets hidden", () => {
  const id = "0".repeat(64), keep = (project: string) => markChats(THIS_COMPUTER, { [id]: { project } });
  keep("a".repeat(80));
  expect(() => keep("a".repeat(81))).toThrow("A project name can have up to 80 letters.");
  keep("Key\nsk-ant-api03-" + "x".repeat(40));
  expect(chatMarks(THIS_COMPUTER).marks[id]!.project).toMatch(/^Key (?!sk-ant)/);
  keep(" ");
  expect(chatMarks(THIS_COMPUTER).marks).toEqual({});
});
