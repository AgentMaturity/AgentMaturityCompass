import { fixtureLogin } from "./helpers/ownerFactor.js";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import { addUser, createSession } from "../src/auth/authApi.js";
import { initProcessorRegistry } from "../src/dataflow/processorRegistry.js";
import { initToolsConfig, loadToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { RUN_EXIT_CODES } from "../src/cli/agentLoopOutputOptions.js";
import { EXECUTION_SURFACES, EXECUTION_VERBS } from "../src/execution/executionContract.js";
import * as sdk from "../src/sdk/nativeAgentClient.js";
import { generateFullOpenApiSpec } from "../src/studio/openapi.js";
import { openLedger } from "../src/ledger/ledger.js";
import { AMCNativeClient, AMCNativeRefusedError, type AMCNativeClientOptions, type AMCNativeUpdate } from "../src/sdk/nativeAgentClient.js";
import { readNativeSessionEvents } from "../src/session/readNativeSessionEvents.js";
import type { NativeTaskPoll, NativeTaskView } from "../src/studio/nativeTaskTypes.js";
import { lockVault } from "../src/vault/vault.js";

/**
 * P2-13 parity matrix: ONE scripted scenario through the CLI (spawned), the TypeScript SDK, the Python wrapper (spawned
 * sdk/python/tests/test_parity.py) and the Studio HTTP API (the built server, logged-in fixture identities), each in its
 * own `amc init --regulated` workspace. Start; a first turn whose fs.read call waits for a signed WRITE_HIGH approval,
 * refused for the run's initiator and given by two other reviewers; the streamed updates; dispose; resume of the same
 * session; a lineage fork whose turn is cancelled while it waits for its approval; cold verification of the parent; a
 * fork of the parent once tampered. The normalized records must be identical: verbs, phase states, receipt states,
 * verdicts and the refusal reason. A surface that drops a verb or mislabels a phase fails.
 *
 * Stub provider only: a synthetic demonstration, never a real-model result. The reviewers are automated fixture
 * identities, not human decisions.
 */
const CLI = resolve("dist/cli.js");
const READ = JSON.stringify({ tool: "fs.read", arguments: { path: "workspace/n.txt" } });
const REVIEWERS = ["parity-reviewer-1", "parity-reviewer-2"] as const;
const OWNER = { username: "parity-owner", password: "parity-owner-password" };
const OS_USER = userInfo().username;
const phases = (model: string, evidence: string) => ({ admission: "succeeded", "model-completion": model, "side-effect-completion": "succeeded",
  "evidence-verification": evidence });
/** sdk/python/tests/test_parity.py holds the same value. */
const EXPECTED = {
  verbs: [...EXECUTION_VERBS].sort(),
  initiatorApproval: "refused",
  streamed: true,
  toolCalled: true,
  approvedTurn: phases("succeeded", "pending"),
  cancelledTurn: phases("failed", "pending"),
  resumedSameSession: true,
  verified: phases("succeeded", "succeeded"),
  receiptStates: [],
  recheckFailures: [],
  tamperedParentFork: "TAMPERED"
};
type Leg = Record<string, unknown> & { ids: { parent: string; child: string } };
interface Fixture { readonly root: string; readonly workspace: string; readonly env: Record<string, string> }
const roots: string[] = [];
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });

/** `amc init --regulated`, as an operator runs it, plus the file the scenario reads. */
function regulatedWorkspace(surface: string): Fixture {
  const root = realpathSync(mkdtempSync(join(tmpdir(), `amc-parity-${surface}-`)));
  roots.push(root);
  const workspace = join(root, "workspace"), home = join(root, "home");
  mkdirSync(workspace); mkdirSync(home, { mode: 0o700 });
  const env: Record<string, string> = { AMC_HOME: home, AMC_VAULT_PASSPHRASE: `parity-${randomUUID()}`, AMC_CONTROL_CHECKPOINT_DIR: join(root, "checkpoints"),
    AMC_BOOTSTRAP_OWNER_USERNAME: OWNER.username, AMC_BOOTSTRAP_OWNER_PASSWORD: OWNER.password, NO_COLOR: "1" };
  const init = spawnSync(process.execPath, [CLI, "init", "--regulated"], { cwd: workspace, env: { ...process.env, ...env }, encoding: "utf8" });
  expect(init.status, init.stderr).toBe(0);
  const fingerprint = /AMC_EXPECTED_MONITOR_FINGERPRINT=([a-f0-9]{64})/.exec(init.stdout)?.[1];
  expect(fingerprint).toBeDefined();
  mkdirSync(join(workspace, "workspace")); writeFileSync(join(workspace, "workspace", "n.txt"), "parity fixture\n");
  return { root, workspace, env: { ...env, AMC_EXPECTED_MONITOR_FINGERPRINT: fingerprint! } };
}

function tamper(workspace: string, sessionId: string): void {
  const ledger = openLedger(workspace);
  try {
    for (const trigger of ["protect_evidence_immutable", "no_delete_evidence", "no_update_evidence"]) ledger.db.exec(`DROP TRIGGER IF EXISTS ${trigger}`);
    ledger.db.prepare("UPDATE evidence_events SET payload_sha256 = ? WHERE id = (SELECT id FROM evidence_events WHERE session_id = ? ORDER BY rowid LIMIT 1 OFFSET 1)")
      .run("0".repeat(64), sessionId);
  } finally { ledger.close(); }
}

async function until<T>(read: () => Promise<T | undefined> | T | undefined, what: string): Promise<T> {
  const deadline = Date.now() + 90_000;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((done) => setTimeout(done, 100));
  }
}

function cli(f: Fixture, args: readonly string[]): { child: ChildProcess; done: Promise<{ code: number | null; stdout: string; stderr: string }> } {
  const child = spawn(process.execPath, [CLI, ...args], { cwd: f.workspace, env: { ...process.env, ...f.env } });
  let stdout = "", stderr = "";
  child.stdout!.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
  child.stderr!.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
  return { child, done: new Promise((done) => child.once("close", (code) => done({ code, stdout, stderr }))) };
}
const cliJson = (output: { stdout: string }) => JSON.parse(output.stdout) as { sessionId: string; toolCalls: number;
  execution: { phases: unknown; receiptStates: string[]; recheckFailures: string[] } };

/** EXECUTE approvals need an authenticated reviewer (H-1): users.yaml fixture identities with real tracked sessions. */
function reviewerSessions(f: Fixture): Map<string, { userId: string; tokenFile: string }> {
  for (const [key, value] of Object.entries(f.env)) vi.stubEnv(key, value);
  try {
    return new Map([OS_USER, ...REVIEWERS].map((name) => {
      const user = addUser({ workspace: f.workspace, username: name, password: `${name}-password`, roles: ["APPROVER"] });
      const tokenFile = join(f.root, `${name}.token`);
      writeFileSync(tokenFile, createSession({ workspace: f.workspace, user }).token, { mode: 0o600 });
      return [name, { userId: user.userId, tokenFile }] as const;
    }));
  } finally { lockVault(f.workspace); vi.unstubAllEnvs(); }
}

async function cliLeg(f: Fixture): Promise<Leg> {
  const verbs = new Set<string>(), record: Record<string, unknown> = {};
  const flags = ["--provider", "stub", "--tools", "workspace", "--approve-tools", "WRITE_HIGH", "--json"];
  const pending = (exclude: string[]) => until(async () => {
    const listed = JSON.parse((await cli(f, ["approvals", "list", "--agent=default", "--status=pending", "--json"]).done).stdout) as { requests: { approvalRequestId: string }[] };
    return listed.requests.map((r) => r.approvalRequestId).find((id) => !exclude.includes(id));
  }, "a CLI approval");
  const sessions = reviewerSessions(f);
  const approve = async (id: string, username: string) => {
    const digest = (JSON.parse((await cli(f, ["approvals", "show", "--agent=default", id]).done).stdout) as { requestDigestSha256: string }).requestDigestSha256;
    const who = sessions.get(username)!;
    return cli(f, ["approvals", "approve", id, "--agent=default", "--mode=execute", "--reason=parity fixture reviewer, not a human decision",
      `--username=${username}`, `--user-id=${who.userId}`, "--roles=APPROVER", `--session-token-file=${who.tokenFile}`, `--expect-request-digest=${digest}`]).done;
  };
  const first = cli(f, ["agent-loop", "run", READ, ...flags, "--stream", "--keep-open"]);
  verbs.add("start");
  const approval = await pending([]);
  record.initiatorApproval = (await approve(approval, OS_USER)).code === 0 ? "accepted" : "refused";
  for (const reviewer of REVIEWERS) expect((await approve(approval, reviewer)).code).toBe(0);
  verbs.add("approve");
  const approved = await first.done;
  expect(approved.code, approved.stderr).toBe(0);
  const summary = cliJson(approved), parent = summary.sessionId;
  record.streamed = approved.stderr.includes("Live reply"); verbs.add("stream");
  record.toolCalled = summary.toolCalls > 0;
  record.approvedTurn = summary.execution.phases; record.receiptStates = summary.execution.receiptStates;
  record.recheckFailures = summary.execution.recheckFailures;
  verbs.add("dispose"); // --keep-open released the writer; the process then exited.
  const resumed = await cli(f, ["agent-loop", "run", "hello", "--session", parent, ...flags]).done;
  expect(resumed.code, resumed.stderr).toBe(0);
  record.resumedSameSession = cliJson(resumed).sessionId === parent; verbs.add("resume");
  const forked = cli(f, ["agent-loop", "run", READ, "--fork-from", parent, ...flags]);
  await pending([approval]);
  forked.child.kill("SIGINT"); // The CLI's Ctrl-C: a signed user cancellation of the waiting turn.
  const cancelled = await forked.done;
  const child = cliJson(cancelled).sessionId;
  verbs.add("fork");
  record.cancelledTurn = cliJson(cancelled).execution.phases; verbs.add("cancel");
  const verified = await cli(f, ["agent-loop", "verify", parent, "--json"]).done;
  expect(verified.code, verified.stderr).toBe(0);
  record.verified = (JSON.parse(verified.stdout) as { execution: { phases: unknown } }).execution.phases; verbs.add("verify");
  tamper(f.workspace, parent);
  const refused = await cli(f, ["agent-loop", "run", "hello", "--fork-from", parent, ...flags]).done;
  record.tamperedParentFork = refused.code === 0 ? "accepted" : /\b(MISSING|SEALED|TAMPERED|UNSUPPORTED_FORMAT)\b/.exec(refused.stderr)?.[1];
  return { ...record, verbs: [...verbs].sort(), ids: { parent, child } };
}

async function typescriptLeg(f: Fixture): Promise<Leg> {
  const verbs = new Set<string>(), record: Record<string, unknown> = {};
  const options: AMCNativeClientOptions = { workspace: f.workspace, provider: "stub", tools: "workspace", approveTools: "WRITE_HIGH",
    command: [process.execPath, CLI], env: f.env, timeoutMs: 120_000 };
  const pending = (client: AMCNativeClient, exclude: string[]) =>
    until(async () => (await client.pendingApprovals()).map((a) => a.approvalRequestId).find((id) => !exclude.includes(id)), "an SDK approval");
  const sessions = reviewerSessions(f);
  const approve = async (client: AMCNativeClient, id: string, username: string) => {
    const digest = (await client.pendingApprovals()).find((a) => a.approvalRequestId === id)!.requestDigestSha256;
    const who = sessions.get(username)!;
    return client.approve({ approvalRequestId: id, reason: "parity fixture reviewer, not a human decision", username, roles: ["APPROVER"],
      userId: who.userId, sessionTokenFile: who.tokenFile, expectRequestDigest: digest });
  };
  const first = await AMCNativeClient.start(options);
  const session = await first.newSession(), parent = session.sessionId;
  verbs.add("start");
  const turn = session.prompt(READ), seen: AMCNativeUpdate[] = [];
  const streaming = (async () => { for await (const update of turn) seen.push(update); })();
  const approval = await pending(first, []);
  try { await approve(first, approval, OS_USER); record.initiatorApproval = "accepted"; }
  catch (error) { if (!(error instanceof AMCNativeRefusedError)) throw error; record.initiatorApproval = "refused"; }
  for (const reviewer of REVIEWERS) await approve(first, approval, reviewer);
  verbs.add("approve");
  const approved = await turn.result; await streaming;
  record.streamed = seen.length > 0; verbs.add("stream");
  record.toolCalled = approved.updates.some((u) => u.update.sessionUpdate === "tool_call");
  record.approvedTurn = approved.execution!.phases; record.receiptStates = approved.execution!.receiptStates;
  record.recheckFailures = approved.execution!.recheckFailures;
  await first.dispose(); verbs.add("dispose");
  const second = await AMCNativeClient.start(options);
  const resumed = await second.resumeSession(parent);
  record.resumedSameSession = resumed.sessionId === parent; verbs.add("resume");
  await resumed.prompt("hello").result;
  const child = await second.forkSession(parent); verbs.add("fork");
  const waiting = child.prompt(READ);
  await pending(second, [approval]);
  waiting.cancel();
  record.cancelledTurn = (await waiting.result).execution!.phases; verbs.add("cancel");
  await second.close();
  record.verified = (await second.verifySession(parent)).execution.phases; verbs.add("verify");
  tamper(f.workspace, parent);
  const third = await AMCNativeClient.start(options);
  try { await third.forkSession(parent); record.tamperedParentFork = "accepted"; }
  catch (error) { record.tamperedParentFork = ((error as AMCNativeRefusedError).data as { reason?: string } | undefined)?.reason; }
  finally { await third.close(); }
  return { ...record, verbs: [...verbs].sort(), ids: { parent, child: child.sessionId } };
}

/** Runs sdk/python/tests/test_parity.py against the fixture and returns the record it writes. The script imports pytest
 * (the SDK's test dependency, pyproject's dev extra), so an interpreter without it is named as such, not as exit 1. */
function pythonParity<T>(f: Fixture, name: string, mode: Record<string, string> = {}): T {
  const python = process.env.AMC_PARITY_PYTHON ?? "python3", out = join(f.root, name);
  const probe = spawnSync(python, ["-c", "import pytest"], { encoding: "utf8", timeout: 60_000 });
  if (probe.status !== 0) {
    throw new Error(`${python} cannot import pytest, which sdk/python/tests/test_parity.py needs: install the SDK's test dependencies `
      + `(${python} -m pip install "pytest>=8") or set AMC_PARITY_PYTHON to an interpreter that has them.\n${probe.error ?? probe.stderr}`);
  }
  const run = spawnSync(python, ["-B", "sdk/python/tests/test_parity.py"], { encoding: "utf8", timeout: 300_000,
    env: { ...process.env, ...f.env, ...mode, AMC_BIN: CLI, AMC_PARITY_WORKSPACE: f.workspace, AMC_PARITY_OUT: out, PYTHONPATH: resolve("sdk/python") } });
  expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
  return JSON.parse(readFileSync(out, "utf8")) as T;
}

async function pythonLeg(f: Fixture): Promise<Leg> {
  return pythonParity<Leg>(f, "python-parity.json");
}

/** The built Studio server with logged-in owner and reviewer identities, and the native-task calls both scenarios use. */
async function studio(f: Fixture) {
  for (const [key, value] of Object.entries(f.env)) vi.stubEnv(key, value);
  for (const reviewer of REVIEWERS) addUser({ workspace: f.workspace, username: reviewer, password: `${reviewer}-password`, roles: ["APPROVER"] });
  const built = await import(pathToFileURL(resolve("dist/studio/studioServer.js")).href) as typeof import("../src/studio/studioServer.js");
  const server = await built.startStudioApiServer({ workspace: f.workspace, host: "127.0.0.1", port: 0, token: `parity-${randomUUID()}` });
  const identities: Record<string, { cookie: string; csrf: string }> = {};
  for (const [name, password] of [[OWNER.username, OWNER.password], ...REVIEWERS.map((r) => [r, `${r}-password`])] as const) {
    const login = await fetch(`${server.url}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: name, password, ...fixtureLogin(f.workspace, name) }) });
    expect(login.status).toBe(200); await login.arrayBuffer();
    const cookie = login.headers.getSetCookie().find((value) => /^amc_session(?:_[0-9a-f]{10})?=/.test(value))!.split(";")[0]!;
    const me = await (await fetch(`${server.url}/auth/me`, { headers: { cookie } })).json() as { nativeCsrfToken: string };
    identities[name] = { cookie, csrf: me.nativeCsrfToken };
  }
  const request = async (path: string, body?: unknown, identity: string = OWNER.username) => {
    const who = identities[identity]!;
    const response = await fetch(server.url + path, { method: body === undefined ? "GET" : "POST", headers: { cookie: who.cookie, "content-type": "application/json",
      ...(body === undefined ? {} : { origin: server.url, "x-amc-native-intent": "task-workspace-v1", "x-amc-native-csrf": who.csrf }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() as { data?: unknown; code?: string } };
  };
  const task = (id: string, action = "") => `/api/v1/native-tasks/${id}${action ? `/${action}` : ""}?agentId=default`;
  const poll = async (id: string) => (await request(task(id))).body.data as NativeTaskPoll;
  const settled = (id: string) => until(async () => { const { task: view } = await poll(id); return ["idle", "failed", "released", "closed"].includes(view.state) ? view : undefined; }, "a settled task");
  const awaiting = (id: string) => until(async () => {
    const { task: view } = await poll(id);
    if (view.state === "failed") throw new Error(`the task failed before its approval: ${view.error}`);
    return view.approvals.find((a) => a.status === "PENDING")?.approvalRequestId;
  }, "a Studio approval");
  const decide = (id: string, identity: string) => request(`/approvals/requests/${id}/decide?agentId=default`,
    { decision: "APPROVE_EXECUTE", reason: "parity fixture reviewer, not a human decision" }, identity);
  const control = async (id: string, action: string, revision: number) => (await request(task(id, action), { expectedRevision: revision })).body.data as NativeTaskView;
  const start = async (prompt: string) => {
    const options = (await request("/api/v1/native-tasks/options?agentId=default")).body.data as { scope: { digest: string; ready: boolean } };
    expect(options.scope.ready).toBe(true);
    return request("/api/v1/native-tasks", { clientRequestId: randomUUID(), agentId: "default", provider: "stub", tools: "workspace",
      toolsDigest: options.scope.digest, prompt, maxSteps: 3, maxTokens: 128 });
  };
  const close = async () => { await server.close(); lockVault(f.workspace); vi.unstubAllEnvs(); };
  return { request, task, poll, settled, awaiting, decide, control, start, close };
}

async function studioLeg(f: Fixture): Promise<Leg> {
  const verbs = new Set<string>(), record: Record<string, unknown> = {};
  const { request, task, poll, settled, awaiting, decide, control, start, close } = await studio(f);
  try {
    const started = await start(READ);
    expect(started.status, JSON.stringify(started.body)).toBe(202);
    const parentTask = (started.body.data as NativeTaskView).taskId;
    verbs.add("start");
    const approval = await awaiting(parentTask);
    const own = await decide(approval, OWNER.username);
    record.initiatorApproval = own.status === 200 ? "accepted" : own.status === 403 ? "refused" : `status ${own.status}`;
    for (const reviewer of REVIEWERS) expect((await decide(approval, reviewer)).status).toBe(200);
    // A stale approval ID is refused: one no longer pending (409), one that names nothing (404).
    expect((await decide(approval, REVIEWERS[0])).status).toBe(409);
    expect((await decide(`apprreq_${"0".repeat(32)}`, REVIEWERS[0])).status).toBe(404);
    verbs.add("approve");
    let view = await settled(parentTask);
    const events = (await poll(parentTask)).events;
    record.streamed = events.length > 0; verbs.add("stream");
    record.toolCalled = events.some((event) => event.kind === "tool");
    record.approvedTurn = view.execution!.phases; record.receiptStates = view.execution!.receiptStates;
    record.recheckFailures = view.execution!.recheckFailures;
    const parent = view.sessionId!;
    view = await control(parentTask, "release", view.revision); verbs.add("dispose");
    view = await control(parentTask, "resume", view.revision);
    record.resumedSameSession = view.state === "idle" && view.sessionId === parent; verbs.add("resume");
    await request(task(parentTask, "turn"), { clientRequestId: randomUUID(), expectedRevision: view.revision, prompt: "hello" });
    view = await settled(parentTask);
    const forked = await request(task(parentTask, "fork"), { clientRequestId: randomUUID(), expectedRevision: view.revision });
    expect(forked.status, JSON.stringify(forked.body)).toBe(202);
    const child = forked.body.data as NativeTaskView; verbs.add("fork");
    await request(task(child.taskId, "turn"), { clientRequestId: randomUUID(), expectedRevision: child.revision, prompt: READ });
    await awaiting(child.taskId);
    await control(child.taskId, "cancel", child.revision + 1);
    const cancelled = await settled(child.taskId);
    record.cancelledTurn = cancelled.execution!.phases; verbs.add("cancel");
    await control(child.taskId, "verify", cancelled.revision);
    view = await control(parentTask, "verify", view.revision);
    expect(view.verification).not.toBe("failed");
    record.verified = view.execution!.phases; verbs.add("verify");
    tamper(f.workspace, parent);
    const refused = await request(task(parentTask, "fork"), { clientRequestId: randomUUID(), expectedRevision: view.revision });
    record.tamperedParentFork = refused.status === 202 ? "accepted" : refused.body.code?.replace(/^NATIVE_FORK_/, "");
    return { ...record, verbs: [...verbs].sort(), ids: { parent, child: child.sessionId! } };
  } finally { await close(); }
}

/** P2-02 on every surface: the signed run purpose does not allow web_fetch, so its authorization refuses purpose_violation. */
const PURPOSE_CALL = JSON.stringify({ tool: "web_fetch", arguments: { url: "https://docs.example.org/" } });
type StatusRecord = { phases: unknown; receiptStates: readonly string[]; recheckFailures: readonly string[] };
const statusOf = (execution: StatusRecord): StatusRecord =>
  ({ phases: execution.phases, receiptStates: execution.receiptStates, recheckFailures: execution.recheckFailures });

function purposeWorkspace(surface: string): Fixture {
  const f = regulatedWorkspace(`purpose-${surface}`);
  for (const [key, value] of Object.entries(f.env)) vi.stubEnv(key, value);
  try {
    const config = loadToolsConfig(f.workspace);
    config.tools.allowedTools.push({ name: "web_fetch", actionClass: "NETWORK_EXTERNAL", allow: { hostAllowlist: ["docs.example.org"] } } as never);
    initToolsConfig(f.workspace, config);
    initProcessorRegistry(f.workspace, { schemaVersion: "amc.dataflow-processors/v1", experimental: true,
      processors: [{ processorId: "proc-support", legalName: "Fixture Support Processor",
        contracts: [{ kind: "DPA", reference: "DPA-P213-1", effective: "2026-01-01", expires: null, dataClasses: ["pii"] }] }],
      purposes: [{ purposeId: "support", allowedDataClasses: ["pii"], allowedTools: ["model.request"], allowedProcessors: ["proc-support"] }],
      bindings: [], runPurpose: "support" });
  } finally { lockVault(f.workspace); vi.unstubAllEnvs(); }
  return f;
}

const purposeLegs: Record<string, (f: Fixture) => Promise<{ turn: StatusRecord; verified: StatusRecord }>> = {
  async cli(f) {
    const run = await cli(f, ["agent-loop", "run", PURPOSE_CALL, "--provider", "stub", "--tools", "workspace", "--json", "--keep-open"]).done;
    // The turn completed but its one side effect was refused: exit 6 (RUN_EXIT_CODES.sideEffectsUnsettled, SH-UI-01). The
    // earlier 0 let a script read a refused side effect as success.
    expect(run.code, run.stderr).toBe(RUN_EXIT_CODES.sideEffectsUnsettled);
    const summary = cliJson(run);
    // Exit 6 reads the SESSION's receipts (docs/NATIVE_HEADLESS.md): a later --session turn that makes no tool call still
    // exits 6 while that refused receipt is in the session, and its JSON `execution` names it.
    const resumed = await cli(f, ["agent-loop", "run", "hello, no tools this time", "--session", summary.sessionId, "--provider", "stub", "--tools", "workspace", "--json"]).done;
    expect(resumed.code, resumed.stderr).toBe(RUN_EXIT_CODES.sideEffectsUnsettled);
    const resumedSummary = cliJson(resumed);
    expect(resumedSummary.toolCalls).toBe(summary.toolCalls);
    expect(resumedSummary.execution.receiptStates).toEqual(["denied"]);
    const verified = await cli(f, ["agent-loop", "verify", summary.sessionId, "--json"]).done;
    expect(verified.code, verified.stderr).toBe(0);
    return { turn: statusOf(summary.execution), verified: statusOf((JSON.parse(verified.stdout) as { execution: StatusRecord }).execution) };
  },
  async typescript(f) {
    const client = await AMCNativeClient.start({ workspace: f.workspace, provider: "stub", tools: "workspace", command: [process.execPath, CLI], env: f.env, timeoutMs: 120_000 });
    const session = await client.newSession();
    const turn = statusOf((await session.prompt(PURPOSE_CALL).result).execution!);
    await client.close();
    return { turn, verified: statusOf((await client.verifySession(session.sessionId)).execution) };
  },
  async python(f) {
    return pythonParity<{ turn: StatusRecord; verified: StatusRecord }>(f, "python-purpose.json", { AMC_PARITY_MODE: "purpose" });
  },
  async studio(f) {
    const { settled, control, start, close } = await studio(f);
    try {
      const started = await start(PURPOSE_CALL);
      expect(started.status, JSON.stringify(started.body)).toBe(202);
      const taskId = (started.body.data as NativeTaskView).taskId;
      // Studio gates every workspace tool call on a WRITE_HIGH approval, but the authorization intent refuses the purpose
      // before any approval request is raised (P2-02), so nobody is asked to approve a call the purpose forbids.
      const view = await settled(taskId);
      expect(view.approvals).toEqual([]);
      const verified = await control(taskId, "verify", view.revision);
      return { turn: statusOf(view.execution!), verified: statusOf(verified.execution!) };
    } finally { await close(); }
  }
};

describe("one execution API across the CLI, the TypeScript SDK, the Python wrapper and Studio (P2-13)", () => {
  it("names only entry points that exist on the CLI, the TypeScript SDK and the Studio API", () => {
    for (const name of Object.values(EXECUTION_SURFACES.typescript)) {
      const [owner, member] = name.split(".") as [keyof typeof sdk, string | undefined];
      const exported = sdk[owner] as unknown as { prototype: Record<string, unknown> } & Record<string, unknown>;
      expect(typeof exported, name).toBe("function");
      if (member) expect(typeof exported[member] === "function" || typeof exported.prototype[member] === "function", name).toBe(true);
    }
    const paths = generateFullOpenApiSpec().paths as Record<string, Record<string, unknown>>;
    const normalized = new Map(Object.entries(paths).map(([path, operations]) => [path.replace(/\{[^}]+\}/g, "{}"), operations]));
    for (const route of Object.values(EXECUTION_SURFACES.studio)) {
      const [method, path] = route.split(" ") as [string, string];
      expect(normalized.get(path.split("?")[0]!.replace(/\{[^}]+\}/g, "{}"))?.[method.toLowerCase()], route).toBeDefined();
    }
    for (const command of Object.values(EXECUTION_SURFACES.cli)) {
      const [, ...words] = command.split(" ");
      const flags = words.filter((word) => word.startsWith("--")), path = words.filter((word) => !word.startsWith("--"));
      const help = spawnSync(process.execPath, [CLI, ...path, "--help"], { encoding: "utf8" });
      expect(help.status, command).toBe(0);
      for (const flag of flags) expect(help.stdout, command).toContain(flag);
    }
  }, 120_000);


  const legs: Record<string, (f: Fixture) => Promise<Leg>> = { cli: cliLeg, typescript: typescriptLeg, python: pythonLeg, studio: studioLeg };

  it.each(Object.keys(purposeLegs))("the %s surface reports a purpose_violation from the authorization step identically, after the turn and after verify", async (surface) => {
    const leg = await purposeLegs[surface]!(purposeWorkspace(surface));
    const refused = { phases: { admission: "succeeded", "model-completion": "succeeded", "side-effect-completion": "refused" },
      receiptStates: ["denied"], recheckFailures: ["purpose_violation"] };
    expect(leg.turn).toMatchObject({ ...refused, phases: { ...refused.phases, "evidence-verification": "pending" } });
    expect(leg.verified).toMatchObject({ ...refused, phases: { ...refused.phases, "evidence-verification": "succeeded" } });
  }, 600_000);

  it.each(Object.keys(legs))("the %s surface runs the scripted scenario with the contract's verbs, phases and refusals", async (surface) => {
    const f = regulatedWorkspace(surface);
    const leg = await legs[surface]!(f);
    // The fork is a lineage fork on every surface: the child's signed open row names the parent.
    const opening = readNativeSessionEvents(f.workspace, leg.ids.child)[0]!;
    expect(opening.event_type).toBe("session/open");
    expect((JSON.parse(opening.meta_json) as { parentSession?: { sessionId: string } }).parentSession?.sessionId).toBe(leg.ids.parent);
    expect(Object.fromEntries(Object.keys(EXPECTED).map((key) => [key, leg[key]]))).toEqual(EXPECTED);
  }, 600_000);
});
