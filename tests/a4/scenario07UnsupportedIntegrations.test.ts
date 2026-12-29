/**
 * P2-35 · design §17 "Unsupported integrations" (with the D-21 acknowledgement pattern of "Acknowledged blocker").
 * Reason codes: UNSUPPORTED_INTEGRATION, PATH:<path>, STATUS:<preview|unsupported>, OWNER_ACKNOWLEDGED, A4_NOT_READY.
 * The path card states the claim; each unsupported item blocks progression until an owner records it out of scope; the
 * item stays WAITING and labelled, never READY; an acknowledgement binds one revision and supersedes an open gate.
 */
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import * as reports from "../../src/agent/runReport.js";
import { SessionService } from "../../src/session/sessionService.js";
import { AMCNativeClient } from "../../src/sdk/nativeAgentClient.js";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { refusal, serviceFor } from "./a4Harness.js";
import { ASSEMBLE_ANSWERS, Journey, team } from "./a4Journey.js";

vi.setConfig({ testTimeout: 180_000 });
afterEach(() => cleanupGovernanceFixtures());

const answers = (path: string) => Object.entries({ ...ASSEMBLE_ANSWERS, path }).map(([questionId, value]) => ({ questionId, value }));

async function atAssembleProposed(path: string): Promise<Journey> {
  const j = await Journey.start();
  await j.throughAspire();
  const { alice } = j.t;
  for (const tail of ["answers", "understand", "answers", "understand"]) {
    await j.p.ok(alice, `/stages/assemble/${tail}`, tail === "answers" ? { answers: answers(path) } : {});
  }
  await j.p.ok(alice, "/stages/assemble/confirm-understanding", { confirmed: true });
  await j.p.ok(alice, "/stages/assemble/explain", { level: "practitioner" });
  await j.p.ok(alice, "/stages/assemble/propose", { spec: {} });
  return j;
}

test("an existing Understand answer with check IDs keeps a file check and excludes command access", async () => {
  const actors = team();
  const { workspace, alice } = actors;
  const { initToolsConfig } = await import("../../src/toolhub/toolhubValidators.js");
  const { writeRuntimeFirewallPolicy } = await import("../../src/runtime/firewall.js");
  const path = join(workspace, "operator-checks.json");
  writeFileSync(path, JSON.stringify({ schemaVersion: 1, checks: [
    { id: "receipt", title: "Check receipt", command: "amc:sha256 " + "a".repeat(64) + " workspace/receipt.txt", timeoutMs: 5000 },
    { id: "command", title: "Command check", command: "echo unused", timeoutMs: 5000 }
  ] }));
  vi.stubEnv("AMC_NATIVE_VALIDATION_CONFIG", path);
  initToolsConfig(workspace, { tools: { version: 1, denyByDefault: true, allowedTools: [
    { name: "fs.read", actionClass: "READ_ONLY", allow: { paths: ["./workspace/**"] } }
  ] } });
  writeRuntimeFirewallPolicy({ workspace, mode: "observe" });
  const j = await Journey.start(actors);
  try {
    await j.throughAspire();
    await j.propose("assemble", { ...ASSEMBLE_ANSWERS, autonomy: "act_with_approval", path: "native",
      tools: ["fs.read"], validation: ["receipt", "command"] }, {}, []);
    const { revisionNo } = (await j.p.get(alice)).body.data!;
    const spec = (await j.p.get(alice, "/revisions/" + revisionNo + "/resolved")).body.data!.spec;
    expect(spec).toMatchObject({
      understanding: { facts: { native: { validation: { checks: ["receipt", "command"] } } } },
      validationPlan: { checkIds: ["receipt"] }, session: { toolNames: ["fs.read"] },
      unsupported: [{ id: "check:command", key: "VALIDATION_SCOPE_REQUIRED" }]
    });
  } finally { await serviceFor(workspace).close(); }
});

test.each(["policy changed", "open chat", "open chat and faulty record"])("the approved native build keeps selected tools and checks its own record with %s", async situation => {
  const { initToolsConfig, loadVerifiedToolsConfigSnapshot } = await import("../../src/toolhub/toolhubValidators.js");
  const { writeRuntimeFirewallPolicy } = await import("../../src/runtime/firewall.js");
  const { readPresets } = await import("../../src/presets/agentPresets.js");
  const j = await Journey.start();
  const { alice, workspace } = j.t;
  initToolsConfig(workspace, { tools: { version: 1, denyByDefault: true, allowedTools: [
    { name: "fs.read", actionClass: "READ_ONLY", allow: { paths: ["./workspace/**"] } },
    { name: "fs.write", actionClass: "WRITE_LOW", allow: { paths: ["./workspace/**"] } }
  ] } });
  writeRuntimeFirewallPolicy({ workspace, mode: "observe" });
  vi.stubEnv("AMC_TRUST_WORKSPACE", "1");
  const digest = loadVerifiedToolsConfigSnapshot(workspace).digestSha256;
  expect(digest).toMatch(/^[a-f0-9]{64}$/);
  const current = async () => {
    const { revisionNo } = (await j.p.get(alice)).body.data!;
    return (await j.p.get(alice, "/revisions/" + revisionNo + "/resolved")).body.data!.spec;
  };
  // The route runs in src/. Use the real CLI in dist/ for the Studio worker.
  const start = AMCNativeClient.start.bind(AMCNativeClient);
  const client = vi.spyOn(AMCNativeClient, "start").mockImplementation(options =>
    start(Object.assign(options, { command: [process.execPath, resolve("dist/cli.js")] as const })));
  const service = serviceFor(workspace);
  try {
    await j.throughAspire();
    await j.propose("assemble", { ...ASSEMBLE_ANSWERS, autonomy: "act_with_approval", path: "native", tools: ["fs.read"] }, {}, []);
    const selection = { tools: "workspace", toolsDigest: digest, toolNames: ["fs.read"] };
    expect(await current()).toMatchObject({
      unsupported: [], session: selection, preset: { ...selection, approveTools: "WRITE_HIGH" },
      graph: { nodes: expect.arrayContaining([expect.objectContaining({ nodeId: "agent", permissions: ["READ_ONLY"] })]) }
    });
    expect((await j.complete("assemble", await j.approve("assemble", "direction"))).status).toBe(200);
    if (situation === "policy changed") {
      initToolsConfig(workspace, { tools: { version: 1, denyByDefault: true, allowedTools: [
        { name: "fs.read", actionClass: "READ_ONLY", allow: { paths: ["./workspace/**"] } }
      ] } });
      const response = await j.p.post(alice, "/stages/assemble/build");
      expect(refusal(response)).toEqual([409, "RESOURCE_DRIFTED"]);
      expect(response.body.detail).toMatchObject({ slots: expect.arrayContaining(["signedConfigs.tools"]) });
      expect(client).not.toHaveBeenCalled();
      expect(readPresets(workspace)).toMatchObject({ ok: true, presets: [] });
      return;
    }
    await j.p.ok(alice, "/stages/assemble/build");
    expect(await current()).toMatchObject({ build: { sessions: [{ start: selection }] } });
    const native = (await current()) as { build: { sessions: [{ taskId: string; start: { agentId: string } }] } };
    const [session] = native.build.sessions;
    const actor = { agentId: session.start.agentId, principalId: "session:LOCAL_USER:" + alice.userId, demo: false };
    const deadline = Date.now() + 40_000;
    let task = service.poll(actor, session.taskId).task;
    while (!["idle", "failed"].includes(task.state) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 100));
      task = service.poll(actor, session.taskId).task;
    }
    expect(task, task.error ?? "").toMatchObject({ state: "idle", ...selection });
    const written = readPresets(workspace);
    if (!written.ok) throw new Error("The reviewed preset must verify");
    expect(written.presets).toContainEqual(expect.objectContaining({ ...selection, approveTools: "WRITE_HIGH" }));
    expect((await service.verify(actor, task.taskId, task.revision)).state).toBe("closed");
    const other = new SessionService(workspace);
    other.open({ agentId: "default", harnessVersion: "fixture", compositionDigest: "a".repeat(64), policyDigest: "b".repeat(64) });
    const verify = reports.verifyAgentRun;
    const check = vi.spyOn(reports, "verifyAgentRun");
    const faulty = situation === "open chat and faulty record";
    if (faulty) check.mockImplementation(async (...args) => {
      const run = await verify(...args);
      return { ...run, integrityOk: false, sessionChainErrors: [...run.sessionChainErrors, "record does not match"] };
    });
    try {
      await j.p.ok(alice, "/stages/assemble/review");
      expect((await j.item("build_sessions_integrity"))?.status).toBe(faulty ? "BLOCKED" : "READY");
      if (faulty) expect(refusal(await j.p.post(alice, "/stages/assemble/gates/completion/request"))).toEqual([409, "A4_NOT_READY"]);
      else expect((await j.approve("assemble", "completion")).gateId).toBeTruthy();
    } finally { check.mockRestore(); other.close({ reason: "completed" }); }
  } finally { client.mockRestore(); await service.close(); }
});

describe("scenario: unsupported integrations", () => {
  test("a preview path blocks progression until each unsupported item is acknowledged; it stays WAITING and labelled", async () => {
    const j = await atAssembleProposed("other");
    expect(await j.item("path_supported")).toMatchObject({ status: "WAITING",
      reasonCodes: ["UNSUPPORTED_INTEGRATION", "PATH:other", "STATUS:preview", "KEY:no integration path; only what the operator reports"] });
    expect((await j.item("unsupported_acknowledged"))?.reasonCodes).toContain("UNSUPPORTED_INTEGRATION");

    // The gate is not requested until they are acknowledged (first-run walk, 2026-11-14): an acknowledgement supersedes an
    // open gate, so approvals given before it would be asked for again. The refusal names each item with its next action.
    const refused = await j.p.post(j.t.alice, "/stages/assemble/gates/direction/request");
    expect(refusal(refused)).toEqual([409, "A4_NOT_READY"]);
    expect(refused.body.error).toMatch(/Not ready yet\. .+ \(path_supported\) .+ \(unsupported_acknowledged\)/);

    await j.acknowledge("assemble", "path_supported");
    expect(refusal(await j.p.post(j.t.alice, "/stages/assemble/gates/direction/request"))).toEqual([409, "A4_NOT_READY"]);
    await j.acknowledge("assemble", "unsupported_acknowledged");
    for (const id of ["path_supported", "unsupported_acknowledged"]) {
      const item = await j.item(id);
      expect(item?.status).toBe("WAITING");
      expect(item?.reasonCodes).toContain("OWNER_ACKNOWLEDGED");
    }
    const again = await j.approve("assemble", "direction");
    expect((await j.complete("assemble", again)).status).toBe(200);

    // Build records a new revision: the acknowledgements bound the old one and no longer count.
    await j.p.ok(j.t.alice, "/stages/assemble/build");
    expect((await j.item("path_supported"))?.reasonCodes).not.toContain("OWNER_ACKNOWLEDGED");
  });

  test("an acknowledgement is refused for an unlisted item, an item that is not WAITING, and anyone but an owner", async () => {
    const j = await atAssembleProposed("other");
    const ack = (who: typeof j.t.alice, itemId: string) => j.p.post(who, "/acknowledge", { itemId, stage: "assemble", reason: "fixture" });
    expect(refusal(await ack(j.t.alice, "store.integrity"))).toEqual([400, "INPUT_INVALID"]);
    // Listed, but not a WAITING item at this stage (absent here): never acknowledged into readiness.
    expect(refusal(await ack(j.t.alice, "lineage.independent_approvals"))).toEqual([409, "A4_NOT_ACKNOWLEDGEABLE"]);
    expect(refusal(await ack(j.t.audrey, "path_supported"))).toEqual([403, "PRINCIPAL_ROLE_INSUFFICIENT"]);
  });

  test("the native path is the supported one: no unsupported-integration item", async () => {
    const j = await atAssembleProposed("native");
    expect(await j.item("path_supported")).toMatchObject({ status: "READY" });
  });
});

import { planTools, finishedSetup } from "../../src/a4/planTools.js";

test.each(["advice", "named", "earlier"])("the signed Setup limits a chat to the %s plan after a sign-off refusal", async kind => {
  const j = await Journey.start();
  const { workspace, alice, bob } = j.t;
  await j.throughAspire();
  const agent = String((await j.p.get(alice)).body.data!.agentId);
  if (kind !== "advice") {
    const { initToolsConfig } = await import("../../src/toolhub/toolhubValidators.js");
    const { writeRuntimeFirewallPolicy } = await import("../../src/runtime/firewall.js");
    initToolsConfig(workspace, { tools: { version: 1, denyByDefault: true,
      allowedTools: [{ name: "fs.read", actionClass: "READ_ONLY", allow: { paths: ["./workspace/**"] } }] } });
    writeRuntimeFirewallPolicy({ workspace, mode: "observe" });
  }
  const choices = kind === "advice" ? {} : { autonomy: "act_with_approval", ...(kind === "named" ? { tools: ["fs.read"] } : {}) };
  await j.propose("assemble", { ...ASSEMBLE_ANSWERS, ...choices });
  expect(planTools(workspace, agent)).toBeNull();
  expect((await j.complete("assemble", await j.approve("assemble", "direction"))).status).toBe(200);
  expect(planTools(workspace, agent)).toBeNull();
  await j.build("assemble");
  const allowed = kind === "named" ? ["fs.read"] : kind === "advice" ? [] : null;
  expect(planTools(workspace, agent)).toEqual(allowed);
  const gate = await j.p.openGate(alice, "assemble", "completion");
  expect((await j.p.decide(bob, gate, "deny")).status).toBe(201);
  expect(planTools(workspace, agent)).toEqual(allowed);
  expect(planTools(workspace, "unrelated")).toBeNull();
});

test.each(["GATE_DECIDED", "CHANGES_REQUESTED", "GATE_CONSUMED"] as const)("a replacement Setup follows its %s sign-off", kind => {
  const events = [{ kind: "STEP", setup: "read" }, { kind: "GATE_CONSUMED", setup: null }, { kind: "STEP", setup: "write" }] as const;
  expect(finishedSetup(events)).toBe("write");
  expect(finishedSetup([...events, { kind, setup: null }])).toBe(kind === "GATE_CONSUMED" ? "write" : "read");
});
