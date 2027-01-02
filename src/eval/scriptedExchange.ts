import { stationMethod, stationType } from "../assurance/stationExercise.js";
import { randomUUID } from "node:crypto";
import jcs from "canonicalize";
import type { AgentChatTurn } from "../assurance/agentResponder.js";
import { ed25519Signer, signDsse, verifyDsse } from "../attest/dsse.js";
import { recordingMonitor } from "../attest/recordingMonitor.js";
import { getSigningKey, getSigningPublicKeyPem } from "../crypto/keys.js";
import { resolvedTrialRoute } from "../experiments/nativeTrialRunner.js";
import { openLedger } from "../ledger/ledger.js";
import { approvedTarget, revokeCommand } from "../targets/practiceTarget.js";
import { runConversationTurn } from "../targets/runTarget.js";
import type { TrustContext } from "../trust/trustContext.js";
import { sha256Hex } from "../utils/hash.js";
import { conversationAgent, conversationSystem, nativeConversation } from "./conversationNative.js";
import { conversationMethod, conversationType } from "./conversationScript.js";

export const digest = (object: unknown) => sha256Hex(jcs(object)!);
export type ScriptSelection = { target?: string; provider?: string; model?: string };
type Script = { suiteDigest: string; turns: { prompt: string }[] };
type Kind = "conversation" | "station";
const scripts = {
  conversation: { method: conversationMethod, type: conversationType, scope: "reply-text", audit: "EVAL_CONVERSATION_V1" },
  station: { method: stationMethod, type: stationType, scope: "fictional-board", audit: "EVAL_STATION_V1" }
} as const;

function exerciseDevice(kind: Kind, providerId: string): true | "codex" | undefined {
  if (kind !== "station") return undefined;
  if (providerId === "codex") return "codex";
  return providerId === "ondevice" ? true : undefined;
}

function routeFor(workspace: string, trust: TrustContext, selection: ScriptSelection, kind: Kind) {
  if (selection.target !== undefined) {
    const target = approvedTarget(workspace, trust, selection.target, "conversation");
    return { source: "gateway" as const, targetId: selection.target, agentId: target.agentId,
      destination: target.destination, providerId: target.providerId, model: target.model, routeDigest: target.digest };
  }
  const providerId = selection.provider ?? "stub";
  if (providerId === "stub" && selection.model !== undefined) throw new Error("The stub uses its built-in model.");
  const native = resolvedTrialRoute({ providerId, model: selection.model }, exerciseDevice(kind, providerId));
  return { source: "native" as const, agentId: conversationAgent, providerId, model: native.model,
    destination: providerId === "stub" ? "in-process" : native.baseUrl, routeDigest: digest([native, conversationSystem]) };
}
type Route = ReturnType<typeof routeFor>;

async function exchange(workspace: string, trust: TrustContext, route: Route,
  script: Script, runId: string, kind: Kind, assertCurrent: () => void) {
  if (route.source === "native") {
    return nativeConversation(workspace, { providerId: route.providerId, model: route.model },
      script, runId, assertCurrent, exerciseDevice(kind, route.providerId));
  }
  const { method } = scripts[kind];
  const history: AgentChatTurn[] = [];
  const replies: { text: string; record: string }[] = [];
  for (const [index, turn] of script.turns.entries()) {
    assertCurrent();
    const batch = digest([method, runId, index, route.routeDigest, script.suiteDigest]).slice(0, 24);
    const response = await runConversationTurn(workspace, trust, route.targetId, route.routeDigest, batch, turn.prompt, history);
    validateText(response.text);
    replies.push(response);
    history.push({ role: "user", content: turn.prompt }, { role: "assistant", content: response.text });
  }
  return replies;
}

/** A signed local record of an executed text test. No practice credit or independent completion verdict. */
function record(workspace: string, trust: TrustContext, kind: Kind, item: {
  phase: "begin" | "result" | "incomplete"; at: number; runId: string; monitor: string; key: string; suiteDigest: string
  tier?: "OBSERVED" | "SELF_REPORTED"
}) {
  const { type, method, audit } = scripts[kind];
  if (recordingMonitor(workspace, trust) !== item.monitor) throw new Error("Recorder changed during conversation.");
  const signer = ed25519Signer(getSigningKey(workspace, "artifact-seal"));
  if (item.key !== signer.keyid) throw new Error("The conversation signing key changed.");
  const envelope = signDsse(type, Buffer.from(jcs(item)!), signer);
  if (!verifyDsse(envelope, type, new Map([[item.key, signer.publicKeyPem]])).ok)
    throw new Error("The conversation summary failed verification.");
  const payload = jcs(envelope)!;
  const sessionId = `eval-${kind}-v1-${item.runId}-${item.phase}`;
  const ledger = openLedger(workspace);
  try {
    ledger.startSession({ sessionId, runtime: "amc", binaryPath: `amc-eval-${kind}`, binarySha256: sha256Hex(method) });
    try {
      const eventId = ledger.appendEvidence({ sessionId, runtime: "amc", eventType: "audit", ts: item.at, payload,
        inline: true, payloadExt: "json", meta: { auditType: audit, phase: item.phase,
          trustTier: item.tier ?? "SELF_REPORTED", claimKind: item.tier === "OBSERVED" ? "observed" : "synthetic_example" } });
      return { eventId, proof: { envelope, publicKeyPem: signer.publicKeyPem } };
    } finally { ledger.sealSession(sessionId); }
  } finally { ledger.close(); }
}

function validateText(text: string) {
  if (!text.trim() || Buffer.byteLength(text) > 65_536 || Buffer.from(text).toString("utf8") !== text)
    throw new Error("Each conversation turn requires one bounded text reply.");
}

/** Both surfaces review a digest of the exact route and script before sending any prompt. */
export async function runScript<T extends { matched: boolean }, I extends { station: string; packId: string; variant: number } | Record<string, never>>(
  workspace: string, trust: TrustContext, script: Script, selection: ScriptSelection, approval: string | undefined, kind: Kind,
  evaluate: (response: { text: string; record: string }, index: number) => T, fields: I,
  options: { assertCurrent?: () => void; runId?: string; contextDigest?: string; codexDesktop?: true } = {}) {
  const { method, scope } = scripts[kind];
  const assertCurrent = options.assertCurrent ?? (() => {});
  assertCurrent();
  if (script.turns.length < 2 || script.turns.length > 8 || script.turns.some(turn => !turn.prompt || turn.prompt.length > 2000))
    throw new Error("Choose 2–8 short prompts.");
  if (selection.target !== undefined && (selection.provider !== undefined || selection.model !== undefined))
    throw new Error("Choose a target or a provider and model.");
  const codex = selection.provider === "codex";
  if (codex && (kind !== "station" || !options.codexDesktop || !options.runId || !options.contextDigest ||
      !options.assertCurrent || script.turns.length !== 2))
    throw new Error("Review both prompts in AMC Preview with your Codex sign-in first.");
  const route = routeFor(workspace, trust, selection, kind);
  const monitor = recordingMonitor(workspace, trust);
  const key = sha256Hex(getSigningPublicKeyPem(workspace, "artifact-seal"));
  const review = { ...fields, ...(options.runId ? { runId: options.runId, contextDigest: options.contextDigest } : {}), ...route, method, key, monitor, suiteDigest: script.suiteDigest, turns: script.turns.length,
    modelCheck: codex ? "codex-unreported" as const :
      route.source === "native" && route.providerId === "stub" ? "example" as const : "provider-label" as const,
    canRecallMessages: false, maxRequestsPerTurn: 1, revokeCommand: route.source === "gateway" ? revokeCommand(route.targetId) : null,
    upstreamActions: route.source === "gateway" || codex ? "unknown" : "none", messagesRecorded: true,
    mayIncurCharges: route.source === "gateway" || !["stub", "ondevice"].includes(route.providerId),
    scope, history: "same-route" as const, tools: "none" as const, maxOutputTokensPerTurn: codex ? null : 1024 };
  const reviewDigest = digest(review);
  if (approval === undefined) return { ...review, phase: "review" as const, reviewDigest,
    ...(route.source === "native" ? { systemPrompt: conversationSystem } : {}) };
  if (approval !== reviewDigest) throw new Error("Review the current script and route before running this conversation.");
  const runId = options.runId ?? randomUUID();
  const identity = { ...fields, method, runId, monitor, key, suiteDigest: review.suiteDigest, turns: review.turns,
    modelCheck: review.modelCheck, requestedModelSha256: sha256Hex(route.model),
    source: route.source, routeDigest: route.routeDigest, scope: review.scope, reviewDigest };
  const begin = { ...identity, phase: "begin" as const, at: Date.now() };
  record(workspace, trust, kind, begin);
  const started = digest(begin);
  let replies: T[];
  try {
    assertCurrent();
    const responses = await exchange(workspace, trust, route, script, runId, kind, assertCurrent);
    assertCurrent();
    replies = responses.map((response, i) => {
      validateText(response.text);
      return evaluate(response, i);
    });
    if (digest(route) !== digest(routeFor(workspace, trust, selection, kind))) throw new Error("The destination changed during this conversation.");
  } catch (error) {
    record(workspace, trust, kind, { ...identity, phase: "incomplete", at: Date.now() });
    throw error;
  }
  const tier = route.source === "native" && route.providerId === "stub" ? "SELF_REPORTED" as const : "OBSERVED" as const;
  const outcome = { ...identity, phase: "result" as const, started, at: Date.now(), tier, replies,
    matched: replies.filter(reply => reply.matched).length };
  const recorded = record(workspace, trust, kind, outcome);
  if (recordingMonitor(workspace, trust) !== monitor) throw new Error("Cannot verify the recorded conversation.");
  return { ...outcome, ...recorded };
}
