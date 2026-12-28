import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { agentToolset } from "../src/agent/agentToolset.js";
import { initBudgets } from "../src/budgets/budgets.js";
import { openLedger, verifyLedgerIntegrity } from "../src/ledger/ledger.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { SessionService } from "../src/session/sessionService.js";
import { initWorkspaceWithoutActionPolicy } from "./helpers/actionPolicyFixtures.js";

/**
 * Tool evidence must name a session that exists.
 *
 * `agentToolset` used to default to `toolset-${agentId}`, which nothing ever
 * created, so any run that actually CALLED a tool wrote rows referencing a
 * missing session and `verifyLedgerIntegrity` failed. Nothing caught it: no test
 * in the repository executed a tool and then verified the ledger, and the type
 * made the id optional so every call site looked correct.
 *
 * These two tests are the pair that closes it — one that a real tool call leaves
 * the ledger sound, and one that the failure is detectable at all.
 */

const dirs: string[] = [];
const open: { close(): void }[] = [];

function workspace(): string {
  process.env["AMC_VAULT_PASSPHRASE"] = "toolset-session-passphrase";
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-toolsess-")));
  dirs.push(dir);
  initWorkspaceWithoutActionPolicy({ workspacePath: dir, agentId: "default", trustBoundaryMode: "isolated" }); // AXR-02 "not configured": never had an Action Policy; this file is not about it.
  initBudgets(dir, "default");
  mkdirSync(join(dir, "workspace"), { recursive: true });
  writeFileSync(join(dir, "workspace", "n.txt"), "hello");
  return dir;
}

const call = (name: string, args: unknown, sessionId: string) => ({
  callId: `c-${name}`,
  toolName: name,
  rawArguments: JSON.stringify(args),
  sessionId,
  turn: 1,
  step: 1,
  parentToken: null,
  dispatch: "native" as const,
  signal: new AbortController().signal
});

afterEach(() => {
  for (const handle of open.splice(0)) {
    try { handle.close(); } catch { /* already closed */ }
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("tool evidence names a session that exists", () => {
  it("leaves the ledger verifiable after a real tool call", async () => {
    const dir = workspace();
    const ledger = openLedger(dir);
    const sessionId = "run-under-test";
    ledger.startSession({ sessionId, runtime: "amc", binaryPath: "test", binarySha256: "abc" });

    const toolset = agentToolset({ workspace: dir, agentId: "default", sessionId });
    open.push(toolset);
    await toolset.seam.execute(call("fs.read", { path: "workspace/n.txt" }, sessionId));
    toolset.close();
    // Sealed AFTER the work, not before: a seal commits to the session's final
    // event hash, so sealing first and then appending reports a hash mismatch.
    ledger.sealSession(sessionId);

    const verdict = await verifyLedgerIntegrity(dir);
    expect(verdict.errors).toEqual([]);
  });

  // P1-78: these rows used to be written and then failed verification ("references missing session"). A writer-less
  // toolset now refuses to write a row its session cannot make verifiable, so the call is refused and nothing is written.
  for (const [state, prepare] of [
    ["a session nobody started", (_dir: string) => undefined],
    ["a session already sealed", (dir: string) => {
      const ledger = openLedger(dir);
      ledger.startSession({ sessionId: "toolset-default", runtime: "amc", binaryPath: "test", binarySha256: "abc" });
      ledger.sealSession("toolset-default");
      ledger.close();
    }]
  ] as const) {
    it(`refuses, and writes nothing, for a tool call recorded against ${state}`, async () => {
      const dir = workspace();
      prepare(dir);
      const toolset = agentToolset({ workspace: dir, agentId: "default", sessionId: "toolset-default" });
      open.push(toolset);
      const result = await toolset.seam.execute(call("fs.read", { path: "workspace/n.txt" }, "toolset-default"));
      toolset.close();

      expect(JSON.stringify(result)).not.toContain('"outcome":"OK"');
      expect(JSON.stringify(result)).toContain("UNVERIFIABLE_TOOL_EVIDENCE");
      const ledger = openLedger(dir);
      try {
        expect(ledger.getAllEvents().filter((event) => event.session_id === "toolset-default")).toEqual([]);
      } finally {
        ledger.close();
      }
      expect((await verifyLedgerIntegrity(dir)).errors).toEqual([]);
    });
  }
});

/**
 * Fail-closed evidence (P1-78): a call whose rows cannot be written verifiably never reaches its body. A writer that
 * cannot append refuses the call; a writer closed mid-session refuses the next one; a write that fails after a body ran
 * (an in-flight effect that cannot be undone) fails the toolset, so every later call is refused.
 */
describe("a tool call whose evidence cannot be written does not run", () => {
  const write = (name: string) => call("fs.write", { path: `workspace/output/${name}.txt`, content: "x" }, "writer-session");
  const ready = (): string => {
    const dir = workspace();
    writeRuntimeFirewallPolicy({ workspace: dir, mode: "observe" });
    mkdirSync(join(dir, "workspace", "output"), { recursive: true });
    return dir;
  };
  const ran = (dir: string, name: string): boolean => existsSync(join(dir, "workspace", "output", `${name}.txt`));

  it("refuses the call when the writer throws on append, and nothing happens", async () => {
    const dir = ready();
    const toolset = agentToolset({ workspace: dir, agentId: "default", sessionId: "writer-session",
      recorder: { recordProjectedEvidence: () => { throw new Error("disk full"); } } });
    open.push(toolset);
    const result = JSON.stringify(await toolset.seam.execute(write("a")));
    expect(result).not.toContain('"outcome":"OK"');
    expect(result).toContain("UNVERIFIABLE_TOOL_EVIDENCE");
    expect(ran(dir, "a"), "the body never ran").toBe(false);
  });

  it("refuses the next call once the writer is closed mid-session, and nothing happens", async () => {
    const dir = ready();
    const session = new SessionService(dir);
    session.open({ sessionId: "writer-session", agentId: "default", harnessVersion: "1", compositionDigest: "0".repeat(64), policyDigest: "0".repeat(64) });
    session.startTurn({ trigger: "user" });
    session.startStep();
    const toolset = agentToolset({ workspace: dir, agentId: "default", sessionId: "writer-session", recorder: session });
    open.push(toolset);
    expect(JSON.stringify(await toolset.seam.execute(write("first")))).toContain('"outcome":"OK"');
    session.endStep({ stopReason: "end_turn", usage: null });
    session.endTurn({ reason: "complete" });
    session.sealTurn();
    session.close({ reason: "done" });
    const result = JSON.stringify(await toolset.seam.execute(write("second")));
    expect(result).not.toContain('"outcome":"OK"');
    expect(result).toContain("UNVERIFIABLE_TOOL_EVIDENCE");
    expect(ran(dir, "second"), "the body never ran").toBe(false);
  });

  it("refuses every later call once a row is lost after a body ran", async () => {
    const dir = ready();
    let appends = 0;
    // Accepts the session's effective-policy receipt, then fails: the first call's body runs, its rows are lost.
    const toolset = agentToolset({ workspace: dir, agentId: "default", sessionId: "writer-session",
      recorder: { recordProjectedEvidence: () => { appends += 1; if (appends > 1) throw new Error("writer lost its fence"); return null; } } });
    open.push(toolset);
    await toolset.seam.execute(write("first"));
    expect(ran(dir, "first"), "the in-flight effect happened").toBe(true);
    const result = JSON.stringify(await toolset.seam.execute(write("second")));
    expect(result).toContain("UNVERIFIABLE_TOOL_EVIDENCE");
    expect(ran(dir, "second"), "no call runs after a lost row").toBe(false);
  });
});

import { symlinkSync } from "node:fs";
import { startingToolsConfig, fencedCommandTool } from "../src/setup/startingRules.js";
import { initToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { nativeShellSandboxPolicy } from "../src/sandbox/nativeSandboxPolicy.js";
import { copyPlace, copyTop } from "../src/toolhub/copyPlaces.js";
import { copyGuard, copyRefusal, lookIn } from "../src/tools/chatCopy.js";
import { copyOfRows, placeInCopy } from "../src/session/chatCopyRow.js";
import { copyForRun, copyToGoOnIn } from "../src/cli/copyOption.js";
import { assertFolderCopy, namesInCopy } from "../src/studio/chatCopyFolder.js";
import { pathPatterns } from "../src/toolhub/pathPatterns.js";
import { settledArguments } from "../src/tools/toolArguments.js";

function copies() {
  const dir = workspace();
  for (const name of ["red", "blue"]) {
    const top = copyTop(dir, name);
    mkdirSync(top, { recursive: true });
    writeFileSync(join(top, ".git"), "fixture");
    writeFileSync(join(top, "readme"), name);
  }
  return dir;
}

it("the copy checks every path in a request before a person can approve it", () => {
  const dir = copies(), top = copyTop(dir, "red");
  symlinkSync(copyTop(dir, "blue"), join(top, "other"), "dir");
  const read = (path: string) => settledArguments(undefined, "fs.read", { path }, "red")?.arguments ?? { path };
  const inside = read("readme");
  expect(inside).toEqual({ path: copyPlace("red") + "/readme" });
  expect(copyRefusal(dir, "red", "fs.read", inside)).toBeNull();
  for (const path of ["../blue/readme", "./../blue/readme", ".././blue/readme", "../blue/./readme", "sub/../../blue/readme",
    ".agents/copies/red/../blue/readme", "../blue//readme", "../blue/sub/../readme", join(dir, "workspace/n.txt"),
    join(copyTop(dir, "blue"), "readme"), "other/readme", "../../../workspace/n.txt"]) {
    expect(copyRefusal(dir, "red", "fs.read", read(path)), path).toContain("outside");
  }
  expect(copyRefusal(dir, "red", "fs.read", { ...inside, file_path: "workspace/n.txt" })).toContain("outside");
  expect(copyRefusal(dir, "red", "fs.read", {})).toContain("Name a path");
  expect(copyRefusal(dir, "red", "bash", {})).toContain("not one of its tools");
  expect(() => lookIn(dir, copyPlace("blue"), "red")).toThrow();
});

it.each(["ls", "glob", "grep"])("%s without a path starts at the top of the chat's copy", name => {
  const dir = copies(), args = settledArguments(undefined, name, {}, "red")!;
  expect(args.arguments).toEqual({ path: copyPlace("red") });
  expect(lookIn(dir, String(args.arguments.path), "red")).toEqual({ folder: copyTop(dir, "red"), full: copyTop(dir, "red"), rel: "" });
});

it("the signed file and shell exclusions follow each copy", () => {
  const dir = copies(), config = startingToolsConfig(), bash = fencedCommandTool();
  initToolsConfig(dir, { tools: { ...config.tools, allowedTools: [...config.tools.allowedTools,
    { ...bash, nativeSandbox: { ...bash.nativeSandbox!, readDeny: ["private.txt"] } }] } });
  const closed = pathPatterns([], ["./private.txt"]), policy = nativeShellSandboxPolicy(dir, 1000);
  for (const top of ["", copyPlace("red"), copyPlace("blue")]) {
    expect(closed(join(top, "private.txt"))).not.toBeNull();
    expect(closed(join(top, "public.txt"))).toBeNull();
    expect(policy.readDeny).toContain(join(dir, top, "private.txt"));
  }
});

it("a copy admits file and record tools and leaves the shell off even with an explicit switch", () => {
  const dir = copies();
  writeRuntimeFirewallPolicy({ workspace: dir, mode: "observe" });
  const config = startingToolsConfig();
  initToolsConfig(dir, { tools: { ...config.tools, allowedTools: [...config.tools.allowedTools, fencedCommandTool()] } });
  const tools = agentToolset({ workspace: dir, agentId: "default", sessionId: "copy-tools", folderCopy: "red", unconfinedShell: "cli-flag" });
  open.push(tools);
  expect(tools.readiness.shell.offered).toBe(false);
  const offered = tools.seam.schemas()!.map(tool => tool.name);
  expect([...offered].sort()).toEqual(["fs.read", "fs.write", "fs.edit", "ls", "glob", "grep", "plan", "amc_look", "ask_user", "todo"].sort());
  expect(offered.filter(name => ["bash", "delegate", "job_start", "apply_patch", "tool_search"].includes(name))).toEqual([]);
  expect(namesInCopy("red", ["bash", "fs.read", "ls", "delegate"])).toEqual(["fs.read", "ls"]);
  expect(() => namesInCopy("red", ["bash"])).toThrow(/None of these tools/);
});

it("the signed copy follows the session and every tool checks the same name", async () => {
  const dir = copies(), session = new SessionService(dir);
  session.open({ agentId: "default", harnessVersion: "1", compositionDigest: "0".repeat(64), policyDigest: "0".repeat(64) });
  try {
    placeInCopy(session, "red");
    placeInCopy(session, "red");
    expect(copyOfRows(session.readEvents())).toBe("red");
    const run = { from: session.sessionId, toolMode: "workspace", beside: false };
    expect(copyForRun(dir, undefined, run)).toEqual({ name: "red" });
    expect(copyForRun(dir, "blue", run)).toHaveProperty("refused");
    expect(copyForRun(dir, undefined, { ...run, beside: true })).toHaveProperty("refused");
    for (const name of [undefined, "blue"]) {
      const guard = copyGuard(dir, name, () => session.readEvents());
      for (const tool of ["fs.read", "ls", "todo", "plan", "bash"]) {
        expect(await guard({ name: tool, arguments: { path: "readme" }, token: "t", callId: "c", rootCallId: "c",
          agentId: "default", workspace: dir, actionClass: "READ_ONLY", requestedMode: "EXECUTE", effectiveMode: "EXECUTE", parentToken: null })).toContain("does not know that copy");
      }
    }
    expect(copyToGoOnIn(dir, session.sessionId)).toBe("red");
    rmSync(copyTop(dir, "red"), { recursive: true });
    expect(() => copyToGoOnIn(dir, session.sessionId)).toThrow(/gone/);
    expect(() => assertFolderCopy(dir, { agentId: "default", tools: "workspace", folderCopy: "red" })).toThrow(expect.objectContaining({ code: "NATIVE_COPY_REFUSED", statusCode: 409 }));
  } finally { session.disposeWithoutClosing(); }
});

it("a copy resolves the requested path before approval and keeps closed files out of the tool", async () => {
  const dir = copies(), session = new SessionService(dir);
  writeRuntimeFirewallPolicy({ workspace: dir, mode: "observe" });
  initToolsConfig(dir, startingToolsConfig());
  session.open({ agentId: "default", harnessVersion: "1", compositionDigest: "0".repeat(64), policyDigest: "0".repeat(64) });
  try {
    placeInCopy(session, "red");
    session.startTurn({ trigger: "user" });
    session.startStep();
    const tools = agentToolset({ workspace: dir, agentId: "default", sessionId: session.sessionId, folderCopy: "red", recorder: session });
    open.push(tools);
    const read = (path: string) => {
      const request = call("fs.read", { path }, session.sessionId);
      return { ...request, callId: path, ...tools.seam.coerceArguments!(request) };
    };
    const request = read("readme");
    expect(JSON.parse(request.rawArguments)).toEqual({ path: copyPlace("red") + "/readme" });
    expect("coercions" in request && request.coercions).toContainEqual({ field: "path", from: "folder", to: "copy red" });
    expect(await tools.seam.denialBeforeApproval!(request)).toBeNull();
    expect(JSON.stringify(await tools.seam.execute(request))).toContain("red");
    writeFileSync(join(copyTop(dir, "red"), ".env"), "closed fixture");
    for (const path of ["../blue/readme", ".git", ".env"]) {
      const ask = read(path);
      expect(await tools.seam.denialBeforeApproval!(ask), path).not.toBeNull();
      const result = JSON.stringify(await tools.seam.execute(ask));
      expect(result, path).not.toContain('"outcome":"OK"');
      expect(result, path).not.toContain("closed fixture");
    }
  } finally { session.disposeWithoutClosing(); }
});

it("an incomplete file request in a copy gives the AI a parse error and asks for no decision", async () => {
  const dir = copies(), sessionId = "copy-invalid-call";
  writeRuntimeFirewallPolicy({ workspace: dir, mode: "observe" });
  initToolsConfig(dir, startingToolsConfig());
  const tools = agentToolset({ workspace: dir, agentId: "default", sessionId, folderCopy: "red" });
  open.push(tools);
  const request = { ...call("fs.write", {}, sessionId), rawArguments: '{"path":"readme","content":' };
  expect(tools.seam.authorizationIntent!(request)).toBeNull();
  expect(tools.seam.signedRule!(request)).toBeNull();
  expect(await tools.seam.denialBeforeApproval!(request)).toBeNull();
  expect(await tools.seam.execute(request)).toMatchObject({
    outcome: "ERROR", content: expect.stringContaining('could not parse arguments for "fs.write"'), denied: false
  });
});

it("a cancelled write leaves the file in the copy untouched", async () => {
  const dir = copies(), sessionId = "copy-cancelled";
  writeRuntimeFirewallPolicy({ workspace: dir, mode: "observe" });
  initToolsConfig(dir, startingToolsConfig());
  const tools = agentToolset({ workspace: dir, agentId: "default", sessionId, folderCopy: "red" });
  open.push(tools);
  const request = call("fs.write", { path: copyPlace("red") + "/readme", content: "changed" }, sessionId);
  expect(await tools.seam.execute({ ...request, signal: AbortSignal.abort() })).toMatchObject({
    outcome: "CANCELLED", denied: false, timedOut: false
  });
  expect(readFileSync(join(copyTop(dir, "red"), "readme"), "utf8")).toBe("red");
});
