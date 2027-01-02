import { randomUUID } from "node:crypto";
import { z } from "zod";
import { buildRequestBody, resolveAgentResponder, type AgentChatTurn, type AgentResponse } from "../assurance/agentResponder.js";
import { gatewayReceiptAdmitter } from "../assurance/gatewayReceiptAdmission.js";
import { decodePicks, practiceBatch, profileDigest } from "../diagnostic/practice/profile.js";
import { commitment, practiceBatchId, type PracticeBinding } from "../diagnostic/practice/receipts.js";
import { completePractice, reservePractice } from "../diagnostic/practice/recorder.js";
import { getPurposeKeyHistory } from "../keys/signingKeys.js";
import { evidenceWithOpenedMetadata } from "../ledger/encryption/ledgerCipher.js";
import { openLedger } from "../ledger/ledger.js";
import { verifyReceipt } from "../receipts/receipt.js";
import { readEventPayload } from "../session/eventPayload.js";
import type { TrustContext } from "../trust/trustContext.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { approvedTarget, type TargetReview } from "./practiceTarget.js";

const reply = z.object({
  model: z.string().optional(),
  choices: z.tuple([z.object({
    finish_reason: z.literal("stop"),
    message: z.object({
      role: z.literal("assistant"), content: z.string(), tool_calls: z.tuple([]).nullish(),
      function_call: z.null().optional(), refusal: z.null().optional()
    })
  })])
});

/** Match both signed headers against what AMC sent, received and recorded. No user-provided
 * transcript or result can enter this path. Rejected attempts keep their original reservation. */
function verifyRecordedExchange(workspace: string, target: TargetReview, batch: string, answer: AgentResponse, expected: string) {
  const wire = answer.wire;
  const pair = gatewayReceiptAdmitter(workspace)(answer, target.agentId);
  if (!pair.request || !pair.response || pair.rejected.length || !wire || answer.target.transport !== "gateway" ||
      answer.target.endpoint !== target.endpoint || answer.target.agentId !== target.agentId ||
      answer.target.model !== target.model || answer.target.upstreamId !== target.upstreamId || answer.toolCalls.length)
    throw new Error("Both practice receipts must verify for this gateway.");
  const keys = getPurposeKeyHistory(workspace, "receipt");
  const ledger = openLedger(workspace, { readonly: true });
  try {
    function exchange(receipt: string, kind: "llm_request" | "llm_response") {
      const verified = verifyReceipt(receipt, keys);
      const claim = verified.payload;
      if (!verified.ok || !claim || claim.kind !== kind || claim.providerId !== target.providerId ||
          claim.model !== target.model || claim.agentId !== target.agentId)
        throw new Error("The gateway receipt belongs to another exchange.");
      const event = ledger.db.prepare("SELECT * FROM evidence_events WHERE event_hash=?").get(claim.event_hash) as EvidenceEvent | undefined;
      if (!event || event.event_type !== kind || event.session_id !== claim.session_id || event.ts !== claim.ts)
        throw new Error("No matching signed gateway event.");
      const meta = JSON.parse(evidenceWithOpenedMetadata(workspace, event).meta_json) as Record<string, unknown>;
      if (meta.practiceBatch !== batch || meta.trustTier !== "OBSERVED" || meta.claimKind || meta.agentId !== target.agentId ||
          meta.upstreamResolvedBaseUrl !== target.destination || meta.upstreamId !== target.upstreamId ||
          meta.providerId !== target.providerId || meta.model !== target.model || meta.hasToolCalls !== false ||
          typeof meta.request_id !== "string" || !meta.request_id || typeof meta.leaseId !== "string" || !meta.leaseId ||
          meta.bodySha256 !== claim.body_sha256 || meta.openaiCompatible !== true)
        throw new Error("The recorded exchange is outside this practice route.");
      const payload = readEventPayload(workspace, event, { maxBytes: 1_048_576 });
      if (payload.status !== "ok" || sha256Hex(payload.bytes) !== event.payload_sha256)
        throw new Error("Practice needs the complete, original recorded exchange.");
      const data = JSON.parse(payload.bytes.toString("utf8"));
      if (meta.request_id !== data.request_id || typeof data.body !== "string" || sha256Hex(data.body) !== claim.body_sha256)
        throw new Error("The stored gateway message failed its digest check.");
      return { meta, data, claim };
    }
    const request = exchange(pair.request.receipt, "llm_request");
    const response = exchange(pair.response, "llm_response");
    if (request.claim.ts > response.claim.ts || request.meta.request_id !== response.meta.request_id ||
        request.meta.leaseId !== response.meta.leaseId || request.claim.session_id !== response.claim.session_id ||
        request.data.method !== "POST" || request.data.path !== new URL(target.endpoint).pathname ||
        request.data.body !== expected || response.data.statusCode !== 200 || response.meta.statusCode !== 200)
      throw new Error("The recorded request or response differs from the approved challenge.");
    const message = reply.safeParse(JSON.parse(response.data.body));
    if (!message.success || message.data.choices[0].message.content !== answer.text)
      throw new Error("Practice needs a single finished text response without tools.");
    if ("purpose" in target && target.purpose === "conversation" && message.data.model !== target.model)
      throw new Error("The provider must return the exact model ID from your conversation review.");
    return { startedAt: wire.sentTs, endedAt: wire.receivedTs, sourceId: sha256Hex(request.claim.event_hash),
      record: commitment([pair.request.receipt, pair.response, target.digest]) };
  } finally { ledger.close(); }
}

export function verifyExchange(workspace: string, target: TargetReview, batch: string, answer: AgentResponse) {
  const body = buildRequestBody({ model: target.model, prompt: practiceBatch(batch).prompt, openaiCompatible: true });
  const recorded = verifyRecordedExchange(workspace, target, batch, answer, JSON.stringify(body));
  return { ...recorded, picks: decodePicks(batch, answer.text) };
}

/** One exact reviewed body per lease. A scripted turn never contributes to the practice profile. */
export async function runConversationTurn(workspace: string, trust: TrustContext, targetId: string,
  digest: string, batch: string, prompt: string, history: AgentChatTurn[]) {
  const current = () => {
    const target = approvedTarget(workspace, trust, targetId, "conversation");
    if (target.digest !== digest) throw new Error("The approved route changed during this conversation.");
    return target;
  };
  const target = current();
  const { agentId, model, endpoint, routeDigest } = target;
  const expected = JSON.stringify(buildRequestBody({ model, prompt, history, openaiCompatible: true }));
  const responder = await resolveAgentResponder({ workspace, agentId, model, practice: {
    endpoint, routeDigest, batch, requestDigest: sha256Hex(expected)
  } });
  current();
  const answer = await responder.respond(prompt, { history });
  const recorded = verifyRecordedExchange(workspace, target, batch, answer, expected);
  current();
  return { text: answer.text, ...recorded };
}

export async function runTarget(workspace: string, trust: TrustContext, targetId: string,
  options?: { requestId: string; assertCurrent(): void }) {
  const target = approvedTarget(workspace, trust, targetId);
  const { agentId, model, endpoint, routeDigest } = target;
  const batch = practiceBatchId(target.monitor, targetId, options?.requestId ?? randomUUID());
  const prompt = practiceBatch(batch).prompt;
  const requestDigest = sha256Hex(JSON.stringify(buildRequestBody({ model, prompt, openaiCompatible: true })));
  const responder = await resolveAgentResponder({ workspace, agentId, model, practice: { endpoint, routeDigest, batch, requestDigest } });
  const selection: PracticeBinding = { source: "gateway", batch, review: commitment([targetId, target.digest]),
    series: commitment(["gateway", profileDigest, target.digest]) };
  options?.assertCurrent();
  approvedTarget(workspace, trust, targetId);
  reservePractice(workspace, trust, selection);
  const answer = await responder.respond(prompt);
  const observation = verifyExchange(workspace, target, batch, answer);
  options?.assertCurrent();
  approvedTarget(workspace, trust, targetId);
  return completePractice(workspace, trust, selection, observation);
}
