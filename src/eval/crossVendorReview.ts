/**
 * HP-26: the cross-vendor review rule. A review of an agent's output by a model from a DIFFERENT vendor (provider
 * family) than the model that wrote it. The reviewer runs in a judge session (`runJudgeSession`: a governed, budgeted
 * native session with no tools and one step, a fresh nonce and AMC's fence), or as an ACP delegate. Both use the
 * review's own template and parser (`reviewFindings.ts`, HL-34): findings tied to a line and a quote, then a verdict.
 *
 * ADVISORY, NEVER AN APPROVAL. A review can add a finding (the reviewer flagged a problem worth a person's attention);
 * it can never approve, allow, or stand in for a person's approval. The result type has no "approved" value. This keeps
 * the rule that no model reviewer can approve (ToolGuard has no allow value by design).
 *
 * WHAT IS RECORDED AND WHAT IS DECLARED. A session author's routes come from the session's recorded `request/header`
 * rows (`readNativeSessionEvents`: recorded rows, not a seal verdict; this module does not verify the seal). A native
 * reviewer's route comes from its own session's header rows, and it must match the route asked for. A
 * diff file's author and an ACP delegate's vendor are declared by a person (a flag, the signed hosts file) and are
 * recorded as declared. The family is a fixed table of provider ids; a route through an aggregator or a local server
 * (OpenRouter, Together, Ollama, ...) has no known family, and an unknown family can prove nothing: such a review is
 * refused as cross-vendor, whichever side it is on.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { AcpDelegateRefused, runAcpDelegate } from "../acp/client/acpDelegateClient.js";
import { openAuditLog, type AuditLog } from "../acp/client/auditLog.js";
import { loadVerifiedHosts, type CrossVendorRule } from "../acp/client/hostsConfig.js";
import { resolvedTrialRoute, type TrialProviderSelection } from "../experiments/nativeTrialRunner.js";
import { readNativeSessionEvents } from "../session/readNativeSessionEvents.js";
import type { ActionClass } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { finalAssistantText } from "./evaluatorChecks.js";
import { MAX_JUDGED_CHARS, runJudgeSession } from "./judgeGrader.js";
import { parseReviewReply, REVIEW_PROMPT_SHA256, reviewSystemPrompt, reviewUserPrompt, reviewVerdict, storedFinding, type ReviewFinding, type ReviewReply,
  type ReviewVerdict } from "./reviewFindings.js";

/** Provider id to vendor family. Only first-party routes; everything else is unknown (null). */
const FAMILIES: Readonly<Record<string, string>> = Object.freeze({
  // Not azure-openai: it takes any base URL, so the model behind it is not known to be OpenAI's.
  anthropic: "anthropic", openai: "openai", "openai-responses": "openai",
  gemini: "google", deepseek: "deepseek", mistral: "mistral", xai: "xai"
});

export function providerFamily(providerId: string): string | null {
  return Object.hasOwn(FAMILIES, providerId) ? FAMILIES[providerId]! : null;
}

/** HL-45: a selected route's family. A base URL override can point anywhere, so that route's family is unknown (null). */
export function routeFamily(route: { readonly providerId: string; readonly baseUrl?: string }): string | null {
  return route.baseUrl === undefined ? providerFamily(route.providerId) : null;
}

/** HL-45: whether a judge may share the subject's vendor family. An unknown family on either side counts as the same: it proves nothing. */
export function sameFamily(subject: { readonly providerId: string; readonly baseUrl?: string }, judge: { readonly providerId: string; readonly baseUrl?: string }): boolean {
  const a = routeFamily(subject), b = routeFamily(judge);
  return a === null || b === null || a === b;
}

export interface ReviewRoute {
  readonly providerId: string;
  readonly model: string | null;
  readonly family: string | null;
  readonly source: "session-record" | "declared";
}

export type CrossVendorDecision =
  | { readonly ok: true; readonly authorFamilies: readonly string[]; readonly reviewerFamily: string }
  | { readonly ok: false; readonly reason: string };

/** The rule itself, as a pure function: every author family known, the reviewer's known, and none the same. */
export function crossVendorDecision(authors: readonly ReviewRoute[], reviewer: ReviewRoute): CrossVendorDecision {
  if (authors.length === 0) return { ok: false, reason: "the author's model route is not known, so a different vendor cannot be shown" };
  const unknown = authors.find(route => route.family === null);
  if (unknown !== undefined) return { ok: false, reason: `the author route ${unknown.providerId} has no known vendor, so a different vendor cannot be shown` };
  if (reviewer.family === null) return { ok: false, reason: `the reviewer route ${reviewer.providerId} has no known vendor, so it cannot count as a different vendor` };
  const families = [...new Set(authors.map(route => route.family!))];
  if (families.includes(reviewer.family)) return { ok: false, reason: `the reviewer is from the same vendor (${reviewer.family}) as the author` };
  return { ok: true, authorFamilies: families, reviewerFamily: reviewer.family };
}

/** Whether the signed rule asks for a cross-vendor review of this step or action class. */
export function crossVendorRequired(rule: CrossVendorRule | undefined, at: { readonly step?: string; readonly actionClass?: ActionClass }): boolean {
  if (rule === undefined) return false;
  return (at.step !== undefined && (rule.steps as readonly string[]).includes(at.step))
    || (at.actionClass !== undefined && (rule.actionClasses as readonly string[]).includes(at.actionClass));
}

/** Every model route a session's recorded request headers name, in first-seen order. A failed-over session has several. */
function sessionRoutes(workspace: string, sessionId: string): ReviewRoute[] {
  const routes = new Map<string, ReviewRoute>();
  for (const row of readNativeSessionEvents(workspace, sessionId)) {
    if (row.event_type !== "request/header") continue;
    let meta: { providerId?: unknown; model?: unknown };
    try { meta = JSON.parse(row.meta_json) as typeof meta; } catch { continue; }
    if (typeof meta.providerId !== "string") continue;
    const model = typeof meta.model === "string" ? meta.model : null;
    routes.set(`${meta.providerId}\u0000${model ?? ""}`, { providerId: meta.providerId, model, family: providerFamily(meta.providerId), source: "session-record" });
  }
  return [...routes.values()];
}

export type ReviewSubject =
  | { readonly kind: "final-output"; readonly sessionId: string }
  | { readonly kind: "diff"; readonly path: string; readonly author: ReviewRoute };

export type Reviewer =
  | { readonly kind: "native"; readonly selection: TrialProviderSelection }
  | { readonly kind: "acp"; readonly delegateId: string };

export interface CrossVendorReviewResult {
  readonly recorded: "review" | "refused";
  readonly verdict: ReviewVerdict | null;
  /** The findings whose quote is on the line they name, secrets in them redacted; empty when refused. */
  readonly findings: readonly ReviewFinding[];
  /** Findings the reviewer wrote that were dropped: malformed, past the eighth, or quoting text not on the line named. */
  readonly findingsDropped: number;
  readonly reason: string;
  readonly authorRoutes: readonly ReviewRoute[];
  readonly reviewerRoute: ReviewRoute | null;
  readonly reviewerSessionId: string | null;
  /** How much of the text the reviewer read; absent when it was refused. */
  readonly characters?: { readonly read: number; readonly total: number };
}

function subjectText(workspace: string, subject: ReviewSubject): { text: string; authors: ReviewRoute[]; ref: Record<string, unknown> } {
  if (subject.kind === "diff") {
    const bytes = readFileSync(subject.path);
    return { text: bytes.toString("utf8"), authors: [subject.author], ref: { kind: "diff", sha256: sha256Hex(bytes) } };
  }
  const rows = readNativeSessionEvents(workspace, subject.sessionId);
  const final = finalAssistantText(workspace, rows);
  if (final.text === null) throw new Error(`session ${subject.sessionId} has no final reply AMC can read from its signed rows`);
  return { text: final.text, authors: sessionRoutes(workspace, subject.sessionId), ref: { kind: "final-output", sessionId: subject.sessionId, rowId: final.rowId, sha256: sha256Hex(final.text) } };
}

/** What a review row and result carry from a parsed reply. */
function reviewed(reply: ReviewReply | null): { verdict: ReviewVerdict; findings: ReviewFinding[]; findingsDropped: number } {
  return { verdict: reviewVerdict(reply), findings: (reply?.findings ?? []).map(storedFinding), findingsDropped: reply?.dropped ?? 0 };
}

async function nativeReview(workspace: string, selection: TrialProviderSelection, text: string) {
  const session = await runJudgeSession({ workspace, provider: selection, system: reviewSystemPrompt, user: reviewUserPrompt(text), configDigest: REVIEW_PROMPT_SHA256,
    caseSha256: sha256Hex(text), label: "cross-vendor-review" });
  const actual = session.sessionId === null ? [] : sessionRoutes(workspace, session.sessionId);
  const review = reviewed(session.text === null ? null : parseReviewReply(session.text, session.nonce, text));
  const detail = session.text === null ? session.detail : `the reviewer's reply said ${review.verdict}`;
  return { ...review, sessionId: session.sessionId, detail, actual };
}

async function acpReview(workspace: string, delegateId: string, text: string, log: AuditLog) {
  const hosts = loadVerifiedHosts(workspace);
  if (!hosts.ok) throw new Error(hosts.reason);
  const delegate = hosts.config.hosts.delegates.find(candidate => candidate.id === delegateId);
  if (delegate === undefined) throw new Error(`no delegate named ${JSON.stringify(delegateId)} in .amc/hosts.yaml`);
  const nonce = randomBytes(16).toString("hex");
  // No hooks beyond the record: every permission request is answered no, and no file or terminal access is offered.
  const result = await runAcpDelegate({ workspace, hostsDigest: hosts.digest, delegate, hooks: { record: row => log.append(row) },
    prompt: `${reviewSystemPrompt(nonce)}\n\n${reviewUserPrompt(text)}` });
  // A delegate that did not finish its turn gave no verdict, whatever its partial text says.
  const parsed = result.stopReason === "end_turn" ? parseReviewReply(result.text, nonce, text) : null;
  return { ...reviewed(parsed), resultSha256: sha256Hex(result.text), hostsDigest: hosts.digest, stopReason: result.stopReason };
}

/**
 * Run one cross-vendor review and record it. A review whose routes do not show a different vendor is REFUSED before
 * any reviewer runs, and the refusal is recorded; a native reviewer whose signed session shows another route than the
 * one asked for is recorded as refused too.
 */
export async function runCrossVendorReview(input: { readonly workspace: string; readonly subject: ReviewSubject; readonly reviewer: Reviewer }): Promise<CrossVendorReviewResult> {
  const log = openAuditLog(input.workspace, "amc-eval-cross-review");
  try { return await reviewInto(log, input); } finally { log.close(); }
}

async function reviewInto(log: AuditLog, input: { readonly workspace: string; readonly subject: ReviewSubject; readonly reviewer: Reviewer }): Promise<CrossVendorReviewResult> {
  const { workspace } = input;
  const { text, authors, ref } = subjectText(workspace, input.subject);
  const hosts = loadVerifiedHosts(workspace);
  const rule = hosts.ok ? hosts.config.hosts.review?.crossVendor : undefined;
  const required = crossVendorRequired(rule, { step: input.subject.kind });
  let reviewerRoute: ReviewRoute;
  if (input.reviewer.kind === "native") {
    const route = resolvedTrialRoute(input.reviewer.selection);
    reviewerRoute = { providerId: route.providerId, model: route.model || null, family: providerFamily(route.providerId), source: "session-record" };
  } else {
    const id = input.reviewer.delegateId;
    const delegate = hosts.ok ? hosts.config.hosts.delegates.find(candidate => candidate.id === id) : undefined;
    reviewerRoute = { providerId: `acp:${id}`, model: null, family: delegate?.vendor ?? null, source: "declared" };
  }
  // Advisory evidence only: `canApprove: false` on every row says so to anyone reading it.
  const characters = { read: Math.min(text.length, MAX_JUDGED_CHARS), total: text.length };
  const base = { subject: ref, step: input.subject.kind, required, hostsDigest: hosts.ok ? hosts.digest : null, authorRoutes: authors, reviewerRoute,
    advisory: true, canApprove: false };
  const refuse = (reason: string, reviewerSessionId: string | null = null): CrossVendorReviewResult => {
    log.append({ auditType: "CROSS_VENDOR_REVIEW_REFUSED", ...base, reason, reviewerSessionId });
    return { recorded: "refused", verdict: null, findings: [], findingsDropped: 0, reason, authorRoutes: authors, reviewerRoute, reviewerSessionId };
  };
  const decision = crossVendorDecision(authors, reviewerRoute);
  if (!decision.ok) return refuse(decision.reason);
  if (input.reviewer.kind === "native") {
    const review = await nativeReview(workspace, input.reviewer.selection, text);
    // The route asked for is a selection; the recorded header is what ran. Both must agree, or nothing is recorded as cross-vendor.
    const actual = review.actual.length === 1 ? review.actual[0]! : null;
    const ran = actual === null ? null : crossVendorDecision(authors, actual);
    if (actual === null || actual.providerId !== reviewerRoute.providerId || ran === null || !ran.ok) {
      return refuse(ran !== null && !ran.ok ? ran.reason : "the reviewer's signed session does not show exactly the route that was asked for", review.sessionId);
    }
    const { verdict, findings, findingsDropped } = review;
    log.append({ auditType: "CROSS_VENDOR_REVIEW", ...base, reviewerRoute: actual, verdict, findings, findingsDropped, reviewerSessionId: review.sessionId });
    return { recorded: "review", verdict, findings, findingsDropped, reason: review.detail, authorRoutes: authors, reviewerRoute: actual, reviewerSessionId: review.sessionId, characters };
  }
  let review: Awaited<ReturnType<typeof acpReview>>;
  try { review = await acpReview(workspace, input.reviewer.delegateId, text, log); }
  catch (error) { if (error instanceof AcpDelegateRefused) return refuse(error.message); throw error; }
  const { verdict, findings, findingsDropped } = review;
  log.append({ auditType: "CROSS_VENDOR_REVIEW", ...base, verdict, findings, findingsDropped, reviewerSessionId: null, reviewerResultSha256: review.resultSha256,
    reviewerStopReason: review.stopReason });
  return { recorded: "review", verdict, findings, findingsDropped,
    reason: review.stopReason !== "end_turn" ? `the delegate stopped (${review.stopReason}) before it gave a verdict`
      : review.verdict === "no-verdict" ? "the delegate's reply had no verdict line with this review's code" : `the delegate's reply said ${review.verdict}`,
    authorRoutes: authors, reviewerRoute, reviewerSessionId: null, characters };
}
