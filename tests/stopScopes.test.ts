/** The wide stop: AMC signs no stop that stops nothing, tells no forged history, and keeps reasons readable. */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { stopReason } from "../src/api/stopInput.js";
import { killSwitchDenial, killSwitchFrozenClasses, killSwitchStatus } from "../src/runtime/killSwitch.js";
import { freezeFixture } from "./helpers/freezePublicationFixture.js";
import { callStops as call, killPath } from "./helpers/stopRoutes.js";

test("a stop that no action can match is refused and nothing is stored", async () => {
  const f = freezeFixture();
  for (const [kind, id, mode] of [["tool_class", "write_high", "stop_all"], ["tool_class", "WRITE", "stop_all"], ["tool_class", "READ_ONLY", "stop_new_effects"]]) {
    const answer = await call(f.workspace, "POST", killPath, { scope: { kind, id }, mode, reason: "check" });
    expect(answer, `${kind} ${id}`).toMatchObject({ status: 400, json: { code: "KILL_INVALID" } });
  }
  expect(killSwitchStatus(f.workspace)).toMatchObject({ active: false, kills: [] });
  for (const [kind, id] of [["tool_class", "WRITE_HIGH"], ["tool_class", "READ_ONLY"]])
    expect((await call(f.workspace, "POST", killPath, { scope: { kind, id }, mode: "stop_all", reason: "check" })).status).toBe(201);
}, 60_000);

test("a stop holds an agent and an AI company under every spelling of the name", async () => {
  const f = freezeFixture();
  const agent = (agentId: string): string | null => killSwitchDenial(f.workspace, { kind: "tool", agentId, actionClass: "WRITE_LOW" });
  const model = (providerId: string): string | null => killSwitchDenial(f.workspace, { kind: "model", agentId: "other", providerId });
  for (const [kind, id] of [["agent", "Default"], ["agent", "night-report"], ["provider", "OpenAI"], ["provider", "our-gateway"]])
    expect((await call(f.workspace, "POST", killPath, { scope: { kind, id }, mode: "stop_all", reason: "check" })).status).toBe(201);
  for (const name of ["default", "Default", "Night Report", "night-report"]) expect(agent(name), name).toContain("kill_switch_active");
  for (const name of ["openai", "OpenAI", "Our-Gateway"]) expect(model(name), name).toContain("kill_switch_active");
  expect(killSwitchFrozenClasses(f.workspace, "default", ["WRITE_LOW"]).classes).toEqual(["WRITE_LOW"]);
  expect([agent("day-report"), agent("::"), model("anthropic")]).toEqual([null, null, null]);
}, 60_000);

test("a folder of stops that cannot be read counts as a stop, never as a calm answer", async () => {
  const f = freezeFixture(), dir = join(f.workspace, ".amc", "runtime");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "kill-switch"), "not a folder");
  expect((await call(f.workspace, "GET", killPath, undefined)).json.data).toMatchObject({ active: true, kills: [], unverifiable: [expect.any(String)] });
  expect(killSwitchDenial(f.workspace, { kind: "tool", agentId: "default", actionClass: "READ_ONLY" })).toContain("unverifiable");
}, 60_000);

test("a planted copy without a signature never enters the history of ended stops", async () => {
  const f = freezeFixture();
  const stop = (await call(f.workspace, "POST", killPath, { mode: "stop_all", reason: "check", incidentId: "report" })).json.data;
  expect((await call(f.workspace, "POST", killPath + "/release", { killId: stop.killId, incidentId: "report", reason: "ready" })).status).toBe(201);
  const dir = join(f.workspace, ".amc", "runtime", "kill-switch");
  const file = readdirSync(dir).find(name => name === `${stop.killId}.json`)!;
  writeFileSync(join(dir, "copy.json"), JSON.stringify({ ...JSON.parse(readFileSync(join(dir, file), "utf8")), issuedBy: "Meera", reason: "forged", signature: "unsigned" }));
  const past = await call(f.workspace, "GET", killPath + "?ended=20", undefined);
  expect(past.json.data.ended).toMatchObject([{ killId: stop.killId, issuedBy: "ann", reason: "check" }]);
}, 60_000);

test("a reason needs something to read and may not turn the text around", () => {
  for (const reason of ["\u200b", "\u2060 \u3164", "one\u2028two", "one\u2029two", "safe\u202egnihton", "\u2067x\u2069", "bad \ud800"]) {
    expect(stopReason.safeParse(reason).success, JSON.stringify(reason)).toBe(false);
  }
  for (const reason of ["wrong file", "إيقاف الوكيل", "می‌خواهم", "काम रोका", "👩‍👧 family tool", "费用不对"]) {
    expect(stopReason.safeParse(reason).success, reason).toBe(true);
  }
});
