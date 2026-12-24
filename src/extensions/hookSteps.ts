import { houseChanged } from "../org/houseEvents.js";
import { getMode } from "../mode/mode.js";
import { admitFolderContent } from "../security/workspaceTrust.js";
import { StepRefusal } from "../studio/localOwner.js";
import { agentMarker } from "../vault/operatorContext.js";
import { readHooks, type HooksState } from "./hookDesk.js";
import { hookExample, toolFor } from "./hookTry.js";
import { loadRunnableCommandHooks } from "./nativeCommandHookGate.js";
import { NATIVE_COMMAND_HOOK_DENY_EVENTS, NativeCommandHookError, staleCommandHookReferences, trustNativeCommandHooks, untrustNativeCommandHooks } from "./nativeCommandHookConfig.js";
import { runNativeCommandHook } from "./nativeCommandHooks.js";

/**
 * What a person does with the hooks of a folder: trust exactly this version, take the trust back, or try one hook. Planned
 * first, reading only; the caller asks for the password and writes the signed row before it runs a step
 * (hooksRouter.ts). A hook runs with the person's rights outside the fence, so an AI's process decides nothing here.
 */
export interface HookStep<T> {
  readonly row: { readonly auditType: string; readonly payload: Record<string, unknown> };
  readonly run: () => T;
}
export const NOTHING = "Nothing was changed.";
const refuse = (code: string, words: string): StepRefusal => new StepRefusal(409, code, `${words} ${NOTHING}`);

export function refuseHookDecisions(workspace: string): void {
  if (agentMarker() !== null) throw new StepRefusal(403, "AGENT_REFUSED", `An AI agent started AMC here, and an agent cannot decide about hooks. Start AMC yourself, in your own terminal. ${NOTHING}`);
  if (getMode(workspace) === "agent") throw new StepRefusal(403, "AGENT_REFUSED", `This workspace is in agent mode, so nobody can decide about hooks here. ${NOTHING}`);
  if (process.env.AMC_NO_SIGN === "1") throw refuse("HOOKS_NO_SIGNING", "AMC runs without signing here.");
}

const NOT_NOW: Readonly<Partial<Record<HooksState, string>>> = {
  none: "There are no hooks in this folder.", works: "These hooks are trusted already.", gone: "The file with the hooks is gone.", invalid: "AMC cannot use the file with the hooks. Repair it first.",
  "folder-not-trusted": "Trust this folder first. In a terminal, run: amc trust workspace", "turned-off": "Your organisation switched the hooks of folders off."
};
const changed = (): StepRefusal => refuse("HOOKS_CHANGED", "The file changed. Look at it again.");
/** The store's own reasons name values that no person typed on the page. */
function asSteps<T>(work: () => T): T {
  try { return work(); } catch (error) {
    if (!(error instanceof NativeCommandHookError)) throw error;
    throw error.code === "HOOKS_DIGEST_MISMATCH" || error.code === "HOOKS_ABSENT" ? changed()
      : refuse("HOOKS_NOT_SAVED", "AMC could not write this down in its own folder. Check that you may write there.");
  }
}

export function planHookTrust(workspace: string, mark: string): HookStep<void> {
  refuseHookDecisions(workspace);
  const now = readHooks(workspace);
  if (now.mark !== null && now.mark !== mark) throw changed();
  const not = NOT_NOW[now.state];
  if (not !== undefined) throw refuse("HOOKS_NOT_NOW", not);
  return { row: { auditType: "HOOKS_DECIDED", payload: { decision: "trust", mark, files: now.files.map(({ path, sha256 }) => ({ path, sha256 })) } },
    run: () => { asSteps(() => trustNativeCommandHooks(workspace, mark)); houseChanged(workspace, "HOOKS_CHANGED"); } };
}

export function planHookUntrust(workspace: string): HookStep<void> {
  refuseHookDecisions(workspace);
  const now = readHooks(workspace);
  if (!now.trustedBefore) throw refuse("HOOKS_NOT_TRUSTED", "Nobody trusts hooks of this folder on this computer.");
  return { row: { auditType: "HOOKS_DECIDED", payload: { decision: "untrust", mark: now.mark, files: now.files.map(({ path, sha256 }) => ({ path, sha256 })) } },
    run: () => { asSteps(() => untrustNativeCommandHooks(workspace)); houseChanged(workspace, "HOOKS_CHANGED"); } };
}

export interface HookTried {
  /** What the hook answered to the made-up action. One that breaks refuses when it may refuse, and else it only failed. */
  readonly answer: "refused" | "asks" | "lets-through" | "watched" | "failed";
  readonly reason: string;
  readonly milliseconds: number;
  readonly exitCode: number | null;
  /** The first of what it wrote to its error output. */
  readonly messages: string;
  /** The made-up tool it was tried with, for a hook that listens to tools. */
  readonly tool: string | null;
}
/** Needs no password: the same version runs at every action of an AI anyway. */
export function planHookTry(workspace: string, id: string, mark: string): HookStep<Promise<HookTried>> {
  refuseHookDecisions(workspace);
  const load = loadRunnableCommandHooks(workspace);
  if (load.status !== "trusted" || !admitFolderContent(workspace).loaded) throw refuse("HOOKS_NOT_TRUSTED", "Trust it first. A hook runs with your rights, outside the fence.");
  const handler = load.handlers.find(one => `${one.event}:${one.index}` === id);
  if (load.mark !== mark || handler === undefined) throw changed();
  const byTool = ["PreToolUse", "PostToolUse", "PermissionRequest"].includes(handler.event), tool = byTool ? toolFor(handler.matcher) : null;
  return { row: { auditType: "HOOK_TRIED", payload: { hook: id, mark, tool } }, run: async () => {
    if (staleCommandHookReferences(workspace, load) !== undefined) throw changed();
    const { decision, reason, exitCode, durationMs, stderr } = await runNativeCommandHook(handler, hookExample(handler.event, workspace, tool ?? ""), workspace, load.references);
    const decides = NATIVE_COMMAND_HOOK_DENY_EVENTS.includes(handler.event);
    return { answer: decision === "deny" ? decides ? "refused" : "failed" : decision === "ask" ? "asks" : decides ? "lets-through" : "watched",
      reason: reason ?? "", milliseconds: durationMs, exitCode, messages: stderr, tool };
  } };
}
