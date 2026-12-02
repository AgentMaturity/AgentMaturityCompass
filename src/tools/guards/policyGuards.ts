import { resolve } from "node:path";
import { admitNativeSandboxPolicy } from "../../sandbox/nativeSandboxBinding.js";
import { reserveNativeToolBudget } from "../../budgets/nativeBudgetAdmission.js";
import { evaluateRuntimeFirewall } from "../../runtime/firewall.js";
import { managedFirewallBlockNote } from "../../managed/managedFloorMerge.js";
import {
  findToolDefinition,
  hostAllowedForTool,
  loadVerifiedToolsConfigSnapshot,
  validateToolRequest,
  type VerifiedToolsConfigSnapshot
} from "../../toolhub/toolhubValidators.js";
import { BLOCK_CONFIDENCE, matchInjection } from "../../shield/injection/injectionMatcher.js";
import { parsePatch, patchPaths } from "../builtin/applyPatchParse.js";
import { KEY_SHAPED_SECRET_TYPES, lineFinder, secretRegions, type Region } from "../../shield/redaction/redactSecrets.js";
import { FoldOverflow, foldedView } from "../../dataflow/textViews.js";
import { RUN_CODE_TOOL } from "../toolPipeline.js";
import type { ToolDefinition, ToolExecution, ToolGuard } from "../toolTypes.js";
import { checkEgress, EgressBlocked } from "../../residency/checkEgress.js";
import { readShellCommand } from "../../enforce/shellCommandJudge.js";
import { approvalBound } from "./actionPolicyGuard.js";

/**
 * AMC's existing policy engines, wired in as monotonic guards (P4.1, ADR-4).
 *
 * Each of these already had an answer about whether an action should proceed.
 * Until now that answer was advisory — reported by a command somebody had to
 * run. Here it decides, on the path the call actually takes.
 *
 * All three are synchronous and pass `record: false` where the underlying
 * engine can record, per ADR-0012: a guard DECIDES, and the pipeline records
 * the decision that determined the outcome once, outside the guard fold.
 * Recording inside a guard would write one signed decision per guard per call
 * for a call that may be denied by a different guard entirely.
 */

/**
 * The arguments a host check reads. Defaults to the call's own; a composition
 * supplies a destination a tool does not take as an argument (P1-43:
 * `web_search` reaches its provider's declared origin, never a model-chosen url).
 */
export type GovernedArguments = (execution: ToolExecution) => Readonly<Record<string, unknown>>;

/**
 * The call's own arguments, with the paths a multi-file tool carries inside another argument projected onto `path`
 * so the declared path policy sees every file (SH-TOOLS-01). `apply_patch` names its files inside `patch`; a patch
 * that does not parse projects no path, and a tool with a path policy then denies "path is required": fail closed.
 * Pure, so every plane (native pipeline, ToolHub, hook control) projects the same way.
 */
export const governedToolArguments: GovernedArguments = (execution) =>
  execution.name === "apply_patch"
    ? { ...execution.arguments, path: patchPaths(execution.arguments.patch) }
    : execution.arguments;
const ownArguments: GovernedArguments = governedToolArguments;

/**
 * The Runtime Firewall over the call's arguments.
 *
 * After ADR-0011 an unconfigured workspace blocks, so composing this guard in
 * a workspace with no signed policy denies every tool call. That is the
 * intended reading of deny-by-default and not a bug to route around: the fix
 * is to sign a policy.
 */
export function runtimeFirewallGuard(workspace: string): ToolGuard {
  return (execution) => {
    const decision = evaluateRuntimeFirewall({
      workspace,
      content: JSON.stringify(execution.arguments),
      direction: "request",
      source: "sdk",
      agentId: execution.agentId,
      record: false
    });
    return decision.action === "block"
      ? `runtime firewall blocked this call (${decision.mode}${managedFirewallBlockNote()})`
      : undefined;
  };
}

/**
 * Per-agent budgets.
 *
 * Two deliberate choices, both narrower or wider than `evaluateBudgetStatus`
 * would suggest on its own:
 *
 * - A SIMULATE call is never denied for budget. Simulation does not spend, and
 *   `budgetUsageSnapshot` only counts EXECUTE — denying it would make the
 *   guard disagree with the meter it reads. The one exception is the early look
 *   before a person is asked (UX-03): it runs as SIMULATE, and a call that will
 *   run as EXECUTE is refused there when its budget is spent, reserving nothing.
 * - An unverifiable budgets config denies EVERY action class, not the three
 *   the engine names. The engine lists DEPLOY/WRITE_HIGH/SECURITY because
 *   those are what its consequence model freezes; but a config whose signature
 *   does not verify is tampering or a broken deployment, and "we cannot tell
 *   what the limits are" is not a reason to permit reads either.
 */
export function budgetGuard(workspace: string, sessionId?: string): ToolGuard {
  return (execution) => {
    return reserveNativeToolBudget({ ...execution, workspace }, sessionId ?? `tool-guard-${execution.agentId}`);
  };
}

/**
 * The signed `tools.yaml` allowlist — path globs, host allowlists, binary
 * allowlists, argv deny patterns.
 *
 * This guard exists so that porting toolhub's executors onto the pipeline is
 * not a downgrade. Those rules previously ran inside the toolhub server; a
 * pipeline tool that called the same executor without them would be strictly
 * weaker than the thing it replaced, while looking like a migration.
 *
 * A tool absent from the signed config is denied when the config says
 * `denyByDefault`, which is its own default. `validateToolRequest` already
 * returns `{ok, reason}` — deny-only — so it composes here without adaptation.
 */
export function toolhubAllowlistGuard(workspace: string,
  visibleDefinition?: (execution: ToolExecution) => ToolDefinition | undefined,
  expectedToolsDigest?: string, argumentsFor: GovernedArguments = ownArguments,
  readTools: () => VerifiedToolsConfigSnapshot = () => loadVerifiedToolsConfigSnapshot(workspace)): ToolGuard {
  return (execution) => {
    // The Code Mode transport is presentation infrastructure, not a
    // capability, and the allowlist has nothing useful to say about it. What
    // matters is what a program DISPATCHES, and every one of those calls
    // re-enters this same guard on its own name. Gating the transport would
    // mean an operator had to allowlist `run_code` itself, and denying it
    // would leave code mode unable to call anything at all — the same reason
    // `restrict()` refuses to name it.
    if (execution.name === RUN_CODE_TOOL && expectedToolsDigest === undefined) return undefined;
    const snapshot = readTools();
    if (!snapshot.signatureValid || !snapshot.config) {
      // An unverifiable allowlist is not an empty allowlist.
      return `tools config is not verifiable: ${snapshot.reason ?? "unknown reason"}`;
    }
    // This synchronous guard runs after approval and immediately before the
    // selected body. Compare the exact snapshot also used for allowlist and
    // sandbox admission; a later signed policy cannot widen this task's pin.
    if (expectedToolsDigest !== undefined && snapshot.digestSha256 !== expectedToolsDigest) return "signed tool policy differs from the native task's reviewed digest";
    if (execution.name === RUN_CODE_TOOL) return undefined;
    const definition = findToolDefinition(snapshot.config, execution.name);
    const unread = unreadShellCommand(execution, definition);
    if (!definition) {
      return snapshot.config.tools.denyByDefault
        ? `"${execution.name}" is not in the signed tool allowlist`
        : unread;
    }
    const verdict = validateToolRequest({
      workspace,
      tool: definition,
      args: argumentsFor(execution) as Record<string, unknown>,
      nativeSandboxPermit: snapshot.digestSha256
        ? admitNativeSandboxPolicy(visibleDefinition?.(execution), execution, definition, snapshot.digestSha256)
        : undefined
    });
    // No second implementation here. `validateToolRequest` used to key its
    // checks on tool NAMES, so this guard carried a patch applying argv deny
    // patterns that the source would never reach. The source is
    // declaration-driven now, so the patch is gone: one place decides, and a
    // policy declared in the signed config is enforced wherever it appears.
    return verdict.ok ? unread : `tool allowlist: ${verdict.reason ?? "denied"}`;
  };
}

/**
 * HP-16: a native bash command the tokenizer cannot read is never allowed on its own. It runs only when a person's
 * approval is bound to the call; a SIMULATE call (and the early look before anyone is asked, which is one) runs nothing.
 */
function unreadShellCommand(execution: ToolExecution, definition: ReturnType<typeof findToolDefinition>): string | undefined {
  const command = execution.arguments.command;
  if (execution.name !== "bash" || definition?.context?.kind === "mcp" || typeof command !== "string") return undefined;
  if (execution.effectiveMode === "SIMULATE" || approvalBound(execution)) return undefined;
  const unread = readShellCommand(command).unread;
  return unread === null ? undefined
    : `AMC could not read this shell command (${unread}), so it could not check it against the deny rules; it runs only after a person approves it, and no approval was given. Write it as plain commands AMC can read, or run with approvals on (--approval-mode default).`;
}

/**
 * Every outbound network call, governed by what the tool IS rather than by
 * what it is called.
 *
 * The trap this closes: the signed allowlist reaches a tool call through
 * `validateToolRequest`, which is hard-keyed on the string `"http.fetch"`
 * (`toolhubValidators.ts`). A second network tool under any other name --
 * `web_fetch`, `download`, `fetch_url` -- gets no host check from that path at
 * all. The allowlist looks like a policy about network access and is actually
 * a policy about one identifier.
 *
 * Here the trigger is `actionClass === "NETWORK_EXTERNAL"`, which every
 * network tool must declare to be metered by the budget guard anyway. A new
 * network tool is therefore governed by existing, or it is not a network tool.
 *
 * A NETWORK_EXTERNAL tool that names no host is denied rather than allowed:
 * a call whose destination cannot be determined cannot be checked against an
 * allowlist, and "we could not tell where this was going" is not a reason to
 * let it go.
 */
export function networkEgressGuard(workspace: string, argumentsFor: GovernedArguments = ownArguments,
  readTools?: () => VerifiedToolsConfigSnapshot): ToolGuard {
  workspace = resolve(workspace);
  return (execution) => {
    if (execution.actionClass !== "NETWORK_EXTERNAL") return undefined;

    const raw = argumentsFor(execution)["url"];
    if (typeof raw !== "string" || raw.length === 0) {
      return `${execution.name} is a network tool but named no url to check against the allowlist`;
    }
    let host: string;
    try {
      host = new URL(raw).hostname;
    } catch {
      return `${execution.name} was given a url that cannot be parsed: no host to check`;
    }

    const snapshot = readTools?.() ?? loadVerifiedToolsConfigSnapshot(workspace);
    if (!snapshot.signatureValid || !snapshot.config) {
      return `tools config is not verifiable: ${snapshot.reason ?? "unknown reason"}`;
    }
    const definition = findToolDefinition(snapshot.config, execution.name);
    if (!definition) {
      // Unlisted network tool. The allowlist has nothing to say about it,
      // which is a denial rather than a blank cheque.
      return `"${execution.name}" is not in the signed tool allowlist, so its egress is ungoverned`;
    }
    if (!hostAllowedForTool(definition, host)) return `egress denied: ${host} is not on the allowlist for ${execution.name}`;
    try {
      // Guards may run before authorization binds. Missing trusted classes remain unknown, never model-declared.
      checkEgress({ workspace, channel: "network-tool", url: raw, agentId: execution.agentId,
        dataClasses: execution.authorization?.record.resource.dataClasses ?? null,
        purpose: execution.authorization?.record.resource.purpose ?? null });
      return undefined;
    } catch (error) {
      return error instanceof EgressBlocked ? `residency egress denied: ${error.decision.reason}` : "residency egress check unavailable";
    }
  };
}

/**
 * Prompt injection, refused at the TOOL boundary (P5.1).
 *
 * The runtime firewall already inspects LLM traffic. This is the other half
 * that P5.1 asks for: a payload can reach a tool without ever passing through
 * the firewall — pasted into an argument by the model, read out of a file by
 * one tool and handed to another, returned by a fetch and reused. The
 * boundary that matters for a tool call is the tool call.
 *
 * BLOCK_CONFIDENCE, not every match. The shared table carries low-confidence
 * obfuscation hints, and a percent-encoded byte appears in every URL — refusing
 * on those would deny ordinary work while adding nothing.
 */
export function promptInjectionGuard(): ToolGuard {
  return (execution) => {
    const verdict = matchInjection(JSON.stringify(execution.arguments), {
      minConfidence: BLOCK_CONFIDENCE
    });
    if (!verdict.detected) return undefined;
    const first = verdict.matches[0];
    // The rule id reaches the model, so a denial is actionable rather than
    // mysterious — and a person reading evidence can find the pattern.
    return `prompt injection refused at the tool boundary (${first?.id ?? "unknown"}, ${verdict.severity ?? "unknown"})`;
  };
}

/**
 * The new text a write tool carries, each part with AMC's name for it; empty when the call carries none (hook control).
 * fs.write: the text ToolHub's body writes, `String(content ?? "")` (src/toolhub/toolhubServer.ts); the native body takes a
 * string only. fs.edit: `replace` and every `edits[].replace`, both read when a call carries both (the body refuses that
 * mix after the guards). A non-string `replace` or `patch` never reaches a guard on the native plane (the published
 * schema refuses it), and ToolHub has no body for fs.edit or apply_patch.
 */
function newContent(execution: ToolExecution): { readonly label: string; readonly text: string }[] {
  const args = execution.arguments;
  if (execution.name === "fs.write") return args.content === undefined || args.content === null ? [] : [{ label: "the content", text: String(args.content) }];
  if (execution.name === "fs.edit") {
    const edits = Array.isArray(args.edits) ? args.edits as readonly unknown[] : [];
    return [...(typeof args.replace === "string" ? [{ label: "the replacement", text: args.replace }] : []), ...edits.flatMap((edit, index) => {
      const replace = (edit as { replace?: unknown } | null)?.replace;
      return typeof replace === "string" ? [{ label: `edit ${index + 1}`, text: replace }] : [];
    })];
  }
  if (execution.name !== "apply_patch" || typeof args.patch !== "string") return [];
  let sections: ReturnType<typeof parsePatch>;
  try { sections = parsePatch(args.patch); } catch { return []; } // the body refuses it, with the parser's reason
  const added = sections.flatMap(section => section.kind === "add" ? section.lines
    : section.kind === "update" ? section.hunks.flatMap(hunk => hunk.lines.filter(line => line.op === "+").map(line => line.text)) : []);
  return added.length === 0 ? [] : [{ label: "the added lines", text: added.join("\n") }];
}

const FINDINGS_NAMED = 3;
const WRITE_TOOLS: ReadonlySet<string> = new Set(["fs.write", "fs.edit", "apply_patch"]);
/** The key-shaped types, and the detector's mark for text it could not read in its folded form (fail closed). */
const WRITE_CONTENT_TYPES: ReadonlySet<string> = new Set([...KEY_SHAPED_SECRET_TYPES, "fold_overflow"]);
const NOT_CHECKED = "The new content could not be checked for secrets, so nothing was written.";
const KEY_RUN_LENGTH = 40;
/** Whether `text` holds an unbroken run of 40+ characters from A-Z a-z 0-9 + / with a digit, an upper- and a lower-case letter. One pass. */
function hasKeyRun(text: string): boolean {
  let length = 0, kinds = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    const kind = code >= 48 && code <= 57 ? 1 : code >= 65 && code <= 90 ? 2 : code >= 97 && code <= 122 ? 4 : code === 43 || code === 47 ? 8 : 0;
    if (kind === 0) { length = 0; kinds = 0; continue; }
    length += 1; kinds |= kind;
    if (length >= KEY_RUN_LENGTH && (kinds & 7) === 7) return true;
  }
  return false;
}
/** A private_key region is a key when its text or its folded reading holds a key run; a region with no folded reading is one. */
function hasKeyBody(block: string): boolean {
  if (hasKeyRun(block)) return true;
  try { return hasKeyRun(foldedView(block)?.view ?? ""); } catch (error) {
    if (error instanceof FoldOverflow) return true;
    throw error;
  }
}

/**
 * HL-06: with `contentGuard: { secrets: refuse }` in the signed tools.yaml, a fs.write, fs.edit or apply_patch whose new
 * content holds a key-shaped secret is refused before anything is written. The refusal names the type and the line within
 * the new content, never the matched text. Like the budget guard it refuses an EXECUTE call and the early look before a
 * person is asked; a plain SIMULATE writes nothing and keeps its preview. It reads the switch from the guard pass's
 * verified snapshot; an unverified or missing file is the allowlist guard's refusal, so this one says nothing then.
 * Content the detector cannot read in its folded form (`fold_overflow`) is refused whole, as could not be checked.
 */
// ponytail: key-shaped types only (KEY_SHAPED_SECRET_TYPES); bearer tokens, connection strings, generic keys and JWTs
// match fixtures and placeholders in ordinary code, and personal data is not checked (HL-73). Provider-shaped
// placeholders (ghp_ and 36 x's) are refused. A private_key region counts only when its text or its folded reading holds
// one unbroken run of 40+ characters from A-Z a-z 0-9 + / with a digit, an upper- and a lower-case letter (lines are not
// read, so quotes, prefixes and joins around the body do not hide it). Two ceilings: a body cut into pieces shorter than 40
// characters is not seen; a header with no END line makes the rest of the content the block, so a later long run there
// (a base64 image) is refused; keep the END marker in the same content or split the header literal. It sees
// the arguments: for fs.edit the replacement text, not the resulting file, so a secret put together across an edit's
// edge is not seen, nor one split across two writes, nor a key in a file name or a patch header. Writes through bash and
// from hook-governed tools (path only, HL-74) are not checked. A run_code program's fs.write, fs.edit and apply_patch
// calls through its `tools` binding re-enter this pipeline, so they are checked; Node's own file functions in that
// program are not, and are bounded only by the sandbox around the AMC process (src/codemode/codeModeRunner.ts).
export function writeContentGuard(readTools: () => VerifiedToolsConfigSnapshot,
  detect: (text: string) => readonly Region[] = text => secretRegions(text, WRITE_CONTENT_TYPES)): ToolGuard {
  return (execution) => {
    if (execution.effectiveMode !== "EXECUTE" && execution.preApproval?.mode !== "EXECUTE") return undefined;
    if (!WRITE_TOOLS.has(execution.name)) return undefined;
    const snapshot = readTools();
    if (!snapshot.signatureValid || snapshot.config?.tools.contentGuard?.secrets !== "refuse") return undefined;
    const found = new Set<string>();
    try {
      for (const part of newContent(execution)) {
        const lineOf = lineFinder(part.text);
        const regions = [...detect(part.text)].sort((a, b) => a.start - b.start);
        if (regions.some(region => region.type === "fold_overflow")) return NOT_CHECKED;
        for (const region of regions) {
          if (region.type === "private_key" && !hasKeyBody(part.text.slice(region.start, region.end))) continue;
          found.add(`${region.type}, line ${lineOf(region.start)} of ${part.label}`);
        }
      }
    } catch {
      return NOT_CHECKED;
    }
    if (found.size === 0) return undefined;
    const named = [...found].slice(0, FINDINGS_NAMED);
    const more = found.size > FINDINGS_NAMED ? `; and ${found.size - FINDINGS_NAMED} more` : "";
    return `The new content holds what looks like a secret (${named.join("; ")}${more}). Nothing was written. Keep secrets out of files; read them from the environment.`;
  };
}
