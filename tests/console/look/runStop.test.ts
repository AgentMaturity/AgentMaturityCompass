import { expect, test, vi } from "vitest";
import { states, checkPage } from "./pageStates.js";
import  { facts } from "../../../src/console/assets/run/stopFacts.js";
import { view, acts, stop } from "../../../src/console/assets/run/stop.js";

const kill = { scope: { kind: "workspace", id: "workspace" }, mode: "stop_all", issuedTs: 1234,
  signature: "signed", killId: "one", reason: "<b>why", issuedBy: "Kim" };
const on = { active: true, kills: [kill], unverifiable: 0 };
test("only a verified workspace stop can be reopened here", () => {
  for (const s of states()) checkPage(String(view(s)), acts);
  for (const scope of ["provider","agent","tool_class"]) {
    const state = { ...on, kills: [{ ...kill, scope: { kind: scope, id: "one" } }] };
    expect(facts(state).all).toHaveLength(0);
    expect(String(view({ ...states()[0], kill: state }))).not.toContain("Open work again");
  }
  const page = String(view({ ...states()[0], kill: on }));
  checkPage(page, acts);
  expect(page).toContain("Open work again");
  expect(page).toContain("&lt;b&gt;why");
  for (const k of [null, { ...on, kills: [] }, { ...on, unverifiable: 1 }, { ...on, active: false }])
    expect(String(view({ ...states()[0], kill: k }))).not.toContain("Open work again");
});
test("a lost reply is checked and never repeated, even when the stop took effect", async () => {
  const write = vi.fn().mockRejectedValue(new Error());
  const read = vi.fn().mockResolvedValue(on);
  expect((await stop("why", write, read)).kill).toEqual(on);
  expect(write).toHaveBeenCalledExactlyOnceWith("/api/v1/runtime/kill-switch", { scope: kill.scope, mode: kill.mode, reason: "why" });
  expect(read).toHaveBeenCalledTimes(1);
});
test("only a busy server gets one retry, then the exact stop must be found", async () => {
  const write = vi.fn().mockRejectedValueOnce({status:429}).mockResolvedValue({ok:true,data:kill});
  const wait = vi.fn();
  const result = await stop("why", write, async () => ({ ...on, kills: [{ ...kill, killId: "two" }] }), wait);
  expect(wait).toHaveBeenCalledWith(2000);
  expect(write).toHaveBeenCalledTimes(2);
  expect(result.message).toContain("could not confirm");
});
test("unknown status leaves a first stop available but prevents a blind repeat", async () => {
  const write = vi.fn().mockRejectedValue({ status: 503 });
  const result = await stop("why", write, async () => { throw new Error("offline"); });
  expect(write).toHaveBeenCalledTimes(1);
  expect(result.uncertain).toBe(true);
  expect(result.message).toContain("end the agents");
  const s = { ...states()[0], kill: null, inventory: null, projects: null };
  expect(String(view(s))).not.toMatch(/halt-now"[^>]*disabled/);
  expect(String(view({ ...s, ...result }))).toMatch(/halt-now"[^>]*disabled/);
  expect(facts({ ...on, kills: [{ ...kill, signature: "unsigned" }] }).known).toBe(false);
});
