import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { StepRefusal } from "../studio/localOwner.js";
import { endPass, listPasses, makePass, type PassActor } from "../studio/programPass.js";
import { isVaultLockedError } from "../vault/vaultLockedError.js";
import { apiSuccess } from "./apiHelpers.js";
import { answerRefusal, ownerInput, ownerOf, type OwnerRouteContext } from "./ownerRoute.js";

/** The page of passes for programs (docs/PROGRAM_PASS.md): the list, a new pass, and the end of one. Only for the owner who signed in here. */
const wish = z.strictObject({ name: z.string().max(200), days: z.number(), from: z.array(z.string().max(300)).max(10), password: z.string().min(1).max(1_024) }), named = z.strictObject({ name: z.string().max(200) });
const NOTHING = "Nothing was changed.";

export async function handleProgramPassRoute(pathname: string, method: string, req: IncomingMessage, res: ServerResponse, context: OwnerRouteContext): Promise<boolean> {
  res.setHeader("cache-control", "no-store");
  try {
    const owner = ownerOf(context), { userId, username } = owner, actor: PassActor = { by: "page", user: userId, username };
    // Asked again right before the signature and before the list changes. When the sign-in ended, it has answered already.
    const assertOwner = (): void => { if (context.revalidateAuthority?.() === false) throw new StepRefusal(403, "SESSION_REQUIRED", `Your sign-in ended. ${NOTHING}`); };
    if (pathname === "/api/v1/program-passes" && method === "GET") { apiSuccess(res, { passes: listPasses(context.workspace) }); return true; }
    if (pathname === "/api/v1/program-passes" && method === "POST") {
      // A pass outlives this sign-in, so AMC asks who sits here. The end of a pass takes nothing but the press.
      const { password, ...wanted } = await ownerInput(req, context, wish, NOTHING);
      await owner.confirm(password, { about: "a pass for a program", nothing: NOTHING });
      apiSuccess(res, await makePass(context.workspace, wanted, actor, assertOwner));
      return true;
    }
    if (pathname === "/api/v1/program-passes/end" && method === "POST") {
      await endPass(context.workspace, (await ownerInput(req, context, named, NOTHING)).name, actor, assertOwner);
      apiSuccess(res, { passes: listPasses(context.workspace) });
      return true;
    }
    return false;
  } catch (error) {
    if (!res.headersSent) answerRefusal(res, isVaultLockedError(error) ? new StepRefusal(409, "VAULT_LOCKED", `AMC is locked, so it cannot sign. An owner opens it with the passphrase. ${NOTHING}`) : error);
    return true;
  }
}
