import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { agentToolset, type AgentToolset } from "../src/agent/agentToolset.js";
import { initBudgets } from "../src/budgets/budgets.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import type { SandboxOutcome } from "../src/sandbox/sandboxTypes.js";
import { initWorkspaceWithoutActionPolicy } from "./helpers/actionPolicyFixtures.js";

/** Somebody stops a command, and the next one runs. AMC waits only when it cannot say how a command ended. */
const fence = vi.hoisted(() => ({ run: null as null | (() => Partial<SandboxOutcome>), real: false }));
vi.mock("../src/sandbox/seatbeltNativeShell.js", async (original) => {
  const module = await original<typeof import("../src/sandbox/seatbeltNativeShell.js")>();
  return { ...module, seatbeltNativeShell: () => fence.real ? module.seatbeltNativeShell() : { kind: "seatbelt", available: () => ({ ok: true }),
    run: async () => ({ confined: true, backend: "seatbelt", failure: null, exitCode: 0, timedOut: false, stdout: "ran", stderr: "", writableRoots: [], treeExitProven: true, ...fence.run?.() }) } };
});

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
let dir: string, toolset: AgentToolset, calls = 0;
beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "stopped-command");
  dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-stopped-")));
  initWorkspaceWithoutActionPolicy({ workspacePath: dir, agentId: "default", trustBoundaryMode: "isolated" });
  initBudgets(dir, "default");
  writeRuntimeFirewallPolicy({ workspace: dir, mode: "observe" });
  Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
  toolset = agentToolset({ workspace: dir, agentId: "default", sessionId: "stopped", recorder: { recordProjectedEvidence: () => null } });
});
afterEach(() => {
  toolset.close();
  Object.defineProperty(process, "platform", platform);
  Object.assign(fence, { run: null, real: false });
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const call = (toolName: string, args: object, signal = new AbortController().signal) => toolset.seam.execute({ callId: `c${++calls}`, toolName, rawArguments: JSON.stringify(args),
  sessionId: "stopped", turn: 1, step: calls, parentToken: null, dispatch: "native", signal });
/** The outcome of one command that ends like this, and then of another command and a file change. */
async function afterwards(end: Partial<SandboxOutcome>): Promise<string[]> {
  fence.run = () => end;
  const first = await call("bash", { command: "sleep 20" });
  fence.run = null;
  const second = await call("bash", { command: "echo two" }), change = await call("fs.write", { path: "workspace/output/two.txt", content: "two" });
  return [first.outcome, second.outcome, change.outcome];
}
const STOPPED = { exitCode: null, cancelled: true, stdout: "partial" }, REFUSED = { kind: "runner-failure", reason: "The fence did not start." } as const;

it("after a stop, a command and a file change run", async () => {
  expect(await afterwards(STOPPED)).toEqual(["ERROR", "OK", "OK"]);
  expect(readFileSync(join(dir, "workspace/output/two.txt"), "utf8")).toBe("two");
}, 60_000);

it("after a command that never started, too", async () => {
  expect(await afterwards({ confined: false, exitCode: null, failure: REFUSED, notStarted: true })).toEqual(["ERROR", "OK", "OK"]);
}, 60_000);

it.each<[string, Partial<SandboxOutcome>]>([
  ["a process may still run", { ...STOPPED, treeExitProven: false }],
  ["the fence did not hold", { ...STOPPED, confined: false }],
  ["the receipt is lost", { ...STOPPED, failure: REFUSED }],
  ["nobody says that it never started", { confined: false, exitCode: null, failure: REFUSED }]
])("waits when %s", async (_why, end) => {
  expect((await afterwards(end)).slice(0, 2)).toEqual(["TOOL_OUTCOME_UNKNOWN", "DENIED"]);
}, 60_000);

it.runIf(platform.value === "darwin")("a real command behind the real fence of macOS", async () => {
  fence.real = true;
  const stop = new AbortController(), began = Date.now();
  setTimeout(() => stop.abort(), 1_500);
  const first = await call("bash", { command: "echo one; sleep 20" }, stop.signal);
  expect([first.outcome, Date.now() - began < 15_000], String(first.content)).toEqual(["ERROR", true]);
  expect(String(first.content)).toContain("[amc: shell cancelled]");
  const second = await call("bash", { command: "echo two" });
  expect([second.outcome, String(second.content)]).toEqual(["OK", "two\n"]);
  // A stop before the start leaves nothing behind either.
  const early = new AbortController();
  early.abort();
  await call("bash", { command: "echo three" }, early.signal);
  expect((await call("bash", { command: "echo four" })).outcome).toBe("OK");
}, 60_000);
