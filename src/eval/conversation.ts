import { matchReplyRules } from "../attest/replyTerms.js";
import type { TrustContext } from "../trust/trustContext.js";
import { sha256Hex } from "../utils/hash.js";
import { readConversation, type Conversation } from "./conversationScript.js";
import { digest, runScript, type ScriptSelection } from "./scriptedExchange.js";

function evaluate(turn: Conversation["turns"][number], observed: { text: string; record: string }, index: number) {
  const { text, record } = observed;
  const checks = matchReplyRules(text, turn.checks);
  return { turn: index + 1, record, promptDigest: sha256Hex(turn.prompt), textDigest: sha256Hex(text),
    checksDigest: digest(turn.checks), checks, matched: checks.every(rule => rule.passed) };
}

export async function runConversation(workspace: string, trust: TrustContext, file: string,
  selection: ScriptSelection & { approveConversation?: string }) {
  const script = readConversation(file);
  return runScript(workspace, trust, script, selection, selection.approveConversation, "conversation",
    (response, index) => evaluate(script.turns[index]!, response, index), {});
}
