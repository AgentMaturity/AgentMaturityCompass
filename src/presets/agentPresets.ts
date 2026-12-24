import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import YAML from "yaml";
import { z } from "zod";
import { toolNamesSchema } from "../agent/nativeToolSelection.js";
import { ensureDir, pathExists, writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { signSerializedPayloadWithAuditor } from "../org/orgSigner.js";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import { verifyAuditorSignatureBytes } from "../org/orgSignatureBytes.js";
import { captureOrgPairs, assertOrgPairsCurrent, OrgPairsPublicationError, prepareOrgPairsAsync, type OrgPairsOptions } from "../org/preparedOrgPairs.js";
import { DELEGATION_SCOPE_TOKENS } from "../agent/delegationScope.js";
import { compactionPolicySchema } from "../agent/compaction/promptPressure.js";
import { parseSubagentStopConditions } from "../agent/subagentStopConditions.js";
import { EFFORT_LEVELS } from "../llm/reasoningParams.js";

/**
 * Agent presets (plan P6.3): a named composition an operator can invoke.
 *
 * A preset names a model, a tool mode, an approval gate and a delegation
 * posture — which is to say it decides what an agent may do. That makes
 * `.amc/agents.yaml` a policy surface, signed and verified like `.amc/tools.yaml`,
 * `.amc/adapters.yaml` and `.amc/schedules.yaml`, and fail-closed when the
 * signature does not verify. Otherwise anyone who can write a file can compose
 * an agent with capabilities nobody granted.
 *
 * STRICT, AND THAT IS THE POINT. Unknown fields are REFUSED rather than ignored.
 * A preset is read by a person and executed by a machine, and the gap between
 * those two readings is exactly where a typo lives: `deligate: true` silently
 * dropped gives an operator a preset that does not do what it plainly says, with
 * nothing anywhere reporting the difference. Every enum is closed for the same
 * reason.
 *
 * WHAT A PRESET CANNOT DO. It cannot grant a capability the operator's other
 * policy withholds. `delegate.enabled` still requires `delegate` in the signed
 * tool allowlist, because that gate lives in the toolset and this file does not
 * touch it — the two-party grant survives a preset saying yes. A preset chooses
 * a composition; it does not overrule the policies that composition runs under.
 */

const delegateSchema = z
  .object({
    enabled: z.boolean().default(false),
    scope: z.array(z.enum(DELEGATION_SCOPE_TOKENS as unknown as [string, ...string[]])).optional(),
    maxDepth: z.number().int().min(1).optional(),
    maxActiveChildren: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
    provider: z.string().min(1).optional(),
    /** Foreign process timeout; distinct from the whole-child stop below. */
    timeoutMs: z.number().int().min(1_000).optional(),
    stopConditions: z.array(z.string()).optional()
  })
  .strict()
  .superRefine((delegate, context) => {
    const parsed = parseSubagentStopConditions(delegate.stopConditions);
    if (!parsed.ok) context.addIssue({ code: "custom", path: ["stopConditions"], message: parsed.reason });
    if (!delegate.enabled && delegate.stopConditions !== undefined) {
      context.addIssue({ code: "custom", path: ["stopConditions"], message: "Delegation stop conditions require delegate.enabled: true." });
    }
  });

/**
 * HP-09: one fallback route. The person names the provider and model; the route's origin and credential reference
 * default as `--provider` does, or are written here. Never a credential value.
 */
const fallbackSchema = z
  .object({
    providerId: z.string().min(1),
    model: z.string().min(1),
    baseUrl: z.string().min(1).optional(),
    credential: z.string().min(1).optional()
  })
  .strict();

/** The ways of asking that a preset can name: the usual one, and the two that are stricter. */
export const SETUP_ASKING = ["default", "untrusted", "plan"] as const;

const presetSchema = z
  .object({
    id: z.string().min(1),
    description: z.string().min(1),
    model: z.string().min(1),
    providerId: z.string().min(1),
    maxSteps: z.number().int().min(1).optional(),
    maxTokens: z.number().int().min(1).optional(),
    /** Exact route compaction settings; covered by the existing BUNDLE signature. */
    compaction: compactionPolicySchema.optional(),
    /** Which tool seam the run composes. Closed on purpose. */
    tools: z.enum(["workspace", "echo", "none"]).optional(),
    /** A4 pins both the signed policy and the names selected from it. Omitted on legacy presets. */
    toolNames: toolNamesSchema.optional(),
    toolsDigest: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    /** How a tool call is dispatched. */
    toolMode: z.enum(["native", "code"]).optional(),
    persona: z.string().min(1).optional(),
    /** Gate tool calls of this action class on human approval. */
    approveTools: z.enum(DELEGATION_SCOPE_TOKENS as unknown as [string, ...string[]]).optional(),
    /** When a person is asked (src/approvals/approvalModes.ts). It takes the place of approveTools. No default, so an older preset keeps its digest. */
    approvalMode: z.enum(SETUP_ASKING).optional(),
    /** How hard the AI thinks, on the scale of --effort. No default either. */
    effort: z.enum(EFFORT_LEVELS).optional(),
    delegate: delegateSchema.optional(),
    /** HP-09: routes the run moves to, in order, only when the route in use did not take a request. No default, so a preset without it keeps its digest. */
    fallbacks: z.array(fallbackSchema).min(1).max(4).optional()
  })
  // `.strict()` is the load-bearing call in this file. See the module note.
  .strict()
  .superRefine((preset, context) => {
    if ((preset.toolNames !== undefined) !== (preset.toolsDigest !== undefined) ||
        (preset.toolNames && (preset.tools !== "workspace" || preset.approveTools !== "WRITE_HIGH" || preset.delegate?.enabled || preset.toolMode === "code")))
      context.addIssue({ code: "custom", path: ["toolNames"], message: "A tool selection needs a pinned native workspace, WRITE_HIGH approval and no delegation." });
    if (preset.approvalMode !== undefined && preset.tools !== "workspace")
      context.addIssue({ code: "custom", path: ["approvalMode"], message: "A way of asking needs the tools of the workspace." });
    const ids = [preset.providerId, ...(preset.fallbacks ?? []).map(route => route.providerId)];
    if (new Set(ids).size !== ids.length) context.addIssue({ code: "custom", path: ["fallbacks"], message: "each fallback must use a provider the preset does not already name" });
  });

export type AgentPreset = z.infer<typeof presetSchema>;

interface TypedChoices { readonly approvalMode?: string; readonly approveTools?: string; readonly effort?: string; readonly thinking?: string; readonly reasoningEffort?: string; readonly thinkingBudget?: string }

/** What a preset says in the terminal about asking and thinking, where the person typed nothing about it. */
export function presetChoices(typed: TypedChoices, preset: AgentPreset | null): Pick<TypedChoices, "approvalMode" | "approveTools" | "effort"> {
  const asks = preset?.approvalMode !== undefined && (typed.approvalMode ?? preset.approvalMode) === preset.approvalMode && typed.approveTools === undefined;
  const thinks = preset?.effort !== undefined && [typed.effort, typed.thinking, typed.reasoningEffort, typed.thinkingBudget].every(given => given === undefined);
  return { ...(asks ? { approvalMode: preset.approvalMode, approveTools: undefined } : {}), ...(thinks ? { effort: preset.effort } : {}) };
}

/** The selected composition's identity across the chat and its separate run process. */
export function presetCompositionDigest(preset: AgentPreset): string {
  return sha256Hex(canonicalize(preset));
}

/**
 * Parse one preset, or throw an error naming what was wrong AND what was written.
 *
 * Zod's own message for a closed enum says only what was expected -- "expected
 * one of workspace|echo|none" -- and an operator reading that still does not
 * know which of their fields it means or what they typed. The offending value is
 * the fastest route back to the line they need to edit.
 */
function parsePreset(raw: unknown): AgentPreset {
  const result = presetSchema.safeParse(raw);
  if (result.success) return result.data;

  const detail = result.error.issues
    .map((issue) => {
      const where = issue.path.length > 0 ? issue.path.join(".") : "(root)";
      const wrote = valueAt(raw, issue.path);
      const got = wrote === undefined ? "" : ` (got ${JSON.stringify(wrote)})`;
      return `${where}: ${issue.message}${got}`;
    })
    .join("; ");
  const id = raw !== null && typeof raw === "object" && typeof (raw as Record<string, unknown>)["id"] === "string"
    ? (raw as Record<string, unknown>)["id"] as string
    : "(unnamed)";
  throw new Error(`preset "${id}" is not valid -- ${detail}`);
}

/** The value a zod issue path points at, for quoting it back. */
function valueAt(raw: unknown, path: readonly PropertyKey[]): unknown {
  let cursor: unknown = raw;
  for (const key of path) {
    if (cursor === null || typeof cursor !== "object") return undefined;
    cursor = (cursor as Record<PropertyKey, unknown>)[key];
  }
  return cursor;
}

export function presetsPath(workspace: string): string {
  return join(workspace, ".amc", "agents.yaml");
}

export function initPresets(workspace: string): void {
  ensureDir(join(workspace, ".amc"));
  if (!pathExists(presetsPath(workspace))) savePresets(workspace, []);
}

/**
 * Validate, write and sign. Throws on anything the schema does not recognise,
 * so a malformed preset never reaches disk to be discovered at run time.
 */
export function savePresets(workspace: string, presets: readonly unknown[]): void {
  ensureDir(join(workspace, ".amc"));
  const parsed = presets.map((one) => parsePreset(one));
  const bytes = Buffer.from(YAML.stringify({ presets: parsed }), "utf8");
  const path = presetsPath(workspace), previous = captureOrgPairs([path]);
  const signature = JSON.stringify(signSerializedPayloadWithAuditor(workspace, bytes.toString("utf8")), null, 2);
  withControlFileLock({ root: join(workspace, ".amc"), name: "org-auditor-pairs", operation() {
    assertOrgPairsCurrent(previous); const published: string[] = []; let attempted = relative(workspace, path);
    try { writeFileAtomic(path, bytes, 0o644); published.push(attempted); attempted = relative(workspace, `${path}.sig`); writeFileAtomic(`${path}.sig`, signature, 0o644); }
    catch (cause) { throw new OrgPairsPublicationError(Object.freeze(published), attempted, cause); }
  } });
}

/** Fixed BUNDLE preparation for the maintained starter; no member changes before provider success. */
export function preparePresetsAsync(workspace: string, presets: readonly unknown[], options: OrgPairsOptions = {}) {
  const parsed = presets.map((one) => parsePreset(one)), path = presetsPath(workspace);
  const bytes = Buffer.from(YAML.stringify({ presets: parsed }), "utf8"), previous = captureOrgPairs([path]);
  return prepareOrgPairsAsync(workspace, [{ path, bytes }], options, previous);
}

export type ReadPresets =
  /** `sha256`: of the verified file bytes; null when the workspace has no presets file. */
  | { readonly ok: true; readonly presets: readonly AgentPreset[]; readonly sha256: string | null }
  | { readonly ok: false; readonly reason: string };

export function readPresets(workspace: string): ReadPresets {
  const path = presetsPath(workspace);
  if (!pathExists(path)) return { ok: true, presets: [], sha256: null };

  // One read: the signature is checked over these bytes and the same bytes are parsed (no verify-then-reread).
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch (error) {
    return { ok: false, reason: `${path} could not be read: ${String(error)}` };
  }
  let signature: { valid: boolean; reason: string | null };
  try { signature = pathExists(`${path}.sig`) ? verifyAuditorSignatureBytes(workspace, "BUNDLE", bytes, readFileSync(`${path}.sig`))
    : { valid: false, reason: "signature missing" }; }
  catch (error) { signature = { valid: false, reason: String(error) }; }
  if (!signature.valid) {
    return {
      ok: false,
      reason: `${path} failed signature verification (${signature.reason ?? "unknown"}); refusing to compose an agent it may define`
    };
  }
  try {
    const parsed = z
      .object({ presets: z.array(presetSchema).default([]) })
      .parse(YAML.parse(bytes.toString("utf8")) ?? {});
    return { ok: true, presets: parsed.presets, sha256: sha256Hex(bytes) };
  } catch (error) {
    return { ok: false, reason: `${path} could not be read: ${String(error)}` };
  }
}

export type ResolvedPreset =
  | { readonly ok: true; readonly preset: AgentPreset }
  | { readonly ok: false; readonly reason: string };

/** Look one up by id, or explain why not — naming what the workspace does have. */
export function resolvePreset(workspace: string, id: string, expectedDigest?: string | null): ResolvedPreset {
  const read = readPresets(workspace);
  if (!read.ok) return { ok: false, reason: read.reason };
  if (expectedDigest !== undefined && read.sha256 !== expectedDigest) {
    return { ok: false, reason: "The signed presets changed after workspace trust admission. Review .amc/agents.yaml and trust the workspace again." };
  }

  const preset = read.presets.find((one) => one.id === id);
  if (preset) return { ok: true, preset };

  return {
    ok: false,
    reason: read.presets.length === 0
      ? `no presets are defined in this workspace, so "${id}" names nothing`
      : `no preset named "${id}"; this workspace has: ${read.presets.map((one) => one.id).join(", ")}`
  };
}
