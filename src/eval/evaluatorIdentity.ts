/**
 * HP-36 review: the evaluator's fingerprint covers its implementation, not only version strings. It hashes the bytes of
 * the evaluator's own module files as they are installed (the built `.js` beside this module, or the `.ts` sources when
 * run from source), with the AMC version, the check kinds, the judge contract and the calibration rule. A changed check,
 * timing or ranking module is a different evaluator, so its results are not comparable with the old one's.
 */
import { readFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { amcVersion } from "../version.js";
import { JUDGE_PROMPT_SHA256 } from "./judgeGrader.js";
import { CALIBRATION_RULE } from "./suiteJudgeCalibration.js";
import { EVIDENCE_ASSERTIONS } from "./suiteSchema.js";

export const EVALUATOR_VERSION = "amc-evaluator/2";
const MODULES = ["evalAudit", "evaluator", "evaluatorChecks", "evaluatorIdentity", "evaluatorRecord", "gradingManifest", "hostileRead", "judgeGrader",
  "labelProvenance", "runTiming", "suiteGraders", "suiteJudgeCalibration", "suiteLoader", "suiteRunner", "suiteSchema", "variantRanking"] as const;
let cached: string | null = null;

/** sha256 per module file; a module that cannot be read is named so, which never matches a readable build. */
function implementation(): Record<string, string> {
  const self = fileURLToPath(import.meta.url);
  const dir = dirname(self), ext = extname(self);
  return Object.fromEntries(MODULES.map((name) => {
    try { return [name, sha256Hex(readFileSync(join(dir, `${name}${ext}`)))]; } catch { return [name, "unreadable"]; } // recorded, so it shows in the digest
  }));
}

/** The evaluator's identity: implementation digests, AMC version, check kinds, judge contract and calibration rule. */
export function evaluatorDigest(): string {
  cached ??= sha256Hex(canonicalize({ version: EVALUATOR_VERSION, amcVersion, implementation: implementation(),
    checks: ["exact", "contains", "not_contains", "regex", "script", "tests", "file", "evidence", "json", "llm_judge"],
    evidenceAssertions: EVIDENCE_ASSERTIONS, judgeContractSha256: JUDGE_PROMPT_SHA256, calibrationRule: CALIBRATION_RULE }));
  return cached;
}
