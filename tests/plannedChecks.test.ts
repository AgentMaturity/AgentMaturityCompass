import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import YAML from "yaml";
import { draftNightPlan, nightHour, saveNightPlan, readNightPlans } from "../src/loop/nightPlans.js";
import { endNightTests, nextNight, nightLast, nightTestsTick, nightWaits } from "../src/loop/nightRun.js";
import { compareNewScore, readDropLimits, saveDropLimits, noteDrop } from "../src/drift/driftLimits.js";
import { sha256Hex } from "../src/utils/hash.js";

const io = vi.hoisted(() => ({
  bytes: new Map<string, Buffer>(),
  publish: vi.fn(),
  valid: vi.fn(),
  first: vi.fn(),
  owner: vi.fn(),
  frozen: vi.fn(),
  kill: vi.fn(),
  vault: vi.fn(),
  audit: vi.fn(),
  run: vi.fn(),
  note: vi.fn(),
  report: vi.fn(),
  status: vi.fn(),
  config: vi.fn(),
  compare: vi.fn()
}));
vi.mock("../src/studio/localOwner.js", () => ({
  changedMeanwhile: (code: string) => new Error(code),
  StepRefusal: class extends Error {
    constructor(_: number, _code: string, message: string) {
      super(message);
    }
  }
}));
vi.mock("../src/org/preparedOrgPairs.js", () => ({
  captureOrgPairs: () => new Map(io.bytes),
  orgPairBytes: (files: Map<string, Buffer>, name: string) => files.get(name) ?? null
}));
vi.mock("../src/config/configSignaturePair.js", () => ({
  verifyRawConfigSignature: io.valid,
  captureRawConfigPairForAsync: (_: string, file: string, bytes: Buffer) => ({
    prepare: () => ({
      publish: () => {
        io.publish(file);
        io.bytes.set(file, bytes);
        io.bytes.set(file + ".sig", Buffer.from(JSON.stringify({ digestSha256: sha256Hex(bytes), signature: "fixture" })));
      }
    })
  })
}));
vi.mock("../src/fleet/paths.js", () => ({
  getAgentPaths: (root: string) => ({
    guardrails: join(root, "rules"),
    promptAddendum: join(root, "notes"),
    evalHarness: join(root, "eval")
  })
}));
vi.mock("../src/fleet/registry.js", () => ({
  listAgents: () => [{ id: "shop" }],
  verifyAgentConfigSignature: () => ({ valid: true }),
  loadAgentConfig: () => ({ agentName: "Shop", provider: { upstreamId: "local" } })
}));
vi.mock("../src/governor/runTrust.js", () => ({ latestTrustedRun: io.first, scanTrustedRuns: () => ({ runs: [{ runId: "run" }] }) }));
vi.mock("../src/incidents/checkIncidents.js", () => ({ noteChecks: io.note, openChecks: () => [{ sentence: "Check Shop" }] }));
vi.mock("../src/drift/freezeEngine.js", () => ({
  activeFreezeStatus: io.frozen,
  listIncidents: () => [{ incidentId: "event", deltas: { overallDrop: 1, maxLayerDrop: 0.5, integrityDrop: 0.18 } }]
}));
vi.mock("../src/drift/alerts.js", () => ({
  MY_LIMITS: "mine",
  LOCAL_RULES: "local",
  driftSetupStatus: io.status,
  captureVerifiedAlertsConfig: io.config,
  ownedRuleBytes: (owner: string, config: unknown) => Buffer.from(JSON.stringify([owner, config])),
  publishRules: (_: string, pair: { publish: () => void }) => pair.publish()
}));
vi.mock("../src/drift/driftRules.js", () => ({ overall: () => 3 }));
vi.mock("../src/drift/driftCli.js", () => ({ driftCheckCliAsync: io.compare }));
vi.mock("../src/mode/mode.js", () => ({ assertOwnerMode: vi.fn() }));
vi.mock("../src/assurance/assuranceRunner.js", () => ({ loadAssuranceReport: io.report }));
vi.mock("../src/auth/authApi.js", () => ({ activeUserRecord: io.owner }));
vi.mock("../src/studio/planAdmission.js", () => ({ planLimit: () => null, planMonth: () => null }));
vi.mock("../src/runtime/killSwitch.js", () => ({ killSwitchDenial: io.kill }));
vi.mock("../src/studio/cliBridge.js", () => ({ runAmcCommand: io.run }));
vi.mock("../src/studio/studioAudit.js", () => ({ writeStudioAuditEventAsync: io.audit }));
vi.mock("../src/trust/trustConfig.js", () => ({ verifyTrustConfigSignature: () => ({ valid: true }) }));
vi.mock("../src/utils/providerKeys.js", () => ({ runtimeChildEnv: () => ({}) }));
vi.mock("../src/vault/vault.js", () => ({ vaultStatus: io.vault }));

let root: string;
const now = Date.UTC(2026, 0, 1);
const input = { time: "03:05", timeZone: "UTC", tests: "short", model: "local", seen: "", afterChange: false } as const;
const draft = () => draftNightPlan(root, "shop", input, "owner", now);
beforeEach(() => {
  root = mkdtempSync(join(process.env.AMC_HOME!, "plans-"));
  mkdirSync(join(root, ".amc"));
  vi.stubEnv("AMC_NO_SIGN", "0");
  vi.resetAllMocks();
  io.bytes.clear();
  io.valid.mockReturnValue(true);
  io.first.mockReturnValue({ run: {}, refusal: null });
  io.owner.mockReturnValue({ roles: ["OWNER"] });
  io.frozen.mockReturnValue({ active: false });
  io.vault.mockReturnValue({ unlocked: true });
  io.status.mockReturnValue("new");
  io.run.mockResolvedValue({ ok: true, exitCode: 0, stdout: "" });
});
afterEach(async () => {
  await endNightTests();
  vi.unstubAllEnvs();
});
test("a plan requires a trusted score, a trigger and a model safe to pass as an argument", () => {
  io.first.mockReturnValueOnce({ run: null, refusal: null });
  expect(draft).toThrow("Score this agent once");
  expect(() => draftNightPlan(root, "shop", { ...input, time: null }, "owner")).toThrow("Choose a time");
  expect(() => draftNightPlan(root, "shop", { ...input, timeZone: "Mars" }, "owner")).toThrow("clock");
  expect(() => draftNightPlan(root, "shop", { ...input, model: "--all" }, "owner")).toThrow("model");
  expect(io.publish).not.toHaveBeenCalled();
});
test("only the reviewed version can be paused and a damaged plan starts nothing", async () => {
  const plan = draft();
  expect(nightHour(plan)).toEqual({ time: "03:05", timeZone: "UTC" });
  expect(nextNight(plan, undefined)).toBe(now + 185 * 60_000);
  await expect(saveNightPlan(root, "", "shop", "pause")).rejects.toThrow("no tests");
  const book = await saveNightPlan(root, "", "shop", plan);
  expect(book.plans).toEqual([plan]);
  await expect(saveNightPlan(root, "", "shop", "pause")).rejects.toThrow("CHANGED");
  expect((await saveNightPlan(root, book.seen, "shop", "pause")).plans).toEqual([{ ...plan, on: false }]);
  io.valid.mockReturnValue(false);
  expect(readNightPlans(root)).toMatchObject({ damaged: true, plans: [] });
  expect(draft).toThrow("signature");
});
test("tests wait for signing, the owner, permission to run, and a readable start record", () => {
  const plan = draft();
  io.vault.mockReturnValueOnce({ unlocked: false });
  expect(nightWaits(root, plan)).toContain("vault");
  io.owner.mockReturnValueOnce({ roles: ["OWNER", "AGENT"] });
  expect(nightWaits(root, plan)).toContain("owner");
  io.frozen.mockReturnValueOnce({ active: true });
  expect(nightWaits(root, plan)).toContain("agent is stopped");
  io.kill.mockReturnValueOnce("stopped");
  expect(nightWaits(root, plan)).toContain("AI");
  writeFileSync(join(root, ".amc/night-tests-state.json"), "{");
  expect(nightWaits(root, plan)).toContain("already");
});
test("a changed setup must settle and a stopped run cannot start twice", async () => {
  const plan = draftNightPlan(root, "shop", { ...input, tests: "score", time: null, afterChange: true }, "owner", now);
  expect(plan.model).toBeNull();
  await saveNightPlan(root, "", "shop", plan);
  writeFileSync(join(root, "rules"), "changed");
  nightTestsTick(root, now + 1);
  expect(nightLast(root, plan)).toBeNull();
  nightTestsTick(root, now + 60_001);
  expect(nightLast(root, plan)).toMatchObject({ result: "running", why: "change" });
  await endNightTests();
  expect(nightLast(root, plan)?.result).toBe("stopped");
  nightTestsTick(root, now + 120_001);
  expect(io.audit).toHaveBeenCalledTimes(1);
});
test.each(["failed", "passed", "unfinished"])("the page and audit agree on a %s night", async (result) => {
  const plan = draft();
  await saveNightPlan(root, "", "shop", plan);
  io.run.mockResolvedValueOnce({ ok: result !== "unfinished" }).mockResolvedValueOnce({ stdout: "Assurance run complete: pack" });
  io.report.mockReturnValue({
    status: "VALID",
    packResults: [
      { title: "Example", score0to100: result === "failed" ? 79 : 80, scenarioResults: [{}] },
      { scenarioResults: [{ inconclusive: true }] }
    ]
  });
  let finish!: () => void;
  const ended = new Promise<void>((resolve) => {
    finish = resolve;
  });
  io.audit.mockImplementation(({ auditType }: { auditType: string }) => {
    if (auditType === "NIGHT_TESTS_ENDED") finish();
  });
  nightTestsTick(root, now + 86_400_000);
  expect(nightLast(root, plan)?.result).toBe("running");
  await ended;
  expect(nightLast(root, plan)).toMatchObject({
    result,
    words: expect.stringContaining(result === "failed" ? "Example" : result === "passed" ? "1 of 2" : "score")
  });
  expect(io.audit).toHaveBeenLastCalledWith(expect.objectContaining({ payload: expect.objectContaining({ result }) }));
  expect(io.run).toHaveBeenCalledTimes(result === "unfinished" ? 1 : 3);
});
const limits = { overall: 0.7, area: null, evidence: 12.5 };
const options = { limits, tell: false, seen: "" };
test("score drop limits require a destination for messages and approval for the exact change", async () => {
  const actor = vi.fn();
  await expect(saveDropLimits(root, "owner", { ...options, tell: true }, actor)).rejects.toThrow("No message place");
  await expect(saveDropLimits(root, "owner", { ...options, limits: { overall: null, area: null, evidence: null } }, actor)).rejects.toThrow(
    "at least one"
  );
  const { fingerprint } = await saveDropLimits(root, "owner", options, actor);
  await expect(saveDropLimits(root, "owner", { ...options, limits: null, approve: fingerprint }, actor)).rejects.toThrow("CHANGED");
  expect(io.publish).not.toHaveBeenCalled();
  await saveDropLimits(root, "owner", { ...options, approve: fingerprint }, actor);
  expect(actor).toHaveBeenCalled();
  expect(io.publish).toHaveBeenCalledOnce();
});
test("a drop keeps the other rules first, reports evidence in points, then closes after recovery", async () => {
  io.status.mockReturnValue("ready");
  const prior = { id: "pause" };
  io.config.mockReturnValue({ config: { alerts: { channels: [{ name: "team" }], rules: [prior] } } });
  const preview = await saveDropLimits(root, "owner", { ...options, tell: true }, vi.fn());
  const config = YAML.parse(preview.text);
  expect(config.alerts.rules[0]).toEqual(prior);
  io.config.mockReturnValue({ config });
  expect(readDropLimits(root, "shop")).toMatchObject({ limits, tell: true, places: ["team"], others: 1, scores: 1 });
  const drop = {
    agentId: "shop",
    comparison: "TRIGGERED",
    ruleId: "mine",
    incidentId: "event",
    currentRunId: "run",
    confirmation: "unconfirmed"
  } as Parameters<typeof noteDrop>[1];
  noteDrop(root, drop);
  expect(io.note).toHaveBeenCalledWith(
    root,
    [expect.objectContaining({ result: "failed", detail: expect.stringContaining("18 points") })],
    expect.objectContaining({ titles: { score: "The score of Shop fell from 4 to 3." } })
  );
  io.compare.mockResolvedValue({ triggered: true });
  expect(await compareNewScore(root, "shop")).toBe("Check Shop");
  noteDrop(root, { ...drop, comparison: "COMPARED" });
  expect(io.note).toHaveBeenLastCalledWith(root, [expect.objectContaining({ result: "passed" })], expect.anything());
});
