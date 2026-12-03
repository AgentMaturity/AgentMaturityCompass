/**
 * HP-36 / D-12: a judge is used for a criterion only after it agreed with human labels on a labelled set stored with the
 * suite. One calibration record per judge configuration: provider, resolved model and endpoint, judge contract digest,
 * rubric digest and labelled-set digest. Each record is a signed `EVAL_JUDGE_CALIBRATION` row in its own sealed session.
 *
 * HP-36 review (lead decisions):
 * - The newest record for a configuration decides, by ledger order, pass or fail. A newer failed, unreadable or unsealed
 *   record retires every older pass. Only a sealed, verified session counts as a pass.
 * - The labelled set needs provenance the suite author or the agent cannot mint alone (src/eval/labelProvenance.ts),
 *   checked when calibrating and again when the record is used.
 * - The rule, in code, never a suite field: at least 50 labelled items with at least 10 of each label, distinct ids and
 *   distinct answers; the lower bound of the 95 % Wilson interval of agreement at least 0.80 (a judge error counts as a
 *   disagreement); Cohen's kappa at least 0.6.
 * - HP-36 second review: a reassessment first writes a signed "pending" record for the exact key; while the newest record
 *   is pending (running, or died), the judge is uncalibrated, so a reassessment that stops never leaves an older pass.
 *   Each item names its own judge session and one-time code; at use, every item's verdict is recounted from its sealed
 *   session (src/eval/calibrationItems.ts), never taken from the record.
 */
import { randomUUID } from "node:crypto";
import YAML from "yaml";
import { z } from "zod";
import { budgetMeta, readBudgetEvents } from "../budgets/nativeBudgetUsage.js";
import type { HttpTransport } from "../llm/adapter/transport.js";
import { resolvedTrialRoute, type TrialProviderSelection } from "../experiments/nativeTrialRunner.js";
import { wilsonInterval } from "../experiments/stats.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { appendSealedEvalAudit, sealedSessionIds } from "./evalAudit.js";
import { JUDGE_PROMPT_SHA256, judgeSystemPrompt, RETRY_REASONS, runJudge, type RetryReason } from "./judgeGrader.js";
import { labelProvenance, type LabelProvenance } from "./labelProvenance.js";
import { calibrationCasebook, sessionVerdicts } from "./calibrationItems.js";
import type { EvidenceEvent } from "../types.js";
import type { LabelSetSnapshot } from "./suiteLoader.js";
import type { EvalJudgeCheck } from "./suiteSchema.js";

const EVAL_JUDGE_CALIBRATION_AUDIT = "EVAL_JUDGE_CALIBRATION";
const SESSION_PREFIX = "eval-judge-calibration-";
export const CALIBRATION_RULE = { minItems: 50, minPerLabel: 10, minAgreementLower95: 0.8, minKappa: 0.6 } as const;

const labelSetSchema = z.object({ version: z.literal(1),
  items: z.array(z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), answer: z.string().max(16_384), label: z.enum(["pass", "fail"]) }).strict()).min(1).max(2_000)
}).strict().superRefine((set, ctx) => {
  if (new Set(set.items.map((item) => item.id)).size !== set.items.length) ctx.addIssue({ code: "custom", message: "labelled item ids must be distinct" });
  if (new Set(set.items.map((item) => item.answer)).size !== set.items.length) ctx.addIssue({ code: "custom", message: "labelled answers must be distinct (a repeated answer is not an independent sample)" });
});
type LabelSet = z.infer<typeof labelSetSchema>;

const judgeKeySchema = z.object({ providerId: z.string(), model: z.string(), baseUrl: z.string(), contractSha256: z.string(), rubricSha256: z.string(), systemTextSha256: z.string(),
  labelSetSha256: z.string() }).strict();
export type JudgeKey = z.infer<typeof judgeKeySchema>;
const nonceSchema = z.string().regex(/^[0-9a-f]{32}$/);
const retrySchema = z.object({ sessionId: z.string().min(1), nonce: nonceSchema, reason: z.enum(Object.keys(RETRY_REASONS) as [RetryReason, ...RetryReason[]]) }).strict();
const itemSchema = z.object({ id: z.string(), label: z.enum(["pass", "fail"]), verdict: z.enum(["pass", "fail", "error"]), sessionId: z.string().min(1),
  nonce: nonceSchema, retry: retrySchema.optional() }).strict();
const provenanceSchema = z.union([z.object({ status: z.literal("accepted"), at: z.string(), root: z.string().min(1) }).strict(),
  z.object({ status: z.literal("signed"), keyId: z.string(), root: z.string().min(1) }).strict()]);
const statedSchema = z.object({ items: z.number().int(), agreements: z.number().int(), agreement: z.number(), agreement95: z.object({ lower: z.number(), upper: z.number() }).strict(),
  kappa: z.number(), calibrated: z.boolean() }).strict();
const SCHEMA = "amc.eval-judge-calibration/v6";
const pendingSchema = z.object({ schema: z.literal(SCHEMA), status: z.literal("pending"), key: judgeKeySchema, runId: z.string().min(1), at: z.number().int() }).strict();
/** `stated` and each item's `verdict` are what the calibration found when it ran, kept for readers; at use every verdict is recounted from its session. */
const completeSchema = z.object({ schema: z.literal(SCHEMA), status: z.literal("complete"), key: judgeKeySchema, runId: z.string().min(1), rubric: z.string(), items: z.array(itemSchema).max(2_000),
  provenance: provenanceSchema, stated: statedSchema, at: z.number().int() }).strict();
const recordSchema = z.union([pendingSchema, completeSchema]);
export type CalibrationRecord = z.infer<typeof completeSchema>;
type PendingRecord = z.infer<typeof pendingSchema>;
export interface CalibrationStats { readonly items: number; readonly passLabels: number; readonly failLabels: number; readonly agreements: number;
  readonly agreement: number; readonly agreement95: { readonly lower: number; readonly upper: number }; readonly kappa: number; readonly calibrated: boolean }

export function parseLabelSet(bytes: Buffer): LabelSet {
  return labelSetSchema.parse(YAML.parse(bytes.toString("utf8")));
}

/**
 * HL-46: the rubric the judge is given: the author's rubric, then its anchors (what a passing and a failing answer look
 * like) when the check has them. Used everywhere the rubric is used, so the key's digests and the record cover anchors.
 */
export function judgeRubric(check: EvalJudgeCheck): string {
  return check.anchors === undefined ? check.rubric : `${check.rubric}\n\nAn answer that passes: ${check.anchors.pass}\nAn answer that fails: ${check.anchors.fail}`;
}

/** The model and endpoint the judge route resolves to, not the flags as typed. */
export function judgeKey(provider: TrialProviderSelection, check: EvalJudgeCheck, labelSetSha256: string): JudgeKey {
  const route = resolvedTrialRoute(provider);
  const rubric = judgeRubric(check);
  // HP-36 fourth review: the exact system text the judge sends (with a fixed placeholder for the per-call code) is part
  // of the key, so a change in how the instructions are rendered is another judge; earlier calibrations no longer match.
  return { providerId: route.providerId, model: route.model, baseUrl: route.baseUrl, contractSha256: JUDGE_PROMPT_SHA256, rubricSha256: sha256Hex(rubric),
    systemTextSha256: sha256Hex(judgeSystemPrompt(rubric, "0".repeat(32))), labelSetSha256 };
}
const keyDigest = (key: JudgeKey): string => sha256Hex(canonicalize(key));

/** Agreement with its 95 % Wilson interval, and Cohen's kappa; a judge error is a disagreement and backs neither verdict. */
export function calibrationStats(items: ReadonlyArray<{ label: "pass" | "fail"; verdict: "pass" | "fail" | "error" }>): CalibrationStats {
  const n = items.length;
  const passLabels = items.filter((item) => item.label === "pass").length, failLabels = n - passLabels;
  const agreements = items.filter((item) => item.verdict === item.label).length;
  const judgedPass = items.filter((item) => item.verdict === "pass").length, judgedFail = items.filter((item) => item.verdict === "fail").length;
  const agreement = n === 0 ? 0 : agreements / n;
  const chance = n === 0 ? 1 : (passLabels * judgedPass + failLabels * judgedFail) / (n * n);
  const kappa = chance >= 1 ? 0 : (agreement - chance) / (1 - chance);
  const interval = n === 0 ? { lower: 0, upper: 0 } : wilsonInterval(agreements, n);
  const calibrated = n >= CALIBRATION_RULE.minItems && passLabels >= CALIBRATION_RULE.minPerLabel && failLabels >= CALIBRATION_RULE.minPerLabel
    && interval.lower >= CALIBRATION_RULE.minAgreementLower95 && kappa >= CALIBRATION_RULE.minKappa;
  return { items: n, passLabels, failLabels, agreements, agreement, agreement95: { lower: interval.lower, upper: interval.upper }, kappa, calibrated };
}

/**
 * Runs the judge on every labelled item, one governed session each, stamped with this run and the item. Refuses a
 * labelled set without provenance. Before the first judge call it writes a signed pending record for the key, so a
 * reassessment that stops (a budget stop, a crash) leaves the judge uncalibrated rather than an older pass standing.
 */
export async function calibrateJudge(input: { workspace: string; provider: TrialProviderSelection; check: EvalJudgeCheck; labels: LabelSetSnapshot; label: string;
  stubTransport?: HttpTransport; amcHome?: string }): Promise<CalibrationRecord> {
  const provenance = labelProvenance(input.labels, { workspace: input.workspace, ...(input.amcHome === undefined ? {} : { amcHome: input.amcHome }) });
  if (provenance.status === "none") throw new Error(`the labelled set ${input.check.labels} (sha256 ${input.labels.sha256}) has no provenance: ${provenance.reason}. A person accepts it at a terminal with --accept-labels ${input.labels.sha256}, or it is signed (${input.check.labels}.sig.json) by a key the trust list admits`);
  const set = parseLabelSet(input.labels.bytes);
  const key = judgeKey(input.provider, input.check, input.labels.sha256);
  const runId = randomUUID();
  recordCalibration(input.workspace, { schema: SCHEMA, status: "pending", key, runId, at: Date.now() });
  const items: CalibrationRecord["items"] = [];
  for (const item of set.items) {
    const judged = await runJudge({ workspace: input.workspace, provider: input.provider, rubric: judgeRubric(input.check), answer: item.answer, label: `${input.label}:calibration`,
      casebookId: calibrationCasebook(runId), trialId: item.id, item: { key, id: item.id, answer: item.answer }, ...(input.stubTransport === undefined ? {} : { stubTransport: input.stubTransport }) });
    if (judged.reason === "judge-failed" || judged.sessionId === null || (judged.retry !== null && judged.retry.sessionId === null)) {
      throw new Error(`the judge session for item ${item.id} did not complete (${judged.detail}); the pending record stays, so this judge is uncalibrated until a calibration completes. Calibrate again later, or raise the workspace budget for eval-judge`);
    }
    items.push({ id: item.id, label: item.label, verdict: judged.verdict ?? "error", sessionId: judged.sessionId, nonce: judged.nonce,
      ...(judged.retry === null ? {} : { retry: { sessionId: judged.retry.sessionId!, nonce: judged.retry.nonce, reason: judged.retry.reason } }) });
  }
  const { items: count, agreements, agreement, agreement95, kappa, calibrated } = calibrationStats(items);
  return { schema: SCHEMA, status: "complete", key, runId, rubric: judgeRubric(input.check), items, provenance: provenance as z.infer<typeof provenanceSchema>,
    stated: { items: count, agreements, agreement, agreement95, kappa, calibrated }, at: Date.now() };
}

export function calibrationDigest(record: CalibrationRecord | PendingRecord): string {
  return sha256Hex(canonicalize(record));
}

/** Writes a record (pending or complete) as a signed row in its own sealed session; returns the record digest. */
export function recordCalibration(workspace: string, record: CalibrationRecord | PendingRecord): string {
  const recordSha256 = calibrationDigest(record);
  appendSealedEvalAudit(workspace, `${SESSION_PREFIX}${recordSha256.slice(0, 16)}-${randomUUID().slice(0, 8)}`, record.key.rubricSha256,
    { trustTier: "OBSERVED", auditType: EVAL_JUDGE_CALIBRATION_AUDIT, keySha256: keyDigest(record.key), record, recordSha256, status: record.status });
  return recordSha256;
}

export type CalibrationLookup = { readonly status: "calibrated"; readonly recordSha256: string; readonly stats: CalibrationStats } | { readonly status: "uncalibrated"; readonly detail: string };

/** The record's items against the labelled set itself: the same ids with the same labels. */
function itemsMatchLabels(record: CalibrationRecord, labels: LabelSetSnapshot): boolean {
  let set: LabelSet;
  try { set = parseLabelSet(labels.bytes); } catch { return false; } // an unparsable set backs no calibration
  const byId = new Map(set.items.map((item) => [item.id, item.label]));
  return record.items.length === set.items.length && new Set(record.items.map((item) => item.id)).size === record.items.length
    && record.items.every((item) => byId.get(item.id) === item.label);
}

interface Newest { readonly meta: Record<string, unknown>; readonly sealed: boolean }
const uncalibrated = (detail: string): CalibrationLookup => ({ status: "uncalibrated", detail });

/** Judges the newest record for this key (by ledger order); every reason it does not count is "uncalibrated". */
function judgeNewest(newest: Newest | null, key: JudgeKey, labels: LabelSetSnapshot, provenance: LabelProvenance, sessions: { workspace: string; rows: readonly EvidenceEvent[]; sealed: ReadonlySet<string> }): CalibrationLookup {
  if (newest === null) return uncalibrated("no calibration record for this provider, model, judge contract, rubric and labelled set");
  if (!newest.sealed) return uncalibrated("the newest calibration for this judge is in an unsealed session (interrupted); calibrate again");
  const parsed = recordSchema.safeParse(newest.meta.record);
  if (!parsed.success || calibrationDigest(parsed.data) !== newest.meta.recordSha256 || canonicalize(parsed.data.key) !== canonicalize(key)) {
    return uncalibrated("the newest calibration for this judge cannot be read or does not match its digest; calibrate again");
  }
  const record = parsed.data;
  if (record.status === "pending") return uncalibrated("a calibration of this judge started and has no result (it is running, or it stopped); calibrate again");
  if (!itemsMatchLabels(record, labels)) return uncalibrated("the newest calibration's items do not match the labelled set; calibrate again");
  if (provenance.status === "none") return uncalibrated(`the labelled set has no provenance now: ${provenance.reason}`);
  if (provenance.root !== record.provenance.root) return uncalibrated(`the trust root that admitted the labelled set for this calibration (${record.provenance.root.slice(0, 40)}) is not available now; calibrate again`);
  if (sha256Hex(record.rubric) !== key.rubricSha256) return uncalibrated("the newest calibration's rubric does not match its judge key; calibrate again");
  const answers = new Map(parseLabelSet(labels.bytes).items.map((item) => [item.id, item.answer]));
  const counted = sessionVerdicts({ ...sessions, runId: record.runId, items: record.items, key, answers, rubric: record.rubric });
  if ("problem" in counted) return uncalibrated(`the newest calibration's judge sessions do not stand: ${counted.problem}`);
  const stats = calibrationStats(record.items.map((item, index) => ({ label: item.label, verdict: counted.verdicts[index]! })));
  return stats.calibrated ? { status: "calibrated", recordSha256: newest.meta.recordSha256 as string, stats }
    : uncalibrated(`the newest calibration for this judge did not meet the rule (agreement 95% lower bound ${stats.agreement95.lower.toFixed(3)}, kappa ${stats.kappa.toFixed(2)}, ${stats.items} items)`);
}

/** The newest signed record for exactly this key decides; a newer pending, failed, unreadable or unsealed one retires older passes. */
export function findCalibration(workspace: string, key: JudgeKey, labels: LabelSetSnapshot, opts: { amcHome?: string } = {}): CalibrationLookup {
  const wanted = keyDigest(key);
  const rows = readBudgetEvents(workspace);
  const sealed = sealedSessionIds(workspace);
  let newest: Newest | null = null;
  for (const row of rows) { // ledger order
    if (row.event_type !== "audit" || !row.session_id.startsWith(SESSION_PREFIX)) continue;
    const meta = budgetMeta(row);
    if (meta.auditType === EVAL_JUDGE_CALIBRATION_AUDIT && meta.keySha256 === wanted) newest = { meta, sealed: sealed.has(row.session_id) };
  }
  return judgeNewest(newest, key, labels, labelProvenance(labels, { workspace, ...opts }), { workspace, rows, sealed });
}
