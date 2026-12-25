import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * diagnosticObservabilityEvidence: no evidence without a metric claim; the row check stays closed unless the whole
 * ledger verified; it then requires the recomputed hash and either the delegated authority or a legacy row key; an
 * unavailable signing authority keeps it closed.
 */
const k = vi.hoisted(() => ({
  hasClaim: vi.fn((event: { metric?: boolean }) => event.metric === true),
  boundProviderKey: vi.fn((..._args: unknown[]): unknown => null),
  authority: vi.fn((_events: unknown[]): string[] => []),
  createVerifier: vi.fn(),
  legacyKeys: vi.fn((..._args: unknown[]) => ["legacy-pem"]),
  recompute: vi.fn((_w: string, event: { event_hash: string }, _errors: string[]) => event.event_hash),
  verifyAny: vi.fn((..._args: unknown[]) => true),
}));
vi.mock("../src/score/observabilityMetricProof.js", () => ({ hasObservabilityMetricClaim: k.hasClaim }));
vi.mock("../src/keys/keyset.js", () => ({ boundProviderKey: k.boundProviderKey }));
vi.mock("../src/keys/operationalLedgerReader.js", () => ({ createOperationalEvidenceVerifier: k.createVerifier, legacyLedgerRowKeys: k.legacyKeys }));
vi.mock("../src/ledger/encryption/ledgerCipher.js", () => ({ recomputeEventHash: k.recompute }));
vi.mock("../src/crypto/keys.js", () => ({ verifyHexDigestAny: k.verifyAny }));

const { diagnosticObservabilityEvidence } = await import("../src/diagnostic/metricValidationEvidence.js");
const { createWriterSignatureVerifier } = await import("../src/diagnostic/writerSignature.js");

type Window = Parameters<typeof diagnosticObservabilityEvidence>[0];
const ledger = { name: "ledger" } as unknown as Parameters<typeof createWriterSignatureVerifier>[1];
const reader = () => ({ trusted: true }) as unknown as ReturnType<Window["reader"]>;
const row = { metric: true, event_hash: "h1", writer_sig: "sig1" };
const events = [{ metric: false }, row] as unknown as Window["events"];
const evidence = (verifiedLedger: boolean, list = events) => {
  let verifier: ReturnType<typeof createWriterSignatureVerifier> | undefined;
  return diagnosticObservabilityEvidence({ events: list, reader, verifiedLedger, verifyStoredRow: event =>
    (verifier ??= createWriterSignatureVerifier("/ws", ledger, false))(event) === "verified" })!;
};
const check = (verifiedLedger = true) => evidence(verifiedLedger).verifyRow(row as never);

beforeEach(() => {
  for (const fn of Object.values(k)) fn.mockClear();
  k.boundProviderKey.mockReturnValue(null);
  k.createVerifier.mockReset().mockImplementation(() => k.authority);
  k.authority.mockReset().mockReturnValue([]);
  k.recompute.mockImplementation((_w, event) => event.event_hash);
  k.verifyAny.mockReturnValue(true);
});

describe("diagnosticObservabilityEvidence", () => {
  it("returns nothing when no event carries a metric claim", () => {
    expect(evidence(true, [{ metric: false }] as unknown as Window["events"])).toBeUndefined();
    expect(k.boundProviderKey).not.toHaveBeenCalled();
  });

  it("keeps the row check closed when the ledger was not verified", () => {
    const result = evidence(false);
    expect(result.events).toBe(events);
    expect(result.reader).toBe(reader);
    expect(result.verifyRow(row as never)).toBe(false);
    expect(k.boundProviderKey).not.toHaveBeenCalled();
    expect(k.recompute).not.toHaveBeenCalled();
  });

  it("verifies a row with a legacy row key when no provider key is bound", () => {
    expect(check()).toBe(true);
    expect(k.boundProviderKey).toHaveBeenCalledWith("/ws", "ledger-row");
    expect(k.createVerifier).not.toHaveBeenCalled();
    expect(k.legacyKeys).toHaveBeenCalledWith("/ws");
    expect(k.verifyAny).toHaveBeenCalledWith("h1", "sig1", ["legacy-pem"]);
  });

  it("refuses a row whose legacy signature does not verify", () => {
    k.verifyAny.mockReturnValue(false);
    expect(check()).toBe(false);
  });

  it("verifies a row against the delegated authority when a provider key is bound", () => {
    k.boundProviderKey.mockReturnValue({ provider: "vault" });
    expect(check()).toBe(true);
    expect(k.createVerifier).toHaveBeenCalledWith("/ws", { ledger });
    expect(k.authority).toHaveBeenCalledWith([row]);
    expect(k.legacyKeys).not.toHaveBeenCalled();
    expect(k.verifyAny).not.toHaveBeenCalled();
  });

  it("refuses a row the delegated authority rejects", () => {
    k.boundProviderKey.mockReturnValue({ provider: "vault" });
    k.authority.mockReturnValue(["row signature does not verify"]);
    expect(check()).toBe(false);
  });

  it("refuses a row whose recomputed hash differs", () => {
    k.recompute.mockReturnValue("other");
    expect(check()).toBe(false);
    expect(k.verifyAny).not.toHaveBeenCalled();
  });

  it("refuses a row whose hash recomputation reported errors", () => {
    k.recompute.mockImplementation((_w, event, errors) => { errors.push("cannot decrypt"); return event.event_hash; });
    expect(check()).toBe(false);
    expect(k.verifyAny).not.toHaveBeenCalled();
  });

  it("keeps the gate closed when the signing authority is unavailable", () => {
    k.boundProviderKey.mockImplementation(() => { throw new Error("keyset unreadable"); });
    expect(check()).toBe(false);
    expect(k.recompute).not.toHaveBeenCalled();
  });
});
