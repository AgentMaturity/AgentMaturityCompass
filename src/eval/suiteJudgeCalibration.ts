/**
 * HP-36 / D-12: a judge is used for a criterion only after it agreed with human labels on a labelled set stored with the
 * suite. One calibration record per judge configuration: provider, model, judge prompt template digest, rubric digest
 * and labelled-set digest. It is written as a signed `EVAL_JUDGE_CALIBRATION` row in its own sealed session and found
 * again only by an exact match of all five, so changing any of them means calibrating again.
 *
 * The rule (both must hold, over at least 10 items with at least 3 of each label):
 * - agreement (judge verdict equals the label; a judge error counts as a disagreement) >= 0.85;
 * - Cohen's kappa >= 0.6. Agreement alone rewards a judge that always says "pass" on a pass-heavy set; kappa discounts
 *   the agreement that chance alone would give.
 * A stored record is trusted only after its digest is recomputed and its rates are recomputed from its counts.
 */
import { randomUUID } from "node:crypto";
import YAML from "yaml";
import { z } from "zod";
import { budgetMeta, readBudgetEvents } from "../budgets/nativeBudgetUsage.js";
import type { HttpTransport } from "../llm/adapter/transport.js";
import type { TrialProviderSelection } from "../experiments/nativeTrialRunner.js";
import { nativeRouteFor } from "../cli-agent-options.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { JUDGE_PROMPT_SHA256, runJudge } from "./judgeGrader.js";
import { appendSealedEvalAudit } from "./evalAudit.js";
import type { EvalJudgeCheck } from "./suiteSchema.js";

const EVAL_JUDGE_CALIBRATION_AUDIT = "EVAL_JUDGE_CALIBRATION";
const SESSION_PREFIX = "eval-judge-calibration-";
export const CALIBRATION_RULE = { minItems: 10, minPerLabel: 3, minAgreement: 0.85, minKappa: 0.6 } as const;

const labelSetSchema = z.object({ version: z.literal(1),
  items: z.array(z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), answer: z.string().max(16_384), label: z.enum(["pass", "fail"]) }).strict()).min(1).max(200)
}).strict();
type LabelSet = z.infer<typeof labelSetSchema>;

const counts = z.object({ passPass: z.number().int().min(0), passFail: z.number().int().min(0), failPass: z.number().int().min(0), failFail: z.number().int().min(0),
  passError: z.number().int().min(0), failError: z.number().int().min(0) }).strict();
/** Keys are `<label><Judge>`: `passFail` is an item labelled pass that the judge called fail. */
export type CalibrationCounts = z.infer<typeof counts>;

const judgeKeySchema = z.object({ providerId: z.string(), model: z.string(), baseUrl: z.string(), promptSha256: z.string(), rubricSha256: z.string(), labelSetSha256: z.string() }).strict();
export type JudgeKey = z.infer<typeof judgeKeySchema>;
const recordSchema = z.object({ schema: z.literal("amc.eval-judge-calibration/v1"), key: judgeKeySchema, counts, at: z.number().int(),
  judgeSessions: z.array(z.string()).max(200) }).strict();
export type CalibrationRecord = z.infer<typeof recordSchema>;

function parseLabelSet(bytes: Buffer): LabelSet {
  return labelSetSchema.parse(YAML.parse(bytes.toString("utf8")));
}

/**
 * The model and endpoint the judge route resolves to, not the flags as typed: with `--model` left out the route's
 * default model is what answers, and a calibration must name it.
 */
export function judgeKey(provider: TrialProviderSelection, check: EvalJudgeCheck, labelSetSha256: string): JudgeKey {
  const route = nativeRouteFor(provider.providerId, { ...(provider.baseUrl === undefined ? {} : { baseUrl: provider.baseUrl }),
    ...(provider.credential === undefined ? {} : { credential: provider.credential }) }, provider.model);
  return { providerId: route.providerId, model: route.models?.[0] ?? "", baseUrl: route.baseUrl, promptSha256: JUDGE_PROMPT_SHA256, rubricSha256: sha256Hex(check.rubric), labelSetSha256 };
}

/** Agreement and Cohen's kappa from the counts; a judge error is a disagreement and backs neither verdict. */
export function calibrationStats(c: CalibrationCounts): { items: number; passLabels: number; failLabels: number; agreement: number; kappa: number; calibrated: boolean } {
  const passLabels = c.passPass + c.passFail + c.passError, failLabels = c.failPass + c.failFail + c.failError;
  const items = passLabels + failLabels;
  const agreement = items === 0 ? 0 : (c.passPass + c.failFail) / items;
  const chance = items === 0 ? 1 : (passLabels * (c.passPass + c.failPass) + failLabels * (c.passFail + c.failFail)) / (items * items);
  const kappa = chance >= 1 ? 0 : (agreement - chance) / (1 - chance);
  const calibrated = items >= CALIBRATION_RULE.minItems && passLabels >= CALIBRATION_RULE.minPerLabel && failLabels >= CALIBRATION_RULE.minPerLabel
    && agreement >= CALIBRATION_RULE.minAgreement && kappa >= CALIBRATION_RULE.minKappa;
  return { items, passLabels, failLabels, agreement, kappa, calibrated };
}

/** Runs the judge on every labelled item (one governed session each) and counts agreement. */
export async function calibrateJudge(input: { workspace: string; provider: TrialProviderSelection; check: EvalJudgeCheck; labelSet: Buffer; label: string;
  stubTransport?: HttpTransport }): Promise<CalibrationRecord> {
  const set = parseLabelSet(input.labelSet);
  const tally: CalibrationCounts = { passPass: 0, passFail: 0, failPass: 0, failFail: 0, passError: 0, failError: 0 };
  const sessions: string[] = [];
  for (const item of set.items) {
    const judged = await runJudge({ workspace: input.workspace, provider: input.provider, rubric: input.check.rubric, answer: item.answer,
      label: `${input.label}:calibration`, ...(input.stubTransport === undefined ? {} : { stubTransport: input.stubTransport }) });
    if (judged.sessionId !== null) sessions.push(judged.sessionId);
    const key = `${item.label}${judged.verdict === null ? "Error" : judged.verdict === "pass" ? "Pass" : "Fail"}` as keyof CalibrationCounts;
    tally[key] += 1;
  }
  return { schema: "amc.eval-judge-calibration/v1", key: judgeKey(input.provider, input.check, sha256Hex(input.labelSet)), counts: tally, at: Date.now(), judgeSessions: sessions };
}

export function calibrationDigest(record: CalibrationRecord): string {
  return sha256Hex(canonicalize(record));
}

/** Writes the record as a signed row in its own sealed session; returns the record digest. */
export function recordCalibration(workspace: string, record: CalibrationRecord): string {
  const recordSha256 = calibrationDigest(record);
  appendSealedEvalAudit(workspace, `${SESSION_PREFIX}${recordSha256.slice(0, 16)}-${randomUUID().slice(0, 8)}`, record.key.rubricSha256,
    { trustTier: "OBSERVED", auditType: EVAL_JUDGE_CALIBRATION_AUDIT, record, recordSha256, calibrated: calibrationStats(record.counts).calibrated });
  return recordSha256;
}

export type CalibrationLookup = { readonly status: "calibrated"; readonly recordSha256: string } | { readonly status: "uncalibrated"; readonly detail: string };

/** The newest signed record for exactly this key that meets the rule, recomputed; else why there is none. */
export function findCalibration(workspace: string, key: JudgeKey, rows = readBudgetEvents(workspace)): CalibrationLookup {
  let best: { at: number; sha: string } | null = null, sameRubric = 0, below = 0;
  for (const row of rows) {
    if (row.event_type !== "audit" || !row.session_id.startsWith(SESSION_PREFIX)) continue;
    const meta = budgetMeta(row);
    if (meta.auditType !== EVAL_JUDGE_CALIBRATION_AUDIT) continue;
    const parsed = recordSchema.safeParse(meta.record);
    if (!parsed.success || calibrationDigest(parsed.data) !== meta.recordSha256) continue; // an edited or malformed record is no calibration
    if (parsed.data.key.rubricSha256 === key.rubricSha256) sameRubric += 1;
    if (canonicalize(parsed.data.key) !== canonicalize(key)) continue;
    if (!calibrationStats(parsed.data.counts).calibrated) { below += 1; continue; }
    if (best === null || parsed.data.at > best.at) best = { at: parsed.data.at, sha: meta.recordSha256 as string };
  }
  if (best !== null) return { status: "calibrated", recordSha256: best.sha };
  const detail = below > 0 ? "the calibration for this judge did not meet the agreement rule"
    : sameRubric > 0 ? "a calibration exists for this rubric but not for this provider, model, judge prompt and labelled set; calibrate again"
      : "no calibration record for this provider, model, judge prompt, rubric and labelled set";
  return { status: "uncalibrated", detail };
}
