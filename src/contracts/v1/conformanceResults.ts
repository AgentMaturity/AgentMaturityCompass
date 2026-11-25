import { z } from "zod";
import { signatureEnvelopeSchema } from "../../crypto/signing/signatureEnvelope.js";
import { isoTimeSchema, nonEmpty, sha256HexSchema } from "./common.js";

/**
 * P1-32: what one run of the conformance suite (packages/amc-conformance) found for one implementation and one class.
 * A results file is the implementer's own statement of a run, so it is evidence of conformity, never a certificate.
 * The refinements (summary counts match the cases; `conformant` only when normative cases exist and all passed) are in
 * spec/ACCEPTANCE_RULES.md.
 */
const PROBE_OUTCOMES = ["pass", "fail", "not-observable", "not-run"] as const;
const count = z.number().int().nonnegative();
const conformanceCaseSchema = z.strictObject({
  id: nonEmpty,
  normative: z.boolean(),
  outcome: z.enum([...PROBE_OUTCOMES, "error", "skipped"]),
  durationMs: count,
  hostVersion: nonEmpty.optional(),
  /** null on a pass; otherwise what differed, the error, or why the case was skipped. */
  diff: z.record(z.string(), z.unknown()).nullable()
});

const conformanceResultsRecordSchema = z.strictObject({
  suiteVersion: z.string().regex(/^\d+\.\d+\.\d+$/),
  specVersion: z.string().regex(/^\d+\.\d+$/),
  class: z.enum(["verifier", "producer", "adapter", "compiler", "a4-record"]),
  /** sha256 over the manifest and every input file the run judged (packages/amc-conformance/README.md). */
  fixtureSetDigest: sha256HexSchema,
  implementation: z.strictObject({
    name: nonEmpty,
    version: nonEmpty,
    vendor: z.string().nullable(),
    repository: z.string().nullable(),
    language: z.string().nullable()
  }),
  environment: z.strictObject({ os: nonEmpty, runtime: nonEmpty }),
  runAt: isoTimeSchema,
  cases: z.array(conformanceCaseSchema),
  probeSubject: z.strictObject({
    host: z.enum(["claude-code", "pi", "amc-native"]),
    hostVersion: nonEmpty,
    double: nonEmpty.nullable()
  }).optional(),
  claimKind: z.enum(["synthetic_example", "self_reported"]).optional(),
  summary: z.strictObject({
    normativePassed: count,
    normativeTotal: count,
    probeOutcomes: z.strictObject({ pass: count, fail: count, "not-observable": count, "not-run": count }).optional()
  }),
  conformant: z.boolean(),
  signature: signatureEnvelopeSchema.optional()
});

export const conformanceResultsV1Schema = conformanceResultsRecordSchema.superRefine((results, context) => {
  const normative = results.cases.filter(item => item.normative);
  const passed = normative.filter(item => item.outcome === "pass").length;
  if (results.summary.normativeTotal !== normative.length || results.summary.normativePassed !== passed) {
    context.addIssue({ code: "custom", path: ["summary"], message: "summary does not count the normative cases" });
  }
  if (results.conformant !== (normative.length > 0 && passed === normative.length)) {
    context.addIssue({ code: "custom", path: ["conformant"], message: "conformant is true only when every normative case passed" });
  }
  if (new Set(results.cases.map(item => item.id)).size !== results.cases.length) {
    context.addIssue({ code: "custom", path: ["cases"], message: "a case id is repeated" });
  }
  for (const [path, message] of probeResultIssues(results)) {
    context.addIssue({ code: "custom", path: [path], message });
  }
});

function probeResultIssues(results: z.infer<typeof conformanceResultsRecordSchema>): Array<[string, string]> {
  const { probeSubject: subject, claimKind, cases, summary, implementation } = results;
  const outcomes = summary.probeOutcomes;
  if (!subject) {
    return outcomes || claimKind || cases.some(item => item.hostVersion !== undefined || item.outcome === "not-run" || item.outcome === "not-observable")
      ? [["probeSubject", "host probes require a named subject"]] : [];
  }
  const issues: Array<[string, string]> = [];
  if (results.class !== "adapter" || implementation.name !== subject.host || implementation.version !== subject.hostVersion
    || claimKind !== (subject.double === null ? "self_reported" : "synthetic_example")) {
    issues.push(["probeSubject", "host probe identity or claim does not match the subject"]);
  }
  if (cases.length === 0 || cases.some(item => item.normative || item.hostVersion !== subject.hostVersion
    || item.outcome === "error" || item.outcome === "skipped" || (item.outcome === "pass" ? item.diff !== null
      : typeof item.diff?.reason !== "string" || item.diff.reason.trim() === ""))) {
    issues.push(["cases", "host probe cases require a version and an informative outcome with a reason for every non-pass"]);
  }
  if (!outcomes || PROBE_OUTCOMES.some(outcome => outcomes[outcome] !== cases.filter(item => item.outcome === outcome).length)) {
    issues.push(["summary", "probe outcomes do not count the host probe cases"]);
  }
  return issues;
}
