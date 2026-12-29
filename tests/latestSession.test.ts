import inquirer from "inquirer";
import { LOCKED_CHAT } from "../src/session/chatRows.js";
import { protectChatRecords, seedChat } from "./helpers/recordedChat.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { SessionService } from "../src/session/sessionService.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { sha256Hex } from "../src/utils/hash.js";
import { lockVault } from "../src/vault/vault.js";
import { resolveLatestSession, summarizeNativeSessions } from "../src/session/latestSession.js";
import { listNativeInteractiveSessions } from "../src/setup/nativeInteractiveNavigation.js";
import { randomUUID } from "node:crypto";
import { NativeTaskDescriptors, nativeTaskId } from "../src/studio/nativeTaskDescriptors.js";
import { Command } from "commander";
import { registerSessionCommands } from "../src/cli-session-commands.js";

/**
 * SH-LOOP-01: "the latest session I can continue" is ONE selector, shared by `--continue`, `amc session latest`
 * and the chat picker. It applies the picker's rule (native, released, this agent) AND resume's continuation
 * controls, so a delegated child or a parent-stopped session is never chosen, and it never claims a writer.
 */
let workspace: string;
const identity = { agentId: "default", harnessVersion: "latest-test", compositionDigest: sha256Hex("composition"), policyDigest: sha256Hex("policy") };
beforeEach(() => {
  vi.stubEnv("AMC_SESSION_STORE", undefined); vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "synthetic-latest-session");
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-latest-session-")));
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
});
afterEach(() => { lockVault(workspace); vi.unstubAllEnvs(); rmSync(workspace, { recursive: true, force: true }); });

function session(id: string, options: { agentId?: string; runtime?: "amc" | "claude"; turns?: number; seal?: boolean; backend?: "sqlite" | "jsonl" } = {}) {
  const service = new SessionService(workspace, openSessionEventStore(workspace, options.backend ?? "sqlite"));
  service.open({ sessionId: id, ...identity, ...(options.agentId === undefined ? {} : { agentId: options.agentId }), ...(options.runtime === undefined ? {} : { runtime: options.runtime }) });
  for (let turn = 0; turn < (options.turns ?? 1); turn += 1) {
    service.startTurn({ trigger: turn === 0 ? "user" : "followup" }); service.recordUserMessage(`prompt ${turn}`);
    if (options.seal === false && turn === (options.turns ?? 1) - 1) return service; // left mid-turn: interrupted
    service.endTurn({ reason: "complete" }); service.sealTurn();
  }
  return service;
}

it("picks the newest released native session for this agent and reports what it skipped", () => {
  session("older").releaseWithoutClosing();
  session("other-agent", { agentId: "reviewer" }).releaseWithoutClosing();
  session("foreign", { runtime: "claude" }).releaseWithoutClosing();
  const sealed = session("sealed"); sealed.close({ reason: "completed" }); sealed.disposeWithoutClosing();
  session("newest", { turns: 2 }).releaseWithoutClosing();
  const latest = resolveLatestSession({ workspace, agentId: "default" });
  expect(latest.ok).toBe(true);
  if (!latest.ok) throw new Error("unreachable");
  expect(latest.session).toMatchObject({ sessionId: "newest", state: "released", turns: 2, canResume: true });
  // Delegating to the same summariser as the chat picker: both see the same rows in the same order.
  expect(listNativeInteractiveSessions(workspace, "default").map(row => row.sessionId)).toEqual(summarizeNativeSessions(workspace, "default").map(row => row.sessionId));
});

it("refuses, by name, when nothing is eligible: an active writer, an interrupted turn and another agent's session", () => {
  const live = session("live");
  try {
    session("interrupted", { seal: false }).disposeWithoutClosing();
    session("reviewer-only", { agentId: "reviewer" }).releaseWithoutClosing();
    const latest = resolveLatestSession({ workspace, agentId: "default" });
    expect(latest.ok).toBe(false);
    if (latest.ok) throw new Error("unreachable");
    expect(latest.code).toBe("NO_SESSION_TO_CONTINUE");
    const reasons = Object.fromEntries(latest.skipped.map(row => [row.sessionId, row.reason]));
    expect(reasons.live).toBe("open in another window");
    expect(reasons.interrupted).toMatch(/^(open in another window|its last answer broke off)$/);
    expect(reasons["reviewer-only"]).toMatch(/agent reviewer/);
  } finally { live.releaseWithoutClosing(); }
});

it("passes over a session that resume's continuation controls would refuse (a parent stop)", () => {
  // MUTATION: drop `assertSessionContinuationControls` from continuationBlocker and "a-stopped" is selected.
  session("plain").releaseWithoutClosing();
  // Created last (newest head) and named to sort first on a timestamp tie, so the picker's rule alone would take it.
  const stopped = session("a-stopped", { turns: 0 });
  stopped.startTurn({ trigger: "user" }); stopped.recordUserMessage("x");
  stopped.recordLoopEvent({ kind: "cancel", cause: { kind: "parent" }, keepInbox: false, requestedBy: "parent", observedHeadEventId: null, phase: "running" });
  stopped.endTurn({ reason: "cancelled", cause: { kind: "parent" } }); stopped.sealTurn(); stopped.releaseWithoutClosing();
  const all = summarizeNativeSessions(workspace, "default");
  expect(all[0]).toMatchObject({ sessionId: "a-stopped", canResume: true });
  const latest = resolveLatestSession({ workspace, agentId: "default" });
  if (!latest.ok) throw new Error(latest.reason);
  expect(latest.session.sessionId).toBe("plain");
});

it.each(["sqlite", "jsonl"] as const)("session latest agrees with --continue beside an unrelated %s orphan and names the listing command", async backend => {
  session("released-target", { backend }).releaseWithoutClosing();
  const store = openSessionEventStore(workspace, backend);
  try { store.appendSessionEvent({ sessionId: "missing-lifecycle", runtime: "unknown", eventType: "audit", meta: {} }); }
  finally { store.close(); }
  const { continuedSession } = await import("../src/cli/agentLoopContinuityOptions.js");
  const fail = vi.fn();
  expect(continuedSession({ log: vi.fn(), error: vi.fn(), fail }, { workspace, agentId: "default" })).toBe("released-target");
  expect(fail).not.toHaveBeenCalled();
  const cwd = process.cwd(), exitCode = process.exitCode;
  const stdout = vi.spyOn(console, "log").mockImplementation(() => {});
  const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    process.chdir(workspace);
    const program = new Command().exitOverride(); registerSessionCommands(program);
    await program.parseAsync(["session", "latest", "--json"], { from: "user" });
    expect(JSON.parse(String(stdout.mock.calls[0]?.[0]))).toMatchObject({ ok: true, session: { sessionId: "released-target" }, orphanCount: 1 });
    expect(stderr).toHaveBeenCalledWith("1 session in this workspace failed its checks. Run amc session verify --orphans to list them.");
  } finally {
    process.chdir(cwd);
    process.exitCode = exitCode;
    stdout.mockRestore(); stderr.mockRestore();
  }
});

it("prints ledger-sourced ids with terminal controls escaped: amc session latest and the --continue refusal", async () => {
  // MUTATION: print the skipped rows raw and the OSC title sequence from the recorded agent id reaches the terminal.
  session("hostile", { agentId: "evil\u001b]0;pwned\u0007" }).releaseWithoutClosing();
  const lines: string[] = []; const original = { log: console.log, error: console.error }; const cwd = process.cwd();
  console.log = (line: string) => { lines.push(line); }; console.error = (line: string) => { lines.push(line); };
  try {
    process.chdir(workspace);
    const program = new Command().exitOverride(); registerSessionCommands(program);
    await program.parseAsync(["session", "latest", "--agent", "default"], { from: "user" });
  } finally { console.log = original.log; console.error = original.error; process.chdir(cwd); process.exitCode = 0; }
  const printed = lines.join("\n");
  expect(printed).toContain("No chat here can go on as it is. To choose one, or a copy of it, type: amc session open");
  expect(printed).toContain("\\u001b]0;pwned\\u0007");
  expect(printed).not.toContain("\u001b]0;");
  const { continuedSession, resolveContinuityRun } = await import("../src/cli/agentLoopContinuityOptions.js");
  const errors: string[] = [];
  expect(continuedSession({ log: () => undefined, error: line => errors.push(line), fail: () => undefined }, { workspace, agentId: "default" })).toBeNull();
  expect(errors.join("\n")).not.toContain("\u001b]0;");
  // The chosen session's id is ledger data too: the "continuing session" line escapes it.
  // MUTATION: print the chosen id raw and the clear-screen sequence reaches the terminal.
  session("chosen\u001b[2J", { turns: 1 }).releaseWithoutClosing();
  const logged: string[] = [];
  const run = resolveContinuityRun({ log: line => logged.push(line), error: line => logged.push(line), fail: () => undefined },
    { continue: true }, { workspace, agentId: "default", wantsDelegation: false, toolMode: "none", namedByPreset: false, checks: undefined });
  expect(run?.session).toBe("chosen\u001b[2J");
  expect(logged.join("\n")).toContain("continuing session chosen\\u001b[2J");
  expect(logged.join("\n")).not.toContain("\u001b[2J");
});

it("passes over a newer chat of the browser, and says how to go on with a copy of it", async () => {
  session("in-terminal").releaseWithoutClosing(); session("in-browser").releaseWithoutClosing();
  const descriptors = new NativeTaskDescriptors(workspace), clientRequestId = randomUUID(), principalId = "session:LOCAL_USER:somebody", now = Date.now();
  descriptors.lock(() => { descriptors.write({ kind: "amc/studio-native-task/v1", taskId: nativeTaskId(principalId, clientRequestId), principalId, agentId: "default", demo: false,
    sessionId: "in-browser", provider: "stub", model: null, tools: "none", toolsDigest: null, maxSteps: 2, maxTokens: 64, createdAt: now, updatedAt: now, revision: 1,
    pendingTurn: false, closed: false, submissions: [{ clientRequestId, bodyHash: sha256Hex("body"), revision: 1 }] }); });
  expect(resolveLatestSession({ workspace, agentId: "default" })).toMatchObject({ ok: true, session: { sessionId: "in-terminal" }, newerInBrowser: "in-browser" });
  const { continuedSession } = await import("../src/cli/agentLoopContinuityOptions.js");
  const said: string[] = [], hint = "Your newest chat was begun in the browser. To go on with a copy of it here, type: amc session open in-browser";
  expect(continuedSession({ log: vi.fn(), error: line => said.push(line), fail: vi.fn() }, { workspace, agentId: "default" })).toBe("in-terminal");
  expect(said).toEqual([hint]);
  expect(resolveLatestSession({ workspace, agentId: "reviewer" })).not.toHaveProperty("newerInBrowser");
});

import { chatToContinue } from "../src/setup/nativeChatContinue.js";
import { NOBODY_AT_TERMINAL } from "../src/vault/nobodyHere.js";
import * as picker from "../src/setup/starterAi.js";
import * as choices from "../src/setup/terminalChoices.js";

it.each(["copy", "earlier", "no terminal", "script"])("continue handles a newer live chat with the choice %s", async choice => {
  session("earlier").releaseWithoutClosing();
  const live = session("newest"), io = { log: vi.fn(), error: vi.fn(), fail: vi.fn() };
  const input = process.stdin.isTTY, output = process.stdout.isTTY;
  try {
    if (choice === "script") live.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { auditType: NOBODY_AT_TERMINAL } });
    Object.assign(process.stdin, { isTTY: choice !== "no terminal" });
    Object.assign(process.stdout, { isTTY: choice !== "no terminal" });
    vi.spyOn(choices, "plainLines").mockReturnValue(false);
    const choose = vi.fn(async () => choice);
    vi.spyOn(picker, "rowPicker").mockReturnValue(choose as ReturnType<typeof picker.rowPicker>);
    const chosen = await chatToContinue(io, {}, { workspace, agentId: "default" });
    if (choice === "no terminal") {
      expect(chosen).toBeNull();
      expect(io.error).toHaveBeenCalledWith("Your newest chat is open in another window. Close it there first.");
      expect(io.fail).toHaveBeenCalledOnce();
    } else expect(chosen).toEqual(choice === "copy" ? { forkFrom: "newest", asBegun: true } : { session: "earlier" });
    if (choice === "copy" || choice === "earlier") expect(choose).toHaveBeenCalledWith(expect.any(String), [
      expect.objectContaining({ value: "copy" }), expect.objectContaining({ value: "earlier" })
    ]);
    else expect(choose).not.toHaveBeenCalled();
  } finally {
    Object.assign(process.stdin, { isTTY: input }); Object.assign(process.stdout, { isTTY: output });
    vi.restoreAllMocks();
    live.releaseWithoutClosing();
  }
});

it.each(["1234abcd", "unknown", "1234"])("session show uses a unique short number (%s)", async typed => {
  const { clearAgentMarkersForTest } = await import("./helpers/agentMarkers.js");
  clearAgentMarkersForTest();
  const first = "1234abcd-015b-4898-8d0e-387a156fd7a1";
  const { seedChat } = await import("./helpers/recordedChat.js");
  seedChat(workspace, first, "Price?", "Four.");
  seedChat(workspace, "1234efab-015b-4898-8d0e-387a156fd7a2", "When?", "Tomorrow.");
  const cwd = process.cwd(), code = process.exitCode;
  const out = vi.spyOn(console, "log").mockImplementation(() => {});
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    process.chdir(workspace);
    const program = new Command().exitOverride();
    registerSessionCommands(program);
    const shown = program.parseAsync(["session", "show", typed, "--json"], { from: "user" });
    if (typed === "1234") {
      await expect(shown).rejects.toThrow("Two chats begin with 1234. Type more letters.");
      expect(out).not.toHaveBeenCalled();
      return;
    }
    await shown;
    if (typed === "1234abcd") {
      expect(error).not.toHaveBeenCalled();
      expect(JSON.parse(String(out.mock.calls[0]?.[0]))).toMatchObject({ sessionId: first });
    } else {
      expect(out).not.toHaveBeenCalled();
      expect(error.mock.calls.flat().join(" ")).toContain("No events found for session " + typed);
      expect(process.exitCode).toBe(1);
    }
  } finally { process.chdir(cwd); process.exitCode = code; out.mockRestore(); error.mockRestore(); }
});

it("Enter leaves the numbered list of chats without opening one or asking for a passphrase", async () => {
  const vault = await import("../src/setup/nativeChatVault.js");
  const question = vi.fn(async () => ""), close = vi.fn(), password = vi.fn(async () => null);
  const terminal = [process.stdin, process.stdout].map(stream => [stream, Object.getOwnPropertyDescriptor(stream, "isTTY")] as const);
  const io = { log: vi.fn(), error: vi.fn(), fail: vi.fn() };
  session("earlier").releaseWithoutClosing();
  const live = session("newest");
  try {
    for (const [stream] of terminal) Object.defineProperty(stream, "isTTY", { configurable: true, value: true });
    vi.spyOn(choices, "plainLines").mockReturnValue(true);
    vi.spyOn(vault, "defaultChatVaultDeps").mockReturnValue({
      ...vault.defaultChatVaultDeps(), env: {}, operator: () => true, remembered: () => null, local: () => null, ask: password
    });
    vi.doMock("node:readline/promises", async importOriginal => ({
      ...await importOriginal<typeof import("node:readline/promises")>(), createInterface: () => ({ question, close })
    }));
    expect(await chatToContinue(io, {}, { workspace, agentId: "default" })).toBeNull();
    expect(io.log).toHaveBeenCalledWith("1. Go on in a copy of it here");
    expect(io.log).toHaveBeenCalledWith(expect.stringContaining("2. Go on with the chat before it:"));
    expect(question).toHaveBeenCalledWith("What do you want to do? Type a number (Enter leaves): ");
    expect(close).toHaveBeenCalledOnce();
    expect(password).not.toHaveBeenCalled();
    expect(io.log).toHaveBeenLastCalledWith("No chat was opened.");
    expect(io.fail).not.toHaveBeenCalled();
  } finally {
    vi.doUnmock("node:readline/promises");
    vi.restoreAllMocks();
    for (const [stream, before] of terminal) {
      if (before) Object.defineProperty(stream, "isTTY", before);
      else Reflect.deleteProperty(stream, "isTTY");
    }
    live.releaseWithoutClosing();
  }
});

async function sessionCommand(...args: string[]) {
  const program = new Command().exitOverride();
  registerSessionCommands(program);
  const lines: string[] = [], errors: string[] = [];
  const cwd = process.cwd(), previous = process.exitCode;
  const printed = vi.spyOn(console, "log").mockImplementation((...words) => { lines.push(words.join(" ")); });
  const problem = vi.spyOn(console, "error").mockImplementation((...words) => { errors.push(words.join(" ")); });
  const exit = vi.spyOn(process, "exit").mockImplementation(code => { throw new Error("session exit " + code); });
  try {
    process.chdir(workspace);
    await program.parseAsync(["session", ...args], { from: "user" }).catch((error: unknown) => {
      if (!(error instanceof Error) || error.message !== "session exit 0" || !exit.mock.calls.length) throw error;
    });
    expect(errors).toEqual([]);
    return lines;
  } finally {
    process.chdir(cwd);
    process.exitCode = previous;
    exit.mockRestore();
    problem.mockRestore();
    printed.mockRestore();
  }
}

it.each([false, true])("recovery adds no answer to a live or a finished chat (finished %s)", async finished => {
  const id = "garden", writer = session(id, { seal: finished });
  if (finished) writer.close({ reason: "completed" });
  try {
    const before = summarizeNativeSessions(workspace, "default");
    const result = await sessionCommand("recover", id, "--stale-after", "600000", "--json");
    expect(JSON.parse(result.join(""))).toMatchObject({
      sessionId: id, verdict: finished ? "RECOVERED" : "INDETERMINATE", wonClaim: false, closed: finished,
      syntheticTurnEnds: 0, syntheticStepEnds: 0,
      reason: finished ? "session already closed" : expect.stringContaining("threshold 600000ms")
    });
    expect(summarizeNativeSessions(workspace, "default")).toEqual(before);
  } finally { writer.disposeWithoutClosing(); }
});

it("a person can check a finished chat separately and continue the earlier open conversation", async () => {
  const { pinWorkspaceMonitor } = await import("./helpers/trustContext.js");
  pinWorkspaceMonitor(workspace);
  session("earlier").releaseWithoutClosing();
  const id = randomUUID(), done = session(id), file = join(workspace, "garden.amcproof.json");
  done.close({ reason: "completed" });
  done.disposeWithoutClosing();
  expect((await sessionCommand("anchor", id)).join(" ")).toContain("Anchored session " + id);
  const exported = await sessionCommand("proof", id, "--out", file);
  expect(exported.join(" ")).toContain("Wrote " + file);
  const fingerprint = exported.at(-1)!.trim();
  expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
  const checked = await sessionCommand("verify-proof", file, "--expect-auditor-key", fingerprint, "--json");
  expect(JSON.parse(checked.join(""))).toMatchObject({ ok: true, sessionId: id });
  expect(resolveLatestSession({ workspace, agentId: "default" })).toMatchObject({ ok: true, session: { sessionId: "earlier" } });
});

it.each(["ask", "goal"])("--continue recognises whether the running %s has a window of its own", command => {
  session("previous").releaseWithoutClosing();
  const running = session("active", { turns: 0 });
  try {
    if (command === "ask") {
      running.startTurn({ trigger: "user" });
      running.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { auditType: "ONE_QUESTION" } });
    } else {
      running.recordLoopEvent({ kind: "delegation-started", childSessionId: "round", childRunAs: "goal-round",
        packetId: "packet", governedAs: "default", depth: 1 });
    }
    expect(summarizeNativeSessions(workspace, "default")[0]).toMatchObject({ sessionId: "active", state: "active" });
    const latest = resolveLatestSession({ workspace, agentId: "default", brokenOff: true });
    expect(latest).toMatchObject({ ok: true, session: { sessionId: "previous" } });
    expect(latest.newerOpen).toBe(command === "goal" ? "active" : undefined);
  } finally { running.disposeWithoutClosing(); }
});

it.each([true, false])("session show opens protected chat words only after the person answers (terminal %s)", async terminal => {
  clearAgentMarkersForTest();
  await protectChatRecords(workspace);
  const id = randomUUID();
  seedChat(workspace, id, "What time is it?", "It is noon.");
  lockVault(workspace);
  const passphrase = process.env.AMC_VAULT_PASSPHRASE!;
  vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
  vi.stubEnv("AMC_VAULT_PASSPHRASE_FILE", undefined);
  vi.stubEnv("AMC_VAULT_REMEMBER", "0");
  const streams = [process.stdin, process.stdout].map(stream => [stream, Object.getOwnPropertyDescriptor(stream, "isTTY")] as const);
  const exitCode = process.exitCode;
  try {
    for (const [stream] of streams) Object.defineProperty(stream, "isTTY", { configurable: true, value: terminal });
    vi.spyOn(process, "cwd").mockReturnValue(workspace);
    const ask = vi.spyOn(inquirer, "prompt").mockResolvedValue({ passphrase });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const program = new Command().exitOverride();
    registerSessionCommands(program);
    await program.parseAsync(["session", "show", id], { from: "user" });
    const words = log.mock.calls.flat().join("\n");
    expect(ask).toHaveBeenCalledTimes(terminal ? 1 : 0);
    expect(words).not.toContain("[text: not readable here]");
    if (terminal) {
      expect(words).toContain("What time is it?");
      expect(words).toContain("It is noon.");
      expect(words).not.toContain(LOCKED_CHAT);
    } else {
      expect(words).toContain(LOCKED_CHAT);
      expect(words).not.toContain("It is noon.");
    }
  } finally {
    vi.restoreAllMocks();
    process.exitCode = exitCode;
    for (const [stream, old] of streams) {
      if (old) Object.defineProperty(stream, "isTTY", old);
      else Reflect.deleteProperty(stream, "isTTY");
    }
  }
});
