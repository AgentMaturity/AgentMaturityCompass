import { beforeEach, describe, expect, it, vi } from "vitest";
import { sha256Hex } from "../src/utils/hash.js";
import { canonicalize } from "../src/utils/json.js";

/**
 * createDecisionPacket: the signed digest covers the captured payload, a run/policy/admission change before or after
 * signing refuses the export, and a signature that does not verify against the signer's key is refused.
 */
const d = vi.hoisted(() => ({
  decision: { result: { report: { id: "r1" }, status: "pass", reasons: [] as string[], decision: "ship" }, policy: { gate: 1 }, admission: { ok: true }, candidateConfigDigest: "c".repeat(64) },
  readExperimentDecision: vi.fn(),
  signWithPurposeKey: vi.fn(),
  verifyHexDigest: vi.fn((..._args: unknown[]) => true),
}));
vi.mock("../src/experiments/experimentRunner.js", () => ({ readExperimentDecision: d.readExperimentDecision }));
vi.mock("../src/keys/purposeProviders.js", () => ({ signWithPurposeKey: d.signWithPurposeKey }));
vi.mock("../src/crypto/keys.js", () => ({ verifyHexDigest: d.verifyHexDigest }));
vi.mock("../src/experiments/verifyDecisionPacket.js", () => ({
  decisionPayloadSchema: { parse: (value: unknown) => value },
  verifyDecisionPacket: vi.fn(),
}));

const { createDecisionPacket } = await import("../src/experiments/decisionPacket.js");

const input = { workspace: "/ws", agentId: "agent-1", experimentId: "exp-1", policyPath: "/policy.json" };
const signature = Buffer.from("signature-bytes");
const expectedPayload = {
  schema: "amc.experiment-decision/v1", algorithm: "paired-case-gate/v1", policy: { gate: 1 }, admission: { ok: true },
  candidateConfigDigest: "c".repeat(64), report: { id: "r1" }, status: "pass", reasons: [], decision: "ship",
};

beforeEach(() => {
  d.readExperimentDecision.mockReset().mockImplementation(() => structuredClone(d.decision));
  d.verifyHexDigest.mockReset().mockReturnValue(true);
  d.signWithPurposeKey.mockReset().mockImplementation(async (_w: string, _p: string, _m: Buffer, opts: { beforeSign: () => void }) => {
    opts.beforeSign();
    return { signature, publicKeyPem: "PEM" };
  });
});

describe("createDecisionPacket", () => {
  it("signs the digest of the captured payload with the artifact-seal key", async () => {
    const packet = await createDecisionPacket(input);
    const sha256 = sha256Hex(canonicalize(expectedPayload));
    expect(packet).toEqual({ payload: expectedPayload, sha256, signature: signature.toString("base64") });
    expect(d.readExperimentDecision).toHaveBeenCalledWith(input);
    const [workspace, purpose, message] = d.signWithPurposeKey.mock.calls[0]!;
    expect([workspace, purpose]).toEqual(["/ws", "artifact-seal"]);
    expect(Buffer.from(message).toString("hex")).toBe(sha256);
    expect(d.verifyHexDigest).toHaveBeenCalledWith(sha256, signature.toString("base64"), "PEM");
    // Captured once, re-checked before signing and again after.
    expect(d.readExperimentDecision).toHaveBeenCalledTimes(3);
  });

  it("refuses when the run changes before signing", async () => {
    d.readExperimentDecision
      .mockImplementationOnce(() => structuredClone(d.decision))
      .mockImplementationOnce(() => ({ ...structuredClone(d.decision), policy: { gate: 2 } }));
    await expect(createDecisionPacket(input)).rejects.toThrow("The run, policy or live admission changed during export.");
    expect(d.verifyHexDigest).not.toHaveBeenCalled();
  });

  it("refuses when the admission changes after signing", async () => {
    d.readExperimentDecision
      .mockImplementationOnce(() => structuredClone(d.decision))
      .mockImplementationOnce(() => structuredClone(d.decision))
      .mockImplementationOnce(() => ({ ...structuredClone(d.decision), admission: { ok: false } }));
    await expect(createDecisionPacket(input)).rejects.toThrow("The run, policy or live admission changed during export.");
    expect(d.signWithPurposeKey).toHaveBeenCalledOnce();
    expect(d.verifyHexDigest).not.toHaveBeenCalled();
  });

  it("refuses a signature that does not verify", async () => {
    d.verifyHexDigest.mockReturnValue(false);
    await expect(createDecisionPacket(input)).rejects.toThrow("Decision packet signature failed verification.");
  });

  it("propagates a refused signing key", async () => {
    d.signWithPurposeKey.mockRejectedValueOnce(new Error("no-sign mode does not authorize artifact-seal signing"));
    await expect(createDecisionPacket(input)).rejects.toThrow("no-sign mode");
  });
});
