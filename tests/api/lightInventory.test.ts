import { expect, it, vi } from "vitest";
import { buildFleetInventory, assembleFleetInventory } from "../../src/fleet/inventory.js";
import * as budgets from "../../src/budgets/nativeBudgetUsage.js";
import { removeWorkspace, runPlainStubSession, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";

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
