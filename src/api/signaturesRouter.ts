/** House rules, "Signatures": an owner at this computer asks for a signature at one more act. Reading them is a part of the house rules. */
import { addSignatures, signatureRules, signatureWish } from "../esign/esignPolicyPage.js";
import { isVaultLockedError } from "../vault/vaultLockedError.js";
import { apiError, apiSuccess } from "./apiHelpers.js";
import type { ApiRouteHandler } from "./index.js";
import { answerRefusal, ownerInput, ownerOf } from "./ownerRoute.js";

export const handleSignaturesRoute: ApiRouteHandler = async (pathname, method, req, res, context) => {
  if (!(pathname === "/api/v1/policy/signatures" && method === "POST")) return false;
  res.setHeader("cache-control", "no-store");
  try {
    const owner = ownerOf(context), { workspace } = context, wish = await ownerInput(req, context, signatureWish, "Nothing was changed.");
    try {
      await addSignatures({ workspace, owner, wish, stillThere: () => context.revalidateAuthority?.() !== false });
      apiSuccess(res, signatureRules(workspace), 201);
    } finally { wish.password = ""; }
  } catch (error) {
    // The check of the sign-in answers by itself when somebody signed out meanwhile.
    if (res.headersSent) return true;
    if (isVaultLockedError(error)) apiError(res, 423, "The vault is locked. Unlock it, then try again.", "VAULT_LOCKED");
    else answerRefusal(res, error);
  }
  return true;
};
