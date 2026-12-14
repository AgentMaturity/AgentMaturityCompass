import { randomUUID } from "node:crypto";
import jcs from "canonicalize";
import type { AgentChatTurn } from "../assurance/agentResponder.js";
import { ed25519Signer, signDsse, verifyDsse } from "../attest/dsse.js";
import { recordingMonitor } from "../attest/recordingMonitor.js";
import { matchReplyRules } from "../attest/replyTerms.js";
import { getSigningKey, getSigningPublicKeyPem } from "../crypto/keys.js";
import { resolvedTrialRoute } from "../experiments/nativeTrialRunner.js";
import { openLedger } from "../ledger/ledger.js";
import { approvedTarget, revokeCommand } from "../targets/practiceTarget.js";
import { runConversationTurn } from "../targets/runTarget.js";
import type { TrustContext } from "../trust/trustContext.js";
import { sha256Hex } from "../utils/hash.js";
import { conversationAgent, conversationSystem, nativeConversation } from "./conversationNative.js";
import { conversationMethod as method, conversationType as type, readConversation, type Conversation } from "./conversationScript.js";

const digest = (object: unknown) => sha256Hex(jcs(object)!);
type Selection = { target?: string; provider?: string; model?: string; approveConversation?: string };

function routeFor(workspace: string, trust: TrustContext, selection: Selection) {
  if (selection.target !== undefined) {
    const target = approvedTarget(workspace, trust, selection.target, "conversation");
    return { source: "gateway" as const, targetId: selection.target, agentId: target.agentId,
      destination: target.destination, providerId: target.providerId, model: target.model, routeDigest: target.digest };
  }
  const providerId = selection.provider ?? "stub";
  if (providerId === "stub" && selection.model !== undefined) throw new Error("The stub uses its built-in model.");
  const native = resolvedTrialRoute({ providerId, model: selection.model });
  return { source: "native" as const, agentId: conversationAgent, providerId, model: native.model,
    destination: providerId === "stub" ? "in-process" : native.baseUrl, routeDigest: digest([native, conversationSystem]) };
}
type Route = ReturnType<typeof routeFor>;

function evaluate(turn: Conversation["turns"][number], observed: { text: string; record: string }, index: number) {
  const { text, record } = observed;
  if (!text.trim() || Buffer.byteLength(text) > 65_536 || Buffer.from(text).toString("utf8") !== text)
    throw new Error("Each conversation turn requires one bounded text reply.");
  const checks = matchReplyRules(text, turn.checks);
  return { turn: index + 1, record, promptDigest: sha256Hex(turn.prompt), textDigest: sha256Hex(text),
    checksDigest: digest(turn.checks), checks, matched: checks.every(rule => rule.passed) };
}

async function exchange(workspace: string, trust: TrustContext, route: Route,
  script: ReturnType<typeof readConversation>, runId: string) {
  if (route.source === "native") {
    const responses = await nativeConversation(workspace, { providerId: route.providerId, model: route.model }, script, runId);
    return responses.map((response, i) => evaluate(script.turns[i]!, response, i));
  }
  const history: AgentChatTurn[] = [];
  const replies: ReturnType<typeof evaluate>[] = [];
  for (const [index, turn] of script.turns.entries()) {
    const batch = digest([method, runId, index, route.routeDigest, script.suiteDigest]).slice(0, 24);
    const response = await runConversationTurn(workspace, trust, route.targetId, route.routeDigest, batch, turn.prompt, history);
    replies.push(evaluate(turn, response, index));
    history.push({ role: "user", content: turn.prompt }, { role: "assistant", content: response.text });
  }
  return replies;
}

/** A signed local record of an executed text test. No practice credit or independent completion verdict. */
function record(workspace: string, trust: TrustContext, item: {
  phase: "begin" | "result" | "incomplete"; at: number; runId: string; monitor: string; key: string; suiteDigest: string
  tier?: "OBSERVED" | "SELF_REPORTED"
}) {
  if (recordingMonitor(workspace, trust) !== item.monitor) throw new Error("Recorder changed during conversation.");
  const signer = ed25519Signer(getSigningKey(workspace, "artifact-seal"));
  if (item.key !== signer.keyid) throw new Error("The conversation signing key changed.");
  const envelope = signDsse(type, Buffer.from(jcs(item)!), signer);
  if (!verifyDsse(envelope, type, new Map([[item.key, signer.publicKeyPem]])).ok)
    throw new Error("The conversation summary failed verification.");
  const payload = jcs(envelope)!;
  const sessionId = `eval-conversation-v1-${item.runId}-${item.phase}`;
  const ledger = openLedger(workspace);
  try {
    ledger.startSession({ sessionId, runtime: "amc", binaryPath: "amc-eval-conversation", binarySha256: sha256Hex(method) });
    try {
      const eventId = ledger.appendEvidence({ sessionId, runtime: "amc", eventType: "audit", ts: item.at, payload,
        inline: true, payloadExt: "json", meta: { auditType: "EVAL_CONVERSATION_V1", phase: item.phase,
          trustTier: item.tier ?? "SELF_REPORTED", claimKind: item.tier === "OBSERVED" ? "observed" : "synthetic_example" } });
      return { eventId, proof: { envelope, publicKeyPem: signer.publicKeyPem } };
    } finally { ledger.sealSession(sessionId); }
  } finally { ledger.close(); }
}

export async function runConversation(workspace: string, trust: TrustContext, file: string, selection: Selection) {
  const script = readConversation(file);
  const route = routeFor(workspace, trust, selection);
  const monitor = recordingMonitor(workspace, trust);
  const key = sha256Hex(getSigningPublicKeyPem(workspace, "artifact-seal"));
  const review = { ...route, method, key, monitor, suiteDigest: script.suiteDigest, turns: script.turns.length,
    modelCheck: route.source === "native" && route.providerId === "stub" ? "example" as const : "provider-label" as const,
    canRecallMessages: false, maxRequestsPerTurn: 1, revokeCommand: route.source === "gateway" ? revokeCommand(route.targetId) : null,
    upstreamActions: route.source === "gateway" ? "unknown" : "none", messagesRecorded: true,
    mayIncurCharges: route.source === "gateway" || route.providerId !== "stub",
    scope: "reply-text" as const, history: "same-route" as const, tools: "none" as const, maxOutputTokensPerTurn: 1024 };
  const reviewDigest = digest(review);
  if (selection.approveConversation === undefined) return { ...review, phase: "review" as const, reviewDigest };
  if (selection.approveConversation !== reviewDigest) throw new Error("Review the current script and route before running this conversation.");
  const runId = randomUUID();
  const identity = { method, runId, monitor, key, suiteDigest: review.suiteDigest, turns: review.turns,
    modelCheck: review.modelCheck, requestedModelSha256: sha256Hex(route.model),
    source: route.source, routeDigest: route.routeDigest, scope: review.scope, reviewDigest };
  const begin = { ...identity, phase: "begin" as const, at: Date.now() };
  record(workspace, trust, begin);
  const started = digest(begin);
  let replies: Awaited<ReturnType<typeof exchange>>;
  try {
    replies = await exchange(workspace, trust, route, script, runId);
    if (digest(route) !== digest(routeFor(workspace, trust, selection))) throw new Error("The destination changed during this conversation.");
  } catch (error) {
    record(workspace, trust, { ...identity, phase: "incomplete", at: Date.now() });
    throw error;
  }
  const tier = route.source === "native" && route.providerId === "stub" ? "SELF_REPORTED" as const : "OBSERVED" as const;
  const outcome = { ...identity, phase: "result" as const, started, at: Date.now(), tier, replies,
    matched: replies.filter(reply => reply.matched).length };
  const recorded = record(workspace, trust, outcome);
  if (recordingMonitor(workspace, trust) !== monitor) throw new Error("Cannot verify the recorded conversation.");
  return { ...outcome, ...recorded };
}
