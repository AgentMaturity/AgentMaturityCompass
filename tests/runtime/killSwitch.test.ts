/** P2-26 slice B: the signed kill switch denies protected effects, fails closed, and lifts only on a signed OWNER release. */
import { generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { controlCheckpointDir } from "../../src/lifecycle/signedControlJournal.js";
import { workspacePathSha256 } from "../../src/lifecycle/signedControlJournalRecords.js";
import { freezeAgentNow } from "../../src/fleet/fleetActions.js";
import { AGENT_ENV_MARKERS } from "../../src/vault/operatorContext.js";
import { activeFreezeStatus, liftFreeze } from "../../src/drift/freezeEngine.js";
import { createIncidentStore } from "../../src/incidents/incidentStore.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { activateKillSwitch, killSwitchDenial, killSwitchStatus, releaseKillSwitch } from "../../src/runtime/killSwitch.js";
import { ToolPipeline } from "../../src/tools/toolPipeline.js";
import { defineTool, ToolRegistry } from "../../src/tools/toolRegistry.js";
import * as fixtureFs from "../../src/utils/fs.js";
import { initWorkspace } from "../../src/workspace.js";

vi.setConfig({ testTimeout: 60_000 });
let workspace: string;
let checkpoints: string;
const tool = (actionClass: "READ_ONLY" | "WRITE_HIGH" | "FINANCIAL", agentId = "default") => ({ kind: "tool" as const, agentId, actionClass });
const model = (providerId: string | null = "openai") => ({ kind: "model" as const, agentId: "default", providerId });
const kill = (over: Partial<Parameters<typeof activateKillSwitch>[0]> = {}) => activateKillSwitch({ workspace, issuedBy: "owner-1",
  scope: { kind: "workspace", id: "workspace" }, mode: "stop_new_effects", reason: "drill", incidentId: "inc-1", ...over });
const workspaceFiles = () => readdirSync(join(workspace, ".amc", "runtime", "kill-switch"));

function checkpointWriteFailures(): unknown[] {
  const ledger = openLedger(workspace, { readonly: true });
  try {
    return ledger.getAllEvents().filter(row => row.payload_inline?.includes("CONTROL_CHECKPOINT_WRITE_FAILED"))
      .map(row => JSON.parse(row.payload_inline!));
  } finally { ledger.close(); }
}

beforeEach(() => {
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-p226-kill-")));
  checkpoints = realpathSync(mkdtempSync(join(tmpdir(), "amc-p226-kill-checkpoints-")));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", checkpoints);
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
});
afterEach(async () => {
  await new Promise<void>(done => setImmediate(done)); // Let the scheduled integrity alert reach this fixture's ledger.
  vi.unstubAllEnvs();
  rmSync(workspace, { recursive: true, force: true });
  rmSync(checkpoints, { recursive: true, force: true });
});

describe("denial", () => {
  test("no record: nothing is denied", () => {
    expect(killSwitchDenial(workspace, tool("FINANCIAL"))).toBeNull();
    expect(activeFreezeStatus(workspace, "default").active).toBe(false);
  });

  test("a workspace stop_new_effects kill denies consequential effects, keeps reads and model calls, and freezes toolhub", async () => {
    const record = await kill();
    expect(killSwitchDenial(workspace, tool("FINANCIAL"))).toContain(`kill_switch_active: ${record.killId}`);
    expect(killSwitchDenial(workspace, tool("READ_ONLY"))).toBeNull();
    expect(killSwitchDenial(workspace, model())).toBeNull();
    const freeze = activeFreezeStatus(workspace, "default");
    expect(freeze).toMatchObject({ active: true, incidentIds: [`kill-switch:${record.killId}`] });
    expect(freeze.actionClasses).toContain("FINANCIAL");
    expect(freeze.actionClasses).not.toContain("READ_ONLY");
  });

  test("stop_all denies reads and model calls; a provider kill denies only that provider's model calls", async () => {
    await kill({ scope: { kind: "provider", id: "openai" }, mode: "stop_all" });
    expect(killSwitchDenial(workspace, model("openai"))).toContain("kill_switch_active");
    expect(killSwitchDenial(workspace, model("anthropic"))).toBeNull();
    expect(killSwitchDenial(workspace, tool("WRITE_HIGH"))).toBeNull();
    await kill({ mode: "stop_all" });
    expect(killSwitchDenial(workspace, tool("READ_ONLY"))).toContain("kill_switch_active");
  });

  test("an agent kill denies that agent only", async () => {
    await kill({ scope: { kind: "agent", id: "agent-a" } });
    expect(killSwitchDenial(workspace, tool("WRITE_HIGH", "agent-a"))).toContain("kill_switch_active");
    expect(killSwitchDenial(workspace, tool("WRITE_HIGH", "agent-b"))).toBeNull();
  });

  test("activation is recorded in the ledger and opens an incident", async () => {
    const record = await kill();
    const ledger = openLedger(workspace);
    try {
      const incidents = createIncidentStore(ledger.db).getOpenIncidents("workspace");
      expect(incidents.map((i) => i.triggerId)).toEqual([`kill_switch:${record.killId}`]);
    } finally {
      ledger.close();
    }
  });
});

describe("the pipeline's authorization stage", () => {
  function pipeline(effects: string[]) {
    const registry = new ToolRegistry();
    for (const [name, actionClass] of [["fixture.read", "READ_ONLY"], ["fixture.write", "WRITE_LOW"]] as const) {
      registry.define(defineTool({ name, description: "fixture", actionClass, body: () => { effects.push(name); return { ok: true, output: name }; } }));
    }
    return new ToolPipeline({ registry, workspace });
  }
  const run = (p: ToolPipeline, name: string) => p.execute({ name, agentId: "default", arguments: {}, requestedMode: "EXECUTE" });

  test.each([true, false])("overlapping stops agree with a real write, workspace released first %s", async workspaceFirst => {
    for (const name of AGENT_ENV_MARKERS) vi.stubEnv(name, "");
    const effects: string[] = [], p = pipeline(effects);
    const check = async (blocked: boolean) => {
      expect(activeFreezeStatus(workspace).active).toBe(blocked);
      expect((await run(p, "fixture.write")).denied !== null).toBe(blocked);
    };
    const local = await freezeAgentNow({ workspace, agentId: "default", frozenBy: "ann", reason: "review" });
    await check(true);
    const global = await kill({ mode: "stop_all" });
    await check(true);
    const release = () => releaseKillSwitch({ workspace, killId: global.killId, releasedBy: "bob", incidentId: "inc-1" });
    const lift = () => liftFreeze({ workspace, incidentId: local.incidentId, liftedBy: "ann", reason: "checked" });
    if (workspaceFirst) await release(); else lift();
    await check(true);
    if (workspaceFirst) lift(); else await release();
    await check(false);
    expect(effects).toEqual(["fixture.write"]);
  });

  test("an unbound WRITE_LOW call is refused; an allowlisted read runs", async () => {
    const effects: string[] = [];
    const p = pipeline(effects);
    expect((await run(p, "fixture.write")).denied).toBeNull();
    await kill();
    const write = await run(p, "fixture.write");
    expect(write.denied).toMatchObject({ stage: "authorization", reason: expect.stringContaining("kill_switch_active") });
    expect((await run(p, "fixture.read")).denied).toBeNull();
    expect(effects).toEqual(["fixture.write", "fixture.read"]);
  });

  test("a kill switched on while a person was being asked refuses the approved call at the authorization stage", async () => {
    const effects: string[] = [];
    const registry = new ToolRegistry();
    registry.define(defineTool({ name: "fixture.write", description: "fixture", actionClass: "WRITE_LOW", body: () => { effects.push("ran"); return { ok: true, output: "ran" }; } }));
    const p = new ToolPipeline({ registry, workspace, approvalRequiredFor: new Set(["WRITE_LOW"]), approve: async () => { await kill(); return "allow"; } });
    const write = await run(p, "fixture.write");
    expect(write.denied).toMatchObject({ stage: "authorization", reason: expect.stringContaining("kill_switch_active") });
    expect(effects).toEqual([]);
  });

  test("the early look before asking a person already gives the kill switch's refusal", async () => {
    const p = pipeline([]);
    await kill();
    expect(await p.denialBeforeApproval({ name: "fixture.write", agentId: "default", arguments: {}, requestedMode: "EXECUTE" }))
      .toMatchObject({ stage: "authorization", reason: expect.stringContaining("kill_switch_active") });
  });
});

describe("fail closed", () => {
  test("keeps the local kill active while an in-workspace checkpoint root prevents auditing and release", async () => {
    const inside = join(workspace, "checkpoint-inside");
    vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", inside);
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      const refusal = { decision: { detail: "control_checkpoint_root_in_workspace" } };
      await expect(kill()).rejects.toMatchObject(refusal);
      const [record] = killSwitchStatus(workspace).kills;
      expect(killSwitchDenial(workspace, tool("WRITE_HIGH"))).toContain(record!.killId);
      const release = () => releaseKillSwitch({ workspace, releasedBy: "owner-1", killId: record!.killId, incidentId: "inc-1" });
      await expect(release()).rejects.toMatchObject(refusal);
      expect(killSwitchStatus(workspace).active).toBe(true);
      vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", checkpoints);
      await release();
      expect(killSwitchStatus(workspace).active).toBe(false);
      expect(existsSync(inside)).toBe(false);
      expect(checkpointWriteFailures()).toEqual([]);
      expect(stderr).not.toHaveBeenCalledWith(expect.stringContaining("CONTROL_CHECKPOINT_WRITE_FAILED"));
    } finally { stderr.mockRestore(); }
  });

  test("reports a failed workspace copy and retains the signed mirror and activation incident", async () => {
    const local = join(workspace, ".amc", "runtime", "kill-switch");
    mkdirSync(dirname(local), { recursive: true });
    writeFileSync(local, "fixture obstruction");
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      const record = await kill();
      expect(stderr).toHaveBeenCalledWith(expect.stringContaining(`workspace copy of ${record.killId}.json`));
      expect(checkpointWriteFailures()).toEqual([expect.objectContaining({
        controlKind: "kill-switch", operation: `workspace copy of ${record.killId}.json`, code: expect.stringMatching(/^(EEXIST|ENOTDIR)$/)
      })]);
      rmSync(local);
      expect(killSwitchDenial(workspace, tool("WRITE_HIGH"))).toContain(record.killId);
      const ledger = openLedger(workspace);
      try {
        expect(createIncidentStore(ledger.db).getOpenIncidents("workspace").map(incident => incident.triggerId)).toEqual([`kill_switch:${record.killId}`]);
      } finally { ledger.close(); }
    } finally { stderr.mockRestore(); }
  });

  test("a failed workspace copy refuses activation when the checkpoint root permits no mirror", async () => {
    vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(workspace, "checkpoint-inside"));
    const local = join(workspace, ".amc", "runtime", "kill-switch");
    mkdirSync(dirname(local), { recursive: true });
    writeFileSync(local, "fixture obstruction");
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      await expect(kill()).rejects.toThrow(/workspace copy/);
      expect(stderr).toHaveBeenCalledWith(expect.stringContaining("CONTROL_CHECKPOINT_WRITE_FAILED"));
      expect(stderr).toHaveBeenCalledWith(expect.stringContaining("CONTROL_CHECKPOINT_AUDIT_FAILED"));
      expect(checkpointWriteFailures()).toEqual([]);
    } finally { stderr.mockRestore(); }
  });

  test("an unverifiable record counts as an active stop_all", () => {
    mkdirSync(join(workspace, ".amc", "runtime", "kill-switch"), { recursive: true });
    writeFileSync(join(workspace, ".amc", "runtime", "kill-switch", "junk.json"), "{not json");
    expect(killSwitchStatus(workspace)).toMatchObject({ active: true, unverifiable: [expect.stringContaining("junk.json")] });
    expect(killSwitchDenial(workspace, tool("READ_ONLY"))).toContain("kill_switch_active");
  });

  test("attacker-writable state cannot block activation: a corrupt record and a stray lock beside it change nothing", async () => {
    const dir = join(workspace, ".amc", "runtime", "kill-switch");
    mkdirSync(join(dir, ".lock"), { recursive: true });
    writeFileSync(join(dir, "corrupt.json"), "\u0000");
    const record = await kill({ mode: "stop_all" });
    expect(workspaceFiles()).toContain(`${record.killId}.json`);
    expect(killSwitchStatus(workspace).kills.map((k) => k.killId)).toEqual([record.killId]);
  });

  test("a failed external mirror leaves the kill active and reports the lost copy", async () => {
    const mirror = controlCheckpointDir(workspace, "kill-switch");
    mkdirSync(join(mirror, ".."), { recursive: true });
    writeFileSync(mirror, "fixture obstruction");
    const record = await kill();
    expect(workspaceFiles()).toContain(record.killId + ".json");
    const ledger = openLedger(workspace);
    try {
      const row = ledger.getAllEvents().find(event => event.payload_inline?.includes("CONTROL_CHECKPOINT_WRITE_FAILED"));
      expect(JSON.parse(row?.payload_inline ?? "{}")).toMatchObject({ controlKind: "kill-switch", code: "ENOTDIR" });
    } finally { ledger.close(); }
  });

  test("a legacy flat mirror-only kill still blocks effects with its original identity after AMC_HOME changes", async () => {
    const osHome = join(checkpoints, "operator");
    const oldRoot = join(osHome, ".amc", "control-checkpoints");
    vi.stubEnv("HOME", osHome);
    vi.stubEnv("AMC_HOME", join(checkpoints, "custom-amc"));
    vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", oldRoot);
    const record = await kill({ mode: "stop_all" });
    const published = controlCheckpointDir(workspace, "kill-switch");
    const flat = join(oldRoot, workspacePathSha256(workspace), "kill-switch");
    if (published !== flat) {
      mkdirSync(dirname(flat), { recursive: true });
      renameSync(published, flat);
      // The round-two writer produced a sharded fixture. Leave only the older release's flat workspace address.
      rmSync(join(oldRoot, "shards"), { force: true, recursive: true });
    }
    rmSync(join(workspace, ".amc", "runtime", "kill-switch"), { recursive: true });
    vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", undefined);
    expect(killSwitchDenial(workspace, model())).toEqual(expect.stringContaining(record.killId));
    expect(killSwitchStatus(workspace)).toMatchObject({ active: true, kills: [record], unverifiable: [] });
    vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", oldRoot);
    expect(killSwitchDenial(workspace, model())).toContain(record.killId);
  });

  test("deleting the workspace copy lifts nothing: the mirror outside the workspace still holds the kill", async () => {
    const record = await kill();
    rmSync(join(workspace, ".amc", "runtime", "kill-switch"), { recursive: true, force: true });
    expect(killSwitchDenial(workspace, tool("WRITE_HIGH"))).toContain(record.killId);
  });

  test("a forged release lifts nothing and is itself treated as active", async () => {
    const record = await kill();
    const forger = generateKeyPairSync("ed25519");
    const body = { v: 1, release: true, killId: record.killId, incidentId: "inc-1", releasedBy: "attacker", releasedTs: Date.now() };
    writeFileSync(join(workspace, ".amc", "runtime", "kill-switch", `${record.killId}.release.json`),
      JSON.stringify({ ...body, signature: sign(null, Buffer.alloc(32), forger.privateKey).toString("base64") }));
    expect(killSwitchStatus(workspace).active).toBe(true);
    expect(killSwitchDenial(workspace, tool("WRITE_HIGH"))).toContain("kill_switch_active");
  });
});

describe("release", () => {
  test("history pairs each stop with its committed release, including releases without words", async () => {
    const a = await kill(), b = await kill();
    const release = { workspace, releasedBy: "owner-2", incidentId: "inc-1" };
    await releaseKillSwitch({ ...release, killId: a.killId, now: () => a.issuedTs + 1 });
    expect(killSwitchStatus(workspace, 20).ended).toEqual([expect.objectContaining({ killId: a.killId })]);
    expect(killSwitchStatus(workspace, 20).ended![0]).not.toHaveProperty("releaseReason");
    const signed = await releaseKillSwitch({ ...release, killId: b.killId, reason: "Checked the invoices", now: () => b.issuedTs + 10 });
    expect(killSwitchStatus(workspace, 1).ended).toEqual([{
      killId: b.killId, scope: b.scope, mode: b.mode, reason: b.reason, issuedBy: b.issuedBy, issuedTs: b.issuedTs,
      releasedBy: "owner-2", releasedTs: signed.releasedTs, releaseReason: "Checked the invoices", incidentId: "inc-1"
    }]);
  });
  test("a failed mirror records its diagnostic and the published workspace release still requires its audit", async () => {
    const record = await kill();
    const mirror = controlCheckpointDir(workspace, "kill-switch");
    const write = fixtureFs.writeFileAtomic;
    const injection = vi.spyOn(fixtureFs, "writeFileAtomic").mockImplementation((path, data, mode) => {
      if (dirname(path) === mirror && path.endsWith(".release.json")) throw Object.assign(new Error("fixture refused the mirror write"), { code: "EIO" });
      write(path, data, mode);
    });
    const error = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      const release = await releaseKillSwitch({ workspace, releasedBy: "owner-1", killId: record.killId, incidentId: "inc-1" });
      expect(checkpointWriteFailures()).toContainEqual(expect.objectContaining({ controlKind: "kill-switch", operation: expect.stringContaining(release.auditEventId!) }));
      expect(killSwitchStatus(workspace).active).toBe(false);
    } finally { error.mockRestore(); injection.mockRestore(); }
  });

  test("a failed audit keeps the kill active and a retry requires the committed signed release event", async () => {
    const record = await kill();
    const release = () => releaseKillSwitch({ workspace, releasedBy: "owner-1", killId: record.killId, incidentId: "inc-1" });
    const ledger = openLedger(workspace);
    try {
      ledger.db.exec(`CREATE TRIGGER refuse_release BEFORE INSERT ON evidence_events
        WHEN json_extract(NEW.meta_json, '$.auditType') = 'KILL_SWITCH_RELEASED'
        BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END`);
      await expect(release()).rejects.toThrow(/audit unavailable/);
      expect(killSwitchDenial(workspace, tool("WRITE_HIGH"))).toContain(record.killId);
      ledger.db.exec("DROP TRIGGER refuse_release");
      const signed = await release();
      expect(killSwitchStatus(workspace).active).toBe(false);
      const original = ledger.getEventById(signed.auditEventId!)!;
      ledger.db.exec("DROP TRIGGER protect_evidence_immutable"); // Fixture models a changed on-disk row, below the public append-only API.
      ledger.db.prepare("UPDATE evidence_events SET writer_sig = ? WHERE id = ?").run("invalid", original.id);
      expect(killSwitchDenial(workspace, tool("WRITE_HIGH"))).toContain(record.killId);
      ledger.db.prepare("UPDATE evidence_events SET writer_sig = ? WHERE id = ?").run(original.writer_sig, original.id);
      expect(killSwitchStatus(workspace).active).toBe(false);
    } finally { ledger.close(); }
  });

  test("release without an OWNER principal or without the kill's incident is refused; a signed OWNER release lifts it", async () => {
    const record = await kill();
    await expect(releaseKillSwitch({ workspace, releasedBy: " ", killId: record.killId, incidentId: "inc-1" })).rejects.toThrow(/OWNER/);
    await expect(releaseKillSwitch({ workspace, releasedBy: "owner-1", killId: record.killId, incidentId: "inc-2" })).rejects.toThrow(/linked to incident inc-1/);
    await releaseKillSwitch({ workspace, releasedBy: "owner-1", killId: record.killId, incidentId: "inc-1" });
    expect(killSwitchStatus(workspace)).toEqual({ active: false, kills: [], unverifiable: [] });
    expect(killSwitchDenial(workspace, tool("FINANCIAL"))).toBeNull();
  });
});
