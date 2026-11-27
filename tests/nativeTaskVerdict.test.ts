import { describe, expect, it, vi } from "vitest";
import type { AgentRunVerification } from "../src/agent/runReport.js";
import { nativeEvidenceVerdict, verifyNativeTaskEvidence } from "../src/studio/nativeTaskVerdict.js";
import { nativeTaskSchemas } from "../src/studio/nativeTaskOpenapi.js";
import { renderTaskVerification } from "../src/console/assets/nativeTasksView.js";

// Studio's native-task verify (P0-14): the only caller that enables the live scope, and fail-closed on every branch.
const base: AgentRunVerification = {
  sessionId: "s1", ok: true, prefixVerified: false, integrityOk: true, ledgerOk: true, ledgerErrors: [], sessionChainErrors: [],
  unsignedRowIds: [], requests: [], scope: "complete-ledger", unfinalizedSessions: [], targetFinalized: true, intactUnlessUnfinalized: true,
  trustRoot: { anchored: true, monitorFingerprint: "f".repeat(64), expectedFingerprint: "f".repeat(64) }
};
const prefix: AgentRunVerification = { ...base, ok: false, prefixVerified: true, scope: "verified-prefix", unfinalizedSessions: ["gw-1"] };

describe("Studio native-task evidence verdict", () => {
  it("maps a complete anchored verification and a verified prefix to different states", () => {
    expect(nativeEvidenceVerdict(base)).toEqual({ verification: "externally-anchored", scope: { scope: "complete-ledger", unfinalizedSessions: [] }, error: null });
    expect(nativeEvidenceVerdict(prefix)).toEqual({ verification: "anchored-prefix", scope: { scope: "verified-prefix", unfinalizedSessions: ["gw-1"] }, error: null });
  });

  it("fails closed on an unanchored prefix, a failed prefix and every inconsistent or unexpected shape", () => {
    const unanchored = { ...prefix, prefixVerified: false, trustRoot: { ...base.trustRoot, anchored: false, monitorAdmission: { status: "not-pinned" } } };
    expect(nativeEvidenceVerdict(unanchored)).toMatchObject({ verification: "failed", scope: null, error: expect.stringMatching(/^NOT PINNED: .*Next step: run amc trust pin-monitor/) });
    const distrusted = { ...unanchored, trustRoot: { ...unanchored.trustRoot, monitorAdmission: { status: "distrusted", keyId: "k" } } };
    expect(nativeEvidenceVerdict(distrusted)).toMatchObject({ verification: "failed", error: expect.stringMatching(/^UNTRUSTED: .*\(distrusted k\)/) });
    expect(nativeEvidenceVerdict({ ...prefix, prefixVerified: false, integrityOk: false })).toMatchObject({ verification: "failed", scope: null });
    for (const odd of [
      null, undefined, "verified", 1, {}, [], { ...base, scope: undefined }, { ...base, scope: "whole-ledger" },
      { ...base, ok: "true" }, { ...base, prefixVerified: undefined }, { ...base, unfinalizedSessions: undefined },
      { ...base, unfinalizedSessions: ["gw-1"] }, { ...base, prefixVerified: true },
      { ...prefix, ok: true }, { ...prefix, unfinalizedSessions: [] }, { ...prefix, unfinalizedSessions: [1] }, { ...prefix, scope: "complete-ledger" }
    ]) {
      expect(nativeEvidenceVerdict(odd), JSON.stringify(odd)).toMatchObject({ verification: "failed", scope: null });
    }
  });

  it("names unevaluated payloads as NOT EVALUATED with the step that clears it, never a pass (M2-3)", () => {
    const locked = { ...base, ok: false, payloadsNotEvaluated: ["Event e1 payload not evaluated: x", "Event e2 payload not evaluated: x"] };
    const verdict = nativeEvidenceVerdict(locked);
    expect(verdict.verification).toBe("failed");
    expect(verdict.error).toBe("NOT EVALUATED: 2 payload(s) of this session could not be read because the vault holding their key is locked, so this run is not verified. "
      + "Next step: give Studio the vault passphrase (AMC_VAULT_PASSPHRASE or AMC_VAULT_PASSPHRASE_FILE in its environment) so it can open that key, then use Close and verify again. No verified result is claimed.");
  });

  it("the console shows not pinned and not evaluated in their own words with the next step, never as a pass or as tamper", () => {
    const unpinned = nativeEvidenceVerdict({ ...base, ok: false, trustRoot: { ...base.trustRoot, anchored: false, monitorAdmission: { status: "not-pinned" } } });
    const pinned = renderTaskVerification({ agentId: "a", verification: unpinned.verification, error: unpinned.error });
    expect(pinned).toContain("<strong>Not verified: the monitor key is not pinned</strong>");
    expect(pinned).toContain("Next step: run amc trust pin-monitor");
    expect(pinned).not.toContain("Evidence verification failed");
    const locked = nativeEvidenceVerdict({ ...base, ok: false, payloadsNotEvaluated: ["Event e1 payload not evaluated: x"] });
    expect(renderTaskVerification({ agentId: "a", verification: locked.verification, error: locked.error })).toContain("<strong>Not verified: some payloads could not be read</strong>");
    expect(renderTaskVerification({ agentId: "a", verification: "failed", error: "Cold native verification refused this evidence." })).toContain("<strong>Evidence verification failed</strong>");
  });

  it("names an intact but unfinalized target as not finalized, from the verifier's own read, and never verifies it (P0-57)", () => {
    const released = { ...base, ok: false, integrityOk: false, targetFinalized: false, intactUnlessUnfinalized: true,
      sessionChainErrors: ["Session s1 is not closed and sealed; a verified prefix needs a finalized target"] };
    expect(nativeEvidenceVerdict(released)).toMatchObject({ verification: "failed", scope: null, error: expect.stringContaining("not closed and sealed, so it is not finalized") });
    // Any other failure beside it stays an integrity refusal.
    expect(nativeEvidenceVerdict({ ...released, intactUnlessUnfinalized: false })).toMatchObject({ verification: "failed", error: expect.stringContaining("refused this evidence") });
  });

  it("is the only place the live scope is enabled, and a thrown verifier is failed, not verified", async () => {
    const verify = vi.fn(async () => prefix);
    const trust = { mode: "pinned" } as never;
    expect(await verifyNativeTaskEvidence("/w", "s1", trust, verify)).toMatchObject({ verification: "anchored-prefix" });
    expect(verify).toHaveBeenCalledWith("/w", "s1", trust, { allowLiveLegacySessions: true });
    const thrown = await verifyNativeTaskEvidence("/w", "s1", trust, async () => { throw new Error("unable to open database file"); });
    expect(thrown).toEqual({ verification: "failed", scope: null, error: "Cold native verification did not complete. No verified result is claimed." });
  });

  it("publishes no item cap the verdict does not enforce: every unfinalized session is listed", () => {
    const many = Array.from({ length: 100 }, (_, i) => `gw-${i}`);
    expect(nativeEvidenceVerdict({ ...prefix, unfinalizedSessions: many }).scope?.unfinalizedSessions).toHaveLength(100);
    const schema = (nativeTaskSchemas() as Record<string, { properties: Record<string, Record<string, unknown>> }>).NativeTaskVerificationScope;
    expect(schema.properties.unfinalizedSessions).not.toHaveProperty("maxItems");
  });
});
