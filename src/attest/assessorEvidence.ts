import { z } from "zod";
import { actionReceiptV1Schema, TERMINAL_STATES, type ActionReceiptV1 } from "../actions/receiptStates.js";
import { sha256HexSchema } from "../contracts/v1/common.js";
import { controlResultV1Schema } from "../contracts/v1/controlResult.js";
import { sha256Hex } from "../utils/hash.js";
import { assertNoDuplicateJsonKeys } from "../utils/json.js";
import type { ScopedAttestationBody } from "./assessorRegistry.js";

function evidenceJson(evidence: ReadonlyMap<string, Uint8Array>, digest: string): unknown {
  const bytes = evidence.get(digest);
  if (!bytes || sha256Hex(Buffer.from(bytes)) !== digest) throw new Error("missing or altered attestation evidence");
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const value: unknown = JSON.parse(text);
  assertNoDuplicateJsonKeys(text);
  return value;
}

export function assessEvidence(body: ScopedAttestationBody, evidence: ReadonlyMap<string, Uint8Array>): "pass" | "fail" | "not_evaluated" {
  const controls = z.array(controlResultV1Schema).parse(evidenceJson(evidence, body.controlResultsDigest));
  if (new Set(controls.map(control => control.controlId)).size !== controls.length) throw new Error("duplicate control findings");
  const excluded = new Set(body.exclusions.map(({ controlId }) => controlId));
  const covered = controls.filter(control => !excluded.has(control.controlId));
  if (covered.length === 0) throw new Error("attestation covers no findings");

  const receipts = new Map<string, ActionReceiptV1>();
  for (const control of covered) {
    const { evidenceRefs, evaluatedAt, dimensions, claimKind } = control;
    if (evidenceRefs.length === 0 || Date.parse(evaluatedAt) > Date.parse(body.issuedAt) ||
        (claimKind === "independently_reviewed" && dimensions.review !== "approved")) {
      throw new Error("incomplete or contradictory attestation finding");
    }
    for (const ref of evidenceRefs) {
      if (receipts.has(ref)) continue;
      const receipt = actionReceiptV1Schema.parse(evidenceJson(evidence, sha256HexSchema.parse(ref)));
      const at = Date.parse(receipt.at);
      if (receipt.workspaceId !== body.workspaceId || receipt.agentId !== body.subjectId ||
          at < Date.parse(body.window.start) || at > Date.parse(body.window.end)) throw new Error("evidence outside attestation scope");
      receipts.set(ref, receipt);
    }
  }
  const executions = new Map<string, ActionReceiptV1[]>();
  for (const receipt of receipts.values()) {
    const group = executions.get(receipt.executionId);
    if (group) group.push(receipt);
    else executions.set(receipt.executionId, [receipt]);
  }
  for (const group of executions.values()) {
    group.sort((a, b) => a.seq - b.seq);
    const last = group[group.length - 1]!;
    if (new Set(group.map(receipt => receipt.seq)).size !== group.length ||
        new Set(group.filter(receipt => TERMINAL_STATES.has(receipt.state)).map(receipt => receipt.state)).size > 1 ||
        !TERMINAL_STATES.has(last.state) || !last.evidenceComplete) throw new Error("incomplete or conflicting execution evidence");
  }
  if (covered.some(({ dimensions, claimKind }) => dimensions.result === "fail" || (dimensions.result === "pass" &&
      (claimKind === "synthetic_example" || dimensions.review === "rejected" || dimensions.review === "expired")))) return "fail";
  if (covered.some(({ dimensions, claimKind }) => dimensions.result !== "pass" || claimKind === "self_reported") ||
      [...receipts.values()].some(receipt => receipt.resolution === "operator")) return "not_evaluated";
  return "pass";
}
