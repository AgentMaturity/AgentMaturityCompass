/** What an owner decides about signing in with a password, for everybody in this workspace. It stands in the signed list of accounts. */
import { z } from "zod";
import { StepRefusal } from "../studio/localOwner.js";
import { sessionSigner, type Signer, type SigningRequest } from "../studio/studioPassword.js";
import { mutateUsersConfigAsync, signInRule } from "./authApi.js";
import { recordUserChange, sessionActor } from "./userAudit.js";

/** The hours that People offers. */
const RULE_HOURS = [1, 8, 24] as const;
export const signInRulesSchema = z.strictObject({ hours: z.union(RULE_HOURS.map(hours => z.literal(hours))) });
export interface SignInRules { readonly hours: number }

export function readSignInRules(ctx: SigningRequest): SignInRules {
  ownerHere(ctx);
  return { hours: signInRule(ctx.workspace)?.hours ?? 8 };
}

/** The owner who signed in with a password of this folder. For everybody else it throws. */
export function ownerHere(ctx: SigningRequest): Signer {
  const signer = sessionSigner(ctx);
  if (!signer?.roles.includes("OWNER") || signer.userId === "local-demo") {
    throw new StepRefusal(403, "ACCOUNT_NEEDED", "Only an owner who signed in here can do this. Nothing changed.");
  }
  return signer;
}

export async function changeSignInRules(ctx: SigningRequest, input: z.infer<typeof signInRulesSchema>, mayWrite: () => boolean): Promise<SignInRules> {
  const { workspace } = ctx, owner = ownerHere(ctx), actor = sessionActor(owner);
  const assertAuthorized = (): void => {
    if (!mayWrite() || ownerHere(ctx).userId !== owner.userId) throw new StepRefusal(403, "ACCOUNT_NEEDED", "Your sign-in ended or changed meanwhile. Nothing changed. Sign in again.");
  };
  if (signInRule(workspace)?.hours !== input.hours) {
    const signIn = await mutateUsersConfigAsync(workspace, current => {
      const next = { ...current!.signIn, ...input };
      return { config: { ...current!, updatedTs: Date.now(), signIn: next }, result: next };
    }, { actor, assertAuthorized });
    await recordUserChange(workspace, { action: "sign-in-rules", username: owner.username, userId: owner.userId, signIn, actor });
  }
  return readSignInRules(ctx);
}
