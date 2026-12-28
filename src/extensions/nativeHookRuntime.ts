import type { ToolExecution } from "../tools/toolTypes.js";
import { managedExtensionRefusal } from "../managed/managedFloor.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { admitFolderContent } from "../security/workspaceTrust.js";
import type { NativeExtensionHookFailure } from "./nativeExtensionHooks.js";
import type { NativeExtensionHookEvent } from "./nativeExtensionHookSchema.js";
import { loadNativeCommandHooks, type NativeCommandHookEvent } from "./nativeCommandHookConfig.js";
import { loadPersonHooks } from "./personHooks.js";
import { NativeCommandHooks, type NativeCommandHooksContext } from "./nativeCommandHooks.js";
import { loadRunnableCommandHooks } from "./nativeCommandHookGate.js";
import { organisationHookSetup } from "./managedRequiredHooks.js";

/** A PermissionRequest hook's answer: refuse (the question is skipped), ask a person, or nothing to add. Never allow. */
export type PermissionHookAnswer = { readonly deny: string } | "ask" | null;

/**
 * What the toolset, the pipeline and the driver need from a hook runtime: observers that cannot veto, and a deny-only
 * guard prepared asynchronously after approvals and decided synchronously at the effect boundary (D55). Both the signed
 * executable-extension runtime and the operator's command hooks implement it, so composing them adds no branch anywhere.
 */
export interface NativeHookRuntime {
  readonly active: boolean;
  reports(): readonly NativeExtensionHookFailure[];
  observe(event: NativeExtensionHookEvent, signal?: AbortSignal): Promise<readonly NativeExtensionHookFailure[]>;
  readonly prepare: (execution: ToolExecution) => Promise<void>;
  readonly guard: (execution: ToolExecution) => string | undefined;
  /** HP-28 observe-only command-hook events; never throws, never stops anything. Absent for executable extensions. */
  fire?(event: NativeCommandHookEvent, key: string, detail: Record<string, unknown>, signal?: AbortSignal): Promise<void>;
  /** HP-28 PermissionRequest; `gated` says a person is about to be asked anyway. */
  permissionRequest?(execution: ToolExecution, gated: boolean): Promise<PermissionHookAnswer>;
  /** Whether a trusted handler exists for the event and, given one, a matcher that matches `key` (a tool name for tool events). */
  handles?(event: NativeCommandHookEvent, key?: string): boolean;
}

/** HP-28: one PermissionRequest answer from several parts; any denial wins, then any ask. */
async function composedPermission(parts: readonly NativeHookRuntime[], execution: ToolExecution, gated: boolean): Promise<PermissionHookAnswer> {
  let asked = false;
  for (const part of parts) {
    const answer = await part.permissionRequest?.(execution, gated) ?? null;
    if (answer !== null && answer !== "ask") return answer;
    asked ||= answer === "ask";
  }
  return asked ? "ask" : null;
}

/** Fan out to every part: any denial denies, reports concatenate. One part is returned as itself. */
function composeNativeHooks(parts: readonly (NativeHookRuntime | undefined)[]): NativeHookRuntime | undefined {
  const present = parts.filter((part): part is NativeHookRuntime => part !== undefined);
  if (present.length <= 1) return present[0];
  return {
    get active() { return present.some(part => part.active); },
    reports: () => present.flatMap(part => part.reports()),
    observe: async (event, signal) => {
      const reports: NativeExtensionHookFailure[] = [];
      for (const part of present) reports.push(...await part.observe(event, signal));
      return reports;
    },
    prepare: async execution => { for (const part of present) await part.prepare(execution); },
    guard: execution => { for (const part of present) { const reason = part.guard(execution); if (reason !== undefined) return reason; } return undefined; },
    fire: async (event, key, detail, signal) => { for (const part of present) await part.fire?.(event, key, detail, signal); },
    permissionRequest: (execution, gated) => composedPermission(present, execution, gated),
    handles: (event, key) => present.some(part => part.handles?.(event, key) === true)
  };
}

/**
 * The hook runtime for one toolset: the caller's extension hooks plus the workspace's command hooks. Composed INSIDE
 * `agentToolset`, so a delegated child, an ACP/SDK session and the CLI root all carry the same guard; a PreToolUse deny
 * cannot be routed around through `delegate`. With no hooks.json present the caller's runtime is returned unchanged.
 */
/** HP-22: the floor's refusal when it is the reason this folder's hooks file is not run, else null (said once per session). */
export function managedSkippedWorkspaceHooks(workspace: string): string | null {
  const refusal = managedExtensionRefusal(loadManagedState(), "workspaceCommandHooks");
  return refusal !== null && admitFolderContent(workspace).loaded && loadNativeCommandHooks(workspace).status !== "absent" ? refusal : null;
}

export function workspaceNativeHooks(workspace: string, sessionId: () => string | null, extension?: NativeHookRuntime,
  options: Pick<NativeCommandHooksContext, "record" | "recordClosed" | "delegated"> = {}): NativeHookRuntime | undefined {
  // HP-19 folder trust and the HP-22 floor switch: one gated loader for every path that runs a folder hook (HP-28).
  const load = loadRunnableCommandHooks(workspace);
  // HP-22 phase 2: the organisation floor's required hooks run first in every session, whatever folder trust says.
  const organisation = organisationHookSetup(), mine = loadPersonHooks(workspace);
  return composeNativeHooks([extension,
    organisation === null ? undefined : new NativeCommandHooks(organisation.load, { workspace, sessionId, ...options, organisation: organisation.organisation }),
    mine.status === "absent" ? undefined : new NativeCommandHooks(mine, { workspace, sessionId, ...options, person: true }),
    load.status === "absent" ? undefined : new NativeCommandHooks(load, { workspace, sessionId, ...options })]);
}
