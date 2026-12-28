import { houseChanged } from "../org/houseEvents.js";
import { getMode } from "../mode/mode.js";
import { admitFolderContent } from "../security/workspaceTrust.js";
import { StepRefusal } from "../studio/localOwner.js";
import { agentMarker } from "../vault/operatorContext.js";
import { readHooks, type HooksState } from "./hookDesk.js";
import { planHookSwitch, trustedHooksNow, type HookChoice } from "./hookSwitch.js";
import { exampleFiles, hookExample, toolFor } from "./hookTry.js";
import { organisationHookSetup } from "./managedRequiredHooks.js";
import { loadRunnableCommandHooks } from "./nativeCommandHookGate.js";
import { personHooksLeftOut, personHooksOffHere, personHooksRoot, switchPersonHooksHere } from "./personHooks.js";
import { NATIVE_COMMAND_HOOK_DENY_EVENTS, NATIVE_COMMAND_HOOK_EVENTS, loadNativeCommandHooks, NativeCommandHookError, staleCommandHookReferences, trustNativeCommandHooks, untrustNativeCommandHooks } from "./nativeCommandHookConfig.js";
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
export const refuse = (code: string, words: string): StepRefusal => new StepRefusal(409, code, `${words} ${NOTHING}`);

export function refuseHookDecisions(workspace: string): void {
  if (agentMarker() !== null) throw new StepRefusal(403, "AGENT_REFUSED", `An AI agent started AMC here, and an agent cannot decide about hooks. Start AMC yourself, in your own terminal. ${NOTHING}`);
  if (getMode(workspace) === "agent") throw new StepRefusal(403, "AGENT_REFUSED", `This workspace is in agent mode, so nobody can decide about hooks here. ${NOTHING}`);
  if (process.env.AMC_NO_SIGN === "1") throw refuse("HOOKS_NO_SIGNING", "AMC runs without signing here.");
}

export const NOT_NOW: Readonly<Partial<Record<HooksState, string>>> = {
  none: "There are no hooks in this folder.", works: "These hooks are trusted already.", off: "These hooks are trusted already, and switched off.", gone: "The file with the hooks is gone.", invalid: "AMC cannot use the file with the hooks. Repair it first.",
  "folder-not-trusted": "Trust this folder first. In a terminal: amc trust workspace", "turned-off": "Your organisation switched the hooks of folders off."
};
export const changed = (): StepRefusal => refuse("HOOKS_CHANGED", "The file changed. Look at it again.");
/** The store's own reasons name values that no person typed on the page. */
export function asSteps<T>(work: () => T): T {
  try { return work(); } catch (error) {
    if (!(error instanceof NativeCommandHookError)) throw error;
    throw error.code === "HOOKS_DIGEST_MISMATCH" || error.code === "HOOKS_ABSENT" || error.code === "HOOK_UNKNOWN" ? changed()
      : error.code === "HOOKS_UNTRUSTED" ? refuse("HOOKS_NOT_TRUSTED", "Look at the file first. Only hooks that you trust can be switched.")
      : error.code === "HOOKS_NO_PROGRAM" ? refuse(error.code, error.message)
      : error.code === "HOOKS_INVALID" ? refuse("HOOKS_NO_PROGRAM", "AMC cannot run this hook, because its program is not there. Put the program back first.")
      : new StepRefusal(409, "HOOKS_NOT_SAVED", "AMC could not write this down in its own folder. Check that you may write there, then look at the hooks again.");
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

/** One hook by its id, as in `PreToolUse:1`, or all of them. Both ways need the person: off takes a guard away, on lets a program run again. */
export function planHookSwitching(workspace: string, id: string | null, off: boolean, mark: string | null): HookStep<void> {
  refuseHookDecisions(workspace);
  const now = trustedHooksNow(workspace), [name, number] = (id ?? "").split(":"), event = NATIVE_COMMAND_HOOK_EVENTS.find(one => one === name);
  const which: HookChoice | null = id === null ? "all" : event === undefined ? null : { event, index: Number(number) };
  if (now === null) {
    if (id !== null && organisationHookSetup()?.load.status === "trusted" && readHooks(workspace).state === "none") throw refuse("HOOKS_REQUIRED", "Your organisation requires this hook. Only the holder of its key can switch it off.");
    throw refuse("HOOKS_NOT_TRUSTED", "Look at the file first. Only hooks that you trust can be switched.");
  }
  if (mark !== null && now.mark !== mark) throw changed();
  const isOff = id === null ? now.allOff === true : now.off?.some(one => `${one.event}:${one.index}` === id) === true;
  if (which === null || !(id === null || isOff || now.handlers.some(one => `${one.event}:${one.index}` === id))) throw refuse("HOOKS_UNKNOWN", "There is no such hook. In a terminal, amc native-extension hooks inspect names them.");
  if (id !== null && now.allOff === true) throw refuse("HOOKS_NOT_NOW", "All hooks are off for now. Switch all of them on first.");
  if (isOff === off) throw refuse("HOOKS_NOT_NOW", `This is ${off ? "off" : "on"} already.`);
  const { before, after, run } = asSteps(() => planHookSwitch(workspace, which, off));
  return { row: { auditType: "HOOKS_SWITCHED", payload: { hook: id ?? "all", off, before, after } }, run: () => { asSteps(run); houseChanged(workspace, "HOOKS_CHANGED"); } };
}

/** The person's hooks for all folders, on or off in this one. Off takes a guard away here, so it needs the person too. */
export function planMyHooksHere(workspace: string, off: boolean): HookStep<void> {
  refuseHookDecisions(workspace);
  const left = personHooksLeftOut(workspace);
  if (left !== null) throw refuse("HOOKS_NOT_NOW", left);
  if (readHooks(personHooksRoot()).state === "none") throw refuse("HOOKS_NOT_NOW", "You have no hooks for all folders.");
  if (personHooksOffHere(workspace) === off) throw refuse("HOOKS_NOT_NOW", `They are ${off ? "off" : "on"} in this folder already.`);
  return { row: { auditType: "HOOKS_SWITCHED", payload: { hook: "all", everywhere: true, onlyThisFolder: true, off } },
    run: () => { asSteps(() => switchPersonHooksHere(workspace, off)); houseChanged(workspace, "HOOKS_CHANGED"); } };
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
/** Needs no password: the same version runs at every action of an AI anyway. `mine`: a hook of the person for all folders, which starts only where these may run. */
export function planHookTry(workspace: string, id: string, mark: string, mine = false): HookStep<Promise<HookTried>> {
  refuseHookDecisions(workspace);
  const left = mine ? personHooksLeftOut(workspace) : null;
  if (left !== null) throw refuse("HOOKS_NOT_NOW", left);
  const root = mine ? personHooksRoot() : workspace, load = mine ? loadNativeCommandHooks(root) : loadRunnableCommandHooks(workspace);
  if (load.status === "absent" && load.paused) throw refuse("HOOKS_NOT_NOW", "This hook is switched off. Switch it on first.");
  if (load.status !== "trusted" || !(mine || admitFolderContent(workspace).loaded)) throw refuse("HOOKS_NOT_TRUSTED", "Trust it first. A hook runs with your rights, outside the fence.");
  const handler = load.handlers.find(one => `${one.event}:${one.index}` === id);
  if (load.mark === mark && load.off?.some(one => `${one.event}:${one.index}` === id)) throw refuse("HOOKS_NOT_NOW", "This hook is switched off. Switch it on first.");
  if (load.mark !== mark || handler === undefined) throw changed();
  const byTool = ["PreToolUse", "PostToolUse", "PermissionRequest"].includes(handler.event), tool = byTool ? toolFor(handler.matcher) : null;
  return { row: { auditType: "HOOK_TRIED", payload: { hook: id, mark, tool } }, run: async () => {
    if (staleCommandHookReferences(root, load) !== undefined) throw changed();
    const { decision, reason, exitCode, durationMs, stderr } = await runNativeCommandHook(handler, hookExample(handler.event, workspace, tool ?? ""), workspace, load.references, undefined, exampleFiles(handler.event, workspace, tool ?? ""), root);
    const decides = NATIVE_COMMAND_HOOK_DENY_EVENTS.includes(handler.event);
    return { answer: decision === "deny" ? decides ? "refused" : "failed" : decision === "ask" ? "asks" : decides ? "lets-through" : "watched",
      reason: reason ?? "", milliseconds: durationMs, exitCode, messages: stderr, tool };
  } };
}
