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

export const EVALUATOR_VERSION = "amc-evaluator/3";
/** Every module whose code decides a grade, a time, a ranking or a gate, by path under `src/` (HP-36 second review). */
const MODULES = ["eval/calibrationItems", "eval/evalAudit", "eval/evaluator", "eval/evaluatorChecks", "eval/evaluatorIdentity", "eval/evaluatorRecord", "eval/gradingManifest",
  "eval/hostileRead", "eval/judgeGrader", "eval/quoteMatch", "eval/labelProvenance", "eval/runTiming", "eval/suiteCompare", "eval/suiteGraders", "eval/suiteJudgeCalibration",
  "eval/suiteLoader", "eval/suiteRunner", "eval/suiteSchema", "eval/suiteScoring", "eval/completionClaim", "eval/attemptFacts", "eval/resultsDerivation", "eval/variantRanking", "wire/wireJson", "utils/untrustedFence", "sandbox/sandboxRunner",
  "tools/builtin/pinnedDirectory", "shield/redaction/redactSecrets", "agent/stubProvider", "experiments/nativeTrialRunner"] as const;

export function evaluatorModules(): readonly string[] { return MODULES; }

/** sha256 per module file, read fresh each time; a module that cannot be read is named so, which never matches a readable build. */
function implementation(): Record<string, string> {
  const self = fileURLToPath(import.meta.url);
  const src = dirname(dirname(self)), ext = extname(self);
  return Object.fromEntries(MODULES.map((name) => {
    try { return [name, sha256Hex(readFileSync(join(src, `${name}${ext}`)))]; } catch { return [name, "unreadable"]; } // recorded, so it shows in the digest
  }));
}

/** The evaluator's identity: implementation digests, AMC version, check kinds, judge contract and calibration rule. */
export function evaluatorDigest(): string {
  return sha256Hex(canonicalize({ version: EVALUATOR_VERSION, amcVersion, implementation: implementation(),
    checks: ["exact", "contains", "not_contains", "regex", "script", "tests", "file", "evidence", "json", "quote", "llm_judge"],
    evidenceAssertions: EVIDENCE_ASSERTIONS, judgeContractSha256: JUDGE_PROMPT_SHA256, calibrationRule: CALIBRATION_RULE }));
}
