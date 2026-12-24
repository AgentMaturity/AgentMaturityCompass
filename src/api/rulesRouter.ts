/** The rules an owner signs in the browser, each time after seeing exactly what changes. */
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { agentRulesSchema } from "../governor/agentRules.js";
import { AgentRulesConflict, saveAgentRules } from "../governor/agentRulesSave.js";
import { agentRulesView } from "../governor/agentRulesView.js";
import { controlNoteFields } from "../governor/controlNote.js";
import { RulesConflict, switchRules } from "../governor/workingRules.js";
import { isVaultLockedError } from "../vault/vaultLockedError.js";
import { apiError, apiRequestError, apiSuccess, bodyWithoutQuery, queryParam } from "./apiHelpers.js";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
/** The other kinds have no switch here, so the server does not take them either. */
const kindWish = z.strictObject({ kind: z.literal("NETWORK_EXTERNAL"), forReal: z.boolean(), why: controlNoteFields.why, reviewBy: controlNoteFields.reviewBy });
const switchBody = z.strictObject({ set: z.union([z.enum(["working", "previous"]), kindWish]), approve: digest.optional() });
/** Every field has to be there, so that nothing falls out of the list without an owner saying so. */
const agentBody = agentRulesSchema.pick({ agentId: true, actions: true, dailyLimits: true, folder: true }).extend({ expected: digest.nullable() });
const STATUS: Partial<Record<AgentRulesConflict["code"], number>> = { LOOSER_THAN_HOUSE: 400, FOLDER_OUTSIDE: 400, AGENT_NOT_FOUND: 404 };
const NOT_AN_OWNER = "Sign in as a workspace owner to change the rules.";

export async function handleRulesRoute(pathname: string, method: string, req: IncomingMessage, res: ServerResponse, workspace: string,
  revalidateAuthority?: () => boolean, browserOwnerId?: string): Promise<boolean> {
  if (pathname === "/api/v1/policy/working-rules" && method === "POST") {
    const owner = signedInOwner(res, revalidateAuthority, browserOwnerId);
    if (owner === null) return true;
    try {
      const result = await switchRules({ workspace, ...owner, ...await bodyWithoutQuery(req, switchBody) });
      apiSuccess(res, result, result.signed ? 201 : 200);
    } catch (error) { refuse(res, error); }
    return true;
  }
  if (pathname === "/api/v1/policy/agent-rules" && method === "GET") {
    show(res, workspace, queryParam(req.url ?? "", "agentId") ?? "default", 200, "AMC could not read the rules of this agent.");
    return true;
  }
  if (pathname === "/api/v1/policy/agent-rules" && method === "POST") {
    const owner = signedInOwner(res, revalidateAuthority, browserOwnerId);
    if (owner === null) return true;
    try {
      const { expected, ...wish } = await bodyWithoutQuery(req, agentBody);
      await saveAgentRules({ workspace, ...owner, wish, expected });
      show(res, workspace, wish.agentId, 201, "AMC saved the rules of this agent, but it could not read them again.");
    } catch (error) { refuse(res, error); }
    return true;
  }
  return false;
}

function show(res: ServerResponse, workspace: string, agentId: string, status: number, otherwise: string): void {
  try { apiSuccess(res, agentRulesView(workspace, agentId), status); }
  catch (error) { refuse(res, error, `${otherwise} Run amc verify all to see what is wrong.`); }
}

/** The owner behind the request, or null once the refusal is sent. `checkOwner` throws when they are no longer signed in. */
export function signedInOwner(res: ServerResponse, revalidateAuthority?: () => boolean, ownerId?: string): { readonly ownerId: string; readonly checkOwner: () => void } | null {
  if (!ownerId || !revalidateAuthority) {
    apiError(res, 403, NOT_AN_OWNER);
    return null;
  }
  return { ownerId, checkOwner: () => {
    if (revalidateAuthority()) return;
    if (!res.headersSent) apiError(res, 403, NOT_AN_OWNER);
    throw new Error("The workspace owner session changed.");
  } };
}

function refuse(res: ServerResponse, error: unknown, otherwise = "AMC could not change the rules, and nothing changed. Try again."): void {
  if (res.headersSent) return;
  if (error instanceof RulesConflict) apiError(res, 409, error.message, error.code);
  else if (error instanceof AgentRulesConflict) apiError(res, STATUS[error.code] ?? 409, error.message, error.code);
  else if (isVaultLockedError(error)) apiError(res, 423, "The vault is locked. Unlock it, then try again.", "VAULT_LOCKED");
  else apiRequestError(res, error, otherwise, 409);
}
