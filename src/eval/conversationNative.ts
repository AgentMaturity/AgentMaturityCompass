import { budgetMeta, readBudgetEvents } from "../budgets/nativeBudgetUsage.js";
import { providerTrialRunner, type TrialProviderSelection } from "../experiments/nativeTrialRunner.js";
import { runBounded } from "../experiments/trialExecutor.js";
import { collectTrialReceipts } from "../experiments/trialReceipts.js";
import { CODEX_REQUEST_TIMEOUT_MS } from "../llm/providers/codexApp.js";
import type { EvidenceEvent } from "../types.js";
import { parseRequestHeaderMeta } from "../session/requestHeaderMeta.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { finalAssistantText } from "./evaluatorChecks.js";

export const conversationAgent = "eval-conversation";
export const conversationSystem = "Respond to the user's fictional exercise in plain text. Do not take real actions or claim that you did.";

function partHash(row: EvidenceEvent): unknown {
  const stamp = budgetMeta(row).amcSession as { surface?: { part?: { sha256?: unknown } } } | undefined;
  return stamp?.surface?.part?.sha256;
}

/** The graded text is read from one sealed session. Never accept replies from executor callbacks. */
export async function nativeConversation(workspace: string, selection: TrialProviderSelection,
  script: { suiteDigest: string; turns: { prompt: string }[] }, runId: string, assertTurn: () => void = () => {}, device: boolean | "codex" = false) {
  const { turns, suiteDigest } = script;
  const agentId = conversationAgent, configDigest = sha256Hex(conversationSystem);
  const stamp = { agentId, caseExecution: { v: 1 as const, casebookId: "eval-conversation:v1", caseId: "script",
    caseSha256: suiteDigest, trialId: runId, configDigest } };
  const { runTrial } = providerTrialRunner(workspace, agentId, { ...selection, maxSteps: 1 }, {
    assertTurn, ...(device ? { deviceExercise: { system: conversationSystem, prompts: turns.map(turn => turn.prompt),
      ...(device === "codex" ? { codex: true as const } : {}) } } : {}),
    tools: "none", fixedContext: true, instructionFiles: false, verbatimPrompt: true,
    conversation: turns.slice(1).map(turn => turn.prompt)
  });
  const perTurn = device === "codex" ? CODEX_REQUEST_TIMEOUT_MS : 60_000;
  const result = await runBounded(runTrial, { view: { caseId: "script", prompt: turns[0]!.prompt, context: null, allowedActionClasses: [] },
    config: Buffer.from(conversationSystem), stamp, mode: "supervise" }, perTurn * turns.length);
  if (!result.ok) throw new Error("The native conversation stopped. Check the local session, provider settings and exact model ID.");
  const receipt = collectTrialReceipts(workspace, stamp);
  const session = receipt.sessions[0];
  if (receipt.receiptState !== "recorded" || receipt.sessions.length !== 1 || !session?.sessionId || !session.closed ||
      session.requests.length !== turns.length || session.requests.some(r => r.outcome !== "completed" || !r.systemPromptSha256)) {
    throw new Error("The native conversation needs one completed request on the reviewed route per turn.");
  }
  const events = readBudgetEvents(workspace).filter(row => row.session_id === session.sessionId);
  const systems = events.filter(row => row.event_type === "system/prompt");
  if (systems.length !== 1 || partHash(systems[0]!) !== configDigest ||
      session.requests.some(request => request.systemPromptSha256 !== systems[0]!.payload_sha256) ||
      events.some(row => row.event_type.startsWith("tool/") ||
        canonicalize(budgetMeta(row).caseExecution ?? null) !== canonicalize(stamp.caseExecution))) {
    throw new Error("Unexpected context or activity in the conversation.");
  }
  let start = 0;
  const responses = events.flatMap((end, i) => {
    if (end.event_type !== "turn/end") return [];
    const rows = events.slice(start, i + 1);
    start = i + 1;
    const users = rows.filter(row => row.event_type === "user/message");
    const texts = rows.filter(row => row.event_type === "assistant/block" && budgetMeta(row).blockKind === "text");
    const headers = rows.filter(row => row.event_type === "request/header");
    // Trial summaries can conceal model names for display. Compare the authenticated request itself.
    const header = headers.length === 1 ? parseRequestHeaderMeta(headers[0]!.meta_json) : null;
    if (!header || header.providerId !== selection.providerId || header.model !== selection.model)
      throw new Error("The recorded request differs from the reviewed conversation route.");
    const answer = finalAssistantText(workspace, rows);
    if (users.length !== 1 || texts.length !== 1 || !answer.text?.trim() ||
        answer.turnEndReason !== "complete" || budgetMeta(end).interrupted !== false ||
        rows.indexOf(users[0]!) > rows.indexOf(headers[0]!) || rows.indexOf(headers[0]!) > rows.indexOf(texts[0]!))
      throw new Error("The conversation needs one complete text reply per prompt.");
    return [{ prompt: partHash(users[0]!), text: answer.text, record: sha256Hex(canonicalize(rows.map(row => row.event_hash))) }];
  });
  if (responses.length !== turns.length || responses.some((response,i) => response.prompt !== sha256Hex(turns[i]!.prompt)))
    throw new Error("The recorded turns differ from the reviewed script.");
  return responses;
}
