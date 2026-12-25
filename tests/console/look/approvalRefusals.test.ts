import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { message } from "../../../src/console/assets/approvals/actions.js";

// These names share a prefix with refusals but cannot arrive as an error on a decision.
const other = new Map([
  ["APPROVAL_DECISION_RECORDED", "Lifecycle event after a vote"],
  ["APPROVAL_QUORUM_MET", "Lifecycle event after the last vote"],
  ["A4_GATE_DECIDED", "Audit event after the gate vote"],
  ["GATE_REQUESTED", "Project transition that opens the review"],
  ["A4_PACKAGE", "Signing key for a package"],
  ["A4_RECORD", "Signing key for a record"],
  ["A4_NOT_ACKNOWLEDGEABLE", "Only the project acknowledgement route"],
  ["A4_NOT_DEPLOYED", "Only the tuning route"],
  ["EFFECT_REQUIRED", "Only the project completion route"],
  ["OUTCOME_UNKNOWN_OPEN", "Only the retirement route"],
  ["EVIDENCE_REF_FOREIGN_AGENT", "Attaching project evidence"],
  ["NATIVE_DEMO_EXECUTION_DENIED", "Demo execution, separate from decision admission"]
]);

const source = (name: string) => readFileSync("src/" + name + ".ts", "utf8");
test("each decision refusal from Studio, project gates and note review has its own guidance", () => {
  const codes = new Set<string>();
  for (const file of ["approvals/approvalStudioService", "approvals/approvalEngine", "approvals/adminTokenApproval",
    "studio/studioEsignRoutes", "a4/a4Gates", "a4/a4TransitionSigning", "a4/a4RouterError", "a4/a4Deploy", "a4/a4Router", "a4/a4RouterStages", "studio/nativeAdmission",
    "learning/reasoningMemoryReview", "api/memoryRouter"]) {
    const text = source(file);
    const part = file === "a4/a4RouterStages" ? text.slice(text.indexOf("const decision = /^"), text.indexOf("const complete = /^"))
      : file === "a4/a4Deploy" ? text.slice(text.indexOf("function assertStagingRevocable"), text.indexOf("function deploymentChecks")) : text;
    expect(part.length, file).toBeGreaterThan(100);
    if (file === "a4/a4RouterStages") expect(part).toContain("recordDecision(");
    if (file === "a4/a4Deploy") expect(part).toContain("revokeStagingAfterDeny(");
    // Include bare status fallbacks, nested readiness codes and ternaries, as well as literal fail() calls.
    const literals = /["']((?:APPROVAL_|GATE_|SIGNING_|KEY_PROVIDER_|KEY_REVOKED|READ_ONLY_MODE|SECRET_SCAN_|VAULT_|A4_)[A-Z0-9_]+)["']/g;
    const failures = /(?:code:\s*|(?:fail|a4Fail|NativeAdmissionError|A4StoreError|send)\([45]\d\d,\s*|(?:undefined|retryAfterSeconds),\s*|case \d+: return |apiError\(res, \d+, [^,\n]+, )["']([A-Z][A-Z0-9_]+)["']/g;
    for (const match of part.matchAll(failures)) codes.add(match[1]!);
    if (!file.endsWith("Router")) for (const match of part.matchAll(literals)) codes.add(match[1]!);
  }
  expect(codes.size).toBeGreaterThan(45);
  const fallback = message({ status: 409 });
  const missing = [...codes].filter(code => !other.has(code) && message({ code, status: 409 }) === fallback);
  expect(missing).toEqual([]);
});

test("specific readiness reasons are more helpful than a general refusal", () => {
  for (const code of ["GATE_DENIED", "READ_ONLY_MODE", "GATE_ROLE_NOT_ALLOWED", "RESOURCE_UNREADABLE"]) {
    const expected = message({ code, status: 409 });
    expect(expected).not.toEqual(message({ status: 409 }));
    expect(message({ code: "A4_NOT_READY", data: { detail: { reasonCodes: [code] } } })).toEqual(expected);
  }
  expect(message({ status: 409, code: "toString" })).toEqual(message({ status: 409 }));
});
