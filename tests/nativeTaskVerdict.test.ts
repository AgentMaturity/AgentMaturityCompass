import { describe, expect, it, vi } from "vitest";
import type { AgentRunVerification } from "../src/agent/runReport.js";
import { nativeEvidenceVerdict, verificationNotice, verifyNativeTaskEvidence } from "../src/studio/nativeTaskVerdict.js";
import { nativeTaskSchemas } from "../src/studio/nativeTaskOpenapi.js";
import { renderTaskVerification } from "../src/console/assets/nativeTasksView.js";
import { monitorPinStep } from "../src/ledger/ledgerIssuanceVerdict.js";
import { DIFFERENT_RECORD, nativeFailureGuidance } from "../src/agent/nativeFailureGuidance.js";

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
    expect(nativeEvidenceVerdict(unanchored)).toMatchObject({ verification: "failed", scope: null, error: expect.stringMatching(/^NOT PINNED: .*Pin it: at a terminal, run amc trust pin-monitor/) });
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

  it("names a missing pin with both routes and the fingerprint, keeping its prefix, only when it is the sole reason", () => {
    const unpinned = { ...base, ok: false, trustRoot: { ...base.trustRoot, anchored: false, monitorAdmission: { status: "not-pinned" } } };
    const verdict = nativeEvidenceVerdict(unpinned);
    expect(verdict.verification).toBe("failed");
    expect(verdict.error).toMatch(/^NOT PINNED: /);
    expect(verdict.error).toContain(monitorPinStep("f".repeat(64)));
    expect(verdict.error).toContain("amc trust pin-monitor");
    expect(verdict.error).toContain("choose Verify evidence on the same task.");
    expect(verdict.error).not.toContain("Close and verify");
    expect(verdict.error).toContain("AMC_EXPECTED_MONITOR_FINGERPRINT");
    expect(verdict.error).toContain("f".repeat(64));
    // Studio copies its environment when it starts, so the unattended route there needs a restart.
    expect(verdict.error).toContain("Studio reads AMC_EXPECTED_MONITOR_FINGERPRINT when it starts: set it, then amc down and amc up.");
    // No fingerprint in the report: the step still names both routes.
    expect(nativeEvidenceVerdict({ ...unpinned, trustRoot: { ...unpinned.trustRoot, monitorFingerprint: null, expectedFingerprint: null } }).error).toContain(monitorPinStep(null));
    // A missing pin beside another finding is not shown as only waiting for the pin.
    for (const other of [{ erasedReferences: [{}] }, { restoredAfterErasure: [{}] }, { unanchoredErasureRecords: [{}] }, { trustRoot: { ...unpinned.trustRoot, anchored: true } }]) {
      const mixed = nativeEvidenceVerdict({ ...unpinned, ...other });
      expect(mixed.verification, JSON.stringify(other)).toBe("failed");
      expect(mixed.error, JSON.stringify(other)).not.toMatch(/^NOT PINNED:/);
    }
  });

  it("an expected fingerprint the key does not match is UNTRUSTED with the mismatch named, never NOT PINNED", () => {
    const unpinned = { ...base, ok: false, trustRoot: { ...base.trustRoot, anchored: false, expectedFingerprint: null, monitorAdmission: { status: "not-pinned" } } };
    expect(nativeEvidenceVerdict(unpinned).error).toMatch(/^NOT PINNED: /);
    for (const verdict of [nativeEvidenceVerdict(unpinned, true), nativeEvidenceVerdict({ ...unpinned, trustRoot: { ...unpinned.trustRoot, expectedFingerprint: "e".repeat(64) } })]) {
      expect(verdict.verification).toBe("failed");
      expect(verdict.error).toMatch(/^UNTRUSTED: /);
      expect(verdict.error).toContain("does not match");
    }
  });

  it("names unevaluated payloads as NOT EVALUATED with the step that clears it, never a pass (M2-3)", () => {
    const locked = { ...base, ok: false, payloadsNotEvaluated: ["Event e1 payload not evaluated: x", "Event e2 payload not evaluated: x"] };
    const verdict = nativeEvidenceVerdict(locked);
    expect(verdict.verification).toBe("failed");
    expect(verdict.error).toBe("NOT EVALUATED: 2 payload(s) of this session could not be read because the vault holding their key is locked, so this run is not verified. "
      + "Next step: give Studio the vault passphrase (AMC_VAULT_PASSPHRASE or AMC_VAULT_PASSPHRASE_FILE in its environment) so it can open that key, then choose Verify evidence on the same task. No verified result is claimed.");
  });

  it("the console shows not pinned and not evaluated in their own words with the next step, never as a pass or as tamper", () => {
    const unpinned = nativeEvidenceVerdict({ ...base, ok: false, trustRoot: { ...base.trustRoot, anchored: false, monitorAdmission: { status: "not-pinned" } } });
    const pinned = renderTaskVerification({ agentId: "a", ...unpinned });
    expect(pinned).toContain("<strong>Recorded, not yet verified</strong>");
    expect(pinned).toContain("run amc trust pin-monitor");
    expect(pinned).toContain("AMC_EXPECTED_MONITOR_FINGERPRINT");
    expect(pinned).not.toContain("status-bad");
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
    const trust = { mode: "pinned", explicitPins: [] } as never;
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

it("withdraws the pin instruction on cleanup failure even at the exact authenticated head", () => {
  const verified = { verification: "failed" as const, pinOnlyMessage: "NOT PINNED: test pin instruction",
    verificationStoreHead: "head", error: null };
  expect(verificationNotice(verified, "head").verificationReason).toBe("MONITOR_PIN_REQUIRED");
  for (const extra of [{ error: "The runtime's lease could not be revoked." }, { projectionError: "History is unavailable." },
    { changedSince: 0 }, { error: "Lease failed.", projectionError: "History is unavailable." }]) {
    const notice = verificationNotice({ ...verified, ...extra }, "head");
    expect(notice.verificationReason).toBeUndefined();
    expect(notice.error).not.toContain("pin instruction");
    expect(notice.error).toMatch(/verify/i);
    for (const message of [extra.error, extra.projectionError]) if (message) expect(notice.error).toContain(message);
  }
});

it("names an older copy of the record only while the page shows exactly that record", () => {
  const { summary, nextAction } = nativeFailureGuidance("AMC_AGENT_RULES_REFUSED"), error = `${summary} ${nextAction} More.`;
  const state = { verification: "not-verified" as const, error, projection: { differentRecord: true, storeHeadEventHash: "head" } as never };
  expect(verificationNotice(state, "head")).toEqual({ error: `${DIFFERENT_RECORD} More.` });
  expect(verificationNotice(state, "newer head")).toEqual({ error });
  expect(verificationNotice({ ...state, changedSince: 0 }, "head")).toEqual({ error });
  expect(verificationNotice({ ...state, projection: { storeHeadEventHash: "head" } as never }, "head")).toEqual({ error });
  expect(verificationNotice({ ...state, projectionError: "History is unavailable." }, "head")).toEqual({ error: "History is unavailable." });
});
