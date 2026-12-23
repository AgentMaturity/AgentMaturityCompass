import { afterEach, expect, test } from "vitest";
import { governanceFixture, cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { afterYesFor } from "../../src/approvals/afterYes.js";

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
