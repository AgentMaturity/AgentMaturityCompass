/**
 * Exercise a finance project that the previous release already put in force.
 * Only reconstruct the old compiler output during setup. The old rows are the
 * differences between two actual CLI locks. The current compiler, both plan
 * signatures, journal, project, grant, votes and storage admission are real.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { sessionsDir } from "../../src/auth/sessionRecords.js";
import { resolveApiRolePolicy } from "../../src/api/accessPolicy.js";
import { openA4Store } from "../../src/a4/a4Store.js";
import { loadA4State } from "../../src/a4/a4Gates.js";
import { initDestinationRegistry } from "../../src/residency/destinationRegistry.js";
import { afterEach, expect, test, vi } from "vitest";
import { appendSignedControlJournal, readSignedControlJournal } from "../../src/lifecycle/signedControlJournal.js";
import { activeControlPlan, activeControlPlanHead, activeControlSnapshot, loadActiveCompiledPolicy } from "../../src/catalog/compiler/activate.js";
import { signAdaptPlan } from "../../src/a4/adaptPolicy.js";
import { assertCatalogRefresh, assertRecordedCatalogRefresh } from "../../src/catalog/compiler/catalogRefresh.js";
import type { CompiledPlan } from "../../src/catalog/compiler/types.js";
import { digestOf } from "../../src/catalog/digest.js";
import type { CatalogLockfile } from "../../src/catalog/lockfile.js";
import { assertStorageAdmission, EgressBlocked } from "../../src/residency/checkEgress.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { a4, aspireAnswers, type Who } from "./a4Harness.js";
import { ADAPT_ANSWERS, ASSEMBLE_ANSWERS, Journey } from "./a4Journey.js";

const release = vi.hoisted(() => ({ prior: true, referenceOnly: false }));
const delta = JSON.parse(readFileSync(new URL("../fixtures/catalog/upgrade/prior-0.1.7.json", import.meta.url), "utf8")) as
  Pick<CatalogLockfile, "catalog" | "register" | "vocabulary" | "controls" | "packs" | "sources">;

function priorLock(current: CatalogLockfile): CatalogLockfile {
  if (release.referenceOnly) return { ...current, register: { ...current.register,
    digest: "sha256:966ac748374d73d3259fecdbfabec7feeb5fdb9eab50b8d3b25186493a012676" } };
  return { ...current, ...delta,
    controls: current.controls.map(row => delta.controls.find(old => old.id === row.id) ?? row),
    sources: current.sources.map(row => delta.sources.find(old => old.controlId === row.controlId && old.citationKey === row.citationKey) ?? row)
  };
}

// A just-activated plan also reads the version on the old records while settling its effect.
vi.mock("../../src/catalog/admission/gate.js", async original => {
  const actual = await original<typeof import("../../src/catalog/admission/gate.js")>();
  return { ...actual, loadAdmittedCatalog: (...args: Parameters<typeof actual.loadAdmittedCatalog>) => {
    const catalog = actual.loadAdmittedCatalog(...args);
    if (!release.prior || release.referenceOnly) return catalog;
    const controls = new Map(catalog.controls);
    for (const prior of delta.controls) controls.set(prior.id, { ...controls.get(prior.id)!, version: prior.version });
    return { ...catalog, controls };
  } };
});

vi.mock("../../src/catalog/compiler/compile.js", async original => {
  const actual = await original<typeof import("../../src/catalog/compiler/compile.js")>();
  return { ...actual, compilePlan: (input: Parameters<typeof actual.compilePlan>[0]) => {
    const plan = actual.compilePlan(input);
    if (!release.prior) return plan;
    const { digest: _digest, ...body } = plan;
    const requirements = release.referenceOnly ? plan.requirements : plan.requirements.map(row => {
      const old = delta.controls.find(c => c.id === row.controlId);
      return old ? { ...row, controlVersion: old.version, controlDigest: old.digest } : row;
    });
    const historical = { ...body, requirements, lock: priorLock(plan.lock) };
    return { ...historical, digest: digestOf(historical) };
  } };
});
vi.mock("../../src/catalog/lockfile.js", async original => {
  const actual = await original<typeof import("../../src/catalog/lockfile.js")>();
  return { ...actual,
    buildCatalogLock: (cat: Parameters<typeof actual.buildCatalogLock>[0]) =>
      release.prior ? priorLock(actual.buildCatalogLock(cat)) : actual.buildCatalogLock(cat),
    verifyCatalogLock: (...args: Parameters<typeof actual.verifyCatalogLock>) =>
      release.prior && digestOf(args[0]) === digestOf(priorLock(actual.buildCatalogLock(args[1])))
        ? { ok: true, mismatches: [] } : actual.verifyCatalogLock(...args)
  };
});

vi.setConfig({ testTimeout: 240_000 });
afterEach(() => { release.prior = true; release.referenceOnly = false; cleanupGovernanceFixtures(); });

const route = "/api/v1/a4/catalog-refresh";

async function activatedFinanceProject(prepare?: (workspace: string) => Promise<void>) {
  const j = await Journey.start();
  await prepare?.(j.t.workspace);
  await j.throughAspire(aspireAnswers({ markets: ["US"], stations: ["wealth", "technology"] }));
  await j.stage("assemble", ASSEMBLE_ANSWERS);
  await j.propose("adapt", { ...ADAPT_ANSWERS, primaryStation: "wealth", domains: ["technology.platforms-data"],
    jurisdictions: ["US"], roles: ["deployer"], entityTypes: ["non_bank_financial_institution"],
    useCases: ["reconciliation"] }, {}, []);
  await j.complete("adapt", await j.approve("adapt", "direction"));
  await j.build("adapt", []);
  const store = openA4Store(j.t.workspace);
  try {
    const state = loadA4State(store, j.p.projectId, Date.now());
    const { profile } = JSON.parse(state.revisions.at(-1)!.spec_json);
    writeFileSync(join(j.t.workspace, "fixture-profile.json"), JSON.stringify(profile));
    initDestinationRegistry(j.t.workspace, { schemaVersion: "amc.residency-destinations/v1",
      profile: { path: "fixture-profile.json", storageUrl: "http://localhost/amc" },
      destinations: [{ destinationId: "fixture-local", match: { hosts: ["localhost"] }, channels: ["storage"],
        region: { jurisdiction: "US", code: "fixture" }, transferBasis: null }],
      rules: [{ ruleId: "fixture-us", controlId: "L0-DAT-04", appliesTo: { dataClasses: ["customer_financial"], jurisdictions: ["US"] },
        allowedJurisdictions: ["US"], acceptsTransferBasis: false }] });
  } finally { store.close(); }
  const gate = await j.approve("adapt", "completion");
  await j.openEffect("adapt", "completion", gate);
  const result = await j.complete("adapt", gate);
  expect(result.status, JSON.stringify(result.body).slice(0, 400)).toBeLessThan(300);
  expect(activeControlPlan(j.t.workspace)?.lock.catalog.version).toBe(release.referenceOnly ? "0.1.10" : "0.1.7");
  expect(loadActiveCompiledPolicy(j.t.workspace)?.revision).toBe(1);
  expect((await j.transitions()).at(-1)?.kind).toBe("EFFECT_FINISHED");
  release.prior = false;
  return j;
}

// Compared independently with the register in 211b7ce41 (digest 966ac748).
function expectReferenceUpdates(changes: readonly unknown[]) {
  expect(changes).toHaveLength(60);
  for (const id of ["us-bsa-sar", "coe-ai-convention", "eu-psr-psd3"])
    expect(changes).toContainEqual(expect.objectContaining({ id }));
}

test("a register-only update keeps the publisher policy wording beside the changed domains", async () => {
  const { compareRegisters } = await import("../../src/catalog/compiler/registerComparison.js");
  const { REGULATORY_REGISTER } = await import("../../src/compliance/regulatory/index.js");
  const current = digestOf(REGULATORY_REGISTER);
  const view = compareRegisters("sha256:966ac748374d73d3259fecdbfabec7feeb5fdb9eab50b8d3b25186493a012676", current);
  expectReferenceUpdates(view.changes);
  const last = compareRegisters("sha256:f1a71d504d4f253141d073fbb98c033bd056bc1a464d3b70efe706fa57e9e131", current);
  expect(last.changes).toHaveLength(38);
  const observations = compareRegisters("sha256:394ef13ccca745bc2b0a9a88d6165e242c3367d3ddd600b2f90d7346c80d9d83", current);
  const dates = compareRegisters("sha256:d694a4ef550041ab906619331485c76f6b0493f23ca95b161955429332c79731", current);
  const editions = compareRegisters("sha256:384c6477c88892f3efd6dc73b613d87dcf5b7be72780132b36b5534d6e92d3a0", current);
  expect(editions.changes).toHaveLength(22);
  expect(editions.changes.every(row => !row.added && row.id.startsWith("intl-iso-"))).toBe(true);
  expect(editions.changes.find(row => row.id === "intl-iso-iec-5962")?.fields).toContainEqual({
    field: "citation", previous: "ISO/IEC 5962:2021", updated: "ISO/IEC 5962:2026"
  });
  const treaties = dates.changes.filter(change => !editions.changes.some(item => item.id === change.id));
  expect(treaties.map(change => change.id).sort()).toEqual(["coe-ai-convention", "eu-psr-psd3", "us-bsa-sar"]);
  // Both ISO records changed again. Compare the two historical sides to isolate the observation correction.
  const calendar = observations.changes.flatMap(change => {
    const next = dates.changes.find(item => item.id === change.id);
    const fields = change.fields.filter(item => {
      const prior = next?.fields.find(candidate => candidate.field === item.field);
      // A recorded null means the field was absent. It is distinct from a field that never changed.
      return digestOf(item.previous) !== digestOf(prior ? prior.previous : item.updated);
    });
    return fields.map(item => [change.id, item.field]);
  });
  expect(calendar.sort()).toEqual([["intl-iso-22301", "keyDates"], ["intl-iso-iec-25012", "keyDates"]]);
  expect(last.addedHosts).toEqual(["www.justice.gov"]);
  expect(last.removedHosts).toEqual([]);
  expect(last.policyChanges).toEqual([expect.objectContaining({ field: "officialHostsNote" })]);
  expect(last.changes.find(change => change.id === "us-ed-ai-resources-2024")?.fields)
    .toContainEqual(expect.objectContaining({ field: "keyDates" }));
  expect(view.policyChanges).toEqual([{
    field: "officialHostsNote", previous: expect.not.stringContaining("Singapore"), updated: REGULATORY_REGISTER.policy.officialHostsNote
  }]);
  expect(view.policyChanges[0]?.updated).toContain("Singapore");
  expect(compareRegisters(current, current)).toMatchObject({ policyChanges: [], changes: [] });
  expect(() => compareRegisters("sha256:" + "3".repeat(64), current)).toThrow();
  expect(() => compareRegisters(current, "sha256:" + "4".repeat(64))).toThrow();
});

test("only a reviewed same-policy catalog refresh can release the storage hold", async () => {
  const j = await activatedFinanceProject();
  const { workspace, alice, bob, owner } = j.t;
  const before = activeControlPlan(workspace)!;
  const get = (who: Who) => a4(workspace, who, "GET", route);
  const post = (who: Who, payload: Record<string, unknown>) => a4(workspace, who, "POST", route, payload);
  expect(() => assertStorageAdmission(workspace)).toThrow(EgressBlocked);
  expect(() => loadActiveCompiledPolicy(workspace)).toThrow(expect.objectContaining({ code: "ACTIVE_PLAN_LOCK_MISMATCH" }));
  const preview = await get(alice);
  expect(preview.status, JSON.stringify(preview.body).slice(0, 400)).toBe(200);
  expect(preview.body.data).toMatchObject({ projectId: j.p.projectId, before: "0.1.7", after: "0.1.10", canRequest: true });
  const register = preview.body.data!.registerChange as { original: string; updated: string; changes: { id: string; fields: unknown[] }[] };
  expect(register.original).toBe(before.lock.register.digest);
  expect(register.updated).toBe("sha256:d5f649d168433b459581d8b9b7ab1b7244298f26b5ce580e0bfc94dd89c74cb6");
  expect(register.changes).toHaveLength(70);
  expect(register.changes.find(item => item.id === "eu-eidas2")?.fields).toContainEqual(expect.objectContaining({ field: "keyDates" }));
  const changes = preview.body.data!.sourceChanges as Array<{ previous: CatalogLockfile["sources"][number]; updated: CatalogLockfile["sources"][number] }>;
  expect(changes).toHaveLength(delta.sources.length);
  expect(changes.map(row => row.previous)).toEqual(expect.arrayContaining(delta.sources));
  expect(changes.every(row => row.updated.sha256 && row.updated.retrievedAt)).toBe(true);
  // Five references have a new edition label and retrieval date for the same publisher bytes.
  const metadata = changes.filter(row => row.updated.sha256 === row.previous.sha256);
  expect(metadata).toHaveLength(5);
  expect(metadata.every(row => row.updated.edition !== row.previous.edition && row.updated.retrievedAt !== row.previous.retrievedAt)).toBe(true);
  expect(changes.filter(row => !row.previous.sha256 && row.updated.sha256)).toHaveLength(12);
  expect(resolveApiRolePolicy(route, "POST").roles).toEqual(expect.arrayContaining(["AUDITOR", "APPROVER", "OWNER"]));
  const reviewDigest = preview.body.data!.reviewDigest;
  expect((await get("admin")).status).toBe(403);
  expect((await get("demo")).status).toBe(403);
  // The auditor is also a named project approver. They may inspect it, never act as a workspace owner.
  expect((await get(j.t.audrey)).body.data).toMatchObject({ canRequest: false, canVote: false, canApply: false });
  expect((await post(j.t.audrey, { action: "request", reviewDigest })).status).toBe(403);
  expect((await post(alice, { action: "request", reviewDigest, roles: ["OWNER"] })).status).toBe(400);
  expect((await post(alice, { action: "request", reviewDigest: "0".repeat(64) })).status).toBe(409);
  expect((await a4(workspace, alice, "POST", route, { action: "request", reviewDigest }, { executionAllowed: false })).status).toBe(403);
  const prior = await post(alice, { action: "request", reviewDigest });
  expect(prior.status).toBe(200);
  expect((await post(alice, { action: "request", reviewDigest })).status).toBe(403);
  const denied = { reviewDigest, requestDigest: prior.body.data!.requestDigest, approvalRequestId: prior.body.data!.approvalRequestId };
  expect((await post(bob, { ...denied, action: "deny" })).body.data?.status).toBe("DENIED");
  expect((await post(alice, { ...denied, action: "apply" })).status).toBe(403);
  expect(() => assertStorageAdmission(workspace)).toThrow(EgressBlocked);

  const opened = await post(alice, { action: "request", reviewDigest });
  expect(opened.status, JSON.stringify(opened.body).slice(0, 400)).toBeLessThan(300);
  const binding = { reviewDigest, requestDigest: opened.body.data!.requestDigest, approvalRequestId: opened.body.data!.approvalRequestId };
  expect(binding.approvalRequestId).not.toBe(denied.approvalRequestId);
  expect((await post(bob, { action: "approve", ...denied })).status).toBe(409);
  const apply = { action: "apply", ...binding };
  const vote = { action: "approve", ...binding };
  expect((await post(alice, vote)).status).toBeGreaterThanOrEqual(400);
  expect((await post(bob, { ...vote, requestDigest: "a".repeat(64) })).status).toBeGreaterThanOrEqual(400);
  expect((await post(bob, vote)).status).toBeLessThan(300);
  expect((await post(alice, apply)).status).toBeGreaterThanOrEqual(400);
  expect(() => assertStorageAdmission(workspace)).toThrow(EgressBlocked);
  expect(activeControlPlan(workspace)).toEqual(before);
  expect((await post(owner, vote)).status).toBeLessThan(300);
  expect((await post(bob, apply)).status).toBeGreaterThanOrEqual(400);
  expect((await post(alice, apply)).status).toBeLessThan(300);
  expect((await post(alice, apply)).status).toBeGreaterThanOrEqual(400);
  expect(() => assertStorageAdmission(workspace)).not.toThrow();
  expect(loadActiveCompiledPolicy(workspace)).toMatchObject({ revision: 2, runtimePolicy: before.runtimePolicy });
  expect(activeControlPlan(workspace)).toMatchObject({ profile: before.profile, lock: { catalog: { version: "0.1.10" } } });
  const active = activeControlPlan(workspace)!;
  expect(() => assertCatalogRefresh(before, active)).not.toThrow();
  const store = openA4Store(workspace);
  try {
    const state = loadA4State(store, j.p.projectId, Date.now());
    const build = signAdaptPlan(workspace, state, active);
    expect(build.previousPlanDigest).toBe(active.digest);
  } finally { store.close(); }
  const revise = (change: (plan: CompiledPlan) => void) => {
    const clone = structuredClone(active);
    change(clone);
    const { digest: _old, ...rest } = clone;
    return { ...rest, digest: digestOf(rest) };
  };
  const former = revise(plan => { plan.lock.register.digest = "sha256:f1a71d504d4f253141d073fbb98c033bd056bc1a464d3b70efe706fa57e9e131"; });
  const packReview = revise(plan => { plan.lock.register.digest = "sha256:394ef13ccca745bc2b0a9a88d6165e242c3367d3ddd600b2f90d7346c80d9d83"; });
  const calendar = revise(plan => { plan.lock.register.digest = "sha256:d694a4ef550041ab906619331485c76f6b0493f23ca95b161955429332c79731"; });
  const treaties = revise(plan => { plan.lock.register.digest = "sha256:384c6477c88892f3efd6dc73b613d87dcf5b7be72780132b36b5534d6e92d3a0"; });
  expect(() => assertRecordedCatalogRefresh(before, treaties)).not.toThrow();
  expect(() => assertRecordedCatalogRefresh(calendar, treaties)).not.toThrow();
  expect(() => assertCatalogRefresh(calendar, treaties)).toThrow();
  expect(() => assertCatalogRefresh(treaties, active)).not.toThrow();
  expect(() => assertRecordedCatalogRefresh(active, treaties)).toThrow();
  expect(() => assertRecordedCatalogRefresh(treaties, calendar)).toThrow();
  expect(() => assertRecordedCatalogRefresh(before, calendar)).not.toThrow();
  expect(() => assertRecordedCatalogRefresh(packReview, calendar)).not.toThrow();
  expect(() => assertCatalogRefresh(packReview, calendar)).toThrow();
  expect(() => assertCatalogRefresh(calendar, active)).not.toThrow();
  expect(() => assertRecordedCatalogRefresh(active, calendar)).toThrow();
  expect(() => assertRecordedCatalogRefresh(calendar, packReview)).toThrow();
  expect(() => assertRecordedCatalogRefresh(before, packReview)).not.toThrow();
  expect(() => assertRecordedCatalogRefresh(former, packReview)).not.toThrow();
  expect(() => assertCatalogRefresh(former, packReview)).toThrow();
  expect(() => assertCatalogRefresh(packReview, active)).not.toThrow();
  expect(() => assertRecordedCatalogRefresh(active, packReview)).toThrow();
  expect(() => assertRecordedCatalogRefresh(packReview, former)).toThrow();
  expect(() => assertRecordedCatalogRefresh(packReview, packReview)).toThrow();
  expect(() => assertRecordedCatalogRefresh(before, former)).not.toThrow();
  expect(() => assertCatalogRefresh(before, former)).toThrow();
  expect(() => assertCatalogRefresh(former, active)).not.toThrow();
  expect(() => assertRecordedCatalogRefresh(active, former)).toThrow();
  expect(() => assertRecordedCatalogRefresh(former, former)).toThrow();
  for (const digest of [
    "966ac748374d73d3259fecdbfabec7feeb5fdb9eab50b8d3b25186493a012676", "f3b1a921ba184325787135adf5e7b6b300eb86e9a903b02023f4b7977695dde4",
    "365fa90b26c0f37bf05811780ee64d6fd493f406ab5c9dbfd2b1d75848660924", "8300d8f0ad60c7c094734824aba21c2e14f81609b93d968257b9255df87ef22f"
  ]) {
    const earlier = revise(plan => { plan.lock.register.digest = "sha256:" + digest; });
    expect(() => assertCatalogRefresh(earlier, active)).not.toThrow();
    expect(() => assertRecordedCatalogRefresh(earlier, former)).not.toThrow();
    expect(() => assertCatalogRefresh(earlier, former)).toThrow();
    expect(() => assertCatalogRefresh(active, earlier)).toThrow();
    expect(() => assertCatalogRefresh(earlier, revise(plan => { plan.runtimePolicy.policyDigest = "tampered"; }))).toThrow();
  }
  expect(() => assertCatalogRefresh(revise(plan => { plan.lock.register.digest = "sha256:" + "3".repeat(64); }), active)).toThrow();
  for (const changed of [
    revise(plan => { plan.profile.sha256 = "1".repeat(64); }),
    revise(plan => { plan.requirements[0]!.mandatory = !plan.requirements[0]!.mandatory; }),
    revise(plan => { plan.requirements[0]!.controlDigest = "sha256:" + "0".repeat(64); }),
    revise(plan => { plan.lock.sources.pop(); }),
    revise(plan => { plan.runtimePolicy.policyDigest = "sha256:" + "1".repeat(64); }),
    revise(plan => { plan.evidencePlan = {} as CompiledPlan["evidencePlan"]; })
  ]) expect(() => assertCatalogRefresh(before, changed)).toThrow();

  expect((await j.p.get(alice, "/verify")).body.data).toMatchObject({ report: { integrity: { status: "pass" } } });
});

test("a signed refresh with a different project, gate or predecessor cannot authorize an Adapt build", async () => {
  const j = await activatedFinanceProject();
  const { workspace, alice, bob, owner } = j.t;
  const preview = (await a4(workspace, alice, "GET", route)).body.data!;
  const reviewDigest = preview.reviewDigest;
  const request = await a4(workspace, alice, "POST", route, { action: "request", reviewDigest });
  const { approvalRequestId, requestDigest } = request.body.data!;
  const binding = { reviewDigest, approvalRequestId, requestDigest };
  for (const who of [bob, owner]) {
    expect((await a4(workspace, who, "POST", route, { ...binding, action: "approve" })).status).toBe(200);
  }
  expect((await a4(workspace, alice, "POST", route, { ...binding, action: "apply" })).status).toBe(200);

  const { original, signed } = activeControlSnapshot(workspace)!;
  const journal = { workspace, controlKind: "compiled-control-plan" as const, journalDir: join(workspace, ".amc", "control-plan", "heads") };
  const store = openA4Store(workspace);
  try {
    const state = loadA4State(store, j.p.projectId, Date.now());
    const build = () => signAdaptPlan(workspace, state, signed.plan);
    expect(build().previousPlanDigest).toBe(signed.plan.digest);
    // Use genuine signed entries and host checkpoints. Each new pair has the
    // same approved plans. Only the reference under examination is inconsistent.
    const append = (payload: typeof original) => {
      const previous = readSignedControlJournal({ ...journal, parsePayload: value => value });
      return appendSignedControlJournal({ ...journal, previous, payload });
    };
    const refresh = signed.refresh!;
    const different = [
      { gateId: refresh.gateId + "-other" },
      { projectId: refresh.projectId + "-other" },
      { previousEntrySha256: refresh.previousEntrySha256 },
      { previousPlanDigest: signed.plan.digest }
    ];
    for (const mismatch of different) {
      const previous = append(original);
      const published = append({ ...signed, refresh: { ...refresh, previousEntrySha256: previous.entrySha256!, ...mismatch } });
      expect(activeControlPlan(workspace)?.digest).toBe(signed.plan.digest);
      if ("gateId" in mismatch) {
        expect(build).toThrow(expect.objectContaining({ code: "PLAN_LOCK_MISMATCH" }));
      } else {
        expect(build).toThrow(/changed its project, gate or predecessor|Wrong previous activation/);
      }
      expect(activeControlPlanHead(workspace)).toBe(published.entrySha256);
    }
  } finally { store.close(); }
});

// Optional upgrade qualification. Use a real, independently installed earlier AMC (0.1.10 with the earlier register).
// Only the initial 0.1.7 lock uses the fixture above. Both reviews cross the full API, approvals and signed journal.
if (process.env.AMC_PREVIOUS_CATALOG_RUNTIME) test("the original project can approve a second reference update without replacing its first gate", async () => {
  const { pathToFileURL } = await import("node:url");
  const prior = await import(pathToFileURL(join(process.env.AMC_PREVIOUS_CATALOG_RUNTIME!, "dist/a4/a4Router.js")).href) as
    typeof import("../../src/a4/a4Router.js");
  const j = await activatedFinanceProject();
  const { workspace, alice, bob, owner } = j.t;
  const original = activeControlPlan(workspace)!;
  const apply = async (router?: typeof prior.handleA4Route) => {
    const send = async (who: Who, fields?: Record<string, unknown>) => {
      const result = await a4(workspace, who, fields ? "POST" : "GET", route, fields, { router });
      expect(result.status, JSON.stringify(result.body).slice(0,320)).toBe(200);
      return result.body.data!;
    };
    const preview = await send(alice);
    expect(preview.canRequest).toBe(true);
    if (!router) {
      expect(preview).toMatchObject({ before:"0.1.10", after:"0.1.10", sourceChanges:[] });
      expectReferenceUpdates((preview.registerChange as { changes: unknown[] }).changes);
    }
    const {reviewDigest} = preview;
    const {approvalRequestId, requestDigest} = await send(alice,{action:"request",reviewDigest});
    const keys = {reviewDigest,approvalRequestId,requestDigest};
    await send(bob,{...keys,action:"approve"});
    await send(owner,{...keys,action:"approve"});
    expect((await send(alice,{...keys,action:"apply"})).status).toBe("APPLIED");
    return keys;
  };
  const first = await apply(prior.handleA4Route);
  const middle = activeControlPlan(workspace)!;
  expect(middle.lock.catalog.version).toBe("0.1.10");
  expect(middle.lock.register.digest).toBe("sha256:966ac748374d73d3259fecdbfabec7feeb5fdb9eab50b8d3b25186493a012676");
  expect(() => assertStorageAdmission(workspace)).toThrow(EgressBlocked);
  const second = await apply();
  expect(first.reviewDigest).not.toBe(second.reviewDigest);
  expect(first.approvalRequestId).not.toBe(second.approvalRequestId);
  const active = activeControlPlan(workspace)!;
  expect(active.profile).toEqual(original.profile);
  expect(active.runtimePolicy).toEqual(original.runtimePolicy);
  expect(loadActiveCompiledPolicy(workspace)).toMatchObject({ revision: 3 });
  expect(() => assertStorageAdmission(workspace)).not.toThrow();
  const store = openA4Store(workspace);
  try {
    const state = loadA4State(store, j.p.projectId, Date.now());
    expect(signAdaptPlan(workspace, state, active).previousPlanDigest).toBe(active.digest);
  } finally { store.close(); }
}, 240_000);

// The built server has no historical mocks. Three fresh browser contexts use real
// fixture accounts and owner factors. Only the local Studio origin is allowed.
if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("three signed-in people update the catalog from the held Studio home", async () => {
  const ownerWidth = process.env.AMC_DESKTOP_BROWSER === "1" ? 1360 : 320;
  const { chromium, webkit, expect: check } = await import("@playwright/test");
  const { pathToFileURL } = await import("node:url");
  const { resolve } = await import("node:path");
  const { randomUUID } = await import("node:crypto");
  const { fixtureSessionCookie } = await import("../helpers/ownerFactor.js");
  const built = await import(pathToFileURL(resolve("dist/studio/studioServer.js")).href) as typeof import("../../src/studio/studioServer.js");
  const project = await activatedFinanceProject(async workspace => {
    if (process.env.AMC_SOURCE_WEBKIT === "1") return; // First Studio start for a project previously managed by CLI.
    const first = await built.startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: randomUUID() });
    await first.close();
  });
  const { workspace } = project.t;
  let ownerCookie = "";
  const { verifyHumanActionLog } = await import("../../src/auth/humanLog.js");
  const entries = verifyHumanActionLog(workspace).entryCount;
  const { startRecoveryFromCli } = await import("./catalogListener.js");
  const server = await startRecoveryFromCli(workspace, process.env.AMC_SOURCE_WEBKIT === "1" ? "up" : "start");
  try {
    const browser = await (process.env.AMC_SOURCE_WEBKIT === "1" ? webkit : chromium).launch({ headless: true });
    const errors: string[] = [], posts: string[] = [], refused: number[] = [];
    try {
      async function enter(username: string, password: string, width: number) {
        const cookie = await fixtureSessionCookie(workspace, server.url, username, password);
        if (username === "alice") ownerCookie = cookie;
        const page = await browser.newPage({ viewport: { width, height: 800 }, serviceWorkers: "block" });
        page.setDefaultTimeout(15_000);
        await page.context().addCookies([{ name: "amc_session", value: cookie.slice(cookie.indexOf("=") + 1), url: server.url }]);
        page.on("pageerror", error => errors.push(error.message));
        page.on("response", response => {
          if (response.url().endsWith(route) && !response.ok()) refused.push(response.status());
        });
        page.on("request", req => { if (req.method() === "POST" && req.url().endsWith(route)) posts.push(String(req.postDataJSON().action)); });
        await page.route("**/*", req => new URL(req.request().url()).origin === server.url ? req.continue() : req.abort("blockedbyclient"));
        await page.goto(server.url + "/console/a4?try=1");
        await check(page.locator("#catalogReview")).toContainText("0.1.10", { timeout: 16_000 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        return page;
      }
      const requester = await enter("alice", "p235-alice-password", ownerWidth);
      await requester.getByText("Check what changed", { exact: true }).click();
      await check(requester.locator("#catalogReview")).toContainText("Updated publisher policy");
      await check(requester.locator("#catalogReview")).toContainText("Singapore");
      const updates = requester.locator("#catalogReview .catalog-rule-change");
      await check(updates).toHaveCount(70);
      const wallet = updates.filter({ hasText: "eu-eidas2" });
      await wallet.locator("summary").click();
      await check(wallet).toContainText("Previous dates");
      await check(wallet).toContainText("Updated dates");
      await check(wallet.getByRole("link").last()).toHaveAttribute("href", /^https:\/\//);
      const references = requester.locator("#catalogReview .catalog-source");
      await check(references).toHaveCount(delta.sources.length);
      await references.first().locator("summary").click();
      await check(references.first()).toContainText("Previous source");
      await check(references.first()).toContainText("Updated source");
      await check(references.first().getByRole("link").last()).toHaveAttribute("href", /^https:\/\//);
      expect(await requester.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await requester.getByText("Check what changed", { exact: true }).click();
      expect(posts).toHaveLength(0);
      const other = await requester.request.get(server.url + "/api/v1/a4/projects");
      expect(other.status()).toBe(403);
      expect((await other.json()).code).toBe("CATALOG_RECOVERY_ONLY");
      expect((await requester.request.post(server.url + "/auth/first-owner")).status()).toBe(403);
      await requester.getByRole("button", { name: "Request review" }).click();
      await check(requester.locator("#catalogReview")).toContainText("0 of 2");
      for (const [username, password, width] of [["bob", "p235-bob-password", 1280], ["a4-owner", "p235-owner-password", ownerWidth]] as const) {
        const reviewer = await enter(username, password, width);
        await reviewer.getByRole("button", { name: "Approve update" }).click();
        await check(reviewer.locator("#catalogReview")).toContainText(username === "bob" ? "1 of 2" : "2 of 2", { timeout: 12_000 });
        await reviewer.close();
      }
      await requester.getByRole("button", { name: "Check for decisions" }).click();
      await requester.getByRole("button", { name: "Apply reviewed update" }).click();
      await check(requester.locator("#catalogReview")).toContainText("Update applied", { timeout: 12_000 });
      expect(posts).toEqual(["request", "approve", "approve", "apply"]);
      expect(errors).toEqual([]);
      expect(refused).toEqual([]);
      expect(verifyHumanActionLog(workspace)).toMatchObject({ ok: true, entryCount: entries + 3 });
      expect(loadActiveCompiledPolicy(workspace)?.revision).toBe(2);
      expect(() => assertStorageAdmission(workspace)).not.toThrow();
    } finally { await browser.close(); }
  } finally { await server.close(); }
  const restarted = await built.startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: randomUUID() });
  try {
    const projects = await fetch(restarted.url + "/api/v1/a4/projects", { headers: { cookie: ownerCookie, connection: "close" } });
    expect(projects.status).toBe(200);
    expect(await projects.text()).toContain(project.p.projectId);
  } finally { await restarted.close(); }
});

test.each([false, true])("CLI owners can inspect and request the same held review without Studio (register only = %s)", async referenceOnly => {
  release.referenceOnly = referenceOnly;
  // Each distribution memoizes its lock once at startup. This case simulates a second distribution in the same worker.
  if (referenceOnly) {
    const policy = await import("../../src/a4/adaptPolicy.js");
    const { lockDigestOf } = await import("../../src/a4/spec/adapt.js");
    const { buildCatalogLock } = await import("../../src/catalog/lockfile.js");
    const { loadAdmittedCatalog } = await import("../../src/catalog/admission/gate.js");
    vi.spyOn(policy, "shippedLockDigest").mockReturnValue(lockDigestOf(buildCatalogLock(loadAdmittedCatalog())));
  }
  const { registerA4Commands } = await import("../../src/cli-a4-commands.js");
  const { Command } = await import("commander");
  const { loginAs } = await import("../governor/governanceFixture.js");
  let tokenFile = "";
  const project = await activatedFinanceProject(async workspace => { tokenFile = loginAs(workspace, "operator-44", ["OWNER"]).tokenFile; });
  const cwd = vi.spyOn(process, "cwd").mockReturnValue(project.t.workspace);
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const code = process.exitCode;
  try {
    const run = async (...args: string[]) => {
      const program = new Command().exitOverride();
      registerA4Commands(program);
      await program.parseAsync(["node", "amc", "a4", "catalog-refresh", ...args, "--session-token-file", tokenFile, "--json"]);
      return JSON.parse(String(log.mock.calls.at(-1)?.[0])) as { reviewDigest: string; approvalRequestId: string; status: string };
    };
    const preview = await run();
    expect(preview).toMatchObject({ projectId: project.p.projectId, canRequest: true, status: "NEW" });
    if (referenceOnly) {
      expect(preview).toMatchObject({ before: "0.1.10", after: "0.1.10", changedControls: [], sourceChanges: [] });
      expectReferenceUpdates((preview as unknown as { registerChange: { changes: unknown[] } }).registerChange.changes);
      const plain = new Command().exitOverride();
      registerA4Commands(plain);
      log.mockClear();
      await plain.parseAsync(["node", "amc", "a4", "catalog-refresh", "--session-token-file", tokenFile]);
      const shown = log.mock.calls.flat().join("\n");
      expect(shown).toContain("eu-eidas2");
      expect(shown).toContain("Previous keyDates");
      expect(shown).toContain("Updated keyDates");
      expect(shown).toContain("Previous officialHostsNote");
      expect(shown).toMatch(/Updated officialHostsNote.*Singapore/);
    }
    const request = await run("request", "--review-digest", preview.reviewDigest);
    expect(request.status).toBe("PENDING");
    expect(request.approvalRequestId).toBeTruthy();
    expect((await run()).approvalRequestId).toBe(request.approvalRequestId);
    expect(() => assertStorageAdmission(project.t.workspace)).toThrow(EgressBlocked);
  } finally { process.exitCode = code; log.mockRestore(); cwd.mockRestore(); vi.restoreAllMocks(); }
});

test("a stricter signed approval rule and a demoted reviewer both invalidate old votes", async () => {
  const j = await activatedFinanceProject();
  const { workspace, alice, owner, bob, audrey } = j.t;
  const { approvalPolicyPath, loadApprovalPolicy, signApprovalPolicy } = await import("../../src/approvals/approvalPolicyEngine.js");
  const { setUserRoles } = await import("../../src/auth/authApi.js");
  const inspect = async () => (await a4(workspace, alice, "GET", route)).body.data!;
  const open = async () => {
    const { reviewDigest } = await inspect();
    const reply = await a4(workspace, alice, "POST", route, { action: "request", reviewDigest });
    expect(reply.status).toBe(200);
    return { reviewDigest, requestDigest: reply.body.data!.requestDigest, approvalRequestId: reply.body.data!.approvalRequestId };
  };
  const original = await open();
  for (const voter of [bob, owner]) expect((await a4(workspace, voter, "POST", route, { action: "approve", ...original })).status).toBe(200);
  expect(await inspect()).toMatchObject({ canApply: true, received: 2 });
  const policy = loadApprovalPolicy(workspace);
  policy.approvalPolicy.actionClasses.SECURITY!.requiredApprovals = 3;
  writeFileSync(approvalPolicyPath(workspace), JSON.stringify(policy));
  signApprovalPolicy(workspace);
  expect(await inspect()).toMatchObject({ canApply: false, canRequest: true, required: 3 });
  expect((await a4(workspace, alice, "POST", route, { action: "apply", ...original })).status).toBe(409);
  const replacement = await open();
  expect(replacement.reviewDigest).not.toBe(original.reviewDigest);
  for (const voter of [audrey, owner, bob]) {
    const preview = await a4(workspace, voter, "GET", route);
    expect(preview.body.data?.canVote).toBe(true);
    const vote = await a4(workspace, voter, "POST", route, { action: "approve", ...replacement });
    expect(vote.status, JSON.stringify(vote.body).slice(0, 250)).toBe(200);
  }
  expect(await inspect()).toMatchObject({ canApply: true, received: 3 });
  setUserRoles({ workspace, username: "bob", roles: ["VIEWER"] });
  expect(await inspect()).toMatchObject({ status: "STALE", canApply: false, canRequest: true });
  expect((await a4(workspace, alice, "POST", route, { action: "apply", ...replacement })).status).toBeGreaterThanOrEqual(400);
  expect((await open()).approvalRequestId).not.toBe(replacement.approvalRequestId);
  expect(() => assertStorageAdmission(workspace)).toThrow(EgressBlocked);
});

test("desktop relaunch keeps a signed catalog mismatch in local review with normal services stopped", async () => {
  const { t: { workspace } } = await activatedFinanceProject();
  const { runStudioForeground, startStudioDaemon, assertDesktopReentry } = await import("../../src/studio/studioSupervisor.js");
  const env = { AMC_STUDIO_DESKTOP: "1" };
  const review = await runStudioForeground({ workspace, env, apiHost: "127.0.0.1", apiPort: 0 });
  try {
    vi.stubEnv("AMC_STUDIO_DESKTOP", "1");
    const same = await startStudioDaemon(workspace);
    expect(same).toMatchObject({ catalogRecovery: true, untrustedConfig: true, apiPort: review.state.apiPort,
      dashboardPort: 0, gatewayPort: 0, metricsPort: 0, proxyPort: 0 });
    await expect(assertDesktopReentry(workspace, same)).resolves.toBeUndefined();
    await expect(assertDesktopReentry(workspace, { ...same, catalogRecovery: undefined })).rejects.toThrow(/desktop.*settings/i);
    await expect(assertDesktopReentry(workspace, { ...same, host: "0.0.0.0" })).rejects.toThrow(/desktop.*settings/i);
    await expect(assertDesktopReentry(workspace, { ...same, desktopProtocol: "old" })).rejects.toThrow(/desktop.*settings/i);
  } finally { await review.stop(); }
}, 240_000);


test("catalog recovery probes and comparisons keep even the CUTOVER ledger unchanged", async () => {
  const j = await activatedFinanceProject();
  const { workspace, alice } = j.t;
  const { default: Database } = await import("better-sqlite3");
  const { closeGuardDb } = await import("../../src/enforce/evidenceEmitter.js");
  const { catalogRecoveryHead } = await import("../../src/studio/catalogRecovery.js");
  const count = () => {
    closeGuardDb();
    const db = new Database(join(workspace, ".amc", "evidence.sqlite"), { readonly: true });
    try {
      return db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='amc_guard_events'").get()
        ? (db.prepare("SELECT count(*) AS n FROM amc_guard_events").get() as { n: number }).n : 0;
    } finally { db.close(); }
  };
  vi.stubEnv("AMC_GUARD_EVENTS_STAGE", "CUTOVER");
  const before = count();
  expect(catalogRecoveryHead(workspace, "127.0.0.1", false)).toBeTruthy();
  expect((await a4(workspace, alice, "GET", route)).status).toBe(200);
  expect(count()).toBe(before);
  const options = await a4(workspace, alice, "GET", "/api/v1/a4/options");
  expect(options.body.code).toBe("AMC_RESIDENCY_EGRESS_BLOCKED");
  for (const tail of ["", "/readiness", "/verify"]) {
    const diagnostic = await j.p.get(alice, tail);
    expect(diagnostic.status, tail + JSON.stringify(diagnostic.body).slice(0, 122)).toBe(200);
  }
  expect(count()).toBe(before);
  const path = join(workspace, "fixture-profile.json");
  const bytes = readFileSync(path);
  writeFileSync(path, "{}");
  try {
    expect((await a4(workspace, alice, "GET", route)).body.code).toBe("A4_PLAN_STORAGE_HELD");
    expect(count()).toBe(before);
  } finally { writeFileSync(path, bytes); }
  // A real attempt to open a new writable session must still emit its denial.
  expect(() => assertStorageAdmission(workspace)).toThrow(EgressBlocked);
  expect(count()).toBeGreaterThan(before);
});

test("a revoked pending vote or a demoted requester lets another owner restart immediately", async () => {
  const { workspace, alice, owner, bob, audrey } = (await activatedFinanceProject()).t;
  const { setUserRoles } = await import("../../src/auth/authApi.js");
  const inspect = async (who: Who) => (await a4(workspace, who, "GET", route)).body.data!;
  const request = async (who: Who) => {
    const { reviewDigest } = await inspect(who);
    const reply = await a4(workspace, who, "POST", route, { action: "request", reviewDigest });
    expect(reply.status).toBe(200);
    return { reviewDigest, requestDigest: reply.body.data!.requestDigest, approvalRequestId: reply.body.data!.approvalRequestId };
  };
  const first = await request(alice);
  expect((await a4(workspace, bob, "POST", route, { action: "approve", ...first })).status).toBe(200);
  expect(await inspect(owner)).toMatchObject({ received: 1, canVote: true });
  setUserRoles({ workspace, username: "bob", roles: ["VIEWER"] });
  expect(await inspect(owner)).toMatchObject({ status: "STALE", received: 0, canRequest: true, canVote: false });
  const next = await request(alice);
  for (const voter of [owner, audrey]) expect((await a4(workspace, voter, "POST", route, { action: "approve", ...next })).status).toBe(200);
  expect(await inspect(alice)).toMatchObject({ canApply: true });
  setUserRoles({ workspace, username: "alice", roles: ["VIEWER"] });
  expect(await inspect(owner)).toMatchObject({ status: "STALE", canApply: false, canRequest: true, canVote: false });
  expect((await request(owner)).approvalRequestId).not.toBe(next.approvalRequestId);
  expect(() => assertStorageAdmission(workspace)).toThrow(EgressBlocked);
});

test("a failed required recovery login signature leaves the previous session active", async () => {
  const { t: { workspace } } = await activatedFinanceProject();
  const crypto = await import("node:crypto");
  const { startStudioApiServer } = await import("../../src/studio/studioServer.js");
  const { fixtureLogin } = await import("../helpers/ownerFactor.js");
  const auth = await import("../../src/auth/authApi.js");
  const { verifyHumanActionLog } = await import("../../src/auth/humanLog.js");
  const files = await import("../../src/utils/fs.js");
  const write = files.writeFileAtomic;
  const owner = auth.listVerifiedUsers(workspace).users.find(row => row.username === "alice")!;
  const cookie = auth.createSession({ workspace, user: owner });
  const api = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: crypto.randomUUID() });
  try {
    for (const entry of ["/", "/console", "/console/", "/console/home"]) {
      const redirect = await fetch(api.url + entry + "?agent=fictional", { redirect: "manual" });
      expect(redirect.status).toBe(302);
      expect(redirect.headers.get("location")).toBe("/console/a4");
      expect(redirect.headers.get("cache-control")).toBe("no-store");
      expect(redirect.headers.get("set-cookie")).toBeNull();
      expect(await redirect.text()).toBe("");
    }
    expect(auth.verifyTrackedSessionToken({ workspace, token: cookie.token }).ok).toBe(true);
    const before = verifyHumanActionLog(workspace).entryCount;
    const issued = vi.spyOn(auth, "createPasswordSession");
    let refused = false;
    const writes = vi.spyOn(files, "writeFileAtomic").mockImplementation((...args) => {
      if (refused && dirname(args[0]) === sessionsDir(workspace) && String(args[1]).includes('"revoked": true'))
        throw new Error("fixture revocation unavailable after the audit failure");
      if (args[0] === join(workspace, ".amc", "studio", "audit", "human.log")) {
        refused = true;
        throw new Error("fixture recovery audit unavailable");
      }
      return write(...args);
    });
    const response = await fetch(api.url + "/auth/login", { method: "POST",
      headers: { "content-type": "application/json", cookie: "amc_session=" + cookie.token },
      body: JSON.stringify({ username: "alice", password: "p235-alice-password", ...fixtureLogin(workspace, "alice") }) });
    writes.mockRestore();
    expect(refused).toBe(true);
    expect(response.status).toBeGreaterThanOrEqual(500);
    const { token } = await issued.mock.results[0]!.value;
    expect(response.headers.get("set-cookie") ?? "").not.toContain(token);
    expect(auth.verifyTrackedSessionToken({ workspace, token }).ok).toBe(false);
    expect(auth.verifyTrackedSessionToken({ workspace, token: cookie.token }).ok).toBe(true);
    expect(verifyHumanActionLog(workspace)).toMatchObject({ ok: true, entryCount: before });
    issued.mockRestore();
    // An explicit logout during the next signature must not turn into a new sign-in.
    const create = auth.createPasswordSession;
    const replacing = vi.spyOn(auth, "createPasswordSession").mockImplementation(async params => {
      const proposed = await create(params);
      auth.revokeSessionByToken({ workspace, token: cookie.token });
      return proposed;
    });
    const late = await fetch(api.url + "/auth/login", { method: "POST",
      headers: { "content-type": "application/json", cookie: "amc_session=" + cookie.token },
      body: JSON.stringify({ username: "bob", password: "p235-bob-password", ...fixtureLogin(workspace, "bob") }) });
    expect(late.status).toBe(409);
    expect(late.headers.has("set-cookie")).toBe(false);
    const refusedToken = await replacing.mock.results[0]!.value;
    expect(auth.verifyTrackedSessionToken({ workspace, token: refusedToken.token }).ok).toBe(false);
    expect(auth.verifyTrackedSessionToken({ workspace, token: cookie.token }).ok).toBe(false);
    expect(verifyHumanActionLog(workspace)).toMatchObject({ ok: true, entryCount: before + 1 });
  } finally { vi.restoreAllMocks(); await api.close(); }
}, 120_000);
