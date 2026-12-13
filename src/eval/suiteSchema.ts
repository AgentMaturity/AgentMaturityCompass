/**
 * Eval suite schema `amc.eval-suite/v1` (SH-OBS-04): tasks run against the governed native agent and graded.
 *
 * Graders: `exact`, `contains`, `regex`, `not_contains` over the attempt's final assistant text; `script` and `tests`
 * run a command in a fresh grading directory restored from the pinned fixture plus the task's declared outputs, under
 * the OS sandbox seam. `llm_judge` is refused as a grader (deferred under D-12: a judge must run as a signed, budgeted native
 * session).
 *
 * HP-36 adds named `criteria`, each with one or more checks that the evaluator (src/eval/evaluator.ts) runs after the
 * attempt session is sealed: the graders above plus `file`, `evidence`, `json` and a calibrated `llm_judge`
 * (docs/EVALUATOR.md). A criterion whose only checks are judges is advisory: it may not be required. HL-50 adds `quote`.
 */
import { z } from "zod";

const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, "ids are 1-64 characters of [A-Za-z0-9_-]");
const relativePath = z.string().min(1).refine((value) => !value.startsWith("/") && !value.split(/[\\/]/).includes(".."), "paths are relative and never climb");
const command = z.array(z.string().min(1)).min(1).max(64);
const timeoutMs = z.number().int().min(1_000).max(3_600_000);

const deterministicGraders = [
  z.object({ type: z.literal("exact"), expected: z.string(), normalize: z.enum(["none", "trim", "whitespace"]).default("trim") }).strict(),
  z.object({ type: z.literal("contains"), expected: z.string().min(1), caseSensitive: z.boolean().default(false) }).strict(),
  z.object({ type: z.literal("not_contains"), expected: z.string().min(1), caseSensitive: z.boolean().default(false) }).strict(),
  z.object({ type: z.literal("regex"), pattern: z.string().min(1), flags: z.string().regex(/^[gimsuy]{0,6}$/).default("") }).strict(),
  z.object({ type: z.literal("script"), command, timeoutMs: timeoutMs.default(60_000), passExitCode: z.number().int().default(0) }).strict(),
  z.object({ type: z.literal("tests"), command, timeoutMs: timeoutMs.default(120_000) }).strict()
] as const;

const graderSchema = z.union([
  ...deterministicGraders,
  /** Parsed only so the refusal below can name the deferral instead of a generic union error. */
  z.object({ type: z.literal("llm_judge") }).passthrough()
]);

export const EVIDENCE_ASSERTIONS = ["turn-completed", "tool-called", "tool-not-called", "approval-requested", "no-denied-call", "no-secret-in-output", "max-tool-calls", "max-model-requests"] as const;
const toolName = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/);
// HL-46: optional anchors, what a passing and a failing answer look like; rendered into the rubric the judge is given.
const judgeCheck = z.object({ type: z.literal("llm_judge"), rubric: z.string().min(1).max(4_000), labels: relativePath,
  anchors: z.object({ pass: z.string().min(1).max(1_000), fail: z.string().min(1).max(1_000) }).strict().optional() }).strict();
const checkSchema = z.union([
  ...deterministicGraders,
  z.object({ type: z.literal("file"), path: relativePath, exists: z.boolean().default(true), sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    equals: z.string().optional(), contains: z.string().min(1).optional() }).strict()
    .refine((check) => check.exists || (check.sha256 === undefined && check.equals === undefined && check.contains === undefined), "a file check with exists: false takes no content test"),
  z.object({ type: z.literal("evidence"), assert: z.enum(EVIDENCE_ASSERTIONS), tool: toolName.optional(), max: z.number().int().min(0).max(100_000).optional() }).strict()
    .refine((check) => (check.assert === "tool-called" || check.assert === "tool-not-called") === (check.tool !== undefined), "tool-called and tool-not-called name a tool; other assertions do not")
    .refine((check) => (check.assert === "max-tool-calls" || check.assert === "max-model-requests") === (check.max !== undefined), "max-tool-calls and max-model-requests take max; other assertions do not"),
  z.object({ type: z.literal("json"), source: z.union([z.literal("final-text"), z.object({ file: relativePath }).strict()]), schema: z.record(z.string(), z.unknown())
    .refine((schema) => JSON.stringify(schema).length <= 65_536, "a JSON Schema is at most 64 KiB") }).strict(),
  // HL-50: every quote in the final text occurs in a file of the attempt folder.
  z.object({ type: z.literal("quote"), from: z.literal("final-text"), source: z.object({ file: relativePath }).strict(),
    marker: z.enum(["blockquote", "double-quote"]).default("blockquote"), minChars: z.number().int().min(8).max(400).default(20) }).strict(),
  judgeCheck
]);

const criterionSchema = z.object({ id, required: z.boolean().optional(), checks: z.array(checkSchema).min(1).max(8) }).strict();

const taskSchema = z.object({
  id,
  prompt: z.string().min(1),
  systemPrompt: z.string().optional(),
  /** Directory relative to the suite file, copied into every attempt directory and restored for grading. */
  fixture: z.object({ dir: relativePath }).strict().optional(),
  /** Files (relative to the attempt directory) the graders may see: copied from the attempt into the pristine grading copy. */
  outputs: z.array(relativePath).max(256).default([]),
  tools: z.enum(["none", "workspace"]).optional(),
  allowedActionClasses: z.array(z.enum(["READ_ONLY", "WRITE_LOW", "WRITE_HIGH"])).min(1).optional(),
  timeoutMs: timeoutMs.optional(),
  /** Files only command checks see: staged into the grading directory, never into the attempt directory (HP-36). */
  graderFixture: z.object({ dir: relativePath }).strict().optional(),
  graders: z.array(graderSchema).max(32).default([]),
  /** Named criteria the evaluator grades after the attempt is sealed (HP-36). */
  criteria: z.array(criterionSchema).max(32).default([]),
  tags: z.array(z.string()).default([]),
  /** HL-14: a solved state (files over the fixture, and a final text) that `amc eval suite validate` grades; never copied into an attempt. */
  referenceSolution: z.object({ dir: relativePath, finalText: z.string().max(65_536).optional() }).strict().optional(),
  /** HL-14: how long the author expects an attempt to take; printed beside the task's time, never graded or ranked. */
  expectedDurationMs: z.number().int().min(1_000).max(3_600_000).optional(),
  /** HL-14b: sent in the same session after an ok first turn; grading then reads only what was written after it. */
  pushback: z.object({ prompt: z.string().min(1).max(8_000) }).strict().optional()
}).strict();

export const suiteSchema = z.object({
  version: z.literal(1),
  suiteId: id,
  description: z.string().optional(),
  defaults: z.object({
    tools: z.enum(["none", "workspace"]).default("none"),
    maxSteps: z.number().int().min(1).max(64).default(8),
    allowedActionClasses: z.array(z.enum(["READ_ONLY", "WRITE_LOW", "WRITE_HIGH"])).min(1).default(["READ_ONLY", "WRITE_LOW"]),
    timeoutMs: timeoutMs.default(300_000),
    /** HL-14: `none` loads no workspace instruction files into attempts; absent means `workspace`, as before. */
    context: z.enum(["workspace", "none"]).optional()
  }).strict().prefault({}),
  tasks: z.array(taskSchema).min(1).max(200)
}).strict().superRefine((suite, ctx) => {
  const ids = new Set<string>();
  for (const task of suite.tasks) {
    if (ids.has(task.id)) ctx.addIssue({ code: "custom", message: `duplicate task id ${task.id}` });
    ids.add(task.id);
    if (task.graders.some((grader) => grader.type === "llm_judge")) {
      ctx.addIssue({ code: "custom", message: `task ${task.id}: llm_judge is not a grader (D-12); put it in a criterion with a rubric and a labelled set, where it runs only once calibrated (docs/EVALUATOR.md)` });
    }
    refineCriteria(task, ctx);
    const checks = [...task.graders, ...task.criteria.flatMap((criterion) => criterion.checks)];
    if (checks.some((grader) => grader.type === "tests" || grader.type === "script") && task.fixture === undefined && task.graderFixture === undefined && task.outputs.length === 0) {
      ctx.addIssue({ code: "custom", message: `task ${task.id}: a script or tests grader needs a fixture or declared outputs to grade` });
    }
  }
});

type ParsedTask = z.infer<typeof taskSchema>;

/** Used by the schema, dry-run validation and final verdict. */
export function judgeOnlyChecks(checks: readonly { readonly type: string }[]): boolean {
  return checks.every(check => check.type === "llm_judge");
}

function refineCriteria(task: ParsedTask, ctx: z.RefinementCtx): void {
  const judgeOnly = (criterion: ParsedTask["criteria"][number]) => judgeOnlyChecks(criterion.checks);
  if (task.graders.length === 0 && !task.criteria.some((criterion) => criterion.required !== false && !judgeOnly(criterion))) {
    ctx.addIssue({ code: "custom", message: `task ${task.id}: give it graders or at least one required criterion with a deterministic check` });
  }
  const ids = new Set<string>();
  for (const criterion of task.criteria) {
    if (ids.has(criterion.id) || /^grader-\d+$/.test(criterion.id)) ctx.addIssue({ code: "custom", message: `task ${task.id}: criterion id ${criterion.id} is duplicated or reserved (grader-<n> names the task's graders)` });
    ids.add(criterion.id);
    if (criterion.required === true && judgeOnly(criterion)) {
      ctx.addIssue({ code: "custom", message: `task ${task.id}: criterion ${criterion.id} is graded only by a judge, so it is advisory and cannot be required; add a deterministic check to it` });
    }
  }
}

export type EvalSuite = z.infer<typeof suiteSchema>;
export type EvalTask = EvalSuite["tasks"][number];
export type EvalGrader = z.infer<typeof graderSchema>;
export type EvalCheck = z.infer<typeof checkSchema>;
export type EvalJudgeCheck = z.infer<typeof judgeCheck>;
