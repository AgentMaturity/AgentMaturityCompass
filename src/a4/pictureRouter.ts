/**
 * A person asks for a picture from the page. Whoever may chat here with the saved key may ask, directly on this computer, and
 * one picture at a time. The key goes to OpenAI and into no answer.
 */
import { apiSuccess } from "../api/apiHelpers.js";
import { assertPicturesGoTo, makePicture, PictureRefused, pictureWish } from "../llm/companyPictures.js";
import { AgentKeyRefused } from "../llm/workspaceAis.js";
import { studioProxyProblem } from "../studio/firmProxy.js";
import { a4Fail, assertQuery, readJson, type A4Route } from "./a4Router.js";
import { savedKey } from "./keyRouter.js";
import { keepConnection, localChatPerson } from "./trialRouter.js";

const busy = new Set<string>();

export async function handlePicture(asked: A4Route): Promise<void> {
  localChatPerson(asked);
  const route = keepConnection(asked);
  assertQuery(route.params, []);
  const { body } = await readJson(route, pictureWish), { principal, native } = localChatPerson(route);
  const around = studioProxyProblem(route.workspace, process.env, "openai");
  if (around !== null) throw a4Fail(409, "PROXY_UNUSABLE", around);
  if (busy.has(principal.key)) throw a4Fail(409, "PICTURE_BUSY", "AMC still waits for your last picture. Wait until it is there.");
  busy.add(principal.key);
  try {
    assertPicturesGoTo(route.workspace);
    const key = await savedKey(route, "openai", localChatPerson, body.agentId);
    localChatPerson(route); // the key store may have taken a moment
    const picture = await makePicture(route.workspace, native.principalId, key, body);
    localChatPerson(route);
    apiSuccess(route.res, picture);
  } catch (error) {
    if (error instanceof AgentKeyRefused) throw a4Fail(409, "PICTURE_KEY", error.message);
    throw error instanceof PictureRefused ? a4Fail(error.status, error.code, error.message) : error;
  } finally { busy.delete(principal.key); }
}
