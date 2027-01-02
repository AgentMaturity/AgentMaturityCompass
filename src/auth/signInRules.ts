/** What an owner decides about signing in with a password, for everybody in this workspace. It stands in the signed list of accounts. */
import { z } from "zod";
import { StepRefusal } from "../studio/localOwner.js";
import { sessionSigner, type Signer, type SigningRequest } from "../studio/studioPassword.js";
import { listVerifiedUsers, mutateUsersConfigAsync, signInRule } from "./authApi.js";
import { factorGeneration } from "./ownerFactor.js";
import { endOlderSignIns, revokeUserSessions } from "./sessionRecords.js";
import { recordUserChange, sessionActor } from "./userAudit.js";
import { signInHours, type SignInRule } from "./userSchema.js";

/** The hours that People offers. The last two are 7 days and 30 days. */
const RULE_HOURS = [1, 8, 24, 168, 720] as const;
export const signInRulesSchema = z.strictObject({ hours: z.union(RULE_HOURS.map(hours => z.literal(hours))).optional(), secondStep: z.boolean().optional() });
export interface SignInRules { readonly hours: number; readonly secondStep: boolean }

function rulesNow(workspace: string): SignInRules {
  const rule = signInRule(workspace);
  return { hours: signInHours(rule), secondStep: rule?.secondStep ?? false };
}

export function readSignInRules(ctx: SigningRequest): SignInRules {
  ownerHere(ctx);
  return rulesNow(ctx.workspace);
}

/** The owner who signed in with a password of this folder. For everybody else it throws. */
export function ownerHere(ctx: SigningRequest): Signer {
  const signer = sessionSigner(ctx);
  if (!signer?.roles.includes("OWNER") || signer.userId === "local-demo") {
    throw new StepRefusal(403, "ACCOUNT_NEEDED", "Only an owner who signed in here can do this. Nothing changed.");
  }
  return signer;
}

/** For a change of the list of accounts by the owner who signed in here: who makes it, and the check again right before it is saved. */
export function ownerChange(ctx: SigningRequest, mayWrite: () => boolean) {
  const owner = ownerHere(ctx);
  return { owner, actor: sessionActor(owner), assertAuthorized: (): void => {
    if (!mayWrite() || ownerHere(ctx).userId !== owner.userId) throw new StepRefusal(403, "ACCOUNT_NEEDED", "Your sign-in ended or changed meanwhile. Nothing changed. Sign in again.");
  } };
}

export async function changeSignInRules(ctx: SigningRequest, input: z.infer<typeof signInRulesSchema>, mayWrite: () => boolean): Promise<SignInRules> {
  const { workspace } = ctx, { owner, actor, assertAuthorized } = ownerChange(ctx, mayWrite);
  // Whoever asks it of everybody has done it first.
  if (input.secondStep && !factorGeneration({ kind: "workspace", root: workspace, userId: owner.userId, username: owner.username })) {
    throw new StepRefusal(409, "OWN_PHONE_FIRST", "Link your own phone first. Nothing changed.");
  }
  const now = signInRule(workspace);
  if (Object.entries(input).some(([key, value]) => now?.[key as keyof SignInRule] !== value)) {
    const { signIn, retireAfter } = await mutateUsersConfigAsync(workspace, current => {
      const next = { ...current!.signIn, ...input };
      return { config: { ...current!, updatedTs: Date.now(), signIn: next }, result: { signIn: next, retireAfter: Math.min(signInHours(current!.signIn), signInHours(next)) } };
    }, { actor, assertAuthorized });
    endOlderSignIns(workspace, retireAfter);
    if (input.secondStep) {
      for (const user of listVerifiedUsers(workspace).users) if (!user.roles.includes("OWNER") && !user.secondStep) revokeUserSessions(workspace, user.userId);
    }
    await recordUserChange(workspace, { action: "sign-in-rules", username: owner.username, userId: owner.userId, signIn, actor });
  }
  return rulesNow(workspace); // a shorter time can have ended the sign-in of this owner too
}
