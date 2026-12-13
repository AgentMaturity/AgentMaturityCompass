import { z } from "zod";
import { apiSuccess } from "../api/apiHelpers.js";
import { OLLAMA_DEFAULT_BASE_URL } from "../llm/providers/ollamaContract.js";
import { openaiCompatibleRouteFor } from "../llm/providers/openaiCompatibleRoutes.js";
import { assertManagedDirectModel } from "../managed/managedFloor.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { checkEgress, isEgressRefusal } from "../residency/checkEgress.js";
import { STUDIO_LOCAL_PROVIDERS } from "../studio/nativeTaskTypes.js";
import { readBoundedResponseText } from "../utils/readBoundedResponseText.js";
import { a4Fail, assertQuery, readJson, type A4Route } from "./a4Router.js";
import { localOwner, modelName } from "./trialRouter.js";

/** Model names are advisory. No user-supplied destination or credential, and no connection until the owner asks. */
const localBody = z.strictObject({ provider: z.enum(STUDIO_LOCAL_PROVIDERS) });

export async function localModels(route: A4Route): Promise<void> {
  assertQuery(route.params, []);
  const { body: { provider } } = await readJson(route, localBody);
  localOwner(route);
  const ollama = provider === "ollama";
  const origin = ollama ? OLLAMA_DEFAULT_BASE_URL : openaiCompatibleRouteFor(provider)?.defaultBaseUrl;
  if (!origin || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))
    throw a4Fail(409, "A4_LOCAL_ONLY", "Choose a supported local model server.");
  const url = origin + (ollama ? "/api/tags" : "/v1/models");
  assertManagedDirectModel(loadManagedState(), { providerId: provider, model: null, url, listing: true });
  checkEgress({ workspace: route.workspace, channel: "provider", providerId: provider, url });
  let models: string[];
  try {
    const response = await fetch(url, { headers: { accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(5000) });
    if (!response.ok) { await response.body?.cancel(); throw new Error("Not available"); }
    const inventory = JSON.parse(await readBoundedResponseText(response, 1024 * 1024, { missing: "Missing", overflow: "Too large" })) as Record<string, unknown>;
    const rows = z.array(z.record(z.string(), z.unknown())).max(4096).parse(inventory[ollama ? "models" : "data"]);
    models = [...new Set(rows.flatMap(row => {
      const id = modelName.safeParse(row[ollama ? "name" : "id"]);
      return id.success ? [id.data] : [];
    }))].slice(0, 256);
  } catch (error) {
    if (isEgressRefusal(error)) throw error;
    throw a4Fail(409, "A4_MODELS_UNAVAILABLE", `Start the local model server at ${origin} and try again, or type its model name.`);
  }
  localOwner(route);
  apiSuccess(route.res, { provider, models });
}
