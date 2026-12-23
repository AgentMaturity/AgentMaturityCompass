import { z } from "zod";
import { SignInRequired, TryLater } from "../identity/chatgpt/keptSignIn.js";
import { apiSuccess } from "../api/apiHelpers.js";
import { chatGPTAction, type ConnectionAction } from "../identity/chatgpt/session.js";
import { a4Fail, assertQuery, readJson, type A4Route } from "./a4Router.js";
import { localPerson, ownerScope } from "./trialRouter.js";

const actionBody = z.union([
  z.strictObject({ action: z.enum(["begin", "connect", "different"]), keep: z.boolean().optional() }),
  z.strictObject({ action: z.enum(["status", "models", "disconnect"]) })
]);

/** The link session that began the sign-in, per running Studio. As with a key, a link ends only what it connected itself. */
const begunBy = new WeakMap<object, string>();

export async function handleChatGPT(route: A4Route) {
  assertQuery(route.params, []);
  const { body } = await readJson(route, actionBody);
  const person = localPerson(route);
  const scope = ownerScope(route, person), service = person.native.service, marked = person.native.admissionActor?.thisComputer;
  const act = (action: ConnectionAction | "peek") => chatGPTAction({ ...scope, openStore: service.openKeyStore }, action,
    () => { localPerson(route); }, "keep" in body && body.keep === true).catch(error => {
    if (error instanceof SignInRequired) throw a4Fail(409, "A4_CHATGPT_SIGN_IN", error.message);
    if (error instanceof TryLater) throw a4Fail(503, "A4_CHATGPT_LATER", error.message);
    throw a4Fail(409, "A4_CHATGPT_UNAVAILABLE", "Could not connect to ChatGPT. Check your account and workspace permissions or choose a different connection.");
  });
  if (marked && body.action === "disconnect" && begunBy.get(service) !== scope.session && (await act("peek")).state === "connected")
    throw a4Fail(403, "ACCOUNT_NEEDED", "ChatGPT is connected already. To disconnect it, make an account.");
  // Running chats end too when the store or OpenAI did not answer.
  const result = await act(body.action === "connect" ? "begin" : body.action)
    .finally(() => body.action === "disconnect" ? service.endPlanChats?.(scope.principalId) : undefined);
  if ("authorizeUrl" in result) begunBy.set(service, scope.session);
  localPerson(route);
  apiSuccess(route.res, result);
}
