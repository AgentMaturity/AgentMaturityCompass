import type { IncomingMessage, ServerResponse } from "node:http";
import { messageNumber } from "../studio/nativeTaskInput.js";
import { nativeTaskText } from "../utils/nativeTaskText.js";
import { controlProgram, listPrograms, programLive, readProgram, sendProgram, superviseProgram } from "../studio/programTasks.js";
import { streamLiveWords } from "./nativeTaskLiveStream.js";
import { z } from "zod";
import { applyRequest } from "../a4/reviewedChange.js";
import { A4StoreError } from "../a4/a4Store.js";
import { enabledHelper, offers, ProgramError } from "../acp/client/helpers.js";
import { checkSignIn } from "../acp/client/helperProcess.js";
import { programPerson, reviewProgram, reviewedProgram } from "../studio/programAdmission.js";
import { NativeTaskServiceError } from "../studio/nativeTaskTypes.js";
import { apiError, apiSuccess } from "./apiHelpers.js";
import { bodyJsonSchema, type NativeTaskApiContext } from "./nativeTasksRouter.js";

const decision = applyRequest.omit({ action: true });
const review = decision.pick({ digest: true });
const control = z.strictObject({ expectedRevision: messageNumber });
const question = { clientRequestId: z.string().uuid(), prompt: nativeTaskText.refine((s) => s.trim().length > 0) };
const start = decision.extend({ ...question, helperId: z.string().regex(/^[a-z-]+$/) });
const turn = control.extend(question);
const resume = decision.extend(control.shape);
const prefix = "/api/v1/program-chats";
function invalid(): never {
  throw new ProgramError(400, "INPUT_INVALID", "Check the chat request and try again.");
}

export async function handleProgramTasksRoute(
  pathname: string,
  method: string,
  req: IncomingMessage,
  res: ServerResponse,
  context: { workspace: string; nativeTasks?: NativeTaskApiContext }
): Promise<boolean> {
  if (pathname !== prefix && !pathname.startsWith(prefix + "/")) return false;
  res.setHeader("cache-control", "no-store");
  const rawPath = req.url?.split("?")[0];
  try {
    const p = programPerson(req, context.workspace, context.nativeTasks);
    const reading = /^\/api\/v1\/program-chats\/([a-f0-9]{64})(?:\/(live))?$/.exec(pathname);
    const writing = /^\/api\/v1\/program-chats\/([a-f0-9]{64})\/(turn|resume|stop|close)$/.exec(pathname);
    const cursor =
      method === "GET" && reading && !reading[2] ? /^\?cursor=(0|[1-9][0-9]{0,5})$/.exec(req.url?.slice(pathname.length) ?? "") : null;
    if (pathname !== rawPath || (req.url !== rawPath && !cursor)) invalid();
    const action = /^\/api\/v1\/program-chats\/helpers\/([a-z-]+)\/(review|status|login)$/.exec(pathname);
    if (method === "GET" && pathname === `${prefix}/helpers`) apiSuccess(res, offers());
    else if (method === "POST" && action) {
      enabledHelper(action[1]!);
      if (action[2] === "review") apiSuccess(res, await reviewProgram(p, (await bodyJsonSchema(req, review)).digest));
      else {
        const pin = await reviewedProgram(p, await bodyJsonSchema(req, decision));
        const controller = new AbortController();
        res.once("close", () => controller.abort());
        apiSuccess(
          res,
          await superviseProgram(p.workspace, controller, () =>
            checkSignIn({ workspace: p.workspace, pin, signal: controller.signal, check: p.policy }, action[2] === "login")
          )
        );
      }
    } else if (method === "GET" && pathname === prefix) apiSuccess(res, listPrograms(p));
    else if (method === "POST" && pathname === prefix) apiSuccess(res, await sendProgram(p, await bodyJsonSchema(req, start)), 202);
    else if (method === "GET" && reading) {
      const id = reading[1]!;
      if (reading[2])
        streamLiveWords(
          res,
          (reader) => programLive(p, id, reader),
          () => {
            p.check();
            return true;
          }
        );
      else apiSuccess(res, readProgram(p, id, Number(cursor?.[1] ?? 0)));
    } else if (method === "POST" && writing) {
      const id = writing[1]!,
        verb = writing[2]!;
      if (verb === "turn") apiSuccess(res, await sendProgram(p, await bodyJsonSchema(req, turn), id), 202);
      else {
        const body = verb === "resume" ? await bodyJsonSchema(req, resume) : await bodyJsonSchema(req, control);
        p.check();
        apiSuccess(res, await controlProgram(p, id, verb, body));
      }
    } else invalid();
  } catch (error) {
    if (res.headersSent) {
      res.destroy();
      return true;
    }
    if (error instanceof ProgramError) apiError(res, error.status, error.message, error.code);
    else if (error instanceof A4StoreError) {
      if (error.status === 429) apiError(res, 429, "Wait a few minutes and try again.", "BUSY");
      else apiError(res, 409, "It changed while you were reading. Open it again.", "PROGRAM_CHANGED");
    } else if (error instanceof NativeTaskServiceError && error.statusCode === 503)
      apiError(res, 429, "Too many pages are open. Close a chat page and try again.", "BUSY");
    else if (error instanceof z.ZodError || error instanceof NativeTaskServiceError)
      apiError(res, 400, "Check the chat request and try again.", "INPUT_INVALID");
    else apiError(res, 503, "AMC could not start the program. Open Codex and check your sign-in.", "HELPER_UNAVAILABLE");
  }
  return true;
}
