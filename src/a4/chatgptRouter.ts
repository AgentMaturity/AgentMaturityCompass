import { z } from "zod";
import { apiSuccess } from "../api/apiHelpers.js";
import { chatGPTAction } from "../identity/chatgpt/session.js";
import { a4Fail, assertQuery, readJson, type A4Route } from "./a4Router.js";
import { localOwner, ownerScope } from "./trialRouter.js";

const actionBody = z.strictObject({ action: z.enum(["status", "begin", "different", "models", "disconnect"]) });

export async function handleChatGPT(route: A4Route) {
  assertQuery(route.params, []);
  const { body } = await readJson(route, actionBody);
  const scope = ownerScope(route);
  const result = await chatGPTAction(scope, body.action, () => { localOwner(route); }).catch(() => {
    throw a4Fail(409, "A4_CHATGPT_UNAVAILABLE", "Could not connect to ChatGPT. Check your account and workspace permissions or choose a different connection.");
  });
  localOwner(route);
  apiSuccess(route.res, result);
}
