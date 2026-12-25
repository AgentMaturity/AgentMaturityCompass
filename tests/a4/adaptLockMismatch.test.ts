/**
 * pending-checks P1-14 (Adapt copy): a plan activated before a catalog change fails the lock check when the active policy
 * is loaded. That is not an unreadable plan a restore fixes: loadActiveCompiledPolicy throws ACTIVE_PLAN_LOCK_MISMATCH,
 * Understand records that code as the active plan, and Adapt's readiness names it with "recompile and re-approve".
 * The catalog change is simulated: verifyCatalogLock answers a mismatch once `catalogMoved` is set.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { pendingExecutors } from "../../src/a4/a4Gates.js";
import { activePlanRecord } from "../../src/a4/adaptPolicy.js";
import { attempt } from "../../src/a4/stages/common.js";
import { canonicalize } from "../../src/utils/json.js";
import { sha256Hex } from "../../src/utils/hash.js";
import type { A4ReadinessV1 } from "../../src/a4/a4Schema.js";
import { loadActiveCompiledPolicy } from "../../src/catalog/compiler/activate.js";
import { assertStorageAdmission, EgressBlocked } from "../../src/residency/checkEgress.js";
import { activateStorageFixturePlan } from "../helpers/activateStorageFixturePlan.js";
import { newWorkspace } from "../catalog/l0/workspaces.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { ADAPT_ANSWERS, ASSEMBLE_ANSWERS, Journey } from "./a4Journey.js";

const moved = vi.hoisted(() => ({ catalog: false, lockChecks: 0 }));
vi.mock("../../src/catalog/lockfile.js", async (original) => {
  const real = await original<typeof import("../../src/catalog/lockfile.js")>();
  return { ...real, verifyCatalogLock: (...args: Parameters<typeof real.verifyCatalogLock>) => (moved.lockChecks += 1, moved.catalog)
    ? { ok: false, mismatches: [{ path: "controls.L0-IDN-01.sha256", expected: "a".repeat(64), actual: "b".repeat(64) }] } : real.verifyCatalogLock(...args) };
});

vi.setConfig({ testTimeout: 300_000 });
afterEach(() => {
  moved.catalog = false;
  pendingExecutors.clear();
  cleanupGovernanceFixtures();
});

describe("an active plan that fails the catalog lock check", () => {
  test("loading it throws ACTIVE_PLAN_LOCK_MISMATCH, which Understand's read records as the active plan", () => {
    const ws = newWorkspace();
    activateStorageFixturePlan(ws);
    expect(loadActiveCompiledPolicy(ws)).not.toBeNull();
    moved.catalog = true;
    expect(() => loadActiveCompiledPolicy(ws)).toThrow(expect.objectContaining({ code: "ACTIVE_PLAN_LOCK_MISMATCH", message: expect.stringMatching(/recompile and reactivate/) }));
    expect(attempt(() => activePlanRecord(ws))).toEqual({ error: "ACTIVE_PLAN_LOCK_MISMATCH" });
  });

  // The refusal's audit event opens the ledger, and opening the ledger runs storage admission again: two lock checks,
  // one per admission. Without the guard in block() the second refusal audits itself too, until the stack overflows.
  test("a refused storage admission is refused once: its audit event does not run admission again and again", () => {
    const ws = newWorkspace();
    activateStorageFixturePlan(ws);
    moved.catalog = true;
    moved.lockChecks = 0;
    expect(() => assertStorageAdmission(ws)).toThrow(EgressBlocked);
    expect(moved.lockChecks).toBe(2);
  });

  test("Adapt's readiness names it with its own reason code and says recompile and re-approve", async () => {
    const j = await Journey.start();
    await j.throughAspire();
    await j.stage("assemble", ASSEMBLE_ANSWERS);
    // The project already has an understanding when the active plan changes.
    const answers = Object.entries(ADAPT_ANSWERS).map(([questionId, value]) => ({ questionId, value }));
    await j.p.ok(j.t.alice, "/stages/adapt/answers", { answers });
    await j.p.ok(j.t.alice, "/stages/adapt/understand");
    const before = (await j.p.get(j.t.alice)).body.data!.headSeq;
    activateStorageFixturePlan(j.t.workspace);
    moved.catalog = true;
    const refused = await j.p.post(j.t.alice, "/stages/adapt/understand");
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe("AMC_RESIDENCY_EGRESS_BLOCKED");
    expect((await j.p.get(j.t.alice)).body.data!.headSeq).toBe(before);
    const ready = (await j.p.get(j.t.alice, "/readiness?stage=adapt")).body.data as A4ReadinessV1;
    const { allowed, evaluatedAt, fullDigest, nextGate, deciders, ...projection } = ready;
    expect(allowed.build).toMatchObject({ allowed: false, reasonCodes: expect.arrayContaining(["ACTIVE_PLAN_LOCK_MISMATCH"]) });
    expect(fullDigest).toBe(sha256Hex(canonicalize({ ...projection, items: ready.items.map((entry) => ({ ...entry, report: null })) })));
    const item = ready.items;
    const lock = item.find((entry) => entry.id === "active_plan_lock");
    expect(lock).toMatchObject({ status: "WAITING", reasonCodes: ["ACTIVE_PLAN_LOCK_MISMATCH"], mandatory: false });
    expect(lock!.nextAction!.label).toMatch(/recompile and re-approve/);
    expect(item.some((entry) => entry.reasonCodes.includes("ACTIVE_PLAN_UNREADABLE"))).toBe(false);
  });
});
