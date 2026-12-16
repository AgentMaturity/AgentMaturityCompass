import { z } from "zod";

/** Also bundled in the offline reader. No workspace, key store or network dependencies. */
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const time = z.number().int().positive();
export const checkerLifetime = 10 * 60_000;
export const REPLY_TYPE = "application/vnd.amc.reply-check.v1+json";
export const ruleKinds = ["exact", "include", "avoid", "maxCharacters", "requiredTerms", "startsWith"] as const;
const phrase = z.string().trim().min(1).max(240).refine(value => !/[\p{Cc}\p{Cf}]/u.test(value));
// Newlines used to be invalid here. Keep one rule and the same canonical
// bytes for every previously accepted single phrase.
const avoided = z.string().trim().min(1).max(240)
  .transform(value => value.split(/\r?\n/u).map(line => line.trim()).join("\n"))
  .refine(value => {
    const lines = value.normalize("NFKC").toLowerCase().split("\n");
    return lines.length <= 8 && new Set(lines).size === lines.length &&
      lines.every(line => line.length > 0 && !/[\p{Cc}\p{Cf}]/u.test(line));
  }, "Use one distinct phrase per line, up to eight lines.");
const terms = z.string().min(1).max(240).refine(value => {
  const lines = value.normalize("NFKC").toLowerCase().split("\n");
  return lines.length <= 8 && new Set(lines).size === lines.length &&
    lines.every(line => /^[\p{L}\p{N}][\p{L}\p{N}\p{M}_]*$/u.test(line));
}, "Use one distinct word or whole number per line, up to eight lines.");
export const replyRules = z.strictObject({
  exact: z.string().min(1).max(2000).refine(value => !!value.trim()).optional(),
  include: phrase.optional(), avoid: avoided.optional(),
  requiredTerms: terms.optional(), startsWith: phrase.optional(),
  maxCharacters: z.number().int().min(1).max(8192).optional()
}).refine(value => ruleKinds.some(kind => value[kind] !== undefined), "Choose a reply check.");
export type ReplyRules = z.infer<typeof replyRules>;

export const replySetup = z.strictObject({
  schema: z.literal("amc.reply-reservation/v1"),
  reviewDigest: digest, checksDigest: digest, issuedAt: time,
  artifactFingerprint: digest, monitorFingerprint: digest,
  excluded: z.strictObject({ monitor: digest, auditor: digest, lease: digest, session: digest }),
  verifierKeyPem: z.string().regex(/^-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEA[A-Za-z0-9+/]{43}=\n-----END PUBLIC KEY-----\n$/)
});
export type ReplySetup = z.infer<typeof replySetup>;
export const replyProof = z.strictObject({ payloadType: z.literal(REPLY_TYPE), payload: z.string().min(1).max(8192),
  signatures: z.array(z.strictObject({ keyid: digest, sig: z.string().max(128) })).length(1) });
export type ReplyProof = z.infer<typeof replyProof>;
export const replyCheck = z.strictObject({ setup: replySetup, proof: replyProof.optional() });

export const replyVerdict = z.strictObject({
  schema: z.literal("amc.reply-verdict/v1"), role: z.literal("verifier"), scope: z.literal("reply-text"),
  recordedAt: time, runDigest: digest, textDigest: digest,
  detector: z.literal("amc-claim/1"), claimed: z.boolean(),
  rules: z.array(z.strictObject({ kind: z.enum(ruleKinds), passed: z.boolean() })).min(1).max(ruleKinds.length),
  status: z.enum(["passed", "did-not-pass"])
}).refine(v => (v.status === "passed") === v.rules.every(r => r.passed) &&
  v.rules.every((r, i) => i === 0 || ruleKinds.indexOf(r.kind) > ruleKinds.indexOf(v.rules[i - 1]!.kind)));
export type ReplyVerdict = z.infer<typeof replyVerdict>;

/** Return the exact snapshot signed before the checker added its detached verdict. */
export function withoutReplyProof<T extends { trial: { check?: z.infer<typeof replyCheck> | undefined } | null }>(run: T) {
  if (!run.trial?.check) return run;
  return { ...run, trial: { ...run.trial, check: { setup: run.trial.check.setup } } };
}

export function checkReservation(setup: Omit<ReplySetup, "schema">, keyId: string, artifact: string, monitor: string,
  review: string, startedAt: number): void {
  if (setup.reviewDigest !== review || setup.monitorFingerprint !== monitor || setup.artifactFingerprint !== artifact ||
      setup.issuedAt > startedAt || startedAt - setup.issuedAt > checkerLifetime ||
      [artifact, monitor, ...Object.values(setup.excluded)].includes(keyId))
    throw new Error("The reply checker was not reserved for this run.");
}

export function checkVerdict(data: unknown, expectedDigest: string, endedAt: number, setup: ReplySetup) {
  const verdict = replyVerdict.parse(data);
  if (verdict.runDigest !== expectedDigest || verdict.recordedAt < endedAt || verdict.recordedAt > setup.issuedAt + checkerLifetime)
    throw new Error("The checker signed a different run or time.");
  return verdict;
}
