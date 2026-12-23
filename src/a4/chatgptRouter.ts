import { z } from "zod";
import { SignInRequired, TryLater } from "../identity/chatgpt/keptSignIn.js";
import { apiSuccess } from "../api/apiHelpers.js";
import { chatGPTAction } from "../identity/chatgpt/session.js";
import { a4Fail, assertQuery, readJson, type A4Route } from "./a4Router.js";
import { localPerson, ownerScope } from "./trialRouter.js";

const actionBody = z.union([
  z.strictObject({ action: z.enum(["begin", "connect", "different"]), keep: z.boolean().optional() }),
  z.strictObject({ action: z.enum(["status", "models", "disconnect"]) })
]);

export async function handleChatGPT(route: A4Route) {
  assertQuery(route.params, []);
  const { body } = await readJson(route, actionBody);
  const person = localPerson(route);
  const scope = ownerScope(route, person), service = person.native.service;
  const result = await chatGPTAction({ ...scope, openStore: service.openKeyStore }, body.action === "connect" ? "begin" : body.action,
    () => { localPerson(route); }, "keep" in body && body.keep === true)
    // Running chats end too when the store or OpenAI did not answer.
    .finally(() => body.action === "disconnect" ? service.endPlanChats?.(scope.principalId) : undefined).catch(error => {
    if (error instanceof SignInRequired) throw a4Fail(409, "A4_CHATGPT_SIGN_IN", error.message);
    if (error instanceof TryLater) throw a4Fail(503, "A4_CHATGPT_LATER", error.message);
    throw a4Fail(409, "A4_CHATGPT_UNAVAILABLE", "Could not connect to ChatGPT. Check your account and workspace permissions or choose a different connection.");
  });
  localPerson(route);
  apiSuccess(route.res, result);
}
