import type { IncomingMessage, ServerResponse } from "node:http";
import type { z } from "zod";
import { StepRefusal, type LocalOwner } from "../studio/localOwner.js";
import { apiError, bodyJsonSchema, isRequestBodyError } from "./apiHelpers.js";
import type { NativeTaskApiContext } from "./nativeTasksRouter.js";

/**
 * Routes that only the owner of this computer uses, because they name its folders, hold the text of its files, or decide
 * what its AIs may use: skills, and bringing things from another program. One gate, and one way to say a refusal.
 */
export interface OwnerRouteContext {
  readonly workspace: string;
  readonly nativeTasks?: NativeTaskApiContext;
  /** False when the sign-in ended or changed meanwhile. It has answered the request then. */
  readonly revalidateAuthority?: () => boolean;
}

export const notUnderstood = (): StepRefusal =>
  new StepRefusal(400, "INPUT_INVALID", "AMC did not understand this request, so nothing changed. Open the page again.");

/** The owner who signed in here. For everybody else it throws, before anything was read. */
export function ownerOf({ nativeTasks }: OwnerRouteContext): LocalOwner {
  if (nativeTasks?.owner) return nativeTasks.owner;
  throw new StepRefusal(403, "ACCOUNT_NEEDED", "This needs an owner's account, so that AMC knows who decided. Sign in as an owner of this workspace.");
}

/** What the owner sent to change something. Refused where AMC may only read; `nothing` says what did not happen. */
export async function ownerInput<T>(req: IncomingMessage, { nativeTasks }: OwnerRouteContext, schema: z.ZodType<T>, nothing: string): Promise<T> {
  if (nativeTasks?.executionAllowed() !== true) {
    throw new StepRefusal(403, "READ_ONLY", `The signed records of this workspace do not verify, so AMC only reads here. Run amc admin status in a terminal to see which. ${nothing}`);
  }
  return bodyJsonSchema(req, schema);
}

/** Answers a refusal in its own words. Any other error is the dispatcher's. */
export function answerRefusal(res: ServerResponse, error: unknown): void {
  const refusal = isRequestBodyError(error) ? notUnderstood() : error;
  if (!(refusal instanceof StepRefusal)) throw error;
  if (refusal.retryAfterSeconds !== undefined) res.setHeader("retry-after", String(refusal.retryAfterSeconds));
  apiError(res, refusal.status, refusal.message, refusal.code);
}
