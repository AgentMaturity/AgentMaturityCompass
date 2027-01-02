import { z } from "zod";
import { apiSuccess } from "../api/apiHelpers.js";
import { approvedTarget, registerTarget, reviewTarget, revokeTarget, targetChoices } from "../targets/practiceTarget.js";
import { runTarget } from "../targets/runTarget.js";
import { loadTrustContext } from "../trust/trustContext.js";
import { a4Fail, assertQuery, readJson, type A4Route } from "./a4Router.js";
import { localOwner } from "./trialRouter.js";

const selection = { agentId: z.string().min(1).max(128), model: z.string().min(1).max(128) };
const targetId = z.string().uuid();
const actions = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("choices") }),
  z.strictObject({ action: z.literal("inspect"), targetId }),
  z.strictObject({ action: z.literal("review"), ...selection }),
  z.strictObject({ action: z.literal("register"), ...selection, digest: z.string().regex(/^[0-9a-f]{64}$/) }),
  z.strictObject({ action: z.literal("run"), targetId, clientRequestId: z.string().uuid() }),
  z.strictObject({ action: z.literal("revoke"), targetId })
]);

export async function handlePracticeTarget(route: A4Route) {
  assertQuery(route.params, []);
  const { body } = await readJson(route, actions);
  const assertCurrent = () => { localOwner(route); };
  assertCurrent();
  const trust = loadTrustContext();
  let result: unknown;
  try {
    const { workspace } = route;
    switch (body.action) {
      case "choices": result = targetChoices(workspace, trust); break;
      case "inspect": result = approvedTarget(workspace, trust, body.targetId); break;
      case "review": result = reviewTarget(workspace, trust, body.agentId, body.model); break;
      case "register": result = registerTarget(workspace, trust, body.agentId, body.model, body.digest); break;
      case "revoke": result = revokeTarget(workspace, trust, body.targetId); break;
      case "run": result = await runTarget(workspace, trust, body.targetId, { requestId: body.clientRequestId, assertCurrent }); break;
    }
  } catch {
    throw a4Fail(409, "A4_PRACTICE_TARGET_UNAVAILABLE", "Check the signed agent, gateway and model. Review any changes before starting a new test. A previous request may have reached the agent.");
  }
  assertCurrent();
  apiSuccess(route.res, result);
}
