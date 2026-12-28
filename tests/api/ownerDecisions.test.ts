import { beforeEach, expect, test, vi } from "vitest";
import type { ApiRouteHandler } from "../../src/api/index.js";
import type { NativeTaskApiContext } from "../../src/api/nativeTasksRouter.js";
import { handleComputerRoute } from "../../src/api/computerRouter.js";
import { handleKeepingRoute } from "../../src/api/keepingRouter.js";
import { handleOtherProgramsRoute } from "../../src/api/otherProgramsRouter.js";
import { handleSetupsRoute } from "../../src/api/setupsRouter.js";
import { handleNightTestsRoute } from "../../src/api/nightTestsRouter.js";
import { handleScoreLimitsRoute } from "../../src/api/scoreLimitsRouter.js";
import { callRoute } from "../helpers/routeCall.js";
import { ownHome, at, PERSON } from "../settings/home.js";

const ops = vi.hoisted(() => ({
  audit: vi.fn(), confirm: vi.fn(), repair: vi.fn(), copy: vi.fn(), hold: vi.fn(), end: vi.fn(), limits: vi.fn(),
  sign: vi.fn((check: () => void) => check()), save: vi.fn(), toggle: vi.fn(), fingerprint: "a".repeat(64)
}));
vi.mock("../../src/studio/studioAudit.js", () => ({ writeStudioAuditEventAsync: ops.audit }));
vi.mock("../../src/doctor/doctorRepairs.js", () => ({ possibleRepairs: () => [{ id: "link" }], repair: ops.repair }));
vi.mock("../../src/computer/newerVersion.js", async importOriginal => ({ ...await importOriginal<typeof import("../../src/computer/newerVersion.js")>(), newerVersion: () => ({ current: true }) }));
vi.mock("../../src/computer/leaving.js", () => ({ leaving: () => ({ files: [] }) }));
vi.mock("../../src/doctor/helpReport.js", () => ({ helpReport: () => "checked" }));
vi.mock("../../src/ops/backup/copyDesk.js", () => ({ copyFolder: () => "copies", listCopies: () => [], makeCopy: ops.copy, tryCopy: () => ({ valid: true }) }));
vi.mock("../../src/ops/backup/copyPlan.js", async () => {
  const { z } = await import("zod");
  return { planState: () => null, planSchema: z.object({ every: z.literal("day") }), setPlan: ops.save, endPlan: ops.end };
});
vi.mock("../../src/ops/holds/holdDesk.js", () => ({ holdsFor: () => [], placeHold: ops.hold, endHold: ops.end, assertMayEnd: () => undefined }));
vi.mock("../../src/ops/locksDesk.js", () => ({ locksOf: () => ({ on: true }), newWordsKey: ops.save }));
vi.mock("../../src/ops/retention/regimeRetention.js", () => ({ RegimeRetentionRefused: class extends Error {}, retentionFloorOf: (_: string, id: string) => id.includes("Payloads") ? 60 : 90 }));
vi.mock("../../src/vault/dsarCli.js", () => ({ listDsarForCli: () => ({ requests: [] }), summarizeDsarRequests: () => ({ pending: 2 }) }));
vi.mock("../../src/vault/dsarRequestList.js", () => ({ listSubjectRequests: () => [] }));
vi.mock("../../src/agent/otherPrograms.js", () => {
  const plan = () => ({ name: "Desk", place: "desk", program: "hash", fingerprint: ops.fingerprint, sign: ops.sign });
  return { planProgram: plan, planProgramRemoval: plan, listOtherPrograms: () => ({ programs: [] }) };
});
vi.mock("../../src/presets/presetForm.js", () => {
  const plan = () => ({ name: "Desk", fingerprint: ops.fingerprint, sign: ops.sign });
  return { planSetup: (_: string, form: { provider: string }, _seen: string, offer: import("../../src/presets/presetForm.js").SetupOffer) => {
    const ai = { provider: form.provider, model: "tiny" };
    return { ...plan(), connected: offer.connected(ai), folder: offer.usesFolder(form.provider), tools: offer.tools.names };
  }, planSetupRemoval: plan, listSetups: () => ({ setups: ["Desk"], terminal: [] }) };
});
vi.mock("../../src/drift/driftLimits.js", () => ({ readDropLimits: () => ({ seen: "fresh" }), saveDropLimits: ops.limits }));
vi.mock("../../src/autonomy/allPlans.js", () => ({ STUDIO_PLAN_IDS: ["daily"], STUDIO_PLANS: { daily: { set: ops.toggle } }, allPlans: () => ({ studio: [{ id: "daily", state: "on" }] }) }));
vi.mock("../../src/loop/nightPlans.js", () => ({
  readNightPlans: () => ({ plans: [{ agentId: "default", on: true, tests: "score" }], seen: "" }),
  nightHour: () => "02:30", noFirstScore: () => false, saveNightPlan: ops.save, draftNightPlan: (_: string, _agent: string, input: object) => input
}));
vi.mock("../../src/loop/nightRun.js", () => ({ nextNight: () => 100, nightLast: () => ({ startedTs: 50, result: "done" }), nightWaits: () => null }));
vi.mock("../../src/presets/agentPresets.js", () => ({ SETUP_ASKING: ["default", "untrusted", "plan"] }));
vi.mock("../../src/mode/mode.js", async original => ({ ...await original<typeof import("../../src/mode/mode.js")>(), getMode: () => "owner" }));
vi.mock("../../src/api/consoleReadRoutes2.js", () => ({ AGENT_ID: /^[a-z]+$/ }));
vi.mock("../../src/fleet/paths.js", () => ({ resolveAgentId: (_: string, agent: string) => agent }));

ownHome();
beforeEach(() => { vi.clearAllMocks(); });
const route = (handle: ApiRouteHandler, root: string) => (path: string, body?: object, current = true) =>
  callRoute((p, m, req, res, workspace) => handle(p, m, req, res, { workspace, revalidateAuthority: () => current,
    nativeTasks: { owner: { username: "Ana", userId: PERSON, confirm: ops.confirm }, executionAllowed: () => true,
      admissionActor: {}, principalId: PERSON, demo: false, service: { configuration: () => ({
        providers: [{ id: "openai", credential: null, models: [{ id: "tiny" }] }], scope: { ready: true, digest: "d", tools: [{ name: "read" }] }
      }) } } as unknown as NativeTaskApiContext }), at.project, body ? "POST" : "GET", "/api/v1/" + root + path, body);
const recorded = () => ops.audit.mock.calls.map(([row]) => row.auditType);

test("repairs are checked against the current list and sign-in before execution", async () => {
  const send = route(handleComputerRoute, "computer/");
  expect((await send("repairs")).json?.data.repairs).toEqual([{ id: "link" }]);
  expect((await send("repairs", { ids: ["old"] })).status).toBe(409);
  expect((await send("repairs", { ids: ["link"] }, false)).status).toBe(403);
  expect(ops.repair).not.toHaveBeenCalled();
  expect((await send("repairs", { ids: ["link"] })).status).toBe(200);
  expect(ops.repair).toHaveBeenCalledWith(at.project, ["link"]);
  expect((await send("newer", {})).json?.data.current).toBe(true);
  expect((await send("newer", { weekly: true })).json?.data).toBeNull();
  expect((await send("report")).json?.data.text).toBe("checked");
  expect((await send("leaving")).json?.data.files).toEqual([]);
});

test("the owner sees retention floors and must confirm ending a hold", async () => {
  const send = route(handleKeepingRoute, "keeping/");
  expect((await send("times")).json?.data).toEqual({ words: 60, checks: 90 });
  expect((await send("requests")).json?.data).toEqual({ requests: [], simple: 2 });
  expect((await send("locks")).json?.data.on).toBe(true);
  expect((await send("holds")).json?.data).toEqual([]);
  expect((await send("holds", { reason: "x" })).status).toBe(400);
  expect((await send("holds", { reason: " Review " })).status).toBe(200);
  expect(ops.hold.mock.calls[0]?.[2]).toEqual({ reason: "Review" });
  const end = { id: "case", password: "typed" };
  expect((await send("holds/end", end, false)).status).toBe(403);
  expect(ops.end).not.toHaveBeenCalled();
  expect((await send("holds/end", end)).status).toBe(200);
  expect(ops.confirm).toHaveBeenCalledWith("typed", expect.objectContaining({ about: "ending a hold on deleting" }));
  expect(ops.end.mock.calls[0]?.[2]).toBe("case");
});

test("copy creation rechecks authority and returns the updated list", async () => {
  const send = route(handleKeepingRoute, "keeping/copies");
  expect((await send("")).json?.data).toEqual({ copies: [], folder: "copies", plan: null });
  expect((await send("", { password: "p" }, false)).status).toBe(403);
  expect(ops.copy).not.toHaveBeenCalled();
  ops.copy.mockResolvedValueOnce("copy");
  expect((await send("", { password: "p" })).json?.data.made).toBe("copy");
  expect((await send("/try", { file: "copy", password: "p" })).json?.data.valid).toBe(true);
  expect((await send("/plan/end", {})).status).toBe(200);
  expect(ops.end).toHaveBeenCalledWith(at.project, PERSON);
});

test("a program needs the reviewed fingerprint and a password, including a fresh authority check at signing", async () => {
  const send = route(handleOtherProgramsRoute, "other-programs");
  const input = { seen: "", program: { name: "Desk", place: "desk", words: [], minutes: 5, folder: null, replaces: false } };
  expect((await send("")).json?.data.programs).toEqual([]);
  expect((await send("", input)).json?.data.fingerprint).toBe(ops.fingerprint);
  expect((await send("", { ...input, approve: "b".repeat(64) })).status).toBe(409);
  const approved = { ...input, approve: ops.fingerprint };
  expect((await send("", approved)).json).toMatchObject({ code: "PASSWORD_NEEDED" });
  expect(ops.sign).not.toHaveBeenCalled();
  expect((await send("", { ...approved, password: "typed" }, false)).status).toBe(403);
  expect(recorded()).toEqual(["OTHER_PROGRAM_SAVED", "OTHER_PROGRAM_FAILED"]);
  expect((await send("/remove", { name: "Desk", seen: "" })).status).toBe(200);
  expect(recorded().at(-1)).toBe("OTHER_PROGRAM_REMOVED");
});

test("a chat setup preview uses the connected models and folder tools and only a matching approval signs", async () => {
  const send = route(handleSetupsRoute, "setups");
  const setup = { name: "Desk", about: "", words: "", provider: "openai", model: "tiny", folder: true, tools: null, asking: "default", steps: null, effort: null, helpers: null, replaces: null };
  expect((await send("")).json?.data.setups).toEqual(["Desk"]);
  expect((await send("", { setup, seen: "" })).json?.data).toMatchObject({ connected: true, folder: true, tools: ["read"] });
  expect((await send("", { setup, seen: "", approve: "b".repeat(64) })).status).toBe(409);
  expect(ops.sign).not.toHaveBeenCalled();
  expect((await send("", { setup, seen: "", approve: ops.fingerprint })).status).toBe(200);
  expect((await send("/remove", { name: "Desk", seen: "" }, false)).status).toBe(403);
  expect(recorded()).toEqual(["CHAT_SETUP_SAVED", "CHAT_SETUP_REMOVED", "CHAT_SETUP_FAILED"]);
});

test("schedule decisions distinguish a pause, a signed plan and a failed change", async () => {
  const send = route(handleNightTestsRoute, ""), path = "agents/default/tests-plan";
  expect((await send(path)).json?.data).toMatchObject({ last: { at: 50 }, plan: { next: 100, hour: "02:30" } });
  const plan = { what: "save", seen: "", time: "02:30", timeZone: "UTC", afterChange: false, tests: "score", model: null, password: "" };
  expect((await send(path, plan)).status).toBe(400);
  expect((await send(path, { ...plan, password: "typed" })).status).toBe(200);
  expect((await send(path, { what: "pause", seen: "" })).status).toBe(200);
  expect(ops.save).toHaveBeenLastCalledWith(at.project, "", "default", "pause");
  ops.toggle.mockImplementationOnce((_root, _on, check) => check());
  expect((await send("schedules/all", { id: "daily", on: true }, false)).status).toBe(409);
  expect(recorded().at(-1)).toBe("PLAN_DECISION_FAILED");
});

test("score limits are previewed without a decision and revalidated at save", async () => {
  const send = route(handleScoreLimitsRoute, "agents/default/score-limits");
  const plan = { limits: { overall: 1, area: null, evidence: 50 }, tell: true, seen: "" };
  ops.limits.mockImplementation((_workspace, _user, input, check) => { if (input.approve) check(); return { fingerprint: ops.fingerprint }; });
  expect((await send("", plan)).json?.data.fingerprint).toBe(ops.fingerprint);
  expect(recorded()).toEqual([]);
  expect((await send("", { ...plan, approve: ops.fingerprint }, false)).status).toBe(403);
  expect(recorded()).toEqual(["SCORE_LIMITS_DECIDED", "SCORE_LIMITS_FAILED"]);
  expect((await send("", { ...plan, approve: ops.fingerprint })).json?.data.seen).toBe("fresh");
  expect(ops.limits).toHaveBeenLastCalledWith(at.project, PERSON, { ...plan, approve: ops.fingerprint }, expect.any(Function));
});
