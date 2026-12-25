import { ensureDefaultFleetAgent } from "../../src/fleet/registry.js";
import { expect, it, vi } from "vitest";
import { buildFleetInventory, assembleFleetInventory } from "../../src/fleet/inventory.js";
import * as budgets from "../../src/budgets/nativeBudgetUsage.js";
import { removeWorkspace, runPlainStubSession, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";
import { a4Workspace, A4Project } from "../a4/a4Harness.js";

it("says which agent is still being made, and does not guess when it cannot read the projects", async () => {
  const { workspace, owner } = a4Workspace({ solo: true });
  ensureDefaultFleetAgent(workspace);
  const making = async () => (await buildFleetInventory(workspace, { light: true })).agents.map(row => row.making);
  expect(await making()).toEqual([false]);
  await A4Project.create(workspace, owner, "Visit helper", "default");
  expect(await making()).toEqual([true]);
  const unread = assembleFleetInventory({ now: 1, costWindow: { since: 0, until: 1 }, registered: [{ id: "one" }], events: null, hooks: [],
    budgetFor: () => null, freezeFor: () => null, costs: null, making: null });
  expect(unread.agents[0]!.making).toBeNull();
}, 60_000);

it("shares verified limits, job and last model with full inventory and refreshes after a write", async () => {
  const ws = stubWorkspace("light-");
  try {
    await runPlainStubSession(ws, "one");
    const read = vi.spyOn(budgets, "readBudgetEvents");
    const light = () => buildFleetInventory(ws, { light: true });
    const first = (await light()).agents[0]!;
    expect(first).toMatchObject({ agentId: "default", lastModel: "amc-stub-1", limit: { ok: true }, cost: null });
    await light();
    expect(read).toHaveBeenCalledTimes(1);
    const full = (await buildFleetInventory(ws)).agents[0]!;
    expect({ ...full, cost: null }).toEqual(first);
    await runPlainStubSession(ws, "two");
    expect((await light()).agents[0]!.lastSeenTs).toBeGreaterThan(first.lastSeenTs!);
  } finally { vi.restoreAllMocks(); removeWorkspace(ws); }
}, 60_000);

it("keeps the first job, counts watched runs once and does not invent a job", () => {
  const inventory = assembleFleetInventory({ now: 100, costWindow: { since: 0, until: 100 },
    registered: [{ id: "alpha", role: "writer", domain: "letters", primaryTasks: ["write", "edit"] }],
    events: [1, 2].map(ts => ({ ts, runtime: "unknown" as const, session_id: "one", event_type: "audit" as const,
      meta_json: JSON.stringify({ agentId: "beta", registration: { claudeCodeVersion: "1" } }) })),
    hooks: [], budgetFor: () => null, freezeFor: () => null, costs: null });
  expect(inventory.agents[0]).toMatchObject({ role: "writer", domain: "letters", primaryTask: "write" });
  expect(inventory.unregistered[0]).toMatchObject({ role: null, domain: null, primaryTask: null, watchedRuns: 1 });
});

it("withholds quiet and limit conclusions when the signed history cannot be checked", async () => {
  const ws = stubWorkspace("quiet-integrity-");
  ensureDefaultFleetAgent(ws);
  try {
    const { join } = await import("node:path");
    const { default: Database } = await import("better-sqlite3");
    const { saveQuietRule } = await import("../../src/fleet/quiet.js");
    await runPlainStubSession(ws, "one");
    await saveQuietRule(ws, "default", 1, "owner", () => true);
    const first = await buildFleetInventory(ws, { light: true });
    const now = first.generatedTs + 7_200_000;
    const db = new Database(join(ws, ".amc", "evidence.sqlite"));
    try {
      for (const name of ["protect_evidence_immutable", "no_update_evidence"]) db.exec("DROP TRIGGER IF EXISTS " + name);
      db.exec("UPDATE evidence_events SET writer_sig = 'broken' WHERE event_type='request/header'");
    } finally { db.close(); }
    for (const light of [true, false]) {
      const inventory = await buildFleetInventory(ws, { light, now });
      expect(inventory.lastSeenKnown).toBe(false);
      expect(inventory.agents[0]).toMatchObject({ lastSeenTs: null, limit: null, quiet: { overdueSinceTs: null } });
    }
  } finally { removeWorkspace(ws); }
}, 120_000);
