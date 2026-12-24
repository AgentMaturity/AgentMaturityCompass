import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { helpersOfChat, stepsOfHelper } from "../studio/chatHelpers.js";
import { messageNumber } from "../studio/nativeTaskInput.js";
import { NativeTaskServiceError, type NativeTaskActor } from "../studio/nativeTaskTypes.js";
import { apiError, apiSuccess } from "./apiHelpers.js";
import { bodyJsonSchema, type NativeTaskApiContext } from "./nativeTasksRouter.js";

/**
 * The helpers of the last answer of one chat: `GET …/helpers`, `GET …/helpers/<record>` with its steps, and
 * `POST …/helpers/<record>/stop`. The service looks the chat up for this person first, as for every other address of a chat.
 */
export async function handleChatHelpers({ actor, taskId, helperId, stop }: { actor: NativeTaskActor; taskId: string; helperId: string | undefined; stop: boolean },
  method: string, req: IncomingMessage, res: ServerResponse, context: { workspace: string; nativeTasks: NativeTaskApiContext; revalidateAuthority?: () => boolean }): Promise<void> {
  const { service } = context.nativeTasks;
  if (method !== (stop ? "POST" : "GET")) return apiError(res, 405, stop ? "Stopping a helper needs its button." : "The helpers of a chat can only be read here.");
  const { expectedRevision } = !stop ? { expectedRevision: 0 } : await bodyJsonSchema(req, z.object({ expectedRevision: messageNumber }).strict());
  if (context.revalidateAuthority?.() === false) return;
  const { task } = service.poll(actor, taskId);
  const chat = { workspace: context.workspace, sessionId: task.sessionId!, agentId: actor.agentId, running: ["running", "cancel-requested"].includes(task.state) };
  const unknown = (): never => { throw new NativeTaskServiceError("HELPER_UNKNOWN", 404, "AMC could not find this helper in this chat. Open the chat again."); };
  if (task.sessionId === null) return helperId === undefined ? apiSuccess(res, { helpers: [] }) : unknown();
  const read = <T>(look: () => T): T => {
    try { return look(); } catch { throw new NativeTaskServiceError("EVIDENCE_UNAVAILABLE", 409, "AMC could not read the record of this chat just now. Look again."); }
  };
  if (helperId === undefined) return apiSuccess(res, { helpers: read(() => helpersOfChat(chat)) });
  if (!stop) return apiSuccess(res, read(() => stepsOfHelper(chat, helperId)) ?? unknown());
  const helper = read(() => helpersOfChat(chat)).find(({ id }) => id === helperId) ?? unknown();
  if (helper.state !== "working" || await service.stopHelper(actor, taskId, expectedRevision, helperId) !== "stopped")
    throw new NativeTaskServiceError("HELPER_FINISHED", 409, "This helper has finished already.");
  return apiSuccess(res, { status: "stopped" });
}
