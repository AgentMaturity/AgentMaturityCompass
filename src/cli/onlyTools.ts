/**
 * `--only-tools fs.read,ls,glob`: this chat or run has fewer tools than the folder offers. The same choice as "Choose the
 * tools" on the page, and like there it can only take away: every name has to be in the signed list of the folder, and the
 * toolset checks the list again under the same digest (src/agent/agentToolset.ts).
 */
import { ADVICE_ONLY, planTools } from "../a4/planTools.js";
import type { NativeValidationPlan } from "../agent/nativeValidation.js";
import { selectSupportedNativeTools } from "../agent/nativeToolCapabilities.js";
import { toolNamesSchema } from "../agent/nativeToolSelection.js";
import { RECORD_TOOL_NAMES } from "../setup/startingRules.js";
import { escapeTerminalControls } from "../tools/builtin/askUserTool.js";
import { fileExpectation } from "../tools/builtin/fileAcceptance.js";
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";

export const ONLY_TOOLS_HELP = "only these tools of the folder, for example fs.read,ls,glob";

export interface OnlyTools { readonly names: readonly string[]; readonly digest: string }

const neededBy = (command: string): string => fileExpectation(command) ? "fs.read" : "bash";

/** What is chosen, `undefined` without a choice, or the sentence why this chat cannot have it. The finished Setup of an agent chooses too:
 *  its tools are the most that a chat has. Where another choice of tools counts already, the toolset takes the rest away. */
export function onlyTools(workspace: string, written: string | undefined, run: {
  readonly agentId: string; readonly toolMode: string; readonly preset: boolean; readonly delegate: boolean; readonly mcp: boolean; readonly code: boolean;
  readonly checks?: NativeValidationPlan["checks"] | undefined;
}): OnlyTools | undefined | string {
  const plan = run.toolMode === "workspace" ? planTools(workspace, run.agentId) : null;
  if (plan?.length === 0) return `${ADVICE_ONLY} Use --tools none.`;
  if (written === undefined && (plan === null || run.preset || run.delegate || run.mcp || run.code)) return undefined;
  if (run.toolMode !== "workspace") return "--only-tools takes tools of the folder away; add --tools workspace.";
  if (run.preset) return "This preset brings its own choice of tools, and somebody signed it. Leave --only-tools out.";
  if (run.delegate) return "--only-tools cannot be used with --delegate: another agent would have its own tools.";
  if (run.mcp) return "--only-tools cannot be used with MCP tools. Their own signed list says what they may do.";
  if (run.code) return "--only-tools cannot be used with --tool-mode code.";
  const snapshot = loadVerifiedToolsConfigSnapshot(workspace);
  if (!snapshot.signatureValid || !snapshot.digestSha256) return "AMC could not check the tools of this folder. Type: amc tools verify";
  const offered = selectSupportedNativeTools(snapshot).map(({ name }) => name).filter((name) => plan?.includes(name) !== false);
  const asked = written === undefined ? offered : [...new Set(written.split(",").map((name) => name.trim()).filter(Boolean))];
  if (!asked.length) return written === undefined ? "This folder offers none of the tools that the Setup of this agent names. Use --tools none." : "Name at least one tool, or use --tools none.";
  const unknown = asked.filter((name) => !offered.includes(name));
  if (unknown.length > 0) return escapeTerminalControls(`${plan === null ? "This folder does not offer" : "The Setup of this agent does not name"} ${unknown.join(", ")}. ${plan === null ? "It offers" : "This chat can have"}: ${offered.join(", ")}.`);
  const check = run.checks?.find(({ command }) => !asked.includes(neededBy(command)));
  if (check) return escapeTerminalControls(`The check ${check.id} needs ${neededBy(check.command)}. Add it to --only-tools, or leave the check out.`);
  const names = [...asked, ...offered.filter((name) => RECORD_TOOL_NAMES.includes(name) && !asked.includes(name))].sort();
  const valid = toolNamesSchema.safeParse(names);
  return valid.success ? { names, digest: snapshot.digestSha256 } : valid.error.issues[0]?.message ?? "Name each tool once.";
}
