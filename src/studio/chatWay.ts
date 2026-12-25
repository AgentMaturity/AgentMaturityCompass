/**
 * How the AI works for one message of a chat with a folder. Without a way it works as usual. `plan`: this one answer only
 * reads and ends with a plan (src/agent/planMode.ts). `read`: it only reads and answers. `ask-all`: it asks before every
 * step, also before it reads (src/acp/acpStdioMain.ts). A way can only take away what the signed rules allow,
 * and it belongs to one answer, so the next message chooses again. The program of a chat is started for one way: a
 * message with another one starts it again on the same recorded chat (./nativeTaskWake.ts).
 */
import { z } from "zod";
import { NATIVE_TASK_WAY_ENV, NATIVE_TASK_WAYS } from "../acp/acpRuntimeContracts.js";
import { lifecycleView } from "../lifecycle/governanceLifecycle.js";
import type { Entry } from "./nativeTaskEntry.js";
import type { NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import { NativeTaskServiceError } from "./nativeTaskTypes.js";
import { ordinaryWorkspace } from "./regulatedWorkspace.js";

export const chatWaySchema = z.enum(NATIVE_TASK_WAYS);
export type ChatWay = z.infer<typeof chatWaySchema>;

/** The ways that a message in a chat with this folder and this agent may have. */
export function waysHere(workspace: string, agentId: string): ChatWay[] {
  // An answer that only reads is offered fewer tools, and the approval of an agent names its tools: the change would stop the agent.
  return [...(lifecycleView(workspace, agentId).boundManifest === null ? ["plan", "read"] as const : []), ...(ordinaryWorkspace(workspace) ? ["ask-all"] as const : [])];
}

/** Why this message cannot have this way, before anything is written down or started. */
export function assertWay(workspace: string, way: ChatWay | undefined, chat: { readonly agentId: string; readonly tools: string; readonly detached?: true | undefined; readonly validation?: unknown;
  readonly approvalMode?: NativeTaskDescriptor["approvalMode"] }): void {
  if (way === undefined) return;
  const refuse = (message: string): never => { throw new NativeTaskServiceError("WAY_REFUSED", 409, message); };
  if (chat.detached) refuse("Work in the background cannot wait for your yes.");
  if (chat.tools !== "workspace") refuse(way === "plan" ? "Planning needs a folder. Choose one at the message box." : "This way of working needs a folder. Choose one at the message box.");
  if (chat.validation) refuse("This chat checks its work after each answer, and the checks can run commands. Use a chat without them for this.");
  if (way === "ask-all" && chat.approvalMode === "plan") refuse("The set-up of this chat only reads and plans, so it changes nothing that you could be asked about.");
  if (way === "ask-all" && chat.approvalMode === undefined) refuse("This chat already asks before every step.");
  if (!waysHere(workspace, chat.agentId).includes(way)) refuse(way === "ask-all" ? "The rules of this folder ask before every step." : "Somebody approved this agent with exactly its tools, and this way of working takes some away. Say it in your message instead.");
}

/** The way that the program of this chat has to have for the message that comes now, or for the last one after a restart. */
export const wayNow = (entry: Entry): ChatWay | "usual" => entry.wayWanted ?? entry.descriptor.way ?? "usual";

/** The signed record of the chat with the way of its newest message. The key is left out for the usual way. This message
 * also answers what the last answer handed over. A chat that asked before every step remembers that while it plans
 * (`before`: the page says so for a way that no message had yet), so that the work after the plan asks again. */
export function withWay({ way: last, wayBefore, handed: _answered, ...task }: NativeTaskDescriptor, way: ChatWay | undefined, before?: "ask-all"): NativeTaskDescriptor {
  const earlier = way !== "plan" ? undefined : before ?? (last === "ask-all" ? last : wayBefore);
  return { ...task, ...(way === undefined ? {} : { way }), ...(earlier === undefined ? {} : { wayBefore: earlier }) };
}

/** What the program is told. It takes this out of its environment before anything runs (src/acp/acpCli.ts). */
export const wayEnvironment = (way: ChatWay | "usual" | undefined): NodeJS.ProcessEnv => way === undefined || way === "usual" ? {} : { [NATIVE_TASK_WAY_ENV]: way };
