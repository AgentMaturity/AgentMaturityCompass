import { piiRules, scanPii } from "../utils/piiScan.js";
import { passportPiiScanSchema, type PassportJson } from "./passportSchema.js";

const RULES = piiRules([
  { severity: "HIGH", type: "URL", pattern: /\bhttps?:\/\/[^\s"'`]+/gi },
  { severity: "HIGH", type: "FILE_PATH", pattern: /(?:^|[\s"'`])\/(?:Users|home|var|tmp|etc)\/[^\s"'`]+/g },
  { severity: "HIGH", type: "FILE_PATH", pattern: /(?:^|[\s"'`])[A-Za-z]:\\[^\s"'`]+/g },
]);

function isEnumPath(path: string, value: string): boolean {
  const map: Array<{ path: RegExp; values: Set<string> }> = [
    { path: /^scope\.type$/, values: new Set(["WORKSPACE", "NODE", "AGENT"]) },
    { path: /^trust\.trustLabel$/, values: new Set(["LOW", "MEDIUM", "HIGH"]) },
    { path: /^status\.label$/, values: new Set(["VERIFIED", "INFORMATIONAL", "UNTRUSTED"]) },
    { path: /^maturity\.status$/, values: new Set(["OK", "INSUFFICIENT_EVIDENCE"]) },
    { path: /^checkpoints\.lastAssuranceCert\.status$/, values: new Set(["PASS", "FAIL", "INSUFFICIENT_EVIDENCE"]) },
    { path: /^governanceSummary\.promptEnforcement$/, values: new Set(["ON", "OFF", "UNKNOWN"]) },
    { path: /^governanceSummary\.truthguard$/, values: new Set(["ENFORCE", "WARN", "OFF", "UNKNOWN"]) },
    { path: /^governanceSummary\..*$/, values: new Set(["PASS", "FAIL", "UNKNOWN"]) },
    { path: /^bindings\.trustMode$/, values: new Set(["LOCAL_VAULT", "NOTARY"]) }
  ];
  for (const row of map) {
    if (row.path.test(path) && row.values.has(value)) {
      return true;
    }
  }
  return false;
}

function looksLikeHash(value: string): boolean {
  return (
    /^[a-f0-9]{8,128}$/i.test(value) ||
    /^q_[a-f0-9]{8,128}$/i.test(value) ||
    /^pass_[A-Za-z0-9_-]{8,}$/.test(value) ||
    /^run_[A-Za-z0-9_-]{6,}$/.test(value)
  );
}

function allowsLongText(path: string): boolean {
  // AMC's own sentences: status reasons, and the explainability rows' repair hints and evidence-rejection reasons
  // (every other rule, emails, URLs, paths, tokens and keys, still applies to them).
  return /^status\.reasons\[\d+\]$/.test(path)
    || /^maturity\.questionExplainabilitySummary\.rows\[\d+\]\.(repairHint|rejectedEvidenceReasons\[\d+\]\.reason)$/.test(path);
}

export function scanPassportForPii(passport: PassportJson): ReturnType<typeof passportPiiScanSchema.parse> {
  const findings = scanPii(passport, RULES, (path, text) => isEnumPath(path, text) || looksLikeHash(text), allowsLongText);
  const high = findings.some((row) => row.severity === "HIGH");
  return passportPiiScanSchema.parse({
    v: 1,
    status: high ? "FAIL" : "PASS",
    findings
  });
}

export { hashId as hashPassportId } from "../utils/hash.js";
