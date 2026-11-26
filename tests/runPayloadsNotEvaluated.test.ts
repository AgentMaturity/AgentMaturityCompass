import { describe, expect, it } from "vitest";
import { renderVerifyReport, runPasses, type AgentRunVerification } from "../src/agent/runReport.js";
import { agentRunExitCode } from "../src/cli-trust-flags.js";
import type { TrustContext } from "../src/trust/index.js";

/** M2-3: a run whose payloads the verifier could not evaluate (a locked vault) is never a pass, on the single-run path too. */
const trust = { allowUnanchored: false } as TrustContext;
const intact = { integrityOk: true, anchoredOk: true, scope: "complete-ledger", erasureFinding: false };
const report = (payloadsNotEvaluated?: string[]): AgentRunVerification => ({
  sessionId: "s1", ok: runPasses({ ...intact, payloadsNotEvaluated: payloadsNotEvaluated ?? [] }), prefixVerified: false, integrityOk: true,
  ledgerOk: true, ledgerErrors: [], sessionChainErrors: [], unsignedRowIds: [], requests: [], scope: "complete-ledger", unfinalizedSessions: [],
  trustRoot: { anchored: true, monitorFingerprint: "f".repeat(64), expectedFingerprint: "f".repeat(64) },
  ...(payloadsNotEvaluated ? { payloadsNotEvaluated } : {})
}) as AgentRunVerification;

describe("unevaluated payloads are never a pass", () => {
  it("runPasses is false while any payload was not evaluated, and true once all were", () => {
    expect(runPasses({ ...intact, payloadsNotEvaluated: ["Event e1 payload not evaluated: the ledger key is out of reach"] })).toBe(false);
    expect(runPasses({ ...intact, payloadsNotEvaluated: [] })).toBe(true);
  });

  it("agent-loop verify reads NOT EVALUATED and exits 3; the same run with every payload evaluated passes with 0", () => {
    const locked = report(["Event e1 payload not evaluated: the ledger key is out of reach"]);
    expect(locked.ok).toBe(false);
    expect(renderVerifyReport(locked).split("\n")[0]).toBe("session s1: NOT EVALUATED: 1 payload(s) could not be read (the vault holding their key is locked), so the run is not verified");
    expect(agentRunExitCode(locked, trust)).toBe(3);
    const open = report();
    expect(open.ok).toBe(true);
    expect(renderVerifyReport(open).split("\n")[0]).toBe("session s1: VERIFIED");
    expect(agentRunExitCode(open, trust)).toBe(0);
  });

  it("a run that fails anyway stays exit 1, not 3", () => {
    expect(agentRunExitCode({ ...report(["Event e1 payload not evaluated: x"]), integrityOk: false }, trust)).toBe(1);
  });
});
