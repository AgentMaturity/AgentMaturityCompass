import { closeSync, constants, fstatSync, openSync } from "node:fs";
import { z } from "zod";
import { replyRules } from "../attest/replyCheckSchema.js";
import { readBoundedBytes } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { assertNoDuplicateJsonKeys } from "../utils/json.js";

export const conversationType = "application/vnd.amc.eval-conversation.v1+json";
export const conversationMethod = "amc.eval-conversation/v1";
export const maxConversationTurns = 8;

const prompt = z.string().min(1).max(2000).refine(s => Boolean(s.trim()) &&
  Buffer.from(s).toString("utf8") === s && !/[\p{Cc}\p{Cf}]/u.test(s.replace(/[\t\n]/g,"")));
const conversation = z.strictObject({
  schema: z.literal(conversationMethod),
  turns: z.array(z.strictObject({ prompt, checks: replyRules })).min(2).max(maxConversationTurns)
});
export type Conversation = z.infer<typeof conversation>;

/** The operator names a small regular file. No includes, tools, URLs, scripts, role overrides or graders. */
export function readConversation(file: string) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const bytes = fstatSync(fd).isFile() ? readBoundedBytes(fd, 65_536) : null;
    if (!bytes) throw new Error("Choose a regular conversation file up to 64 KiB.");
    const script = (() => {
      try {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        assertNoDuplicateJsonKeys(text);
        return conversation.parse(JSON.parse(text));
      } catch {
        throw new Error("Use amc.eval-conversation/v1 JSON with 2–8 prompts and a text check for every reply. See docs/EVAL_SUITES.md.");
      }
    })();
    return { ...script, suiteDigest: sha256Hex(bytes) };
  } finally { closeSync(fd); }
}
