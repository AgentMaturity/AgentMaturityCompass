import * as online from "../src/eval/onlineProjectionSchedule.js";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { allPlans, STUDIO_PLANS } from "../src/autonomy/allPlans.js";
import { onlineStateIds, onlineStatePath, withOnlineStateLock } from "../src/eval/onlineStateFiles.js";
import { at } from "./settings/home.js";
import { ownWorkspace } from "./settings/workspace.js";

ownWorkspace();

test("a pause reaches each signed scheduler and removes its next run", async () => {
  for (const plan of Object.values(STUDIO_PLANS)) {
    const check = vi.fn();
    await plan.set(at.project, false, check);
    expect(check).toHaveBeenCalled();
  }
  const rows = allPlans(at.project).studio;
  expect(rows.map(row => row.id)).toEqual(["forecast", "prompt", "assurance", "audit", "value"]);
  expect(rows.every(row => row.state === "paused" && row.next === null)).toBe(true);
  writeFileSync(STUDIO_PLANS.audit.signed(at.project).path!, "broken");
  expect(allPlans(at.project).studio.find(row => row.id === "audit")?.state).toBe("damaged");
});

test("only saved schedules appear and an unreadable one stays visible as damaged", async () => {
  const id = "a".repeat(64);
  expect(onlineStateIds(at.project, "schedule")).toEqual([]);
  expect(() => onlineStatePath("job", "../bad")).toThrow();
  await withOnlineStateLock(at.project, "schedule", id, async () => {
    writeFileSync(join(at.project, onlineStatePath("schedule", id)), "{");
    writeFileSync(join(at.project, ".amc/eval/online-schedules/unrelated.json"), "{}");
  });
  expect(allPlans(at.project).online).toEqual([{ id, last: null, next: null, words: "", result: null, state: "damaged" }]);
  expect(onlineStateIds(at.project, "job")).toEqual([]);
});

test("the overview distinguishes running, paused and exhausted online schedules", () => {
  vi.spyOn(online, "listOnlineSchedules").mockReturnValue([
    { id: "one", state: "running", nextMs: 200, lastMs: 100 },
    { id: "two", state: "paused", nextMs: null, lastMs: null },
    { id: "three", state: "retry-exhausted", nextMs: null, lastMs: 70 },
  ]);
  expect(allPlans(at.project).online).toMatchObject([
    { state: "on", next: 200, last: 100 }, { state: "paused" }, { state: "over", words: expect.stringContaining("no result") }
  ]);
});

test("a file where the evaluation directory belongs is a read error", () => {
  writeFileSync(join(at.project, "bad"), "file");
  expect(() => onlineStateIds(join(at.project, "bad"), "job")).toThrow(/ENOTDIR/);
});
