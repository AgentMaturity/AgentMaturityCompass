import { expect, test, vi } from "vitest";
import { handleEvidenceSummaryRoute } from "../../src/api/evidenceSummaryRouter.js";
import { handleLeavesRoute } from "../../src/api/leavesRouter.js";
import { handleSettingChangesRoute } from "../../src/api/settingChangesRouter.js";
import { handleSigningKeysRoute } from "../../src/api/signingKeysRouter.js";
import type { ApiRouteHandler } from "../../src/api/index.js";
import { providerDriftBasicScoreResponse, providerDriftVerificationResponse, providerDriftWatchResponse } from "../../src/api/routerResponseHelpers.js";
import { callRoute } from "../helpers/routeCall.js";
import { at, ownHome } from "../settings/home.js";

const reports = vi.hoisted(() => ({ days: vi.fn(), valid: vi.fn(), keys: vi.fn(), history: vi.fn() }));
vi.mock("../../src/evidence/daysSummary.js", () => ({ daysSummary: reports.days, SummaryDaysError: class extends Error {} }));
vi.mock("../../src/evidence/daysPage.js", () => ({ daysPage: (days: string) => "<p>" + days + "</p>" }));
vi.mock("../../src/evidence/settingChanges.js", () => ({ settingHistory: reports.history }));
vi.mock("../../src/leaves/leaves.js", () => ({ connectedAis: () => ["openai"], waysOut: (_: object, owner: boolean) => owner ? ["details"] : ["summary"] }));
vi.mock("../../src/leaves/wentOut.js", () => ({ wentOut: (_: string, since: number, until: number) => ({ since, until }) }));
vi.mock("../../src/workspace.js", () => ({ verifyAmcConfigSignature: reports.valid, loadAMCConfig: () => ({ security: { trustBoundaryMode: "isolated" } }) }));
vi.mock("../../src/keys/keyset.js", () => ({ boundProviderKey: () => null }));
vi.mock("../../src/keys/purposeKeys.js", () => ({ listKeys: reports.keys, getSigningPublicKeyPem: () => "public", lastKeyChange: () => null }));

ownHome();
const get = (route: ApiRouteHandler, path: string, role = "AUDITOR", current = true) =>
  callRoute((p, method, req, res, workspace) => route(p, method, req, res, { workspace, roles: new Set([role]), revalidateAuthority: () => current }),
    at.project, "GET", "/api/v1/" + path);

test("the days report needs an auditor or owner and exactly two dates", async () => {
  const path = "days-summary?from=2026-10-01&to=2026-10-31";
  expect((await get(handleEvidenceSummaryRoute, path, "VIEWER")).status).toBe(403);
  expect((await get(handleEvidenceSummaryRoute, path + "&extra=1")).status).toBe(400);
  expect(reports.days).not.toHaveBeenCalled();
  reports.days.mockReturnValue("October");
  expect(await get(handleEvidenceSummaryRoute, path)).toMatchObject({ status: 200, body: "<p>October</p>", headers: {
    "content-disposition": 'attachment; filename="amc-2026-10-01-to-2026-10-31.html"', "x-content-type-options": "nosniff"
  } });
  expect(reports.days).toHaveBeenCalledWith(at.project, "2026-10-01", "2026-10-31");
});

test("the setting history shows two hundred changes and counts the remainder", async () => {
  reports.history.mockReturnValue({ changes: Array.from({ length: 203 }, (_, i) => i), unread: 2 });
  expect((await get(handleSettingChangesRoute, "setting-changes?all=true")).status).toBe(400);
  const result = await get(handleSettingChangesRoute, "setting-changes");
  expect(result.json?.data).toMatchObject({ more: 3, unread: 2 });
  expect(result.json?.data.changes).toHaveLength(200);
  expect(reports.history).toHaveBeenCalledWith(at.project, new Set(["AUDITOR"]));
});

test("the outgoing record covers thirty days and details depend on current authority", async () => {
  expect((await get(handleLeavesRoute, "leaves/went", "OPERATOR")).status).toBe(403);
  expect((await get(handleLeavesRoute, "leaves?view=all")).status).toBe(400);
  const { since, until } = (await get(handleLeavesRoute, "leaves/went")).json?.data;
  expect(until - since).toBe(2592000000);
  expect((await get(handleLeavesRoute, "leaves", "OWNER")).json?.data.ways).toEqual(["details"]);
  expect((await get(handleLeavesRoute, "leaves")).json?.data.ways).toEqual(["summary"]);
  expect((await get(handleLeavesRoute, "leaves", "OWNER", false)).body).toBe("");
});

test("shared signing keys show all purposes, the largest history and any missing evidence", async () => {
  const path = "signing-keys";
  expect((await get(handleSigningKeysRoute, path, "VIEWER")).status).toBe(403);
  expect((await get(handleSigningKeysRoute, path + "?keys=all")).status).toBe(400);
  const purposes = ["session", "ledger-row"].map((purpose, i) => ({ purpose, keyId: "shared", historyKeys: i + 2, provider: "file" }));
  reports.keys.mockReturnValue({ complete: true, purposes });
  reports.valid.mockReturnValue({ valid: true });
  expect((await get(handleSigningKeysRoute, path)).json?.data).toEqual({ wall: "up", complete: true,
    keys: [{ fingerprint: "shared", signs: ["Sign-ins", "Records"], purposes: ["session", "ledger-row"], publicKey: "public", since: null, before: 2, place: "This computer" }] });
  reports.valid.mockReturnValue({ valid: false });
  reports.keys.mockReturnValue({ complete: true, purposes: [{ purpose: "session" }] });
  expect((await get(handleSigningKeysRoute, path)).json?.data).toEqual({ wall: "unknown", complete: false, keys: [] });
});

test("drift verification separates waived alerts and retains the evidence reference", () => {
  const comparison = { canaryId: "one", provider: "local", model: "tiny", driftStatistic: 0.3, status: "alert" };
  const result = { report: { comparisons: [comparison], failClosed: true, alerts: [{ alertId: "old", waived: true }, { alertId: "new", waived: false }] },
    ciGate: { passed: false }, evidence: "row", watchAlerts: ["new"], sourceRefs: ["source"] } as unknown as Parameters<typeof providerDriftWatchResponse<"evidence">>[0];
  expect(providerDriftVerificationResponse(result, "evidence")).toMatchObject({ verification: "blocked", waivedAlerts: ["old"], activeAlerts: ["new"], evidence: "row" });
  const accepted = { ...result, ciGate: { ...result.ciGate, passed: true }, report: { ...result.report, alerts: [] } };
  expect(providerDriftVerificationResponse(accepted, "evidence")).toMatchObject({ verification: "passed", activeAlerts: [], waivedAlerts: [], evidence: "row" });
  expect(providerDriftBasicScoreResponse(result, "evidence").driftStatistics).toEqual([comparison]);
  expect(providerDriftWatchResponse(result, "evidence")).toMatchObject({ sourceRefs: ["source"], failClosed: true, watchAlerts: ["new"] });
});
