/** Real CLI/PTY workflow contracts with scripted provider responses. These
 * timings and input counts measure automation, not human usability. */
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { addUser, initUsersConfig } from "../src/auth/authApi.js";
import { parseShellCommandPlan } from "../src/enforce/shellCommandPlan.js";
import { readEventPayload } from "../src/session/eventPayload.js";
import { readLoopInboxMeta } from "../src/session/loopEventMeta.js";
import { loadSessionEventHistory } from "../src/session/sessionEventHistory.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { readNativeSessionEvents } from "../src/session/readNativeSessionEvents.js";
import { NativeTaskDescriptors, nativeTaskId } from "../src/studio/nativeTaskDescriptors.js";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const driver = fileURLToPath(new URL("./fixtures/nativeInteractiveTasksPty.py", import.meta.url));
const roots: string[] = [];
type MeasurementScope = "scripted-chat-cli-pty" | "scripted-native-run-cli-pty";
const measurements: { task: string; steps: number; elapsedMs: number; scope: MeasurementScope }[] = [];
interface Action { waitFor?: string; send?: string; resize?: [number, number] }
interface TerminalResult { code: number; output: string; steps: number; elapsedMs: number; failure: string | null; parsedJson?: unknown; jsonDiagnosticTail?: string }
const passphrase = "native-interactive-task-fixture-passphrase";

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});
function workspace(): string {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", passphrase);
  vi.stubEnv("AMC_SESSION_STORE", "sqlite");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-interactive-tasks-"))); roots.push(root, checkpoints(root));
  initWorkspace({ workspacePath: root, agentId: "default", trustBoundaryMode: "isolated" });
  mkdirSync(join(root, "credentials"), { mode: 0o700 });
  writeFileSync(join(root, "credentials", "refs.yaml"), "{}\n", { mode: 0o600 });
  return root;
}
// AMC_HOME sits inside the workspace, so the control-checkpoint root it implies would too, and that root is refused.
const checkpoints = (root: string) => `${root}-controls`;
function environment(root: string): NodeJS.ProcessEnv {
  return { ...process.env, AMC_SESSION_STORE: "sqlite", AMC_VAULT_PASSPHRASE: passphrase, AMC_CONTROL_CHECKPOINT_DIR: checkpoints(root),
    AMC_AGENT_ID: "default", AMC_HOME: join(root, "home"), AMC_TRUST_WORKSPACE: "1", NO_COLOR: "1", FORCE_COLOR: "0", TERM: "dumb" };
}
function route(root: string): string[] {
  return ["--provider", "stub", "--tools", "echo", "--max-steps", "2", "--max-tokens", "64", "--no-delegate",
    "--credentials-home", join(root, "credentials"), "--credentials-file", join(root, "credentials", "refs.yaml")];
}
function seedSession(root: string): string {
  const result = spawnSync(process.execPath, [cli, "agent-loop", "run", ...route(root), "--keep-open", "--json", "--", "Seed released session for navigation"],
    { cwd: root, env: environment(root), encoding: "utf8", timeout: 45_000, maxBuffer: 2 * 1024 * 1024 });
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr || result.stdout).toBe(0);
  // This is the actual machine-mode stdout contract, kept separate from PTY output.
  const summary = JSON.parse(result.stdout) as { sessionId: string; driverStatus: string };
  expect(summary.driverStatus).toBe("idle");
  expect(summary.sessionId).toEqual(expect.any(String));
  return summary.sessionId;
}
async function terminal(root: string, args: string[], actions: Action[], options: { term?: string; screenReader?: boolean; nativeCommand?: "chat" | "run"; captureJson?: boolean; colour?: boolean; person?: boolean } = {}): Promise<TerminalResult> {
  const env: NodeJS.ProcessEnv = { ...environment(root), TERM: options.term ?? "dumb" };
  if (options.screenReader === true) env.SCREEN_READER = "1";
  if (options.person === true) for (const marker of AGENT_ENV_MARKERS) delete env[marker];
  if (options.colour === true) { delete env.NO_COLOR; env.FORCE_COLOR = "1"; }
  const child = spawn("python3", [driver], { cwd: root, env, stdio: "pipe", shell: false });
  let stdout = "", stderr = "", failure: Error | undefined;
  const timer = setTimeout(() => { failure = new Error("PTY task exceeded 100 seconds"); child.kill("SIGTERM"); }, 100_000);
  child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
  child.stdout.on("data", (text: string) => { stdout += text; });
  child.stderr.on("data", (text: string) => { stderr += text; });
  child.stdin.end(JSON.stringify({ cwd: root, command: [process.execPath, cli, "agent-loop", options.nativeCommand ?? "chat", ...args],
    env, actions, waitSeconds: 25, captureJson: options.captureJson === true }));
  return new Promise((resolveResult, reject) => {
    child.once("error", error => { failure = error; });
    child.once("close", () => {
      clearTimeout(timer);
      if (failure) { reject(failure); return; }
      let result: TerminalResult;
      try { result = JSON.parse(stdout) as TerminalResult; }
      catch { reject(new Error(`PTY driver did not return JSON: ${stderr}\n${stdout}`)); return; }
      const transcriptDir = resolve("tmp/native-interactive-task-transcripts"); mkdirSync(transcriptDir, { recursive: true });
      writeFileSync(join(transcriptDir, `${Date.now()}-${process.hrtime.bigint()}.txt`), result.output);
      if (result.failure) { reject(new Error(`${result.failure}\n${result.output}\n${stderr}`)); return; }
      resolveResult(result);
    });
  });
}
function measured(task: string, result: TerminalResult, expectedSteps: number, scope: MeasurementScope = "scripted-chat-cli-pty"): void {
  expect(result.steps).toBe(expectedSteps);
  expect(Number.isFinite(result.elapsedMs) && result.elapsedMs >= 0, `elapsedMs ${result.elapsedMs}`).toBe(true);
  measurements.push({ task, steps: result.steps, elapsedMs: result.elapsedMs, scope });
  const file = resolve("tmp/native-interactive-task-metrics.json"); mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ schemaVersion: 1, humanUsability: "not-measured", tasks: measurements }, null, 2) + "\n");
  console.log(`WP30 scripted task ${task}: ${result.steps} input actions, ${result.elapsedMs} ms`);
}

describe.skipIf(process.platform === "win32")("WP30 measured native interactive tasks", () => {
  test("discover a command with help and Tab, resize, and cancel at the prompt", async () => {
    const root = workspace();
    const result = await terminal(root, route(root), [
      { waitFor: "you> ", send: "/help\r" },
      { waitFor: "/resume" },
      // Node readline treats a tab inside a pasted chunk as literal input.
      // Wait for echo/completion between key writes to model keyboard input.
      { waitFor: "you> ", send: "/fo" },
      { waitFor: "/fo", send: "\t" },
      { waitFor: "rk", send: "\r" },
      { waitFor: "There is no chat yet\\.", resize: [38, 12] },
      { waitFor: "you> ", send: "\u0003" },
      { waitFor: "again to leave", send: "\u0003" }
    ], { term: "xterm-256color" });
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("Ctrl+C empties the box or stops the work. Twice leaves.");
    expect(result.output).toContain("/fork");
    expect(result.output).not.toContain("Running stub/");
    measured("discover-fork-keyboard-resize", result, 7);
  }, 110_000);

  test("run a task, inspect recorded evidence, and read the explicit validation state", async () => {
    const root = workspace();
    const result = await terminal(root, route(root), [
      { waitFor: "you> ", send: "WP30 measured recording task\r" },
      { waitFor: "reply recorded" },
      { waitFor: "you> ", send: "/inspect\r" },
      { waitFor: "Transcript \\(what the model saw\\)" },
      { waitFor: "you> ", send: "/status all\r" },
      { waitFor: "Public task validation" },
      { waitFor: "you> ", send: "/exit\r" }
    ], { person: true });
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("Public task validation: not-requested.");
    expect(result.output).toContain("You wrote: WP30 measured recording task");
    // The step stands on the screen before the words that came after it.
    expect(result.output).toContain("✓ Used echo · WP30 measured recording task\nThese words are prepared. No AI read yours.");
    expect(result.output.match(/Used echo/g)).toHaveLength(1);
    expect(result.output).toContain("reply recorded · turn 1 complete");
    const sessionId = /Session ([A-Za-z0-9._-]+) · \d+ events/.exec(result.output)?.[1];
    expect(sessionId, result.output).toBeDefined();
    const events = readNativeSessionEvents(root, sessionId!);
    expect(events.some(row => row.event_type === "turn/seal"), result.output).toBe(true);
    expect(events.at(-1)?.event_type, result.output).toBe("session/release");
    measured("run-inspect-validation-state", result, 4);
  }, 110_000);

  test("the printed command starts a copy with another model after a tool ran", async () => {
    const root = workspace(), { server, port, asked } = await slowAi();
    const args = ["--provider", "ollama", "--base-url", `http://127.0.0.1:${port}`, "--credentials-file", join(root, "credentials", "refs.yaml"),
      "--tools", "echo", "--max-steps", "4", "--max-tokens", "256"];
    try {
      const first = await terminal(root, [...args, "--model", "made-up:4b"], [
        { waitFor: "you> ", send: "begin\r" }, { waitFor: "reply recorded" }, { waitFor: "you> ", send: "/exit\r" }
      ]);
      expect(first.code, first.output).toBe(0);
      const parent = loadSessionEventHistory({ workspace: root }).events.find(row => row.event_type === "tool/result")!.session_id;
      const before = readNativeSessionEvents(root, parent);
      const later = await terminal(root, [...args, "--model", "other:4b", "--session", parent], [{ waitFor: "you> ", send: "/exit\r" }]);
      const command = later.output.split("\n").find(line => line.includes("amc agent-loop chat "))!;
      expect(command, later.output).toContain(`--fork-from ${parent}`);
      const [copy] = parseShellCommandPlan(command).segments;
      expect(copy?.binary).toBe("amc");
      expect(copy?.argv.slice(0, 2)).toEqual(["agent-loop", "chat"]);
      const next = await terminal(root, copy!.argv.slice(2), [
        { waitFor: "you> ", send: "again\r" }, { waitFor: "you> ", send: "/exit\r" }
      ]);
      expect(next.code, next.output).toBe(0);
      expect(next.output).toContain("other:4b · reply recorded");
      expect(asked).toHaveLength(3);
      expect(asked[2]).toContain("begin");
      expect(asked[2]).toContain("again");
      expect(asked[2]).not.toContain('"role":"tool"');
      expect(readNativeSessionEvents(root, parent)).toEqual(before);
    } finally { server.closeAllConnections(); server.close(); }
  }, 220_000);

  test("the printed command takes a page chat to another company with its limits and its words", async () => {
    const root = workspace(), parent = seedSession(root), principalId = "session:LOCAL_USER:owner", clientRequestId = randomUUID();
    const store = new NativeTaskDescriptors(root), taskId = nativeTaskId(principalId, clientRequestId), now = Date.now();
    store.lock(() => store.write({ kind: "amc/studio-native-task/v1", taskId, principalId, agentId: "default", demo: false,
      sessionId: parent, provider: "stub", model: null, tools: "none", toolsDigest: null, maxSteps: 7, maxTokens: 256,
      settings: { "chat.command-time": 3, "chat.command-output": "16", "chat.stop-tokens": 12000 },
      createdAt: now, updatedAt: now, revision: 1, pendingTurn: false, closed: false,
      submissions: [{ clientRequestId, bodyHash: "b".repeat(64), revision: 1 }] }));
    const before = readNativeSessionEvents(root, parent), { server, port, asked } = await slowAi();
    try {
      const later = await terminal(root, ["--session", taskId, "--provider", "ollama", "--model", "other:4b",
        "--base-url", `http://127.0.0.1:${port}`, "--credentials-file", join(root, "credentials", "refs.yaml")],
        [{ waitFor: "you> ", send: "/exit\r" }]);
      const command = later.output.split("\n").find(line => line.includes("amc agent-loop chat "))!;
      expect(command, later.output).toContain(`--fork-from ${parent}`);
      const [copy] = parseShellCommandPlan(command).segments;
      expect(copy?.binary).toBe("amc");
      expect(copy?.argv.slice(0, 2)).toEqual(["agent-loop", "chat"]);
      const next = await terminal(root, copy!.argv.slice(2), [
        { waitFor: "you> ", send: "again\r" }, { waitFor: "you> ", send: "/status\r" }, { waitFor: "shows every detail" }, { waitFor: "you> ", send: "/exit\r" }
      ]);
      expect(next.code, next.output).toBe(0);
      expect(next.output).toContain("other:4b · reply recorded");
      expect(asked).toHaveLength(1);
      expect(asked[0]).toContain("Seed released session for navigation");
      expect(asked[0]).toContain("again");
      expect(asked[0]).not.toContain('"role":"tool"');
      expect(readNativeSessionEvents(root, parent)).toEqual(before);
      for (const pair of ["--max-steps 7", "--stop max-tokens:12000", "--command-minutes 3", "--command-output-kb 16"]) expect(command).toContain(pair);
      expect(next.output).toContain("This chat stops at 12,000 tokens.");
    } finally { server.closeAllConnections(); server.close(); }
  }, 220_000);

  test("a question after the last one that a limit allows gets a sentence and a command for the same address, and no report", async () => {
    const root = workspace(), { server, port, asked } = await slowAi(), address = `http://127.0.0.1:${port}`;
    try {
      const { output, code } = await terminal(root, ["--provider", "ollama", "--model", "small:4b", "--base-url", address, "--tools", "echo", "--stop", "max-turns:1"], [
        { waitFor: "you> ", send: "begin\r" }, { waitFor: "reply recorded" }, { waitFor: "you> ", send: "again\r" }, { waitFor: "/inspect shows it" }, { waitFor: "you> ", send: "/exit\r" }
      ]);
      expect(code, output).toBe(0);
      expect(asked).toHaveLength(2); // both for the first question
      expect(output).toContain("This chat reached 1 question, the limit that it has.");
      expect(output.replace(/\s+/g, " ")).toMatch(new RegExp(`amc chat --base-url ${address} (?:--continue|--session \\S+) --stop max-turns:2 `));
      expect(output).not.toMatch(/Run limit reached|run limits:|Recorded session usage|Task completion is not established/);
    } finally { server.closeAllConnections(); server.close(); }
  }, 120_000);

  test("a limit in dollars that nobody can count ends the chat with a sentence, and the command that AMC names goes on without it", async () => {
    const root = workspace(), { server, port, asked } = await slowAi();
    try {
      const { output, code } = await terminal(root, ["--provider", "ollama", "--model", "other:4b", "--base-url", `http://127.0.0.1:${port}`, "--tools", "none",
        "--credentials-file", join(root, "credentials", "refs.yaml"), "--stop", "max-cost-usd:3"], [
        { waitFor: "you> ", send: "begin\r" }, { waitFor: "/inspect shows it" }, { waitFor: "you> ", send: "again\r" }, { waitFor: "/inspect shows it" }, { waitFor: "you> ", send: "/exit\r" }
      ]);
      expect(code, output).toBe(0);
      expect(asked).toHaveLength(1); // the second question goes to nobody
      expect(output.replace(/\s+/g, " ").match(/AMC does not know what one step cost, so it cannot keep the limit of 3 dollars\. To go on in a copy /g)).toHaveLength(2);
      expect(output).not.toMatch(/Run limit reached|loop\/cancel|has no recorded ending|Recorded session usage|Task completion is not established/);
      const lines = [...new Set(output.split(/\r?\n/).filter(line => line.includes("amc chat --fork-from ")))];
      expect(lines, output).toHaveLength(1);
      const [copy] = parseShellCommandPlan(lines[0]!.trim()).segments;
      const next = await terminal(root, copy!.argv.slice(1), [{ waitFor: "you> ", send: "go on\r" }, { waitFor: "reply recorded" }, { waitFor: "you> ", send: "/exit\r" }]);
      expect(next.code, next.output).toBe(0);
      expect(asked).toHaveLength(2);
      expect(asked[1]).toContain("begin");
    } finally { server.closeAllConnections(); server.close(); }
  }, 220_000);

  test("plain lines for a screen reader: nothing moves the cursor between a question and the next one", async () => {
    const root = workspace();
    const result = await terminal(root, route(root), [
      { waitFor: "you> ", send: "Say it plainly\r" },
      { waitFor: "turn 1 complete" },
      { waitFor: "you> ", send: "/exit\r" }
    ], { term: "xterm-256color", screenReader: true });
    expect(result.code, result.output).toBe(0);
    const answer = result.output.slice(result.output.indexOf("Working ("), result.output.indexOf("turn 1 complete"));
    expect(answer).toMatch(/^Working \(stub\//);
    expect(answer).toContain("Say it plainly");
    expect(answer).not.toMatch(/\u001b\[[0-9;?]*[A-HJKSTfhl]|\r(?!\n)|\u0007/);
  }, 110_000);

  test("a shared folder asks for signed answers before the echo step and accepts cancel", async () => {
    const root = workspace();
    initUsersConfig({ workspace: root, username: "alice", password: randomUUID() });
    addUser({ workspace: root, username: "beth", password: randomUUID(), roles: ["APPROVER"] });
    const result = await terminal(root, [...route(root), "--approval-mode", "default"], [
      { waitFor: "you> ", send: "SH-SANDBOX-04 gated chat task\r" },
      { waitFor: "Type y to approve, n to deny, or cancel to stop this turn: ", send: "cancel\r" },
      { waitFor: "you> ", send: "/exit\r" }
    ]);
    // Chat wraps its prose at the terminal width, so the sentence is compared with line breaks folded.
    expect(result.output.replace(/\s+/g, " ")).toContain("Each person answers for this step only. To sign in, use the file from `amc approvals login`.");
    expect(result.output).not.toContain("requires an AMC parent with a dedicated IPC channel");
    expect(result.output).toContain("The agent wants to: Call the tool \"echo\"");
    expect(result.output).toContain("turn 1 cancelled");
    expect(result.output).toMatch(/✗ Did not use echo/);
    measured("gated-approval-mode-chat", result, 3);
  }, 110_000);

  test("find and inspect a released session, then explicitly resume without copying its ID", async () => {
    const root = workspace(), sessionId = seedSession(root);
    const result = await terminal(root, route(root), [
      { waitFor: "you> ", send: "/resume\r" },
      { waitFor: "Go on with which chat\\? Type a number \\(Enter cancels\\): ", send: "1\r" },
      { waitFor: "you> ", send: "WP30 explicit resumed task\r" },
      { waitFor: "reply recorded" },
      { waitFor: "you> ", send: "/exit\r" }
    ]);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("/inspect shows all of it. Your next question goes on from here.");
    const events = readNativeSessionEvents(root, sessionId);
    expect(events.filter(row => row.event_type === "session/resume")).toHaveLength(1);
    expect(events.filter(row => row.event_type === "turn/start")).toHaveLength(2);
    measured("find-inspect-resume-without-id-copy", result, 4);
  }, 110_000);

  test("cancel session selection without acquiring its writer or changing its native history", async () => {
    const root = workspace(), sessionId = seedSession(root);
    const before = readNativeSessionEvents(root, sessionId).map(row => row.event_hash);
    const result = await terminal(root, route(root), [
      { waitFor: "you> ", send: "/resume\r" },
      { waitFor: "Go on with which chat\\? Type a number \\(Enter cancels\\): ", send: "\r" },
      { waitFor: "Nothing was changed\\." },
      { waitFor: "you> ", send: "/exit\r" }
    ]);
    expect(result.code, result.output).toBe(0);
    expect(readNativeSessionEvents(root, sessionId).map(row => row.event_hash)).toEqual(before);
    measured("cancel-session-selection", result, 3);
  }, 110_000);

  test("interrupt the native run child boundary with Ctrl-C and retain its signed cancellation without retry", async () => {
    const root = workspace();
    // Chat intentionally has no fault-injection delay flag. Exercise the same
    // public run boundary it spawns, using the existing delayed stub rather than
    // a network server or a replacement runtime. This is native-run PTY proof,
    // not a claim that an active chat preview was exercised.
    const result = await terminal(root, [...route(root), "--think-ms", "10000", "--keep-open", "--stream", "--json",
      "--", "WP30 cancel this delayed native task"], [
      { waitFor: "step 1\\.1 [^\\n]*model", send: "\u0003" },
      { waitFor: "turn 1 ended: cancelled" }
    ], { nativeCommand: "run", captureJson: true });
    // A cancelled turn exits 3 (SH-UI-01 exit-code table); the old 0 encoded the defect that scripts could not tell.
    expect(result.code, result.output).toBe(3);
    expect(result.output).toContain("cancelling the turn (cause: user)");
    // The PTY combines stdout and stderr; the driver returns the exact JSON
    // frame and preserves its trailing diagnostic text separately. Strict
    // machine stdout parsing is covered independently by seedSession.
    expect(result.parsedJson, result.output).toEqual(expect.any(Object));
    expect(result.jsonDiagnosticTail).toEqual(expect.any(String));
    expect(result.output.endsWith(result.jsonDiagnosticTail!)).toBe(true);
    const summary = result.parsedJson as {
      sessionId: string; driverStatus: string; unsignedRows: number;
      endings: { reason: string; cancelCause: string; interrupted: boolean }[];
    };
    expect(summary.driverStatus).toBe("idle");
    expect(summary.unsignedRows).toBe(0);
    expect(summary.endings).toEqual([expect.objectContaining({ reason: "cancelled", cancelCause: "user", interrupted: false })]);
    const events = readNativeSessionEvents(root, summary.sessionId);
    expect(events.filter(row => row.event_type === "loop/cancel")).toHaveLength(1);
    expect(events.filter(row => row.event_type === "request/header")).toHaveLength(1);
    expect(events.filter(row => row.event_type === "loop/retry")).toHaveLength(0);
    expect(events.filter(row => row.event_type === "turn/end").map(row => JSON.parse(row.meta_json).reason)).toEqual(["cancelled"]);
    expect(events.at(-1)?.event_type).toBe("session/release");
    measured("interrupt-native-run-no-retry", result, 1, "scripted-native-run-cli-pty");
  }, 110_000);
});


test.skipIf(process.platform === "win32")("creates and navigates a signed bookmark through chat without changing its session", async () => {
  const root = workspace();
  const id = seedSession(root);
  const before = readNativeSessionEvents(root, id);
  const result = await terminal(root, [...route(root), "--session", id], [
    { waitFor: "you> ", send: "/bookmark\r" },
    { waitFor: "Name of the bookmark", send: "daily checkpoint\r" },
    { waitFor: "Which answer", send: "\r" },
    { waitFor: "Bookmark saved" },
    { waitFor: "you> ", send: "/bookmarks\r" },
    { waitFor: "daily checkpoint" },
    { waitFor: "Look at which one", send: "1\r" },
    { waitFor: "AMC checked its record" },
    { waitFor: "turn/seal" },
    { waitFor: "you> ", send: "/exit\r" }
  ]);
  expect(result.code, result.output).toBe(0);
  expect(result.output).toContain("daily checkpoint");
  expect(result.output).toContain("Nothing was changed. /resume goes on with a chat.");
  expect(result.output).not.toContain("Running stub/");
  expect(readNativeSessionEvents(root, id)).toEqual(before);
}, 110_000);

test("the program that answers copies the words of a chat, and wants to know of which one", () => {
  const root = workspace();
  const run = (...more: string[]) => spawnSync(process.execPath, [cli, "agent-loop", "run", ...route(root), "--tools", "none", "--keep-open", "--json", ...more, "--", "What is rust?"],
    { cwd: root, env: environment(root), encoding: "utf8", timeout: 45_000, maxBuffer: 2 * 1024 * 1024 });
  const { sessionId: id } = JSON.parse(run().stdout) as { sessionId: string }, before = readNativeSessionEvents(root, id);
  const copy = run("--fork-from", id, "--fork-words");
  expect(copy.status, copy.stderr).toBe(0);
  const { sessionId } = JSON.parse(copy.stdout) as { sessionId: string };
  expect(sessionId).not.toBe(id);
  const copied = readNativeSessionEvents(root, sessionId).filter(row => row.event_type === "user/message").map(row => readEventPayload(root, row)).map(read => read.status === "ok" ? read.bytes.toString("utf8") : "");
  expect(copied.filter(words => words === "What is rust?")).toHaveLength(2);
  expect(readNativeSessionEvents(root, id)).toEqual(before);
  const alone = run("--fork-words");
  expect(alone.status).not.toBe(0);
  expect(alone.stderr).toContain("--fork-words needs --fork-from <id>, the chat whose words are copied.");
}, 180_000);

test.skipIf(process.platform === "win32")("a chat that is shown again keeps its colours and shows no signs in place of them", async () => {
  const root = workspace(), id = seedSession(root);
  const result = await terminal(root, route(root), [
    { waitFor: "you> ", send: "/resume\r" },
    { waitFor: "Go on with which chat", send: "navigation" },
    { waitFor: "\u276f Seed released session for navigation", send: "\r" },
    { waitFor: "You asked: Seed released session for navigation" },
    { waitFor: "you> ", send: "/inspect\r" },
    { waitFor: "Transcript \\(what the model saw\\)" },
    { waitFor: "you> ", send: "a question in the old chat\r" },
    { waitFor: "reply recorded" },
    { waitFor: "you> ", send: "/quit\r" }
  ], { term: "xterm-256color", colour: true });
  expect(result.code, result.output).toBe(0);
  expect(readNativeSessionEvents(root, id).filter(row => row.event_type === "turn/start")).toHaveLength(2);
  expect(result.output).toContain("Transcript (what the model saw)");
  expect(result.output).not.toContain("\\u001b");
}, 110_000);

/** What the person sent, as the signed queue of each chat of this folder holds it. */
function sentQuestions(root: string): string[] {
  return loadSessionEventHistory({ workspace: root }).events.filter(row => row.event_type === "loop/inbox" && readLoopInboxMeta(row.meta_json)?.op === "insert")
    .map(row => { const read = readEventPayload(root, row); return read.status === "ok" ? read.bytes.toString("utf8") : read.status; });
}
const pasted = (text: string) => `\u001b[200~${text}\u001b[201~`;

test.skipIf(process.platform === "win32")("pasted lines are one recorded question at 40 and at 100 letters, never a command, and Up brings them back in the next chat", async () => {
  const root = workspace();
  writeFileSync(join(root, "notes.txt"), "PRIVATE NOTES\n");
  const long = Array.from({ length: 48 }, (_, at) => `row ${at + 1}`).join("\n");
  const result = await terminal(root, route(root), [
    { waitFor: "you> ", resize: [40, 24] },
    { send: pasted(`first line of a text that is longer than forty letters\rsee @notes.txt\rthird`) },
    { waitFor: "third", send: "\r" },
    { waitFor: "reply recorded" },
    { waitFor: "you> ", resize: [100, 24] },
    { send: pasted("/exit\rtwo") },
    { waitFor: "two", send: "\r" },
    { waitFor: "reply recorded" },
    { waitFor: "you> ", send: pasted(long) },
    { waitFor: "48 lines", send: "\r" },
    { waitFor: "reply recorded" },
    { waitFor: "you> ", send: "typed\u001b\rover two" },
    { waitFor: "over two", send: "\r" },
    { waitFor: "reply recorded" },
    { waitFor: "you> ", send: "/exit\r" }
  ], { term: "xterm-256color" });
  expect(result.code, result.output).toBe(0);
  const first = "first line of a text that is longer than forty letters\nsee @notes.txt\nthird";
  expect(sentQuestions(root)).toEqual([first, "Pasted text:\n/exit\ntwo", long, "typed\nover two"]);
  expect(result.output).not.toContain("Attached @notes.txt");

  const next = await terminal(root, route(root), [
    { waitFor: "you> ", send: "\u001b[A" },
    { waitFor: "over two", send: "\u0003" },
    { waitFor: "you> ", send: "\u0012" },
    { waitFor: "Earlier questions", send: "longer than" },
    { waitFor: "\u276f first line", send: "\r" },
    { waitFor: "third", send: "\r" },
    { waitFor: "reply recorded" },
    { waitFor: "you> ", send: "/exit\r" }
  ], { term: "xterm-256color" });
  expect(next.code, next.output).toBe(0);
  expect(sentQuestions(root)).toHaveLength(5);
  expect(sentQuestions(root).filter(words => words.startsWith(first))).toHaveLength(2);
}, 220_000);

/** A slow AI on this computer: thirty words, then one call of the echo tool, then "All done.". It keeps what each request said. */
async function slowAi(): Promise<{ readonly server: Server; readonly port: number; readonly asked: string[] }> {
  const asked: string[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (part: Buffer) => { body += part.toString("utf8"); });
    request.on("end", () => {
      if (request.url !== "/api/chat") { response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ models: [{ name: "made-up:4b", model: "made-up:4b" }] })); return; }
      const { model, messages } = JSON.parse(body) as { model: string; messages: { role: string; content: string }[] };
      asked.push(JSON.stringify(messages));
      const row = (message: object, more: object = { done: false }) => `${JSON.stringify({ model, created_at: "2026-01-01T00:00:00Z", message: { role: "assistant", content: "", ...message }, ...more })}\n`;
      const end = row({}, { done: true, done_reason: "stop", total_duration: 1, load_duration: 1, prompt_eval_count: 9, prompt_eval_duration: 1, eval_count: 9, eval_duration: 1 });
      response.writeHead(200, { "content-type": "application/x-ndjson" });
      if (model === "other:4b" || messages.slice(Math.max(0, messages.map(one => one.role).lastIndexOf("assistant"))).some(one => one.role === "tool")) { response.end(row({ content: "All done." }) + end); return; }
      let count = 0;
      const timer = setInterval(() => {
        if (response.destroyed) { clearInterval(timer); return; }
        count += 1;
        if (count <= 30) { response.write(row({ content: `w${count} ` })); return; }
        clearInterval(timer);
        response.end(row({ tool_calls: [{ function: { name: "echo", arguments: { text: "x" } } }] }) + end);
      }, 100);
    });
  });
  await new Promise<void>(ready => { server.listen(0, "127.0.0.1", ready); });
  return { server, port: (server.address() as { port: number }).port, asked };
}

test.skipIf(process.platform === "win32")("while the AI works, Enter tells it something, Tab waits, and Esc stops it and gives the waiting words back", async () => {
  const root = workspace(), { server, port, asked } = await slowAi();
  try {
    const result = await terminal(root, ["--credentials-file", join(root, "credentials", "refs.yaml"), "--provider", "ollama", "--base-url", `http://127.0.0.1:${port}`,
      "--model", "made-up:4b", "--tools", "echo", "--max-steps", "4", "--max-tokens", "256"], [
      { waitFor: "you> ", send: "begin\r" },
      { waitFor: "w4", send: "also " },
      { send: "the date\r" },
      { waitFor: "The AI got this: also the date" },
      { waitFor: "reply recorded" },
      { waitFor: "you> ", send: "again\r" },
      { waitFor: "w3", send: "for later\t" },
      { waitFor: "It waits until the answer is there", send: "/queue\r" },
      { waitFor: "1\\. for later", send: "\u001b" },
      { waitFor: "Stopped\\. What was done until here is recorded" },
      { waitFor: "you> for later", send: "\u0003" },
      { waitFor: "you> ", send: "/exit\r" }
    ], { term: "xterm-256color", person: true });
    expect(result.code, result.output).toBe(0);
    expect(asked.some(messages => messages.includes("also the date") && messages.includes('"tool"'))).toBe(true);
    // The letters of the person never stand inside a line of the answer.
    expect(result.output).not.toMatch(/w\d+ (?:also|for later)/);
    expect(sentQuestions(root)).toEqual(["begin", "also the date", "again"]);
    const causes = loadSessionEventHistory({ workspace: root }).events.filter(row => row.event_type === "turn/end").map(row => (JSON.parse(row.meta_json) as { cancelCause?: { kind?: string } }).cancelCause?.kind);
    expect(causes).toContain("user");
  } finally { server.closeAllConnections(); server.close(); }
}, 220_000);

test.skipIf(process.platform === "win32")("Esc at a question for a yes allows nothing and stops the AI", async () => {
  const root = workspace();
  const result = await terminal(root, [...route(root), "--approval-mode", "default"], [
    { waitFor: "you> ", send: "repeat this\r" },
    { waitFor: "Your answer\\? n \\(no\\) or \\? \\(more\\), then Enter\\. Esc stops the AI: ", send: "\u001b" },
    { waitFor: "Stopped\\. What was done until here is recorded" },
    { waitFor: "you> ", send: "/exit\r" }
  ], { term: "xterm-256color", person: true });
  expect(result.code, result.output).toBe(0);
  expect(result.output).toContain("Two people have to say yes to this step, and you work here alone.");
  expect(result.output).toMatch(/✗ Did not use echo/);
  const rows = loadSessionEventHistory({ workspace: root }).events;
  expect(rows.some(row => row.event_type === "turn/end" && row.meta_json.includes('"cancelled"'))).toBe(true);
  expect(rows.some(row => row.meta_json.includes('"APPROVED"'))).toBe(false);
}, 110_000);
