import { z } from "zod";
import { apiSuccess } from "../api/apiHelpers.js";
import { hookCommand, liveWatch, watchChange } from "../adapters/watchChange.js";
import { a4Fail, assertQuery, readJson, type A4Route } from "./a4Router.js";
import { A4StoreError } from "./a4Store.js";
import { localOwner } from "./trialRouter.js";
import { applyRequest, applyReview, checkOwnerMode, incomplete, invalid, preview } from "./reviewedChange.js";

export async function handleConnection(route: A4Route, kind: "watch" | "channels"): Promise<void> {
  assertQuery(route.params, []);
  const { principal, native } = localOwner(route);
  const { workspace } = route;
  const session = native.nativeCsrfToken;
  if (!session) throw a4Fail(401, "A4_AUTH_REQUIRED", "Sign in again.");
  const check = () => {
    const current = localOwner(route);
    if (current.principal.key !== principal.key || current.native.nativeCsrfToken !== session) throw a4Fail(401, "A4_AUTH_REQUIRED", "Sign in again.");
    checkOwnerMode(workspace);
  };
  const owner = { workspace, actorId: principal.key, session, kind, check };
  check();
  const { body } = await readJson(route, z.union([applyRequest, z.strictObject({ action: z.literal("preview"), change: z.unknown() }),
    z.strictObject({ action: z.literal("command"), provider: watchChange.shape.provider, mode: watchChange.shape.mode, agentId: watchChange.shape.agentId })]));
  check();
  try {
    if (body.action === "command") {
      if (kind !== "watch" || (body.provider === "codex" && body.mode === "control")) return invalid();
      apiSuccess(route.res, { workspace, command: hookCommand(workspace, body.provider, body.mode, body.agentId),
        instruction: "Paste this in the terminal, in the folder where the program works." });
    } else if (body.action === "apply") {
      const result = await applyReview(owner, body);
      check();
      apiSuccess(route.res, result);
    } else {
      const value = await preview(owner, async id => {
        if (kind === "channels") return (await import("../integrations/channelChange.js")).planChannel(workspace, body.change, id);
        const change = watchChange.parse(body.change);
        return liveWatch(workspace, change, id);
      });
      apiSuccess(route.res, value);
    }
    return;
  } catch (error) {
    if (error instanceof A4StoreError) throw error;
    if (body.action === "apply") return incomplete();
    return invalid();
  }
}
