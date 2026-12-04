import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sha256Hex } from "../src/utils/hash.js";
import { canonicalize } from "../src/utils/json.js";
import { signHexDigest } from "../src/crypto/keys.js";
import { evaluateExperimentGate } from "../src/experiments/experimentGatePolicy.js";
import { registerDecisionPacketCommands } from "../src/experiments/decisionPacketCli.js";
import { compareDecisionPackets } from "../src/experiments/nativeDecisionComparison.js";

const keys = generateKeyPairSync("ed25519", {
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const ids = ["refund", "<case & trace>"],
  baseline = sha256Hex("control"),
  book = sha256Hex("book"),
  split = sha256Hex("split");
const alpha = sha256Hex("alpha"),
  beta = sha256Hex("beta");
const hash = (v: unknown) => sha256Hex(canonicalize(v));
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amc-gate-comparison-"));
  writeFileSync(join(root, "key.pem"), keys.publicKey);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
function packet(
  n: number,
  arm: string,
  duration: number,
  opts: {
    negative?: boolean;
    missing?: boolean;
    scope?: string;
    noProof?: boolean;
  } = {}
) {
  const baseId = "base-" + n,
    candidateId = "cand-" + n;
  const policy = {
    minUpliftSuccessRate: 0,
    minUpliftValuePoints: 0,
    valueUnit: "points" as const,
    denyIfRegression: false,
    minPairedCases: 2,
  };
  const cases = ids.map((caseId, i) => {
    const proof = (trialId: string, configDigest: string) => ({
      trialId,
      configDigest,
      caseSha256: hash(caseId),
      eventIds: opts.noProof ? [] : [caseId + "-event"],
    });
    return {
      caseId,
      baselineStatus: "passed",
      candidateStatus: opts.negative
        ? "failed"
        : opts.missing && i === 1
        ? "unavailable"
        : "passed",
      paired: true,
      baselineValuePoints: 60,
      candidateValuePoints: opts.negative ? 0 : 75,
      baselineExecution: proof(baseId, baseline),
      candidateExecution: proof(candidateId, arm),
    };
  });
  const executions = ids.flatMap((caseId, i) =>
    ["baseline", "candidate"].map((side) => ({
      side,
      caseId,
      trialId: side === "baseline" ? baseId : candidateId,
      outcome:
        opts.missing && i === 1 && side === "candidate"
          ? "unavailable"
          : "completed",
      reason: opts.missing ? "empty model response" : null,
      durationMs: duration,
      resources: {
        receiptState: "recorded",
        costComplete: !opts.missing,
        reportedCostUsd: opts.missing ? null : 0,
        sessions: [
          { sessionId: "native-" + n, cost: { estimatedSubtotalUsd: null } },
        ],
      },
    }))
  );
  const body = {
    schemaVersion: 2,
    methodVersion: "test",
    agentId: "dev",
    experimentId: "exp",
    runId: "run-" + n,
    casebookId: opts.scope ?? "test",
    casebookSha256: book,
    mode: "supervise",
    pairing: "paired-cases",
    valueUnit: "points",
    costUnit: "tokens",
    candidateConfigDigest: arm,
    baseline: { agentId: "dev", trialId: baseId, configDigest: baseline },
    candidate: { agentId: "dev", trialId: candidateId, configDigest: arm },
    execution: {
      method: "native-trials/1",
      evaluatedSplit: "validation",
      partitionDigest: split,
      executor: { identity: "native:test" },
      judge: { identity: "rubric:test" },
      limits: { maxExecutions: 4, trialTimeoutMs: 5000, concurrency: 1 },
      caseIds: ids,
      executions,
    },
    cases,
    counts: { pairedCases: 2 },
    upliftSuccessRate: 0,
    upliftValuePoints: 0,
  };
  const seal = hash(body),
    report = {
      ...body,
      reportJsonSha256: seal,
      reportSealSig: signHexDigest(seal, keys.privateKey),
    };
  const gate = evaluateExperimentGate(report, {
    ...policy,
    candidateConfigDigest: arm,
  });
  const payload = {
    schema: "amc.experiment-decision/v1",
    algorithm: "paired-case-gate/v1",
    policy,
    report,
    admission: [],
    candidateConfigDigest: arm,
    decision:
      gate.status === "pass"
        ? "promote-candidate"
        : gate.status === "fail"
        ? "keep-baseline"
        : "abstain",
    ...gate,
  };
  const sha256 = hash(payload),
    file = "packet-" + n + ".json";
  writeFileSync(
    join(root, file),
    canonicalize({
      payload,
      sha256,
      signature: signHexDigest(sha256, keys.privateKey),
    })
  );
  return { file, sha256 };
}
type Slot = ReturnType<typeof packet> | null;
function manifest(a: Slot[], b: Slot[] = []) {
  const path = join(root, "plan.json");
  writeFileSync(
    path,
    JSON.stringify({
      schema: "amc.native-comparison/v1",
      baselineConfigDigest: baseline,
      casebookSha256: book,
      partitionDigest: split,
      caseIds: ids,
      arms: [
        { candidateConfigDigest: alpha, attempts: a },
        ...(b.length ? [{ candidateConfigDigest: beta, attempts: b }] : []),
      ],
    })
  );
  return path;
}
it("applies every declared repetition with explicit missing values and renders the same evidence through the CLI", async () => {
  const path = manifest(
    [
      packet(1, alpha, 1),
      packet(2, alpha, 800, { negative: true }),
      packet(3, alpha, 900, { missing: true }),
    ],
    [packet(4, beta, 100, { negative: true }), null]
  );
  const program = new Command();
  registerDecisionPacketCommands(program);
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    const argv = ["packet", "compare", path, "--key", join(root, "key.pem")];
    await program.parseAsync(argv, { from: "user" });
    const result = JSON.parse(log.mock.lastCall![0]);
    expect(result.arms[0]).toMatchObject({
      expectedCaseAttempts: 6,
      passed: 3,
      failed: 2,
      unavailable: 1,
      determinatePairs: 5,
      gatePaired: 6,
      durationMs: { measured: 6, p50: 800, p95: 900 },
      costUsd: {
        reportedCases: 4,
        reportedSubtotal: 0,
        unknownCases: 2,
        reportedPerSuccess: null,
      },
      disagreeingCaseIds: ids,
      valuePoints: { pairedCases: 2, completeCaseAttempts: 5 },
    });
    expect(result.arms[1]).toMatchObject({
      expectedAttempts: 2,
      verifiedAttempts: 1,
      passed: 0,
      failed: 2,
      unavailable: 2,
      measuredSuccessRate: 0,
      costUsd: { reportedPerSuccess: null },
    });
    await program.parseAsync([...argv, "--html"], { from: "user" });
    const html = log.mock.lastCall![0];
    expect(html).toContain("P50 800, P95 900");
    expect(html).toContain("&lt;case &amp; trace&gt;");
    expect(html).not.toContain("<case & trace>");
    expect(html).toContain("Missing packet");
    expect(html).toContain("empty model response");
  } finally {
    log.mockRestore();
  }
});
it("keeps sparse pairs insufficient and refuses repeated attempts, foreign scope, digest changes and untrusted signatures", () => {
  const one = packet(1, alpha, 20, { noProof: true });
  let path = manifest([one, null]);
  const arm = compareDecisionPackets(path, keys.publicKey).arms[0]!;
  expect(arm).toMatchObject({
    passed: 0,
    unavailable: 4,
    measuredSuccessRate: null,
    valuePoints: {
      pairedCases: 0,
      interval: { status: "insufficient", interval: null },
    },
  });
  path = manifest([one, one]);
  expect(() => compareDecisionPackets(path, keys.publicKey)).toThrow(
    /Repeated/
  );
  path = manifest([one, packet(2, alpha, 20, { scope: "other" })]);
  expect(() => compareDecisionPackets(path, keys.publicKey)).toThrow(
    /scope differs/
  );
  path = manifest([{ ...one, sha256: hash("bad") }, null]);
  expect(() => compareDecisionPackets(path, keys.publicKey)).toThrow(
    /declared digest/
  );
  path = manifest([one, null]);
  const other = generateKeyPairSync("ed25519")
    .publicKey.export({ type: "spki", format: "pem" })
    .toString();
  expect(() => compareDecisionPackets(path, other)).toThrow(
    /trusted key mismatch/
  );
});
