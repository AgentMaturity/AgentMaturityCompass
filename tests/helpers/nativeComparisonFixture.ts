import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256Hex } from "../../src/utils/hash.js";
import { canonicalize } from "../../src/utils/json.js";
import { signHexDigest } from "../../src/crypto/keys.js";
import { evaluateExperimentGate } from "../../src/experiments/experimentGatePolicy.js";

export const ids = ["refund", "<case & trace>"];
const baseline = sha256Hex("control"),
  book = sha256Hex("book"),
  split = sha256Hex("split");
export const alpha = sha256Hex("alpha"),
  beta = sha256Hex("beta");
const hash = (v: unknown) => sha256Hex(canonicalize(v));

export function comparisonFixture(root: string, privateKey: string) {
  function packet(
    n: number,
    arm: string,
    duration: number,
    opts: {
      negative?: boolean;
      missing?: boolean;
      scope?: string;
      noProof?: boolean;
      admission?: string;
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
        reportSealSig: signHexDigest(seal, privateKey),
      };
    const gate = evaluateExperimentGate(report, {
      ...policy,
      candidateConfigDigest: arm,
    });
    const admission = opts.admission ? [opts.admission] : [];
    const status = admission.length ? "inconclusive" : gate.status;
    const payload = {
      schema: "amc.experiment-decision/v1",
      algorithm: "paired-case-gate/v1",
      policy,
      report,
      admission,
      candidateConfigDigest: arm,
      decision:
        status === "pass"
          ? "promote-candidate"
          : status === "fail"
          ? "keep-baseline"
          : "abstain",
      status,
      reasons: [
        ...admission.map((reason) => "report admission: " + reason),
        ...gate.reasons,
      ],
    };
    const sha256 = hash(payload),
      file = "packet-" + n + ".json";
    writeFileSync(
      join(root, file),
      canonicalize({
        payload,
        sha256,
        signature: signHexDigest(sha256, privateKey),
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
  return { packet, manifest };
}
