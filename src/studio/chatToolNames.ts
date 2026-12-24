/**
 * The names of the tools that a chat with a folder pins, beyond what the signed list and the shell already decide
 * (`offeredTools` in ./nativeTaskService.ts). A strict folder keeps the tools it was reviewed with: the to-do list, the
 * plan and the questions of the AI stay out there, also when somebody added them to its list by hand.
 */
import { RECORD_TOOL_NAMES } from "../setup/startingRules.js";
import type { NativeTaskActor } from "./nativeTaskTypes.js";
import { ordinaryWorkspace } from "./regulatedWorkspace.js";

/** Tools whose answer comes as the next message. Only the page draws what they hand over, so only its chats have them. */
const HAND_OVER = ["plan_exit"];
type Named = readonly { readonly name: string }[];
const handOver = (signed: Named): string[] => signed.map(({ name }) => name).filter((name) => HAND_OVER.includes(name));

export function namesForNewChat(workspace: string, actor: NativeTaskActor, offered: readonly string[], signed: Named, inBackground: boolean): string[] {
  if (!ordinaryWorkspace(workspace)) return offered.filter((name) => !RECORD_TOOL_NAMES.includes(name)).sort();
  return [...offered, ...(actor.pageChat && !actor.demo && !inBackground ? handOver(signed) : [])].sort();
}

/** Every name that a chat may have pinned under this signed list. */
export const pinnable = (offered: Named, signed: Named): Set<string> => new Set([...offered.map(({ name }) => name), ...handOver(signed)]);
