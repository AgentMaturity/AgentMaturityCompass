import { afterEach, expect, test } from "vitest";
import { governanceFixture, cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { afterYesFor } from "../../src/approvals/afterYes.js";
import { createFreezeIncident } from "../../src/drift/freezeEngine.js";

afterEach(cleanupGovernanceFixtures);
test("a simulated call cannot promise execution, even if the action class can run", async () => {
  const { workspace } = governanceFixture();
  const forecast = await afterYesFor(workspace);
  const request = { agentId: "default", actionClass: "WRITE_HIGH", effectiveMode: "SIMULATE", intentId: "apr_write" } as const;
  expect(forecast(request)).toBe("simulated");
  expect(forecast({ ...request, intentId: "hook-example", effectiveMode: "EXECUTE" })).toBe("next_step");
  expect(forecast({ ...request, intentId: "intent_example" })).toBe("simulated");
  expect(forecast({ ...request, intentId: "unrelated" })).toBeUndefined();
});

test("a stop refuses a call in either mode, except a ToolHub simulation, which still runs", async () => {
  const { workspace } = governanceFixture();
  createFreezeIncident({ workspace, agentId: "default", ruleId: "test-stop", previousRunId: null, currentRunId: null, deltas: {}, actionClasses: ["WRITE_HIGH"], reason: "test" } as unknown as Parameters<typeof createFreezeIncident>[0]);
  const forecast = await afterYesFor(workspace);
  const request = { agentId: "default", actionClass: "WRITE_HIGH", effectiveMode: "SIMULATE", intentId: "intent_example" } as const;
  expect(forecast(request)).toBe("simulated");
  for (const call of [{ ...request, effectiveMode: "EXECUTE" }, { ...request, intentId: "hook-example" }, { ...request, intentId: "apr_write" }] as const)
    expect(forecast(call), call.intentId).toBe("refused");
  expect(forecast({ ...request, actionClass: "READ_ONLY" })).toBe("simulated");
});
