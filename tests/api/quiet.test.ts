import { ensureDefaultFleetAgent } from "../../src/fleet/registry.js";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { buildFleetInventory } from "../../src/fleet/inventory.js";
import { saveQuietRule } from "../../src/fleet/quiet.js";
import { removeWorkspace, runPlainStubSession, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";

let ws: string;
beforeEach(() => { ws = stubWorkspace("quiet-"); }, 120_000);
afterEach(() => { removeWorkspace(ws); });

it("needs a signed interval, computes elapsed hours at read time and ignores edited rules", async () => {
  await runPlainStubSession(ws, "one");
  const row = async (now?: number) => (await buildFleetInventory(ws, { light: true, now })).agents[0]!;
  expect((await row()).quiet).toBeNull();
  const last = (await row()).lastSeenTs!;
  await saveQuietRule(ws, "default", 1, "owner", () => true);
  expect((await row(last + 3599999)).quiet).toEqual({ everyHours: 1, lastRecordTs: last, overdueSinceTs: null });
  expect((await row(last + 3600001)).quiet?.overdueSinceTs).toBe(last + 3600000);
  writeFileSync(join(ws, ".amc", "quiet-default.json"), "{}");
  expect(await row()).toMatchObject({ quiet: null, quietKnown: false });
}, 60_000);

it("refuses a changed authority and supports removing the rule", async () => {
  await expect(saveQuietRule(ws, "default", 168, "owner", () => false)).rejects.toThrow();
  await saveQuietRule(ws, "default", 168, "owner", () => true);
  await saveQuietRule(ws, "default", null, "owner", () => true);
});

it("publishes one intact signed value when two owners change the same interval", async () => {
  ensureDefaultFleetAgent(ws);
  const writes = await Promise.allSettled([2, 3].map(hours => saveQuietRule(ws, "default", hours, "owner", () => true)));
  const accepted = writes.flatMap((result, i) => result.status === "fulfilled" ? [i + 2] : []);
  const row = (await buildFleetInventory(ws, { light: true })).agents[0]!;
  expect(row.quietKnown).toBe(true);
  expect(accepted).toContain(row.quiet?.everyHours);
  expect(row.quiet?.overdueSinceTs).toBeNull();
}, 60_000);
