/**
 * The eight product surfaces and A4 as small cards for the chat (docs/CHAT_WITH_AN_AI.md). Reading only: whoever may open the
 * console sees them; only an owner or an auditor reads more than numbers. What a card can do goes through the routes that did it before, with their own checks.
 */
import { listAgents } from "../fleet/registry.js";
import { isSurface } from "../surfaces/card.js";
import { surfaceCard, surfaceCards } from "../surfaces/surfaceCards.js";
import { splitAi } from "../llm/aiCompanies.js";
import { browserPerson } from "../you/aboutYouPerson.js";
import { apiError, apiSuccess } from "./apiHelpers.js";
import type { ApiRouteHandler } from "./index.js";
import { agentIdSchema } from "./nativeTasksRouter.js";

const ROOT = "/api/v1/surfaces";

export const handleSurfacesRoute: ApiRouteHandler = async (pathname, method, req, res, context) => {
  if (pathname !== ROOT && !pathname.startsWith(`${ROOT}/`)) return false;
  res.setHeader("cache-control", "no-store");
  const { searchParams } = new URL(req.url ?? pathname, "http://amc.invalid"), agentId = searchParams.get("agentId") ?? "default";
  const surface = pathname === ROOT ? null : pathname.slice(ROOT.length + 1);
  const view = searchParams.get("view"), helpers = searchParams.get("helpers"), chatAi = searchParams.get("ai"), { provider, model = "" } = splitAi(chatAi ?? "");
  if (method !== "GET" || !agentIdSchema.safeParse(agentId).success || (view !== null && view !== "counts") || (helpers !== null && helpers !== "on" && helpers !== "off")
    || (chatAi !== null && (chatAi.length > 300 || provider === "" || model === "")) || [...searchParams.keys()].some(key => !["agentId", "view", "ai", "helpers"].includes(key) || searchParams.getAll(key).length !== 1)
    || (surface !== null && !isSurface(surface))) {
    apiError(res, 400, "AMC did not understand this request. Open the page again.");
    return true;
  }
  const { workspace, roles = new Set<string>() } = context, sees = view === null && (roles.has("OWNER") || roles.has("AUDITOR")) ? "all" : "counts";
  if (agentId !== "default" && !listAgents(workspace).some(({ id }) => id === agentId)) { apiError(res, 404, "This workspace has no agent with this name."); return true; }
  const question = { workspace, agentId, sees, person: view === "counts" ? null : browserPerson(context.principalId), ...(chatAi === null ? {} : { chatAi: { provider, model } }), ...(helpers === null ? {} : { helpers: helpers === "on" }) } as const;
  const answer = surface === null ? { cards: await surfaceCards(question) } : { card: await surfaceCard(surface, question) };
  if (context.revalidateAuthority?.() === false) return true;
  apiSuccess(res, answer);
  return true;
};
