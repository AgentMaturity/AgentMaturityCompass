/**
 * HL-10 on the real `agent-loop run --goal-rounds` path, with nothing mocked: the check plan, its refusals, the
 * `--no-verify-on-stop` path, the three-equal-failures stop and `--goal-hands-off`.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decideApprovalForIntent } from "../src/approvals/approvalEngine.js";
import { listApprovalInbox } from "../src/approvals/approvalInbox.js";
import { initWorkspace } from "../src/workspace.js";
import { initBudgets } from "../src/budgets/budgets.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { initToolsConfig, loadToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { registerAgentCommands, type AgentLoopCliIo } from "../src/cli-agent-commands.js";
import { readNativeSessionEvents } from "../src/session/readNativeSessionEvents.js";
import { verifyAgentRun } from "../src/agent/runReport.js";
import { permitAgentActions } from "./helpers/actionPolicyFixtures.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

let dir = "", home = "";
const cwd = process.cwd();
beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "goal-round-checks-cli");
  dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-goal-checks-")));
  home = realpathSync(mkdtempSync(join(tmpdir(), "amc-goal-checks-home-")));
  initWorkspace({ workspacePath: dir, agentId: "default", trustBoundaryMode: "isolated" });
  trustFolderForTest(dir);
  // The shipped policy runs WRITE_HIGH (the check's bash call) as SIMULATE, which has no exit code: a check reads unavailable.
  permitAgentActions(dir, "default");
  initBudgets(dir, "default");
  writeRuntimeFirewallPolicy({ workspace: dir, mode: "observe" });
  signChecks(null);
});
afterEach(() => {
  process.chdir(cwd);
  vi.unstubAllEnvs();
  for (const root of [dir, home]) rmSync(root, { recursive: true, force: true });
});

function signChecks(command: string | null): void {
  const config = loadToolsConfig(dir);
  const { afterEdits: _drop, ...tools } = config.tools;
  void _drop;
  initToolsConfig(dir, { ...config, tools: { ...tools, allowedTools: [...tools.allowedTools.filter(tool => tool.name !== "delegate"), { name: "delegate", actionClass: "READ_ONLY" }],
    ...(command === null ? {} : { afterEdits: { checks: [{ id: "tests", title: "Workspace tests", command, timeoutMs: 20_000 }] } }) } });
}

async function run(extra: readonly string[], prompt = "make the tests pass") {
  process.chdir(dir);
  const out: string[] = [], errors: string[] = [], failures: number[] = [], exits: number[] = [];
  const io: AgentLoopCliIo = { log: line => out.push(String(line)), error: line => errors.push(String(line)), fail: () => failures.push(1), exit: code => exits.push(code) };
  const program = new Command().exitOverride();
  registerAgentCommands(program, io);
  try {
    await program.parseAsync(["agent-loop", "run", prompt, "--provider", "stub", "--credentials-home", home, ...extra], { from: "user" });
  } finally { process.chdir(cwd); }
  const last = out.at(-1);
  let json: Record<string, any> | null = null;
  try { json = last === undefined ? null : JSON.parse(last) as Record<string, any>; } catch { json = null; }
  return { out, errors: errors.join("\n"), failures, exits, json };
}
const goal = (rounds: string, ...extra: string[]) => run(["--tools", "workspace", "--delegate", "--goal-rounds", rounds, "--json", ...extra]);
const goalRows = (sessionId: string) => readNativeSessionEvents(dir, sessionId).map(row => JSON.parse(row.meta_json) as Record<string, unknown>)
  .filter(meta => meta.kind === "native-goal-check");

/** A person who waits for the question of the run and says no. */
async function sayNo(): Promise<void> {
  await vi.waitFor(() => {
    const [asked] = listApprovalInbox({ workspace: dir, agentId: "default", status: "PENDING" });
    decideApprovalForIntent({ workspace: dir, agentId: "default", approvalId: asked!.request.approvalRequestId, decision: "DENIED", mode: "SIMULATE",
      reason: "not now", username: "robin", userId: "robin", userRoles: ["OWNER"], reviewerAuthentication: "authenticated" });
  }, { timeout: 60_000, interval: 100 });
}

describe("the check plan of a goal run", () => {
  it("refuses --goal-rounds with no signed checks and no --validate, before any session", async () => {
    const result = await goal("2");
    expect(result.failures).toEqual([1]);
    expect(result.errors).toContain("--goal-rounds needs a check to stop on");
    expect(result.json).toBeNull();
  });

  it("with --no-verify-on-stop runs as before and says that no check decides it", async () => {
    const result = await goal("2", "--no-verify-on-stop");
    expect(result.errors).toContain("no check decides when these goal rounds are done");
    expect(result.errors).not.toContain("they stop on the round ceiling");
    expect(result.json?.goalRounds).toMatchObject({ rounds: 2, stoppedBy: "max-rounds" });
    expect(goalRows(result.json!.sessionId as string)).toEqual([]);
  }, 60_000);

  it("is done (exit 0) only after every signed check passed, and verify passes", async () => {
    signChecks("true");
    const result = await goal("3");
    expect(result.json?.goalRounds).toMatchObject({ rounds: 1, stoppedBy: "done", completionVerified: true });
    expect(result.json?.exitCode).toBe(0);
    const sessionId = result.json!.sessionId as string;
    expect(goalRows(sessionId).filter(meta => meta.phase === "round-decision")).toEqual([expect.objectContaining({ round: 1, decision: "complete" })]);
    expect((await verifyAgentRun(dir, sessionId)).integrityOk).toBe(true);
  }, 60_000);

  it("with signed checks and --no-verify-on-stop runs no check (the kernel gets checks off)", async () => {
    signChecks("true");
    const result = await goal("2", "--no-verify-on-stop");
    expect(result.json?.goalRounds).toMatchObject({ rounds: 2, stoppedBy: "max-rounds" });
    expect(goalRows(result.json!.sessionId as string)).toEqual([]);
  }, 60_000);

  it("does not print the no-check notice when --validate selects the checks", async () => {
    const config = join(dir, "checks.json");
    const { writeFileSync } = await import("node:fs");
    writeFileSync(config, JSON.stringify({ schemaVersion: 1, checks: [{ id: "selected", title: "Selected", command: "true", timeoutMs: 20_000 }] }));
    const result = await goal("2", "--validation-config", config, "--validate", "selected", "--no-verify-on-stop");
    expect(result.errors).not.toContain("no check decides");
    expect(result.json?.goalRounds).toMatchObject({ stoppedBy: "done" });
  }, 60_000);

  it("leaves the root's check turns out of the validation summary", async () => {
    signChecks("true");
    const result = await goal("2");
    expect(result.json?.goalRounds).toMatchObject({ stoppedBy: "done" });
    expect(result.json?.validation).toMatchObject({ status: "not-requested", turn: null });
  }, 60_000);

  it("a cancel during a goal check stops the run cancelled, exit 3, with the root turn closed and the decision row written", async () => {
    signChecks("sleep 20");
    const result = await goal("3", "--cancel-after", "3000");
    expect(result.json?.goalRounds).toMatchObject({ rounds: 1, stoppedBy: "cancelled" });
    expect(result.json?.exitCode).toBe(3);
    expect(result.exits).toContain(3);
    const rows = readNativeSessionEvents(dir, result.json!.sessionId as string);
    expect(rows.filter(row => row.event_type.startsWith("turn/")).map(row => `${row.event_type}:${String((JSON.parse(row.meta_json) as Record<string, unknown>).reason ?? "")}`))
      .toEqual(["turn/start:", "turn/end:cancelled", "turn/seal:"]);
    expect(goalRows(result.json!.sessionId as string).filter(meta => meta.phase === "round-decision").map(meta => meta.decision)).toEqual(["cancelled"]);
  }, 90_000);

  it("uses the --validate selection when given, and exits 0 on its passing check", async () => {
    const config = join(dir, "checks.json");
    const { writeFileSync } = await import("node:fs");
    writeFileSync(config, JSON.stringify({ schemaVersion: 1, checks: [{ id: "selected", title: "Selected", command: "true", timeoutMs: 20_000 }] }));
    const result = await goal("3", "--validation-config", config, "--validate", "selected");
    expect(result.errors).not.toContain("--goal-rounds needs a check");
    expect(result.json?.goalRounds).toMatchObject({ rounds: 1, stoppedBy: "done" });
    expect(result.json?.exitCode).toBe(0);
  }, 60_000);

  it("goes on after a failure and stops failed on the third equal failure, not the second", async () => {
    signChecks("false");
    const result = await goal("6");
    expect(result.json?.goalRounds).toMatchObject({ rounds: 3, stoppedBy: "check-failed",
      reason: "the failing checks, their exit codes, timed-out flags and the last 4096 bytes of each one's normalised output were equal three rounds running" });
    expect(result.json?.exitCode).toBe(1);
  }, 90_000);

  it("stops unavailable when the check cannot run", async () => {
    signChecks("true");
    // The run's approval mode asks about the shell, and a person says no: the check is denied.
    const [result] = await Promise.all([goal("3", "--approval-mode", "default"), sayNo()]);
    expect(result.json?.goalRounds).toMatchObject({ rounds: 1, stoppedBy: "check-unavailable" });
    expect(result.json?.exitCode).toBe(1);
  }, 90_000);
});

describe("--goal-hands-off", () => {
  it("is refused without --goal-rounds", async () => {
    const result = await run(["--tools", "workspace", "--goal-hands-off", "tests/a.test.ts"]);
    expect(result.failures).toEqual([1]);
    expect(result.errors).toContain("--goal-hands-off needs --goal-rounds");
  });

  it.each(["../outside.txt", "/etc/hosts", "tests/*.ts"])("refuses %s", async path => {
    signChecks("true");
    const result = await goal("2", "--goal-hands-off", path);
    expect(result.failures).toEqual([1]);
    expect(result.errors).toContain("is not a plain relative path inside the workspace");
    expect(result.json).toBeNull();
  });

  it.each([["link.txt", "is a symlink"], ["adir", "is a directory"], ["linkdir/f.txt", "is a symlink"]])("refuses %s at start (%s)", async (path, words) => {
    signChecks("true");
    const { mkdirSync, symlinkSync, writeFileSync } = await import("node:fs");
    writeFileSync(join(dir, "target.txt"), "one");
    symlinkSync(join(dir, "target.txt"), join(dir, "link.txt"));
    mkdirSync(join(dir, "adir"));
    symlinkSync(join(dir, "adir"), join(dir, "linkdir"));
    const result = await goal("2", "--goal-hands-off", path);
    expect(result.failures).toEqual([1]);
    expect(result.errors).toContain(words);
    expect(result.json).toBeNull();
  });

  it("records the listed files before round 1", async () => {
    signChecks("true");
    const result = await goal("2", "--goal-hands-off", "tests/calc.test.ts", "--goal-hands-off", "README.md");
    expect(result.json?.goalRounds).toMatchObject({ stoppedBy: "done" });
    expect(goalRows(result.json!.sessionId as string).find(meta => meta.phase === "hands-off-snapshot")).toMatchObject({
      paths: { "tests/calc.test.ts": "missing", "README.md": expect.any(String) } });
  }, 60_000);
});

it("a goal round uses the search server chosen in the terminal", async () => {
  const providers = await import("../src/tools/builtin/webSearchProviders.js");
  const origin = "https://search.example.org", query = "Library hours", search = vi.fn(async () => []);
  const server = vi.spyOn(providers, "searxngSearchProvider").mockReturnValue({ id: "searxng", origin, search });
  const { tools } = loadToolsConfig(dir);
  initToolsConfig(dir, { tools: { ...tools, allowedTools: [...tools.allowedTools.filter(tool => tool.name !== "web_search"),
    { name: "web_search", actionClass: "NETWORK_EXTERNAL", allow: { hostAllowlist: ["search.example.org"] } }] } });
  try {
    const result = await run(["--tools", "workspace", "--delegate", "--goal-rounds", "1", "--no-verify-on-stop",
      "--web-search-searxng", origin, "--json"], JSON.stringify({ tool: "web_search", arguments: { query } }));
    expect(result.json?.goalRounds, result.errors).toMatchObject({ rounds: 1 });
    expect(server).toHaveBeenCalledWith(origin);
    expect(search).toHaveBeenCalledWith(expect.objectContaining({ query }));
  } finally { server.mockRestore(); }
}, 60_000);

it.each(["testsAdded", "testsEdited", "testsDeleted"])("a goal round records %s for the script the check runs", async field => {
  const { openLedger } = await import("../src/ledger/ledger.js");
  const path = "workspace/output/check.sh";
  mkdirSync(join(dir, "workspace/output"), { recursive: true });
  if (field !== "testsAdded") writeFileSync(join(dir, path), "exit 1\n");
  const { tools } = loadToolsConfig(dir);
  initToolsConfig(dir, { tools: { ...tools, version: 3, afterEdits: {
    checks: [{ id: "tests", title: "Workspace tests", command: "sh " + path, timeoutMs: 20_000 }], watch: { paths: ["other"] }
  } } });
  const { stubProviderAdapter } = await import("../src/agent/stubProvider.js");
  const { toolStep } = await import("./helpers/agentLoopHarness.js");
  const step = field === "testsDeleted"
    ? { tool: "apply_patch", arguments: { patch: "*** Begin Patch\n*** Delete File: " + path + "\n*** End Patch" } }
    : { tool: "fs.write", arguments: { path, content: "exit 0\n" } };
  const { readBodyText } = await import("../src/llm/adapter/transport.js");
  const model = vi.spyOn(stubProviderAdapter, "decode");
  if (field !== "testsAdded") {
    model.mockImplementationOnce(async function* (response) {
      await readBodyText(response.body);
      yield* toolStep("read", "fs.read", JSON.stringify({ path }));
    });
    model.mockImplementationOnce(async function* (response) {
      await readBodyText(response.body);
      yield* toolStep("change", step.tool, JSON.stringify(step.arguments));
    });
  }
  const result = await run(["--tools", "workspace", "--delegate", "--goal-rounds", "1", "--json"], JSON.stringify(step))
    .finally(() => model.mockRestore());
  expect(result.json?.goalRounds, result.errors).toMatchObject({ rounds: 1 });
  if (field === "testsDeleted") expect(existsSync(join(dir, path))).toBe(false);
  else expect(readFileSync(join(dir, path), "utf8")).toBe("exit 0\n");
  const ledger = openLedger(dir, { readonly: true });
  try {
    const rows = ledger.getAllEvents().map(row => JSON.parse(row.meta_json) as Record<string, unknown>);
    expect(rows.filter(row => row.kind === "native-verification-changed")).toEqual([expect.objectContaining({ [field]: 1 })]);
  } finally { ledger.close(); }
}, 60_000);

it("the terminal keeps a private search out of the approval inbox", async () => {
  const providers = await import("../src/tools/builtin/webSearchProviders.js");
  const origin = "https://search.example.org", search = vi.fn(async () => []);
  const secret = "sk-ant-api03-" + "a1B2".repeat(12);
  const { tools } = loadToolsConfig(dir);
  initToolsConfig(dir, { tools: { ...tools, allowedTools: [...tools.allowedTools.filter(tool => tool.name !== "web_search"),
    { name: "web_search", actionClass: "NETWORK_EXTERNAL", allow: { hostAllowlist: ["search.example.org"] } }] } });
  const server = vi.spyOn(providers, "searxngSearchProvider").mockReturnValue({ id: "searxng", origin, search });
  try {
    const result = await run(["--tools", "workspace", "--approval-mode", "default", "--web-search-searxng", origin, "--json"],
      JSON.stringify({ tool: "web_search", arguments: { query: "Invoices for " + secret } }));
    expect(result.json?.sessionId, result.errors).toEqual(expect.any(String));
    const rows = readNativeSessionEvents(dir, String(result.json!.sessionId));
    const replies = rows.filter(row => row.event_type === "tool/result");
    expect(replies).toHaveLength(1);
    expect(JSON.stringify(replies)).not.toContain(secret);
    expect(rows.filter(row => row.event_type.startsWith("approval/"))).toEqual([]);
    expect(search).not.toHaveBeenCalled();
  } finally { server.mockRestore(); }
}, 60_000);
