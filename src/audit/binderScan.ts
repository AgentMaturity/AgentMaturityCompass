import { piiRules, scanPii } from "../utils/piiScan.js";
import { binderPiiScanSchema } from "./binderDocument.js";

const RULES = piiRules([
  { severity: "HIGH", type: "URL", pattern: /\bhttps?:\/\/[^\s"']+/gi },
  { severity: "HIGH", type: "FILE_PATH", pattern: /(?:~|\/(?:Users|home|private|var|tmp|etc|opt|Volumes|mnt|root))\/[^\s"']+/g },
  { severity: "HIGH", type: "FILE_PATH", pattern: /[A-Za-z]:\\[^\s"']+/g },
]);

function isEnumPath(path: string, value: string): boolean {
  const enumPaths: Array<{ path: RegExp; values: Set<string> }> = [
    { path: /^scope\.type$/, values: new Set(["WORKSPACE", "NODE", "AGENT"]) },
    { path: /^trust\.trustLabel$/, values: new Set(["LOW", "MEDIUM", "HIGH"]) },
    { path: /^sections\.maturity\.status$/, values: new Set(["OK", "INSUFFICIENT_EVIDENCE"]) },
    { path: /^sections\..*\.status$/, values: new Set(["OK", "INSUFFICIENT_EVIDENCE"]) },
    { path: /^sections\.assurance\.lastCert\.status$/, values: new Set(["PASS", "FAIL", "INSUFFICIENT_EVIDENCE"]) },
    { path: /^sections\.controls\.families\[\d+\]\.controls\[\d+\]\.status$/, values: new Set(["PASS", "FAIL", "INSUFFICIENT_EVIDENCE"]) },
    { path: /^sections\.controls\.families\[\d+\]\.familyId$/, values: new Set([
      "ACCESS_CONTROL",
      "CHANGE_MANAGEMENT",
      "LOGGING_MONITORING",
      "SECURE_CONFIGURATION",
      "SUPPLY_CHAIN_INTEGRITY",
      "INCIDENT_RESPONSE_PREPAREDNESS",
      "RISK_ASSURANCE_AND_TESTING",
      "DATA_PROTECTION_AND_PRIVACY",
      "MODEL_TOOL_GOVERNANCE"
    ]) }
  ];
  for (const entry of enumPaths) {
    if (entry.path.test(path) && entry.values.has(value)) {
      return true;
    }
  }
  return false;
}

function looksLikeHash(value: string): boolean {
  return /^[a-f0-9]{8,128}$/i.test(value) || /^ab_[a-f0-9-]{8,}$/i.test(value) || /^req_[a-f0-9]{8,}$/i.test(value);
}

function pathAllowsLongText(path: string): boolean {
  return /^sections\..*\.(notes|reasons)\[\d+\]$/.test(path) || /^sections\.controls\.families\[\d+\]\.title$/.test(path) || /^sections\.controls\.families\[\d+\]\.controls\[\d+\]\.controlId$/.test(path);
}

/** Scans binder.json, or an allowlisted projection the binder carries beside it (binderConformanceRun.ts). */
export function scanBinderForPii(binder: object): ReturnType<typeof binderPiiScanSchema.parse> {
  const findings = scanPii(binder, RULES, (path, text) => isEnumPath(path, text) || looksLikeHash(text), pathAllowsLongText);
  const high = findings.some((row) => row.severity === "HIGH");
  return binderPiiScanSchema.parse({
    v: 1,
    status: high ? "FAIL" : "PASS",
    findings
  });
}
