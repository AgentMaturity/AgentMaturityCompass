import { z } from "zod";

const label = z
  .string()
  .min(1)
  .max(200)
  .refine((s) => s.trim() === s && !/[\p{Cc}\p{Cf}]/u.test(s));
const time = z.number().int().nonnegative().safe();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const person = z.strictObject({ id: label, name: label });
export type CaseActor = z.infer<typeof person>;
export const kinds = ["agent", "job", "rules", "decisions", "tests", "actions", "missing"] as const;
const kind = z.enum(kinds);
export type PaperKind = z.infer<typeof kind>;
const reader = z.strictObject({ kind: z.enum(["board", "auditor", "authority"]), name: label.refine((s) => s.length <= 80) });
export const selectionSchema = z
  .strictObject({
    scopeType: z.enum(["WORKSPACE", "NODE", "AGENT"]),
    scopeId: label,
    reader,
    externalShare: z.boolean(),
    fromTs: time.optional(),
    throughTs: time.optional(),
    omit: z
      .array(kind)
      .max(6)
      .refine((list) => !list.includes("missing") && new Set(list).size === list.length)
  })
  .refine((s) =>
    s.fromTs === undefined
      ? s.throughTs === undefined
      : s.throughTs !== undefined && s.fromTs <= s.throughTs && s.throughTs <= Date.now()
  );
export type CaseSelection = z.infer<typeof selectionSchema>;
export const confirmationSchema = z.strictObject({ reviewId: z.string().uuid(), digest, externalShare: z.boolean() });
export type Confirmation = z.infer<typeof confirmationSchema>;
const member = z.strictObject({
  path: z
    .string()
    .regex(/^[a-zA-Z0-9._/-]{1,180}$/)
    .refine((s) => s.split("/").every((p) => p && p !== "." && p !== "..")),
  bytes: time,
  sha256: digest
});
export const caseIndex = z
  .strictObject({
    v: z.literal(1),
    reader,
    fromTs: time,
    throughTs: time,
    preparedBy: person,
    example: z.literal(true).optional(),
    papers: z.array(member.extend({ kind })).length(kinds.length),
    members: z.array(member).max(2039)
  })
  .refine(
    (index) =>
      index.fromTs <= index.throughTs &&
      index.papers.every((p, i) => p.kind === kinds[i] && p.path === `papers/${p.kind}.json`) &&
      index.members.every((m) => !m.path.startsWith("papers/") && !["binder.json", "binder.sig"].includes(m.path)) &&
      new Set(index.members.map((m) => m.path)).size === index.members.length
  );
const facts = {
  agent: z.strictObject({ agentId: label, name: label, version: label }),
  job: z.strictObject({ projectId: label, job: label }),
  rules: z.strictObject({ ruleId: label, actionClass: label, effect: label, limit: label.optional() }),
  decisions: z.strictObject({ requestId: label, by: person, decision: label, reason: label.optional() }),
  tests: z.strictObject({ caseId: label, result: label, model: label.optional() }),
  actions: z.strictObject({ tool: label, outcome: label, simulated: z.boolean() }),
  missing: z.strictObject({
    kind,
    field: label.optional(),
    reason: z.enum(["omitted", "no-record", "unchecked", "unreadable", "outside-period", "withheld"]),
    by: person.optional()
  })
};
const reference = z.strictObject({ id: label, sha256: digest, strength: z.enum(["made", "said", "seen", "told", "checked"]) });
const row = z.strictObject({
  at: time,
  refs: z.array(reference).max(16),
  facts: z.union([facts.agent, facts.job, facts.rules, facts.decisions, facts.tests, facts.actions, facts.missing])
});
export type CaseRow = z.infer<typeof row>;
export const paperSchema = z
  .strictObject({
    v: z.literal(1),
    binderId: label,
    kind,
    state: z.enum(["included", "unavailable", "omitted"]),
    rows: z.array(row).max(4096),
    omittedBy: person.optional()
  })
  .refine(
    (p) =>
      (p.kind === "missing" ? p.state === "included" : (p.state === "included") === Boolean(p.rows.length)) &&
      (p.state === "omitted") === !!p.omittedBy &&
      p.rows.every((r) => (r.refs.length > 0 || p.kind === "missing") && facts[p.kind].safeParse(r.facts).success)
  );
export type Paper = z.infer<typeof paperSchema>;
