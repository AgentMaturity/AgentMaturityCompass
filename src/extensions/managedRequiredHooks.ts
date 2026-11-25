import { managedLabel, refusedFloorWords } from "../managed/managedFloor.js";
import { loadManagedState, rootOwnedProgramRefusal } from "../managed/managedPolicy.js";
import { hookArgvRefusal } from "./nativeCommandHookArgv.js";
import { NATIVE_COMMAND_HOOK_LIMITS, type NativeCommandHookHandler, type NativeCommandHookLoad } from "./nativeCommandHookConfig.js";

/** What NativeCommandHooks needs to run the organisation's hooks instead of a folder's: a label and the per-spawn recheck. */
export interface OrganisationHooks {
  readonly label: string;
  /** Before every spawn: why the hooks cannot run now (a program that is no longer root's), or undefined. */
  readonly recheck: () => string | undefined;
}

/**
 * HP-22 phase 2: the organisation floor's `requiredHooks`, as a hooks load for NativeCommandHooks. They run in every native
 * session whatever folder trust or `extensions.workspaceCommandHooks` say, before the folder's own hooks, and can only
 * deny (the command-hook authority model). While any listed program is not root's, in root's folders, every prompt and
 * every tool call or permission question an organisation hook matches is denied. A refused floor is an invalid load, so every deny-capable event denies. Null with no floor or no section.
 */
export function organisationHookSetup(): { readonly load: Exclude<NativeCommandHookLoad, { status: "absent" }>; readonly organisation: OrganisationHooks } | null {
  const state = loadManagedState();
  if (state.state === "none") return null;
  if (state.state === "refused") {
    const reason = refusedFloorWords(state.reason);
    return { load: { status: "invalid", path: "organisation floor", sha256: null, reason }, organisation: { label: "refused", recheck: () => reason } };
  }
  const required = state.policy.floor.requiredHooks;
  if (required === undefined) return null;
  const handlers: NativeCommandHookHandler[] = [];
  for (const [event, entries] of Object.entries(required) as Array<[NativeCommandHookHandler["event"], NonNullable<typeof required.PreToolUse>]>) {
    entries.forEach((entry, position) => handlers.push(Object.freeze({ event, matcher: entry.matcher ?? "", argv: Object.freeze([entry.command]), index: position + 1,
      timeoutMs: (entry.timeout ?? NATIVE_COMMAND_HOOK_LIMITS.defaultTimeoutMs / 1000) * 1000, acceptTruncatedInput: false })));
  }
  const label = managedLabel(state.policy);
  const recheck = (): string | undefined => {
    for (const handler of handlers) {
      const refused = hookArgvRefusal(handler.event, handler.argv, ".amc/hooks") ?? rootOwnedProgramRefusal(handler.argv[0]!);
      // The caller prefixes the floor and its label (NativeCommandHooks.identity), so this names only the hook.
      if (refused !== undefined) return `requiredHooks ${handler.event} #${handler.index} cannot run: ${refused}`;
    }
    return undefined;
  };
  return { load: { status: "trusted", path: state.path, sha256: state.envelopeSha256, handlers: Object.freeze(handlers), references: [], mark: state.envelopeSha256 },
    organisation: { label, recheck } };
}
