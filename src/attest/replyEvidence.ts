import { z } from "zod";
import type { ReplyVerdict } from "./replyCheckSchema.js";
import { replayReplyRules, replyRuleFile } from "./replyRuleFile.js";
import { exactReplyBytes, readReplyText, replyFileLimit } from "./replyTextFile.js";
import { fileSchema, replyFileTarget, runSummaryByteLimit, type RunManifest } from "./runManifestSchema.js";

const kind = "amc.reply-evidence/v1";
const file = z.strictObject({
  kind: z.literal(kind),
  manifest: fileSchema,
  reply: z.string().min(1).max(replyFileLimit),
  // Keep the original file text. Do not trim or normalize a supplied rule.
  textChecks: z.string().min(1).max(replyFileLimit).optional()
});
const invalid = "The saved reply or checks do not match this run. Use the original file.";
const unavailable = "AMC could not match the reply and checks on screen. Choose Save evidence for the signed record alone.";

/** The active review is the only source of private text. Never recover masked text from the ledger. */
export async function replyEvidenceBytes(record: { manifest: unknown; replyTextSha256?: string; replyRulesSha256?: string },
  reply: unknown, checks?: unknown) {
  if (!await exactReplyBytes(reply, record.replyTextSha256)) throw new Error(unavailable);
  const draft = { kind, manifest: record.manifest, reply };
  let textChecks: string | undefined;
  if (record.replyRulesSha256 || checks !== undefined) {
    if (!record.replyRulesSha256 || checks === undefined) throw new Error(unavailable);
    textChecks = readReplyText(replyRuleFile(checks));
    if (!await exactReplyBytes(textChecks, record.replyRulesSha256)) throw new Error(unavailable);
  }
  const bytes = new TextEncoder().encode(JSON.stringify(file.parse({ ...draft, textChecks })) + "\n");
  if (bytes.length > runSummaryByteLimit) throw new Error("This file is too large. Save the signed record and text separately.");
  return bytes;
}

/** Other record types retain their own strict readers. An attachment can contain only a plain signed run. */
export function unpackReplyFile(input: unknown) {
  if ((input as { kind?: unknown } | null)?.kind !== kind) return { manifest: input, attachment: undefined };
  const { manifest, ...attachment } = file.parse(input);
  return { manifest, attachment };
}

/** Only call after verifying the manifest and the independent checker signature against the supplied code. */
export async function replayReplyAttachment(attachment: Omit<z.infer<typeof file>, "manifest">,
  run: RunManifest, verdict?: ReplyVerdict | null) {
  const target = replyFileTarget(run, verdict);
  const { reply, textChecks } = attachment;
  if (target?.source === "block" && textChecks === undefined && await exactReplyBytes(reply, target.digest))
    return { reply, replay: undefined };
  if (target?.source === "check" && verdict && run.trial?.check && textChecks !== undefined) {
    const bytes = new TextEncoder().encode(textChecks);
    if (readReplyText(bytes) !== textChecks) throw new Error(invalid);
    const replay = await replayReplyRules(bytes, reply, run.trial.check.setup.checksDigest, verdict);
    if (replay) return { reply, replay };
  }
  throw new Error(invalid);
}
