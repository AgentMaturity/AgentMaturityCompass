import { readFileSync, statSync } from "node:fs";
import { z } from "zod";
import { MAX_POLICY_FIXTURE_BYTES } from "../enforce/policyFixtureRunner.js";
import type { ToolExecution } from "../tools/toolTypes.js";
import {
  commandHookMatches, NATIVE_COMMAND_HOOK_DENY_EVENTS, NATIVE_COMMAND_HOOK_EMITTED, NATIVE_COMMAND_HOOK_EVENTS, staleCommandHookReferences,
  type NativeCommandHookEvent, type NativeCommandHookLoad
} from "./nativeCommandHookConfig.js";
import { NativeCommandHooks, nativeCommandHookInput, runNativeCommandHook } from "./nativeCommandHooks.js";

/**
 * HL-15: `amc native-extension hooks test --cases <file>`. Each case runs through the loop's own decision path
 * (NativeCommandHooks: first deny wins, the input cap, the per-spawn recheck), not a raw handler run, and with no
 * evidence recorder. A case passes only when a hook was reached and the decision (and reason, when given) is exactly the
 * expected one. Result contract as the policy fixture runner: per-case status, mismatch codes, exit 0/1/2.
 */
const TOOL_EVENTS: readonly NativeCommandHookEvent[] = ["PreToolUse", "PostToolUse", "PermissionRequest"];
const DECISIONS = { PreToolUse: ["deny", "allow"], UserPromptSubmit: ["deny", "allow"], PermissionRequest: ["deny", "allow", "ask"] } as Partial<Record<NativeCommandHookEvent, readonly string[]>>;

const caseSchema = z.object({
  id: z.string().min(1).max(128),
  event: z.enum(NATIVE_COMMAND_HOOK_EVENTS),
  tool: z.string().min(1).max(256).optional(),
  toolInput: z.record(z.string(), z.unknown()).optional(),
  prompt: z.string().optional(),
  gated: z.boolean().optional(),
  expect: z.object({ decision: z.enum(["deny", "allow", "ask", "observed"]), reason: z.string().optional() }).strict()
}).strict();
const suiteSchema = z.object({ schemaVersion: z.literal(1), cases: z.array(caseSchema).min(1).max(100) }).strict().superRefine((suite, context) => {
  const seen = new Set<string>();
  suite.cases.forEach((one, index) => {
    if (seen.has(one.id)) context.addIssue({ code: "custom", path: ["cases", index, "id"], message: `repeats case id ${JSON.stringify(one.id)}` });
    seen.add(one.id);
    const allowed = DECISIONS[one.event] ?? ["observed"];
    if (!allowed.includes(one.expect.decision)) context.addIssue({ code: "custom", path: ["cases", index, "expect", "decision"], message: `${one.event} can only be expected to be ${allowed.join(" or ")}` });
    if (one.expect.reason !== undefined && one.expect.decision !== "deny") context.addIssue({ code: "custom", path: ["cases", index, "expect", "reason"], message: "a reason is only compared for a deny" });
  });
});
type HookCase = z.infer<typeof caseSchema>;

export class HookCasesInvalid extends Error {}

/** The parsed suite; throws HookCasesInvalid for a file that is unreadable, over 1 MiB, not JSON or not the schema. */
export function readHookCases(file: string): readonly HookCase[] {
  let raw: string;
  try {
    const stats = statSync(file);
    if (!stats.isFile() || stats.size > MAX_POLICY_FIXTURE_BYTES) throw new HookCasesInvalid(`${file} must be a regular file of at most ${MAX_POLICY_FIXTURE_BYTES} bytes.`);
    raw = readFileSync(file, "utf8");
  } catch (error) {
    throw error instanceof HookCasesInvalid ? error : new HookCasesInvalid(`${file} could not be read.`);
  }
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new HookCasesInvalid(`${file} is not valid JSON.`); }
  const parsed = suiteSchema.safeParse(value);
  if (!parsed.success) throw new HookCasesInvalid(`${file} is not a hooks cases file: ${parsed.error.issues.map(issue => `${issue.path.join(".")}: ${issue.message}`).join("; ")}`);
  return parsed.data.cases;
}

type Actual = { readonly decision: string; readonly reason?: string };
/** The identity prefix every deny carries (`hooks.json sha256 <hex> <Event> #<n>: `), anchored so a reason with ": " survives. */
const IDENTITY = /^hooks\.json sha256 \S+(?: [A-Za-z]+ #\d+)?: /;
const denied = (text: string | undefined): Actual => text === undefined ? { decision: "allow" } : { decision: "deny", reason: text.replace(IDENTITY, "") };

function execution(workspace: string, one: HookCase): ToolExecution {
  const callId = `hooks-case-${one.id}`;
  return { token: callId, callId, rootCallId: callId, parentToken: null, name: one.tool ?? "fs.write", agentId: "hooks-test", workspace,
    actionClass: "WRITE_LOW", requestedMode: "SIMULATE", effectiveMode: "SIMULATE", arguments: one.toolInput ?? { path: "hooks-test.txt", content: "" } };
}

async function decide(hooks: NativeCommandHooks, workspace: string, load: Extract<NativeCommandHookLoad, { status: "trusted" }>, one: HookCase): Promise<Actual> {
  if (one.event === "PreToolUse") {
    const exec = execution(workspace, one); // fresh per case: prepared decisions are keyed by the object
    await hooks.prepare(exec);
    return denied(hooks.guard(exec));
  }
  if (one.event === "PermissionRequest") {
    const answer = await hooks.permissionRequest(execution(workspace, one), one.gated ?? true);
    return answer === "ask" ? { decision: "ask" } : answer === null ? { decision: "allow" } : denied(answer.deny);
  }
  if (one.event === "UserPromptSubmit") return denied(await hooks.promptSubmit(one.prompt ?? "hooks test"));
  // Observe-only: every matching handler runs, as in the loop; a failure is reported, never a veto.
  const key = TOOL_EVENTS.includes(one.event) ? one.tool ?? "fs.write" : undefined;
  for (const handler of load.handlers.filter(candidate => candidate.event === one.event && (key === undefined || commandHookMatches(candidate.matcher, key)))) {
    const stale = staleCommandHookReferences(workspace, load);
    if (stale !== undefined) return { decision: "not-run", reason: stale };
    await runNativeCommandHook(handler, nativeCommandHookInput(one.event, { sessionId: null, cwd: workspace }, { ...(key === undefined ? {} : { tool_name: key }), synthetic: true }), workspace, load.references);
  }
  return { decision: "observed" };
}

interface HookCaseResult { readonly id: string; readonly event: string; readonly status: "passed" | "failed" | "not_reached"; readonly mismatches: readonly string[]; readonly actual?: Actual }

export async function runHookCases(workspace: string, load: Extract<NativeCommandHookLoad, { status: "trusted" }>, cases: readonly HookCase[]): Promise<readonly HookCaseResult[]> {
  const hooks = new NativeCommandHooks(load, { workspace, sessionId: () => null });
  const results: HookCaseResult[] = [];
  for (const one of cases) {
    const key = TOOL_EVENTS.includes(one.event) ? one.tool ?? "fs.write" : undefined;
    if (!NATIVE_COMMAND_HOOK_EMITTED.includes(one.event)) { results.push({ id: one.id, event: one.event, status: "not_reached", mismatches: ["EVENT_NOT_EMITTED"] }); continue; }
    if (!hooks.handles(one.event, key)) { results.push({ id: one.id, event: one.event, status: "not_reached", mismatches: ["HOOK_NOT_REACHED"] }); continue; }
    const actual = await decide(hooks, workspace, load, one);
    const mismatches = [
      ...(actual.decision === one.expect.decision ? [] : ["DECISION_MISMATCH"]),
      ...(one.expect.reason !== undefined && actual.decision === "deny" && actual.reason !== one.expect.reason ? ["REASON_MISMATCH"] : [])
    ];
    results.push({ id: one.id, event: one.event, status: mismatches.length === 0 ? "passed" : "failed", mismatches, actual });
  }
  return results;
}

/** What `allow` proves, said beside every result (the loop's other guards still apply). */
export const HOOK_CASES_NOTE = `allow means no workspace hook denied; the loop's own guards and any organisation-floor hooks are not exercised. Deny-capable events: ${NATIVE_COMMAND_HOOK_DENY_EVENTS.join(", ")}.`;
