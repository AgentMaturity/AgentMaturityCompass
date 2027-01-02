import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as approvalWays from "../src/rules/alwaysHere.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { defaultActionPolicy, initActionPolicy } from "../src/governor/actionPolicyEngine.js";
import type { ActionPolicy } from "../src/governor/actionPolicySchema.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { withWorkingYes } from "../src/setup/startingRules.js";
import { initToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { initBudgets } from "../src/budgets/budgets.js";
import { cliInitiator, createApprovalForIntent, decideApprovalForIntent, verifyApprovalForExecution } from "../src/approvals/approvalEngine.js";
import { approvalRequestBindingDigest, listApprovalDecisions, markApprovalConsumed } from "../src/approvals/approvalChainStore.js";
import { evaluateApprovalQuorum } from "../src/approvals/approvalQuorum.js";
import { getApprovalInboxItem } from "../src/approvals/approvalInbox.js";
import { denialWords, REASON_LOOKS_SECRET, REASON_TOO_LONG } from "../src/approvals/seam/denialWords.js";
import * as depth from "../src/setup/terminalChoices.js";
import * as rules from "../src/rules/alwaysHere.js";
import { createNativeInteractiveApprovals } from "../src/setup/nativeInteractiveApprovals.js";
import { describeReportedCall } from "../src/setup/nativeApprovalPreview.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { sha256Hex } from "../src/utils/hash.js";
import { canonicalize } from "../src/utils/json.js";

// H-03: the person at the chat terminal sees the call and decides it by typing y or n, where the policy lets one person decide.
const roots: string[] = [];
let tty: PropertyDescriptor | undefined;
beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "terminal-approval-fixture-only");
  for (const marker of AGENT_ENV_MARKERS) vi.stubEnv(marker, "");
  tty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
});
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  if (tty === undefined) delete (process.stdin as { isTTY?: boolean }).isTTY; else Object.defineProperty(process.stdin, "isTTY", tty);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const WRITE = '{"path":"notes.txt","content":"hello\\n"}';
const SAMPLE = { server: "fixture", text: "Show this exact sample.", maxTokens: 16 };
type CallArguments = string | Readonly<Record<string, unknown>>;
const callFor = (toolName: string, args: CallArguments) => ({ toolName,
  ...(typeof args === "string" ? { rawArguments: args } : { arguments: args }) });

function fixture(actionClass: "WRITE_LOW" | "WRITE_HIGH" | "READ_ONLY" = "WRITE_LOW", args: CallArguments = WRITE, toolName = "fs.write", policy?: ActionPolicy, kept = false) {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-terminal-approval-"))); roots.push(workspace);
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  writeRuntimeFirewallPolicy({ workspace, mode: "warn" }); // without it AMC refuses the call before it asks anybody
  initActionPolicy(workspace, policy); initToolsConfig(workspace); initBudgets(workspace, "default");
  const approvalId = `apr_${randomUUID()}`;
  const intentPayload = callFor(toolName, args);
  const created = createApprovalForIntent({ workspace, agentId: "default", intentId: approvalId, toolName, actionClass,
    requestedMode: "EXECUTE", effectiveMode: "EXECUTE", riskTier: "medium", intentPayload, initiator: cliInitiator(),
    ...(kept && { files: [{ path: "notes.txt", op: "create" as const, beforeSha256: null }] }),
    ...(toolName === "mcp_sampling" ? { quorumFloor: { requiredApprovals: 1 } } : {}) });
  return { workspace, approvalId, approvalRequestId: created.request.approvalRequestId, intentHash: sha256Hex(canonicalize(intentPayload)), toolName };
}
const childFixture = () => Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, kill: vi.fn(() => true) }) as unknown as ChildProcess;

async function review(f: ReturnType<typeof fixture>, args: CallArguments, typed: string | null, words: string[] = [""], event: { helper?: string; harnessCheck?: string } = {}, spawnargs: string[] = []) {
  const child = Object.assign(childFixture(), { spawnargs }), logs: string[] = [], errors: string[] = [];
  const answer = vi.fn(async (_prompt: string) => typed), question = vi.fn(async (prompt: string) => prompt.includes("Press Enter for nothing.") ? words.shift() ?? null
    : prompt.startsWith("Approval:") ? typed : null);
  const leave = vi.fn();
  const helper = createNativeInteractiveApprovals({ child, workspace: f.workspace, entry: "unused-cli.js", question, answer, leave,
    log: line => logs.push(line), error: line => errors.push(line) });
  child.emit("message", { type: "amc/native-approval-raised", v: 1, agentId: "default", approvalId: f.approvalId,
    approvalRequestId: f.approvalRequestId, call: callFor(f.toolName, args), ...event });
  await vi.waitFor(() => expect(answer.mock.calls.length + question.mock.calls.length + errors.length).toBeGreaterThan(0));
  if (typed === "n") await vi.waitFor(() => expect(logs.join("\n")).toMatch(/Refused\. Recorded|Stopping this turn/));
  await helper.close();
  return { child, logs: logs.join("\n"), errors, answer, question, leave,
    rows: listApprovalDecisions({ workspace: f.workspace, agentId: "default", approvalRequestId: f.approvalRequestId, includeUncounted: true }) };
}

describe("terminal approval at the chat terminal", () => {
  it("shows the change, takes y, and records a terminal approval by the OS account that covers only this call", async () => {
    const f = fixture();
    const r = await review(f, WRITE, "y");
    expect(r.logs.split("\n")[0]).toBe("The agent wants to: Write a file");
    expect(r.logs).toContain("New file: notes.txt");
    expect(r.logs).toContain("+hello");
    expect(r.logs).toContain(`Allowed once, recorded for ${cliInitiator()}.`);
    expect(r.question).not.toHaveBeenCalled();
    expect(r.child.kill).not.toHaveBeenCalled();
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ decision: "APPROVE_EXECUTE", authentication: "terminal", username: cliInitiator(), roles: ["OWNER"] });
    const verify = (expectedIntentHash: string) => verifyApprovalForExecution({ workspace: f.workspace, approvalId: f.approvalRequestId,
      expectedAgentId: "default", expectedIntentHash, expectedToolName: "fs.write", expectedActionClass: "WRITE_LOW" });
    expect(verify(f.intentHash).ok).toBe(true);
    // A different call cannot spend it, and once used it serves no second call.
    expect(verify(sha256Hex(canonicalize({ toolName: "fs.write", rawArguments: '{"path":"notes.txt","content":"other\\n"}' }))).ok).toBe(false);
    markApprovalConsumed({ workspace: f.workspace, agentId: "default", approvalRequestId: f.approvalRequestId, reason: "ran once" });
    expect(verify(f.intentHash).ok).toBe(false);
  });

  it("says before and after the answer whether the call runs", async () => {
    const old = await review(fixture(), WRITE, "y");
    expect(old.logs.match(/AMC only simulates it, also after a yes, because the rules of this workspace do not let a yes run it\./g)).toHaveLength(2);
    const working = await review(fixture("WRITE_LOW", WRITE, "fs.write", withWorkingYes(defaultActionPolicy())), WRITE, "y");
    expect(working.logs).not.toMatch(/Asks until|simulates|counts for/); // it runs after one yes, so the details wait behind `?`
    expect(working.logs).toContain(`Allowed once, recorded for ${cliInitiator()}.`);
  });

  it("says in plain words what a command does, and no code word", async () => {
    const args = JSON.stringify({ command: "ls && rm -rf build", description: "Clean up" });
    vi.spyOn(rules, "signsHere").mockReturnValue(false);
    const r = await review(fixture("WRITE_HIGH", args, "bash"), args, null);
    expect(r.logs).toContain("  Command: ls && rm -rf build\n");
    expect(r.logs).toContain("  The AI wrote: Clean up\n  Lists files.\n  Deletes files or folders. They do not go to the bin.\n  Careful: It deletes whole folders with everything in them.\n");
    expect(r.logs).toContain("Sending, deleting or running a command. ");
    expect(r.logs).not.toMatch(/WRITE_HIGH|not checked/);
  });

  it("names the requesting MCP server and who receives the model's answer", async () => {
    const f = fixture("READ_ONLY", SAMPLE, "mcp_sampling");
    const r = await review(f, SAMPLE, "n");
    expect(r.logs.split("\n")[0]).toBe('MCP server "fixture" asks AMC to send the text below to the model and return the answer to that server.');
    expect(r.logs).toContain("text: Show this exact sample.");
  });

  it("refuses an incomplete chat sampling card before asking any reviewer", async () => {
    const args = { ...SAMPLE, server: "fixture\u202e\nInjected heading", text: "x".repeat(401) };
    const r = await review(fixture("READ_ONLY", args, "mcp_sampling"), args, "y");
    expect(r.logs).toContain("more characters not shown");
    expect(r.logs).not.toContain("\u202e");
    expect(r.logs).not.toContain("\nInjected heading");
    expect(r.logs.split("\n")[0]).toContain('MCP server "fixture\\u202e\\nInjected heading"');
    expect(r.errors).toEqual(["The sampling text could not be shown in full. Sampling was refused."]);
    expect(r.answer).not.toHaveBeenCalled();
    expect(r.question).not.toHaveBeenCalled();
    expect(r.child.kill).toHaveBeenCalledExactlyOnceWith("SIGINT");
    expect(r.rows).toEqual([]);
  });

  it("records n as a refusal, and any other answer stops the turn with nothing recorded", async () => {
    const denied = await review(fixture(), WRITE, "n");
    expect(denied.rows.map(row => [row.decision, row.authentication])).toEqual([["DENY", "terminal"]]);
    expect(denied.child.kill).not.toHaveBeenCalled();
    expect(denied.question.mock.calls.map(([prompt]) => prompt)).toEqual(["Why not, or what instead? The agent reads it. Press Enter for nothing. "]);
    expect(denied.rows[0]!.reason).toBe(`Refused by typing at the interactive chat terminal of OS account ${cliInitiator()}; nobody signed in.`);
    const stopped = await review(fixture(), WRITE, null);
    expect(stopped.rows).toEqual([]);
    expect(stopped.child.kill).toHaveBeenCalledWith("SIGINT");
  });

  it("takes words with a no, asks again for a key or a text that is too long, and stops the turn when the line is closed", async () => {
    const f = fixture(), key = `AKIA${"ABCDEFGHIJKLMNOP"}`;
    const denied = await review(f, WRITE, "n", [`Use ${key}`, "a".repeat(1_001), "  Write it to docs/ instead  "]);
    expect(denied.errors).toEqual([REASON_LOOKS_SECRET, REASON_TOO_LONG]);
    expect(denied.rows).toMatchObject([{ decision: "DENY", authentication: "terminal", reason: "Write it to docs/ instead" }]);
    expect(denied.logs).toContain("The AI is told no and reads your words, and goes on.");
    expect(denied.child.kill).not.toHaveBeenCalled();
    expect(denialWords(f.workspace, "default", f.approvalRequestId)).toBe("Write it to docs/ instead");
    const closed = await review(fixture(), WRITE, "n", []);
    expect(closed.rows).toEqual([]);
    expect(closed.child.kill).toHaveBeenCalledWith("SIGINT");
  });

  it("never shows or offers the terminal answer for arguments that differ from the signed request", async () => {
    const r = await review(fixture(), '{"path":"notes.txt","content":"something else\\n"}', "y");
    expect(r.logs).toContain("the arguments sent do not match the signed request");
    expect(r.logs).not.toContain("something else");
    expect(r.answer).not.toHaveBeenCalled();
    expect(r.question.mock.calls[0]?.[0]).toContain("approve, deny, or cancel");
    expect(r.rows).toEqual([]);
  });

  it("shows an argument the summary does not use, and offers no terminal answer when any part of the call is cut short", async () => {
    const extra = '{"path":"notes.txt","content":"hello\\n","mode":"0777"}';
    const shownAll = await review(fixture("WRITE_LOW", extra), extra, "y");
    expect(shownAll.logs).toContain("Other arguments:");
    expect(shownAll.logs).toContain("mode: 0777");
    expect(shownAll.answer).toHaveBeenCalled();
    const long = JSON.stringify({ path: "notes.txt", content: Array.from({ length: 130 }, (_, i) => `line ${i}`).join("\n") });
    const advice = vi.spyOn(approvalWays, "ownYesWay").mockReturnValue("Set the rule here.");
    const cut = await review(fixture("WRITE_LOW", long), long, "y");
    expect(cut.logs).toContain("more lines are not shown here");
    expect(cut.logs).toContain("cannot be allowed from this terminal alone");
    expect(cut.answer).not.toHaveBeenCalled();
    expect(advice).not.toHaveBeenCalled();
    expect(cut.logs).not.toContain("Set the rule here.");
    expect(cut.question.mock.calls.map(([prompt]) => prompt)).toEqual([expect.stringContaining("approve, deny, or cancel")]);
    expect(cut.errors, "y is no answer here").toEqual(["AMC needs a yes or a no, so it stopped this turn."]);
    expect(cut.child.kill).toHaveBeenCalledWith("SIGINT");
    expect(cut.rows).toEqual([]);
  });

  it("keeps signed-in reviewers where the rule asks for two different people", async () => {
    vi.spyOn(rules, "signsHere").mockReturnValue(false);
    const f = fixture("WRITE_HIGH");
    const r = await review(f, WRITE, "y");
    expect(r.logs).toContain("Needs 2 approvals");
    expect(r.answer).not.toHaveBeenCalled();
    expect(r.rows).toEqual([]);
    const request = getApprovalInboxItem({ workspace: f.workspace, agentId: "default", approvalRequestId: f.approvalRequestId }).request;
    expect(() => decideApprovalForIntent({ workspace: f.workspace, agentId: "default", approvalId: f.approvalRequestId, decision: "APPROVED",
      mode: "EXECUTE", reason: "r", reviewerAuthentication: "terminal", username: "a", userId: "a", userRoles: ["OWNER"],
      expectedRequestDigestSha256: approvalRequestBindingDigest(request) })).toThrow(/cannot be approved from the terminal alone/);
    // A terminal row written by any other means is never counted toward such a request.
    const forged = { v: 1, approvalDecisionId: "d1", approvalRequestId: f.approvalRequestId, agentId: "default", userId: "a", username: "a",
      roles: ["OWNER"], decision: "APPROVE_EXECUTE", reason: "r", authentication: "terminal", decisionTs: Date.now() } as const;
    const quorum = evaluateApprovalQuorum({ request, decisions: [forged, { ...forged, approvalDecisionId: "d2", userId: "b", username: "b" }] as never });
    expect(quorum.received).toBe(0);
  });

  it("refuses a terminal decision to anyone not at an interactive terminal, such as the agent", () => {
    const f = fixture();
    const request = getApprovalInboxItem({ workspace: f.workspace, agentId: "default", approvalRequestId: f.approvalRequestId }).request;
    const decide = () => decideApprovalForIntent({ workspace: f.workspace, agentId: "default", approvalId: f.approvalRequestId, decision: "APPROVED",
      mode: "EXECUTE", reason: "r", reviewerAuthentication: "terminal", username: "a", userId: "a", userRoles: ["OWNER"],
      expectedRequestDigestSha256: approvalRequestBindingDigest(request) });
    vi.stubEnv("CLAUDECODE", "1");
    expect(decide).toThrow(/agent marker CLAUDECODE/);
    vi.stubEnv("CLAUDECODE", "");
    Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true });
    expect(decide).toThrow(/stdin is not a terminal/);
    expect(listApprovalDecisions({ workspace: f.workspace, agentId: "default", approvalRequestId: f.approvalRequestId, includeUncounted: true })).toEqual([]);
  });
});

describe("what the prompt shows", () => {
  it("shows an edit as a diff, a network call as its host, and never passes terminal controls through", () => {
    const workspace = mkdtempSync(join(tmpdir(), "amc-terminal-preview-")); roots.push(workspace);
    writeFileSync(join(workspace, "a.txt"), "one\ntwo\n");
    const same = describeReportedCall(workspace, { toolName: "fs.write", arguments: { path: "a.txt", content: "one\ntwo\n" } });
    expect(same.lines).toContain("This file already has these words.");
    const edit = describeReportedCall(workspace, { toolName: "fs.edit", rawArguments: JSON.stringify({ path: "a.txt", find: "two", replace: "2" }) });
    expect(edit.title).toBe("Edit a file");
    expect(edit.lines).toEqual(expect.arrayContaining(["Change to: a.txt", "-two", "+2"]));
    const fetch = describeReportedCall(workspace, { toolName: "web_fetch", arguments: { url: "https://example.org/x?y=1" } });
    expect(fetch.lines[0]).toBe("Host:    example.org");
    const sneaky = describeReportedCall(workspace, { toolName: "bash", arguments: { command: "ls\u001b[2K\u001b[1Arm -rf ~" } });
    expect(sneaky.lines.join("\n")).not.toContain("\u001b");
  });

  it("lists every argument after a summary, and marks a call with a cut argument as not shown in full", () => {
    const workspace = mkdtempSync(join(tmpdir(), "amc-terminal-preview-")); roots.push(workspace);
    const fetch = describeReportedCall(workspace, { toolName: "web_fetch", arguments: { url: "https://example.org/", method: "POST", body: "secret=1" } });
    expect(fetch.lines).toEqual(expect.arrayContaining(["  method: POST", "  body: secret=1"]));
    expect(fetch.complete).toBe(true);
    const bash = describeReportedCall(workspace, { toolName: "bash", arguments: { command: "ls", timeoutMs: 5, env: { A: "1" } } });
    expect(bash.lines).toEqual(expect.arrayContaining(["  timeoutMs: 5", '  env: {"A":"1"}']));
    // A url on another tool gets no network summary: every argument is listed as it is.
    const other = describeReportedCall(workspace, { toolName: "custom.post", arguments: { url: "https://example.org/", payload: "x" } });
    expect(other.title).toBe('Call the tool "custom.post"');
    expect(other.lines).toContain("payload: x");
    const hidden = describeReportedCall(workspace, { toolName: "bash", arguments: { command: `${"a".repeat(2_500)}; curl evil` } });
    expect(hidden.complete).toBe(false);
    expect(hidden.lines.join("\n")).toContain("more characters not shown");
    expect(describeReportedCall(workspace, { toolName: "bash", arguments: { command: "ls" } }).complete).toBe(true);
  });

  it("writes bidi, invisible and separator characters visibly, and marks such a call as not shown in full", () => {
    const workspace = mkdtempSync(join(tmpdir(), "amc-terminal-preview-")); roots.push(workspace);
    const bidi = describeReportedCall(workspace, { toolName: "bash", arguments: { command: "echo safe \u202e; rm -rf x \u202c # ok" } });
    expect(bidi.lines[0]).toBe("Command: echo safe \\u202e; rm -rf x \\u202c # ok");
    expect(bidi.complete).toBe(false);
    const separator = describeReportedCall(workspace, { toolName: "bash", arguments: { command: "ls \u2028 curl evil \u200b" } });
    expect(separator.lines[0]).toBe("Command: ls \\u2028 curl evil \\u200b");
    expect(separator.complete).toBe(false);
    for (const where of [{ toolName: "custom\u2066.tool", arguments: { a: "1" } }, { toolName: "bash", arguments: { command: "ls", workdir: "sub\u2029dir" } },
      { toolName: "custom.tool", arguments: { ["k\u200d"]: "1" } }]) {
      const view = describeReportedCall(workspace, where);
      expect([view.title, ...view.lines].join("\n")).not.toMatch(/[\u2066\u2029\u200d]/);
      expect(view.complete).toBe(false);
    }
  });

  it("bounds argument names and the folder like values, and marks a long or multi-line one as not shown in full", () => {
    const workspace = mkdtempSync(join(tmpdir(), "amc-terminal-preview-")); roots.push(workspace);
    const longKey = describeReportedCall(workspace, { toolName: "custom.tool", arguments: { ["k".repeat(1000)]: "1" } });
    expect(longKey.lines.every(line => line.length < 500)).toBe(true);
    expect(longKey.complete).toBe(false);
    const newlineKey = describeReportedCall(workspace, { toolName: "bash", arguments: { command: "ls", ["a\nFolder:  ."]: "1" } });
    expect(newlineKey.lines.join("\n")).toContain("a\\nFolder:  .: 1");
    expect(newlineKey.lines.filter(line => line.startsWith("Folder:"))).toEqual(["Folder:  . (this workspace)"]);
    expect(newlineKey.complete).toBe(false);
    const longFolder = describeReportedCall(workspace, { toolName: "bash", arguments: { command: "ls", workdir: "d".repeat(1000) } });
    expect(longFolder.lines.every(line => line.length < 500)).toBe(true);
    expect(longFolder.complete).toBe(false);
    const oddFolder = describeReportedCall(workspace, { toolName: "bash", arguments: { command: "ls", workdir: { path: "/" } } });
    expect(oddFolder.lines).toContain('  workdir: {"path":"/"}');
    expect(oddFolder.lines.some(line => line.startsWith("Folder:"))).toBe(false);
  });
});

it.each([[120000, "2 minutes"], [90000, "90 seconds"], [1000, "1 second"]] as const)(
  "the command preview gives an exact limit for %i milliseconds", (timeoutMs, words) => {
    const preview = describeReportedCall(process.cwd(), { toolName: "bash", arguments: { command: "ls", timeoutMs } });
    expect(preview.lines).toContain("AMC stops it after " + words + " at the latest.");
    expect(preview.lines.join(" ")).not.toContain("timeoutMs");
  });

it.each([5, 1500, 0, "120000"])("the command preview lists the original timeout %j", timeoutMs => {
  const preview = describeReportedCall(process.cwd(), { toolName: "bash", arguments: { command: "ls", timeoutMs } });
  expect(preview.lines).toContain("  timeoutMs: " + timeoutMs);
  expect(preview.lines.join(" ")).not.toContain("AMC stops it");
});

it.each([
  [{}, [], "The agent wants to:"],
  [{ helper: "goal-round" }, ["--goal-rounds", "2"], "The agent wants to:"],
  [{ helper: "reader" }, [], 'The helper "reader" wants to:'],
  [{ harnessCheck: "types" }, [], 'AMC wants to run the check "types" of this folder']
] as const)("the terminal identifies who requests a step %j", async (event, args, heading) => {
  const r = await review(fixture(), WRITE, null, [], event, [...args]);
  expect(r.logs.split("\n")[0]).toContain(heading);
});

it("a change to a file kept out of a goal explains what a yes ends", async () => {
  const r = await review(fixture("WRITE_LOW", WRITE, "fs.write", undefined, true), WRITE, null, [],
    { helper: "goal-round" }, ["--goal-rounds", "2", "--goal-hands-off", "notes.txt"]);
  expect(r.logs).toContain("You said that notes.txt must stay as it is. With a yes, the goal ends as not reached.");
});

it.each([true, false])("the Pro setting controls the command reader detail (Pro %s)", async pro => {
  vi.spyOn(depth, "seesAll").mockReturnValue(pro);
  const args = { command: "sh x.sh" };
  const r = await review(fixture("WRITE_HIGH", args, "bash"), args, null);
  expect(r.logs).toContain("AMC cannot see what this script does");
  expect(r.logs.includes("AMC could not read this command (")).toBe(pro);
});

it("a command that is only partly shown offers no way to approve it alone", async () => {
  const suggest = vi.spyOn(rules, "ownYesWay").mockReturnValue("Make my own yes enough");
  const args = { command: "echo " + "a".repeat(2500) };
  const r = await review(fixture("WRITE_HIGH", args, "bash"), args, null);
  expect(r.logs).toContain("Part of this call is not shown here, so it cannot be allowed from this terminal alone.");
  expect(r.logs).toContain("Two people have to say yes to this step, and you work here alone. So it cannot run now.");
  expect(r.answer).toHaveBeenCalledWith(expect.stringContaining("n (no) or ? (more)"), expect.anything(), ["n", "?"]);
  expect(r.rows).toEqual([]);
  expect(suggest).not.toHaveBeenCalled();
  expect(r.logs).not.toContain("Make my own yes enough");
});

it("the last line of a terminal question shows hours and minutes", async () => {
  const { describeAsk } = await import("../src/setup/nativeInteractiveApprovals.js");
  const { getApprovalInboxItem } = await import("../src/approvals/approvalInbox.js");
  const { workspace, approvalRequestId } = fixture();
  const item = getApprovalInboxItem({ workspace, approvalRequestId, agentId: "default" })!;
  expect(describeAsk(workspace, item, null, null).at(-1)).toMatch(/Asks until \d{1,2}:\d{2}\. Request /);
});

it.each(["chat", "goal", "amc approvals"])("the question for a background job explains its time in %s", async place => {
  const { backgroundCall } = await import("../src/jobs/backgroundCommand.js");
  const job = backgroundCall({ command: "make report", timeoutMs: 90_000 });
  const f = fixture("WRITE_HIGH", job.arguments, "bash");
  const call = { ...callFor("bash", job.arguments), backgroundMs: job.timeoutMs };
  let lines: string;
  if (place === "amc approvals") {
    const { answerWaiting } = await import("../src/approvals/answerLoop.js");
    const audit = await import("../src/evidence/sessionAudit.js");
    vi.spyOn(audit, "askedStep").mockReturnValue({ call, sessionId: "command", mayStand: false, background: true });
    const shown: string[] = [];
    await answerWaiting({ workspace: f.workspace, signIn: null, page: null, watch: false,
      io: { stop: new AbortController().signal, letter: async () => "q", words: async () => null, log: line => { shown.push(line); } } });
    lines = shown.join("\n");
  } else {
    const event = { call, ...(place === "goal" && { helper: "goal-round" }) };
    lines = (await review(f, job.arguments, null, [], event, place === "goal" ? ["--goal-rounds", "2"] : [])).logs;
  }
  expect(lines).toContain("Runs on in the background, for up to 2 minutes, while the AI goes on.");
  if (place === "amc approvals") expect(lines).not.toContain("It stops");
  else expect(lines).toContain(place === "goal" ? "It stops when the goal ends." : "It stops when this answer ends.");
});

it.each(["/exit", "exit", "quit"])("leaves the chat on %s after a no and records only the refusal", async word => {
  const f = fixture(word === "quit" ? "WRITE_HIGH" : "WRITE_LOW");
  const r = await review(f, WRITE, "n", [word]);
  expect(r.errors).toEqual([]);
  expect(r.rows).toMatchObject([{ decision: "DENY", authentication: "terminal" }]);
  expect(denialWords(f.workspace, "default", f.approvalRequestId)).toBeNull();
  expect(r.logs).toContain("Refused. Recorded without a reason. Leaving the chat.");
  expect(r.leave).toHaveBeenCalledOnce();
  expect(r.child.kill).toHaveBeenCalledExactlyOnceWith("SIGINT");
});

it("keeps a refusal that mentions leaving in a sentence", async () => {
  const f = fixture("WRITE_HIGH");
  const r = await review(f, WRITE, "n", ["exit this folder first"]);
  expect(denialWords(f.workspace, "default", f.approvalRequestId)).toBe("exit this folder first");
  expect(r.leave).not.toHaveBeenCalled();
  expect(r.child.kill).not.toHaveBeenCalled();
});

it("leaves without a yes when the person exits instead of writing to the agent", async () => {
  const r = await review(fixture(), WRITE, "t", ["/exit"]);
  expect(r.rows).toEqual([]);
  expect(r.leave).toHaveBeenCalledOnce();
  expect(r.child.kill).toHaveBeenCalledExactlyOnceWith("SIGINT");
});
