/** Whether a chat in the browser can have helpers (src/agent/readingHelpers.ts), and what its signed record says about them. */
import { readWorkspaceAgentDefinitions, type AgentDefinition } from "../agent/agentDefinitions.js";
import { NATIVE_DELEGATION_CAPABILITIES, selectSupportedNativeTools } from "../agent/nativeToolCapabilities.js";
import type { ReadingHelpers } from "../agent/readingHelpers.js";
import { readNativeUpdatePolicy } from "../lifecycle/nativeUpdatePolicy.js";
import { resolveSessionStoreBackend } from "../persistence/openSessionEventStore.js";
import { helperLimits } from "../settings/chat/helpers.js";
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { NativeTaskDescriptors } from "./nativeTaskDescriptors.js";

/** Why the signed tool list leaves no room for a helper, or null. */
export function delegateNotSigned(workspace: string): string | null {
  const signed = loadVerifiedToolsConfigSnapshot(workspace);
  return signed.signatureValid && selectSupportedNativeTools(signed, NATIVE_DELEGATION_CAPABILITIES).some(({ name }) => name === "delegate") ? null
    : "Helpers are not in the signed tool list of this folder. An owner adds delegate to .amc/tools.yaml and runs: amc tools sign.";
}

/** Why no chat in this workspace can have helpers, or null. */
function workspaceRefusal(workspace: string): string | null {
  if (process.env.AMC_NO_SIGN === "1") return "AMC runs without signatures, so it cannot keep a record of a helper.";
  if (resolveSessionStoreBackend(workspace) === "jsonl") return "This workspace keeps one record at a time. Helpers need the usual store.";
  if (readNativeUpdatePolicy(workspace).state !== "absent") return "This workspace controls the version of its agents. Helpers cannot work here yet.";
  return delegateNotSigned(workspace);
}

/** Why this chat with a folder cannot have helpers, or null. `offered`: the tools that a chat has here when nobody picks some. */
export function helpersRefusal(workspace: string, chat: { readonly approvalMode?: string; readonly toolNames?: readonly string[]; readonly detached?: boolean }, offered: readonly string[]): string | null {
  if (chat.detached) return "Background work cannot use helpers yet.";
  if (chat.toolNames && offered.some(name => !chat.toolNames!.includes(name))) return "This agent has a fixed list of tools. Helpers are not on it.";
  // Without a mode a chat asks a person before every step, and nobody sees the questions of a helper.
  if (!chat.approvalMode) return "This workspace asks before every step, reading too. Helpers cannot work here yet.";
  return workspaceRefusal(workspace);
}

/** The kinds of helper of the folder. A folder that AMC cannot read whole offers none, because a file it did not see may be the one that takes rights away. */
function kindsOf(workspace: string): ReadonlyMap<string, AgentDefinition> {
  try { return readWorkspaceAgentDefinitions(workspace).definitions; } catch { return new Map(); }
}

/** What the signed record of the chat that this program runs says. A chat without helpers, and every other program, gets null. */
export function helpersOfProgram(init: { readonly workspace: string; readonly steeringTaskId?: string; readonly tools?: string; readonly approvalMode?: string;
  readonly trialReview?: string; readonly detachedTask?: string }): ReadingHelpers | null {
  if (!init.steeringTaskId || init.tools !== "workspace" || !init.approvalMode || init.trialReview !== undefined || init.detachedTask !== undefined) return null;
  const limits = helperLimits(new NativeTaskDescriptors(init.workspace).read(init.steeringTaskId)?.settings ?? {});
  return limits && { ...limits, refusal: () => workspaceRefusal(init.workspace), definitions: kindsOf(init.workspace) };
}
