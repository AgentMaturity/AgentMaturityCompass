import { expect, test } from "vitest";
import { evaluateGate } from "../../src/diagnostic/gates.js";
import { deterministicSeed } from "../../src/experiments/stats.js";
import type { Gate } from "../../src/types.js";
import { sampleEvent } from "./sampleEvent.js";

test("permutation and self-reported padding cannot change the observed count boundary", () => {
  for (let i = 0; i < 80; i++) {
    const count = 1 + deterministicSeed(["gate", i]) % 32;
    const gate: Gate = { level: 2, requiredEvidenceTypes: ["stdout"], minEvents: count, minSessions: 1, minDistinctDays: 1,
      mustInclude: {}, mustNotInclude: {} };
    const events = Array.from({ length: count }, (_, j) => ({ ...sampleEvent(j), meta: {}, text: "fixture", trustTier: "OBSERVED" as const }));
    expect(evaluateGate(gate, events).pass).toBe(true);
    expect(evaluateGate(gate, [...events].reverse()).pass).toBe(true);
    expect(evaluateGate(gate, [{ ...events[0]!, trustTier: "SELF_REPORTED" }, ...events.slice(1)]).pass).toBe(false);
  }
});
