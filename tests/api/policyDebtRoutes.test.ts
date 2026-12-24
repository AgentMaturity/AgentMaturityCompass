import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { handleCanaryRoute } from "../../src/api/canaryRouter.js";
import { handleComplianceRoute } from "../../src/api/complianceRouter.js";
import { registerPolicyDebt, resetPolicyCanaryState } from "../../src/governor/policyCanary.js";
import { addDebtEntry } from "../../src/governor/policyDebt.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";
import { cleanupMemoryFixtures, memoryWorkspace } from "../helpers/reasoningMemoryFixture.js";
import { callRoute } from "../helpers/routeCall.js";

const LOADED_MS = 120_000, HOUR = 3_600_000;
const workspaces: string[] = [];
function workspace(): string {
  const dir = memoryWorkspace();
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(dir, "credentials.yaml"));
  initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
  workspaces.push(dir);
  return dir;
}
beforeEach(() => { clearAgentMarkersForTest(); resetPolicyCanaryState(); });
afterEach(() => { for (const dir of workspaces.splice(0)) lockVault(dir); cleanupMemoryFixtures(); });

/** As Studio calls it, with the check that the signed-in person may still do this. `false` is a caller without that check. */
const add = (dir: string, expires: unknown, checked = true) => callRoute((path, method, req, res) =>
  handleComplianceRoute(path, method, req, res, dir, ...(checked ? [() => true] : [])), dir, "POST", "/api/v1/policy/debt/add",
{ requirement: "two-person-auth", justification: "pilot", expires });
const list = async (dir: string) =>
  (await callRoute(handleComplianceRoute, dir, "GET", "/api/v1/policy/debt/list?agentId=default&all=true")).json?.data;
const ended = (dir: string) => registerPolicyDebt({ agentId: "default", waivedRequirement: "ended", justification: "over",
  expiresTs: Date.now() - 1_000, createdBy: "operator" }, dir);
/** What a new process knows: only what stands in the workspace. */
const inNewProcess = resetPolicyCanaryState;

test("a waiver ends after the time or on the date that was sent", async () => {
  const dir = workspace();
  for (const [expires, hours] of [["30m", 0.5], ["12h", 12], ["7d", 168]] as const) {
    const before = Date.now(), added = await add(dir, expires);
    expect(added, expires).toMatchObject({ status: 201, json: { data: { debtId: expect.any(String) } } });
    const row = (await list(dir)).active.find((entry: { debtId: string }) => entry.debtId === added.json?.data.debtId);
    expect(row.expiresTs - before, expires).toBeGreaterThanOrEqual(hours * HOUR);
    expect(row.expiresTs - Date.now(), expires).toBeLessThanOrEqual(hours * HOUR);
  }
  for (const [expires, exact] of [["2099-01-31", "2099-01-31T00:00:00.000Z"], ["2099-01-31T10:00:00+02:00", "2099-01-31T08:00:00.000Z"]] as const) {
    const added = await add(dir, expires, false);
    expect(added, expires).toMatchObject({ status: 201 });
    const row = (await list(dir)).active.find((entry: { debtId: string }) => entry.debtId === added.json?.data.debtId);
    expect(new Date(row.expiresTs).toISOString()).toBe(exact);
  }
}, LOADED_MS);

test("lists a waiver with the requirement, the justification and the end that were sent, and with the id of the answer", async () => {
  const dir = workspace(), sent = { requirement: "two-person-auth", justification: "Pilot with two clinics: Ana asks: why?", expires: "2099-01-31" };
  for (const checked of [true, false]) {
    const added = await callRoute((path, method, req, res) => handleComplianceRoute(path, method, req, res, dir, ...(checked ? [() => true] : [])),
      dir, "POST", "/api/v1/policy/debt/add", sent);
    const listed = (await list(dir)).active.find((entry: { debtId: string }) => entry.debtId === added.json?.data.debtId);
    expect(listed, added.body).toMatchObject({ waivedRequirement: sent.requirement, justification: sent.justification, expiresTs: Date.parse(sent.expires) });
  }
  // `amc debt-add` saves its reason as it is.
  const { debtId } = addDebtEntry(dir, { type: "override", reason: "budget: a person asked for more", expiryTs: Date.parse(sent.expires),
    affectedPolicies: ["budget"], riskAssessment: "LOW", agentId: "default", createdBy: "operator" });
  expect((await list(dir)).active).toContainEqual(expect.objectContaining({ debtId, justification: "budget: a person asked for more" }));
}, LOADED_MS);

test("answers 400 with both forms to an end that it cannot read or that is over, and saves nothing", async () => {
  const dir = workspace();
  for (const expires of ["soon", "5", "4102444800000", "0d", "7 days", "1w", "99999999999d", " ", "2020-01-31", "2099-02-30",
    "2099-02-30T10:00:00Z", "2099-01-31T10:00:00", 5, true, ["7d"], {}]) {
    const refused = await add(dir, expires), words = refused.json?.error ?? "";
    expect(refused.status, JSON.stringify(expires)).toBe(400);
    expect(words).toContain("7d");
    const example = /\d{4}-\d{2}-\d{2}/.exec(words)?.[0];
    expect(Date.parse(example ?? ""), words).toBeGreaterThan(Date.now());
  }
  expect(await list(dir)).toMatchObject({ activeCount: 0, expiredCount: 0 });
  expect(await callRoute(handleComplianceRoute, dir, "POST", "/api/v1/policy/debt/add", { requirement: "two-person-auth" }))
    .toMatchObject({ status: 400, json: { error: "requirement, justification, and expires required" } });
}, LOADED_MS);

test("each workspace lists its own waivers once, active and ended, also after a restart", async () => {
  const [mine, other] = [workspace(), workspace()];
  const checked = (await add(mine, "7d")).json?.data.debtId, unchecked = (await add(mine, "7d", false)).json?.data.debtId;
  const over = ended(mine).debtId;
  const expected = { activeCount: 2, expiredCount: 1, expired: [expect.objectContaining({ debtId: over, waivedRequirement: "ended", active: false })] };
  const ids = async () => (await list(mine)).active.map((entry: { debtId: string }) => entry.debtId).sort();
  for (const restart of [() => undefined, inNewProcess]) {
    restart();
    expect(await list(other)).toMatchObject({ activeCount: 0, expiredCount: 0, active: [], expired: [] });
    expect(await list(mine)).toMatchObject(expected);
    expect(await ids()).toEqual([checked, unchecked].sort());
  }
}, LOADED_MS);

test("the report on policy changes counts the waivers of its own workspace", async () => {
  const [mine, other] = [workspace(), workspace()];
  for (let i = 0; i < 4; i++) expect(await add(mine, "7d")).toMatchObject({ status: 201 });
  ended(mine);
  inNewProcess();
  const report = async (dir: string) => (await callRoute(handleCanaryRoute, dir, "GET", "/api/v1/canary/report?agentId=default")).json?.data;
  expect(await report(mine)).toMatchObject({ activeDebtEntries: 4, expiredDebtEntries: 1,
    driftResult: { driftItems: [expect.objectContaining({ category: "POLICY_DEBT" })] } });
  expect(await report(other)).toMatchObject({ activeDebtEntries: 0, expiredDebtEntries: 0, driftResult: { drifted: false } });
}, LOADED_MS);
