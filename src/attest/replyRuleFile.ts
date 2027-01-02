import { canonicalize } from "../utils/json.js";
import { replyRules, type ReplyVerdict } from "./replyCheckSchema.js";
import { exactReplyBytes, readReplyText } from "./replyTextFile.js";
import { matchReplyRules } from "./replyTerms.js";

/** The file is the entire preimage of the signed rules digest. No wrapper, code, task ID or terminal newline. */
export function replyRuleFile(input: unknown): Uint8Array {
  const checks = replyRules.parse(input);
  const encoder = new TextEncoder();
  for (const value of Object.values(checks)) {
    if (typeof value === "string" && readReplyText(encoder.encode(value)) !== value)
      throw new Error("This rule has hidden or unsupported text.");
  }
  return encoder.encode(canonicalize(checks));
}

/** Call after authenticating the run and the checker's reservation and proof. A mismatch cannot confirm any rule. */
export async function replayReplyRules(file: Uint8Array, reply: string, checksDigest: string, verdict: ReplyVerdict) {
  const text = readReplyText(file);
  if (!text || !await exactReplyBytes(text, checksDigest)) return;
  try {
    const checks = replyRules.parse(JSON.parse(text));
    const original = replyRuleFile(checks);
    if (file.length !== original.length || !file.every((byte, index) => byte === original[index])) return;
    if (!await exactReplyBytes(reply, verdict.textDigest)) return;
    const rules = matchReplyRules(reply, checks);
    const status = rules.every(rule => rule.passed) ? "passed" : "did-not-pass";
    if (status !== verdict.status || canonicalize(rules) !== canonicalize(verdict.rules)) return;
    return { status, checks, rules };
  } catch { return; }
}
