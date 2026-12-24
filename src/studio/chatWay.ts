/**
 * How the AI works for one message of a chat with a folder. Without a way it works as usual; `plan` means that this one
 * answer only reads and ends with a plan (src/agent/planMode.ts). A way can only take away what the signed rules allow,
 * and it belongs to one answer, so the next message chooses again. The program of a chat is started for one way: a
 * message with another one starts it again on the same recorded chat (./nativeTaskWake.ts).
 */
import { z } from "zod";
import { NATIVE_TASK_WAY_ENV } from "../acp/acpRuntimeContracts.js";
import { lifecycleView } from "../lifecycle/governanceLifecycle.js";
import type { Entry } from "./nativeTaskEntry.js";
import type { NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import { NativeTaskServiceError } from "./nativeTaskTypes.js";

export const chatWaySchema = z.enum(["plan"]);
export type ChatWay = z.infer<typeof chatWaySchema>;

/** Why this message cannot have this way, before anything is written down or started. */
export function assertWay(workspace: string, way: ChatWay | undefined, chat: { readonly agentId: string; readonly tools: string; readonly detached?: true | undefined; readonly validation?: unknown }): void {
  if (way === undefined) return;
  const refuse = (message: string): never => { throw new NativeTaskServiceError("WAY_REFUSED", 409, message); };
  if (chat.detached) refuse("Work in the background cannot wait for your yes.");
  if (chat.tools !== "workspace") refuse("Planning needs a folder. Choose one at the message box.");
  if (chat.validation) refuse("This chat checks its work after each answer, and the checks can run commands. Plan in a chat without them.");
  // A planned answer offers fewer tools, and the approval of an agent names its tools: the change would stop the agent.
  if (lifecycleView(workspace, chat.agentId).boundManifest !== null) refuse("Somebody approved this agent with exactly its tools, and planning takes some away. Ask it for a plan in your message instead.");
}

/** The way that the program of this chat has to have for the message that comes now, or for the last one after a restart. */
export const wayNow = (entry: Entry): ChatWay | "usual" => entry.wayWanted ?? entry.descriptor.way ?? "usual";

/** The signed record of the chat with the way of its newest message. The key is left out for the usual way. */
export function withWay({ way: _last, ...task }: NativeTaskDescriptor, way: ChatWay | undefined): NativeTaskDescriptor {
  return { ...task, ...(way === undefined ? {} : { way }) };
}

/** What the program is told. It takes this out of its environment before anything runs (src/acp/acpCli.ts). */
export const wayEnvironment = (way: ChatWay | "usual" | undefined): NodeJS.ProcessEnv => way === undefined || way === "usual" ? {} : { [NATIVE_TASK_WAY_ENV]: way };
