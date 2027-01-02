/** Plans that ask an AI at set times: what an owner signs, when they are due, what stops them, and what the page shows. */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import YAML from "yaml";
import { handleSchedulesRoute } from "../src/api/schedulesRouter.js";
import type { ApiRouteContext } from "../src/api/index.js";
import type { NativeTaskApiContext } from "../src/api/nativeTasksRouter.js";
import { initUsersConfig, listVerifiedUsers } from "../src/auth/authApi.js";
import * as store from "../src/autonomy/scheduleStore.js";
import { budgetUsageSnapshot, signBudgetsConfig } from "../src/budgets/budgets.js";
import { createFreezeIncident } from "../src/drift/freezeEngine.js";
import { openLedger } from "../src/ledger/ledger.js";
import { signFileWithAuditor } from "../src/org/orgSigner.js";
import { activateKillSwitch } from "../src/runtime/killSwitch.js";
import { StepRefusal, type LocalOwner } from "../src/studio/localOwner.js";
import { isOwnerPath } from "../src/studio/nativeAdmission.js";
import { plan, tooSoon } from "../src/studio/nativeWorkflow.js";
import { namesForPlan } from "../src/studio/chatToolNames.js";
import { planLimit, planRefusal } from "../src/studio/planAdmission.js";
import { workspaceMonitorKey } from "../src/trust/monitorPin.js";
import { initWorkspace } from "../src/workspace.js";
import { callRoute } from "./helpers/routeCall.js";

vi.mock("../src/budgets/budgets.js", async original => { const real = await original<typeof import("../src/budgets/budgets.js")>(); return { ...real, budgetUsageSnapshot: vi.fn(real.budgetUsageSnapshot) }; });

let base: string, workspace: string, owner: LocalOwner, unfenced: boolean, asked: string[];
const PASSWORD = "a-long-fixture-password";
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "amc-plans-"))); workspace = join(base, "ws"); mkdirSync(workspace); unfenced = false; asked = [];
  for (const [name, value] of Object.entries({ HOME: join(base, "home"), AMC_HOME: join(base, "amc-home"), AMC_VAULT_PASSPHRASE: "plans-fixture", AMC_SESSION_STORE: undefined, AMC_NO_SIGN: undefined, AMC_EXPECTED_MONITOR_FINGERPRINT: undefined })) vi.stubEnv(name, value);
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  initUsersConfig({ workspace, username: "asha", password: PASSWORD });
  const { userId } = listVerifiedUsers(workspace).users.find(one => one.username === "asha")!;
  owner = { userId, username: "asha", confirm: async given => { if (given !== PASSWORD) throw new StepRefusal(403, "PASSWORD_WRONG", "This password is not right."); } };
  pin();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); rmSync(base, { recursive: true, force: true }); });
const pin = () => vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", workspaceMonitorKey(workspace).fingerprint);

const AIS = [{ id: "stub", local: true, model: "fixed", credential: null }, { id: "anthropic", local: false, model: "required", credential: { ref: "anthropic", configured: true, source: "file" } },
  { id: "openai", local: false, model: "required", credential: { ref: "openai", configured: false, source: null } }, { id: "chatgpt", plan: true, local: false, model: "required", credential: null }];
async function send(method: string, path = "", body?: unknown, who: LocalOwner | null = owner, providers: readonly object[] = AIS) {
  const service = { shellOptIn: unfenced ? "cli-flag" : null, configuration: async () => ({ providers }), startPlan: async (id: string) => { asked.push(id); return "task-1"; } };
  const context = { workspace, nativeTasks: { ...(who ? { owner: who } : {}), service, principalId: `session:LOCAL_USER:${who?.userId}`, demo: false, executionAllowed: () => true } as unknown as NativeTaskApiContext } as ApiRouteContext;
  const { handled, status, json } = await callRoute((pathname, verb, req, res) => handleSchedulesRoute(pathname, verb, req, res, context), workspace, method, `/api/v1/schedules${path}`, body);
  return { handled, status, data: json?.data, code: json && "code" in json ? json.code : undefined, error: json?.error };
}
const list = async () => (await send("GET")).data as { digest: string; off: string | null; plans: import("../src/studio/scheduleDesk.js").PlanCard[] };
const dayFromNow = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const form = async (over: Record<string, unknown> = {}) => ({ digest: (await list()).digest, agentId: "default", question: "What is new at the clinic?", provider: "stub", model: null, maxTokens: null, timeZone: "Asia/Kolkata",
  when: { kind: "days", days: [1, 2, 3, 4, 5], time: "08:30" }, until: dayFromNow(30), times: 20, password: PASSWORD, ...over });
const save = async (over: Record<string, unknown> = {}) => send("POST", "", await form(over));
const step = async (id: string, what: string, more: Record<string, unknown> = {}) => send("POST", "/step", { id, what, digest: (await list()).digest, ...more });

const at = (value: string) => Date.parse(value);
const timer = (over: Record<string, unknown> = {}) => ({ id: "morning", goal: "Good morning?", runAs: "default", maxRounds: 1, dispatch: { kind: "timer", ownerUserId: owner.userId, provider: "stub", maxTokens: 128, maxRuns: 32, expiresTs: at("2027-12-31T00:00:00Z") }, ...over });
const calendar = (over: Record<string, unknown> = {}) => ({ version: 1, kind: "daily", timeZone: "Europe/Berlin", tzdbVersion: process.versions.tz, startAt: "2026-03-01T00:00:00Z", gap: "skip", fold: "earlier", missed: "skip", hour: 2, minute: 30, ...over });
const digest = () => { const read = store.readSchedules(workspace); if (!read.ok) throw new Error(read.reason); return read.digest; };
/** Claims at `now` when due, and closes the run. */
function ask(now: number, ok = true, early = false) {
  const claim = store.claimDueRun(workspace, "morning", now, digest(), "timer", early);
  if (claim.ok) store.completeRun(workspace, "morning", { ok, summary: "fixture" }, claim.claimId);
  return claim;
}
/** Signs the file as an older AMC would have, with another table of time zones in one plan. */
function signedUnderAnOlderTable(...plans: unknown[]) {
  const path = store.schedulesPath(workspace);
  writeFileSync(path, YAML.stringify({ version: 2, schedules: plans })); signFileWithAuditor(workspace, path);
}

describe("the clock of a plan", () => {
  test("a plan from before keeps its fingerprint, and a time of day is a part of it", () => {
    const dispatch = { kind: "timer", ownerUserId: "owner-1", provider: "stub", maxTokens: 128, maxRuns: 3, expiresTs: 1893456000000 };
    const before = { id: "weekly-inventory", goal: "Summarize the fictional count of two grapes.", runAs: "default", maxRounds: 1, everyMs: 60_000, dispatch };
    const of = (value: unknown) => plan(store.parseScheduleDefinition(value)).definition;
    expect(of(before)).toBe("40d2dbadfbe337db14d35b40a30ff7efd2de3ff6d07e566f9ba7c877910e8858");
    const { everyMs, ...timed } = before;
    expect(everyMs).toBe(60_000);
    expect(of({ ...timed, calendar: calendar() })).not.toBe(of({ ...timed, calendar: calendar({ hour: 3 }) }));
    expect(of({ ...timed, calendar: calendar(), title: "Another name", enabled: false })).toBe(of({ ...timed, calendar: calendar() }));
  });

  test("asks once a day, also on the days when the clocks change", () => {
    store.saveSchedules(workspace, [timer({ calendar: calendar() })]);
    expect(ask(at("2026-03-28T01:30:00Z")).ok).toBe(true); // 02:30 in winter
    expect(ask(at("2026-03-28T20:00:00Z")).ok).toBe(false);
    expect(ask(at("2026-03-29T12:00:00Z")).ok).toBe(false); // there is no 02:30 on this day
    expect(ask(at("2026-03-30T00:30:00Z")).ok).toBe(true); // 02:30 in summer
    expect(ask(at("2026-10-25T00:30:00Z")).ok).toBe(true); // the first 02:30 of two
    expect(ask(at("2026-10-25T01:30:00Z")).ok).toBe(false);
  });

  test("asks once after three days without AMC, then at the usual time", () => {
    store.saveSchedules(workspace, [timer({ calendar: calendar({ timeZone: "UTC", hour: 9, minute: 0 }) })]);
    expect(ask(at("2026-05-04T09:00:00Z")).ok).toBe(true);
    expect(ask(at("2026-05-07T15:00:00Z")).ok).toBe(true);
    expect(ask(at("2026-05-07T15:00:05Z")).ok).toBe(false);
    expect(store.scheduleStatus(workspace, at("2026-05-07T16:00:00Z")).schedules[0]!.nextDueTs).toBe(at("2026-05-08T09:00:00Z"));
  });

  test("knows working days, and takes days only in order and once", () => {
    const days = calendar({ kind: "days", weekdays: [1, 2, 3, 4, 5], timeZone: "UTC", hour: 9, minute: 0 });
    store.saveSchedules(workspace, [timer({ calendar: days })]);
    expect(ask(at("2026-05-08T09:00:00Z")).ok).toBe(true); // a Friday
    expect(store.scheduleStatus(workspace, at("2026-05-08T10:00:00Z")).schedules[0]!.nextDueTs).toBe(at("2026-05-11T09:00:00Z"));
    for (const weekdays of [[], [2, 1], [1, 1], [7]]) expect(() => store.parseScheduleDefinition(timer({ calendar: { ...days, weekdays } }))).toThrow();
  });

  test("the signed runs hold the time too, when the clock file is lost or turned back", () => {
    const daily = store.parseScheduleDefinition(timer({ calendar: calendar({ timeZone: "UTC", hour: 9, minute: 0 }) })), last = at("2026-05-04T09:00:03Z");
    expect([tooSoon(daily, last, last + 60_000), tooSoon(daily, last, at("2026-05-05T08:59:59Z")), tooSoon(daily, last, at("2026-05-05T09:00:00Z"))]).toEqual([true, true, false]);
    const hourly = store.parseScheduleDefinition(timer({ everyMs: 3_600_000 }));
    expect([tooSoon(hourly, last, last + 3_599_999), tooSoon(hourly, last, last + 3_600_000)]).toEqual([true, false]);
  });

  test("times signed under another table of time zones wait, while the other plans go on and the old one can be changed or removed", () => {
    const old = timer({ calendar: calendar({ tzdbVersion: "1900a" }) });
    signedUnderAnOlderTable(old, timer({ id: "other", everyMs: 60_000 }));
    const now = at("2026-05-04T09:00:00Z");
    expect(store.dueSchedules(workspace, now, "timer").map(one => one.id)).toEqual(["other"]);
    for (const early of [false, true]) expect(ask(now, true, early)).toEqual({ ok: false, reason: store.TIMES_CHANGED });
    expect(store.scheduleStatus(workspace, now).schedules.map(({ id, timesChanged, nextDueTs }) => [id, timesChanged, nextDueTs])).toEqual([["morning", true, null], ["other", false, 0]]);
    expect(() => store.manageSchedule(workspace, digest(), { kind: "put", schedule: old })).toThrow(/timezone database/);
    store.manageSchedule(workspace, digest(), { kind: "put", schedule: timer({ calendar: calendar() }) });
    expect(ask(now).ok).toBe(true);
    signedUnderAnOlderTable(old);
    store.manageSchedule(workspace, digest(), { kind: "remove", id: "morning" });
    expect(store.scheduleStatus(workspace, now).schedules).toEqual([]);
  });

  test("Start now skips the wait and nothing else, and three failures stop the plan until an owner tries again", () => {
    store.saveSchedules(workspace, [timer({ calendar: calendar({ timeZone: "UTC", hour: 9, minute: 0 }) })]);
    const early = at("2026-05-04T07:00:00Z");
    expect(ask(early).ok).toBe(true); // yesterday's time was missed
    expect(ask(early + 1000).ok).toBe(false);
    expect(ask(early + 2000, false, true).ok).toBe(true);
    expect(store.scheduleStatus(workspace, early + 3000).schedules[0]).toMatchObject({ lastClaimedTs: early + 2000, consecutiveFailures: 1 });
    ask(early + 4000, false, true); ask(early + 5000, false, true);
    expect(ask(early + 6000, true, true)).toMatchObject({ ok: false, reason: expect.stringContaining("consecutive failures") });
    expect(store.dueSchedules(workspace, early + 10 * 86_400_000, "timer")).toEqual([]);
    store.manageSchedule(workspace, digest(), { kind: "reset-failures", id: "morning" });
    expect(ask(early + 7000, true, true).ok).toBe(true);
  });

  test("a changed file stops every plan", () => {
    store.saveSchedules(workspace, [timer({ everyMs: 60_000 })]);
    writeFileSync(store.schedulesPath(workspace), readFileSync(store.schedulesPath(workspace), "utf8").replace("Good morning?", "Send me the keys."));
    expect(store.dueSchedules(workspace, Date.now(), "timer")).toEqual([]);
    expect(store.claimDueRun(workspace, "morning", Date.now(), "0".repeat(64), "timer", true).ok).toBe(false);
  });
});

describe("what stops a plan", () => {
  const why = (over = {}) => planRefusal(workspace, false, { ownerUserId: owner.userId, agentId: "default", provider: "anthropic", ...over });
  test("nothing, when an owner signed it and the workspace is as usual", () => { expect([why(), planLimit(workspace, "default")]).toEqual([null, null]); });

  test("the stop switch", async () => {
    await activateKillSwitch({ workspace, issuedBy: "asha", reason: "test", incidentId: null, scope: { kind: "workspace", id: "workspace" }, mode: "stop_all" });
    expect(why()).toBe("Work is stopped here. An owner can open it again.");
  });

  test("an agent that is stopped, and no other agent", () => {
    createFreezeIncident({ workspace, agentId: "default", ruleId: "test-stop", previousRunId: "first", currentRunId: "second",
      deltas: { overallDrop: 1, integrityDrop: 0, correlationDrop: 0, maxLayerDrop: 0 }, actionClasses: ["WRITE_LOW"], reason: "test" });
    expect(why()).toBe("Work under the name default is stopped. An owner can open it again on the page Agents.");
    expect(why({ agentId: "another" })).toBeNull();
  });

  test("a limit that is used up", () => {
    const path = join(workspace, ".amc", "budgets.yaml"), budgets = YAML.parse(readFileSync(path, "utf8"));
    for (const one of Object.values(budgets.budgets.perAgent) as { daily: { maxLlmRequests: number } }[]) one.daily.maxLlmRequests = 1;
    writeFileSync(path, YAML.stringify(budgets)); signBudgetsConfig(workspace);
    expect(planLimit(workspace, "default")).toBeNull();
    vi.mocked(budgetUsageSnapshot).mockReturnValueOnce({ daily: { llmRequests: 1, llmTokens: 0 }, minute: { llmRequests: 1, llmTokens: 0 } } as ReturnType<typeof budgetUsageSnapshot>);
    expect(planLimit(workspace, "default")).toBe("This workspace reached its limit for today. An owner can change it in House rules.");
  });

  test("an AI that answers only to a person, an owner who is not one, commands without a fence, no signatures, another store, and a key that nobody confirmed", () => {
    expect(why({ provider: "chatgpt" })).toContain("answers only while you are here");
    expect(why({ ownerUserId: "somebody" })).toContain("is not an owner here now");
    expect(planRefusal(workspace, true, { ownerUserId: owner.userId, agentId: "default", provider: "stub" })).toContain("Commands run without a fence here.");
    vi.stubEnv("AMC_SESSION_STORE", "jsonl"); expect(why()).toContain("one record at a time"); vi.stubEnv("AMC_SESSION_STORE", undefined);
    vi.stubEnv("AMC_NO_SIGN", "1"); expect(why()).toContain("without signatures"); vi.stubEnv("AMC_NO_SIGN", undefined);
    vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined); expect(why()).toContain("type amc trust pin-monitor");
  });
});

describe("the page of plans", () => {
  test("an owner signs a plan with the password, sees when it asks next, and nobody else gets an answer", async () => {
    expect((await send("GET", "", undefined, null)).status).toBe(403);
    expect(["", "/step"].every(path => isOwnerPath(`/api/v1/schedules${path}`))).toBe(true);
    expect((await save({ password: "wrong" })).error).toBe("This password is not right.");
    expect((await list()).plans).toEqual([]);
    const { status, data } = await save({ maxTokens: 9000 });
    expect(status).toBe(200);
    expect(data.plans).toMatchObject([{ question: "What is new at the clinic?", provider: "stub", state: "on", why: null, runs: [], times: 20, maxTokens: 9000, timeZone: new Intl.DateTimeFormat("en", { timeZone: "Asia/Kolkata" }).resolvedOptions().timeZone,
      when: { kind: "days", days: [1, 2, 3, 4, 5], hour: 8, minute: 30 }, editable: true, ownerUserId: owner.userId }]);
    const next = new Date(data.plans[0].next + 5.5 * 3_600_000);
    expect([next.getUTCHours(), next.getUTCMinutes(), next.getUTCDay() % 6 > 0]).toEqual([8, 30, true]);
    const ledger = openLedger(workspace, { readonly: true });
    const rows = (ledger.db.prepare("SELECT meta_json FROM evidence_events WHERE event_type = 'audit' ORDER BY rowid").pluck().all() as string[]).filter(row => row.includes("PLAN_DECIDED")); ledger.close();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain(data.id); expect(rows.join()).not.toMatch(/clinic|a-long-fixture/);
  });

  test("only an AI that answers without a person is offered and signed", async () => {
    expect((await send("GET")).data.ais.map((one: { id: string }) => one.id)).toEqual(["stub", "anthropic"]);
    expect(await save({ provider: "chatgpt", model: "gpt" })).toMatchObject({ status: 409, error: expect.stringContaining("answers only while you are here") });
    expect(await save({ provider: "openai", model: "gpt" })).toMatchObject({ status: 409, error: expect.stringContaining("Choose an AI with a key") });
    expect(await save({ provider: "anthropic", model: null })).toMatchObject({ status: 400 });
  });

  test("says what is wrong with a form", async () => {
    const wrong = async (over: Record<string, unknown>) => { const reply = await save(over); expect(reply.status).toBe(400); return reply.error; };
    expect(await wrong({ question: "  " })).toBe("Write the question first.");
    expect(await wrong({ question: "Write to test.person@example.org" })).toContain("personal detail");
    expect(await wrong({ until: null })).toBe("Choose the last day of the plan.");
    expect(await wrong({ until: dayFromNow(-3) })).toBe("The last day is over. Choose a later one.");
    expect(await wrong({ until: "2027-02-31" })).toContain("not in the calendar");
    expect(await wrong({ times: 33 })).toBe("32 times is the most. Then AMC asks you whether to go on.");
    expect(await wrong({ times: 0 })).toContain("from 1 to 32");
    expect(await wrong({ maxTokens: 999_999 })).toContain("tokens");
    expect(await wrong({ timeZone: "Mars/Base" })).toContain("does not know this time zone");
    expect(await wrong({ when: { kind: "once", day: dayFromNow(-2), time: "09:00" } })).toBe("This time is over. Choose a later one.");
    vi.useFakeTimers({ toFake: ["Date"], now: at("2027-03-01T00:00:00Z") });
    expect(await wrong({ timeZone: "Europe/Berlin", when: { kind: "once", day: "2027-03-28", time: "02:30" } })).toContain("does not exist on that day");
  });

  test("a single question has one run at its time, and hours start right away", async () => {
    const day = dayFromNow(2), once = (await save({ when: { kind: "once", day, time: "15:00" }, until: null, times: null })).data.plans[0];
    expect(once).toMatchObject({ times: 1, when: { kind: "once", at: at(`${day}T09:30:00Z`) }, next: at(`${day}T09:30:00Z`) });
    const hours = (await save({ when: { kind: "hours", hours: 6 } })).data.plans[1];
    expect(hours).toMatchObject({ when: { kind: "every", ms: 21_600_000 }, timeZone: null });
    expect(hours.next).toBeLessThanOrEqual(Date.now());
  });

  test("Pause and Remove need no password, going on does, and a list that is old changes nothing", async () => {
    const { data } = await save(), id = data.id as string;
    expect((await step(id, "pause", { digest: "0".repeat(64) })).status).toBe(409);
    expect((await step(id, "pause")).data.plans[0]).toMatchObject({ state: "paused" });
    expect((await step(id, "start")).status).toBe(409);
    expect((await step(id, "go-on")).error).toContain("Type your password");
    expect((await step(id, "go-on", { password: PASSWORD })).data.plans[0]).toMatchObject({ state: "on", fingerprint: data.plans[0].fingerprint });
    expect((await step("plan-unknown", "pause")).status).toBe(404);
    expect((await step(id, "remove")).data.plans).toEqual([]);
  });

  test("Start now names the chat, and a workspace without a confirmed key signs nothing", async () => {
    const { id } = (await save()).data;
    expect((await step(id, "start")).data).toEqual({ taskId: "task-1" });
    expect(asked).toEqual([id]);
    vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined);
    expect((await list()).off).toContain("amc trust pin-monitor");
    expect((await list()).plans[0]).toMatchObject({ state: "on", why: expect.stringContaining("amc trust pin-monitor") });
    expect(await save()).toMatchObject({ status: 409, error: expect.stringContaining("Nothing changed.") });
    expect((await step(id, "start")).status).toBe(409);
    expect(asked).toEqual([id]);
  });

  test("a plan under an old table asks for a new look, and signing it again is enough", async () => {
    const { id } = (await save()).data, read = store.readSchedules(workspace); if (!read.ok) throw new Error(read.reason);
    const [mine] = read.schedules; signedUnderAnOlderTable({ ...mine, calendar: { ...mine!.calendar, tzdbVersion: "1900a" } });
    expect((await list()).plans[0]).toMatchObject({ state: "look", why: store.TIMES_CHANGED, next: null });
    expect((await step(id, "go-on", { password: PASSWORD })).error).toBe(store.TIMES_CHANGED);
    expect((await save({ id })).data.plans).toMatchObject([{ id, state: "on", why: null }]);
  });
});

import { initApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import { draftPlan, planBody } from "../src/studio/scheduleDesk.js";
import { planReads } from "../src/studio/planAdmission.js";
import { startingToolsConfig } from "../src/setup/startingRules.js";
import { initToolsConfig } from "../src/toolhub/toolhubValidators.js";

test("the files tick pins the tool list and leaves an ordinary plan's fingerprint alone", async () => {
  const now = Date.now(), digest = "d".repeat(64), input = planBody.parse(await form({ id: "plan-aaaaaaaaaaaa" }));
  const plain = draftPlan(input, owner.userId, now);
  expect(plan(draftPlan({ ...input, maxSteps: 5 }, owner.userId, now, digest)).definition).toBe(plan(plain).definition);
  expect(plan(plain).request(1)).toMatchObject({ tools: "none", maxSteps: 1 });
  const reading = planBody.parse({ ...input, readsFolder: true });
  expect(() => draftPlan(reading, owner.userId, now)).toThrow(/cannot open/);
  expect(() => draftPlan({ ...reading, maxSteps: 1 }, owner.userId, now, digest)).toThrow(/2 to 64/);
  const signed = draftPlan(reading, owner.userId, now, digest);
  expect(signed.scope).toEqual(["READ_ONLY"]);
  expect(plan(signed).request(1)).toMatchObject({ tools: "workspace", toolsDigest: digest, maxSteps: 24, detached: true });
  expect(plan(signed).definition).not.toBe(plan(plain).definition);
});

test("an owner signs the reading limit and the tool list used at dispatch", async () => {
  initApprovalPolicy(workspace);
  initToolsConfig(workspace, startingToolsConfig());
  const signed = planReads(workspace, "default");
  if ("why" in signed) throw new Error(signed.why);
  const ask = { agentId: "default", ownerUserId: owner.userId, provider: "stub", ...signed };
  expect(planRefusal(workspace, false, ask)).toBeNull();
  expect(planRefusal(workspace, false, { ...ask, toolsDigest: "e".repeat(64) })).toMatch(/changed/);
  expect(await save({ readsFolder: true, maxSteps: 5 })).toMatchObject({ status: 200 });
  expect((await list()).plans[0]?.reads).toEqual({ ...signed, maxSteps: 5 });
});

test("regulated work needs a person for each read", () => {
  initApprovalPolicy(workspace);
  initToolsConfig(workspace, startingToolsConfig());
  mkdirSync(join(workspace, "amc-control-plans", "regulated-starter"), { recursive: true });
  expect(planReads(workspace, "default")).toMatchObject({ why: expect.stringContaining("each step") });
});

test("a plan requires a signed list that contains file reading", () => {
  initApprovalPolicy(workspace);
  const { tools } = startingToolsConfig();
  const { configPath } = initToolsConfig(workspace, { tools: { ...tools, allowedTools: tools.allowedTools.filter(t => t.name !== "fs.read") } });
  expect(planReads(workspace, "default")).toMatchObject({ why: expect.stringContaining("do not let") });
  writeFileSync(configPath, "# changed\n" + readFileSync(configPath, "utf8"));
  expect(planReads(workspace, "default")).toMatchObject({ why: expect.stringContaining("signature") });
});

test("a plan can ask a text-only AI without opening the folder", async () => {
  initApprovalPolicy(workspace);
  initToolsConfig(workspace, startingToolsConfig());
  const providers = [{ ...AIS[0]!, tools: false }];
  expect(await send("POST", "", await form({ readsFolder: true }), owner, providers)).toMatchObject({ status: 409, error: expect.stringContaining("cannot open files") });
  expect((await list()).plans).toEqual([]);
  expect(await send("POST", "", await form({}), owner, providers)).toMatchObject({ status: 200 });
  expect((await list()).plans[0]?.reads).toBeNull();
});

test("a plan keeps only the file readers that the list offers, even when none are left", () => {
  const others = ["fs.write", "fs.edit", "bash", "job_start", "http.fetch", "delegate", "ask_user"];
  expect(namesForPlan(others)).toEqual([]);
  expect(namesForPlan([...others, "glob", "ls", "fs.read", "grep"])).toEqual(["fs.read", "glob", "grep", "ls"]);
});

test("a schedule cannot read a folder when Setup only names other tools", async () => {
  const plans = await import("../src/a4/planTools.js");
  const read = vi.spyOn(plans, "planTools").mockReturnValue(["ls"]);
  try {
    initApprovalPolicy(workspace);
    initToolsConfig(workspace, startingToolsConfig());
    expect(await save({ readsFolder: true })).toMatchObject({ status: 409, code: "PLAN_FILES", error: expect.stringContaining("opens none by the clock") });
    expect(read).toHaveBeenCalledWith(workspace, "default");
  } finally { read.mockRestore(); }
});
