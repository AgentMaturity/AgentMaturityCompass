import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { credentialRef } from "../credentials/credentialRef.js";
import { keyProgram, PASSWORD_PROGRAMS, programName } from "../credentials/keyProgram.js";
import { keyStoreWords } from "../credentials/credentialsVault.js";
import { AI_COMPANY_IDS, aiCompany } from "../llm/aiCompanies.js";
import { assertKeyCanBeKept, CompanyKeyRefused, keyPlaceFor } from "../llm/companyKeys.js";
import { keepProgram, programRow } from "../llm/keyFromProgram.js";
import { mcpKeyStore } from "../mcp/mcpLook.js";
import { getMode } from "../mode/mode.js";
import { StepRefusal } from "../studio/localOwner.js";
import { writeStudioAuditEventAsync } from "../studio/studioAudit.js";
import { agentMarker } from "../vault/operatorContext.js";
import { apiSuccess } from "./apiHelpers.js";
import { answerRefusal, ownerInput, ownerOf, type OwnerRouteContext } from "./ownerRoute.js";

/**
 * A key that stands in the owner's password program (docs/KEY_PROGRAM.md): which program AMC asks, and under which name. The
 * program runs with the rights of the person, so only an owner with the password chooses it, and a signed row names it.
 */
const NOTHING = "Nothing was changed.";
const body = z.strictObject({ provider: z.enum(AI_COMPANY_IDS), from: z.enum(PASSWORD_PROGRAMS), words: z.array(z.string().max(1_024)).min(1).max(33),
  /** The address of this workspace that the person read on the page, for a key that goes there. */
  address: z.string().max(300).optional(), password: z.string().min(1).max(1_024) });

const inWords = (error: unknown): StepRefusal => error instanceof StepRefusal ? error
  : error instanceof CompanyKeyRefused ? new StepRefusal(409, "KEY_PROGRAM_REFUSED", error.message)
  : new StepRefusal(409, "KEY_PROGRAM_NOT_NOW", keyStoreWords(error));

function refuseAgent(workspace: string): void {
  if (agentMarker() !== null || getMode(workspace) === "agent") throw new StepRefusal(403, "AGENT_REFUSED", `An AI agent cannot choose a password program. Start AMC yourself, in your own terminal. ${NOTHING}`);
}
/**
 * Asked in the turn of the write (`keepProgram`): the password program and the AI company can take a while, and the sign-in
 * can end meanwhile. The check of the sign-in answers the request itself then, so this error only stops the write.
 */
const stillMay = (context: OwnerRouteContext) => (): void => {
  refuseAgent(context.workspace);
  if (context.revalidateAuthority?.() === false) throw new StepRefusal(403, "ACCOUNT_NEEDED", NOTHING);
};

export async function handleKeyProgramRoute(pathname: string, method: string, req: IncomingMessage, res: ServerResponse, context: OwnerRouteContext): Promise<boolean> {
  res.setHeader("cache-control", "no-store");
  try {
    if (!(pathname === "/api/v1/key-program" && method === "POST")) return false;
    const owner = ownerOf(context), { workspace } = context, input = await ownerInput(req, context, body, NOTHING);
    try {
      refuseAgent(workspace);
      const { keyName } = keyPlaceFor(workspace, input.provider, input.address), ref = credentialRef(keyName), program = keyProgram(input.from, input.words, workspace), store = mcpKeyStore(workspace);
      try {
        assertKeyCanBeKept(store, input.provider, keyName);
        await owner.confirm(input.password, { about: "the password program for a key", nothing: NOTHING });
        if (context.revalidateAuthority?.() === false) return true;
        const row = programRow(ref, program), record = (auditType: string, more = {}): Promise<unknown> => writeStudioAuditEventAsync({ workspace, auditType, severity: "MEDIUM",
          payload: { by: "page", user: owner.userId, username: owner.username, ...row.payload, ...more } });
        await record(row.auditType);
        try {
          const tested = await keepProgram(store, workspace, ref, program, { id: input.provider, ...(input.address === undefined ? {} : { address: input.address }) }, stillMay(context));
          apiSuccess(res, { asks: programName(program), words: `${tested?.reason ?? ""} From now on AMC asks ${programName(program)} for the key of ${aiCompany(input.provider).name}, and keeps none.`.trim() });
        } catch (error) { await record("KEY_PROGRAM_FAILED", { step: row.auditType }); throw error; }
      } finally { await store.close(); }
    } catch (error) { throw inWords(error); } finally { input.password = ""; }
    return true;
  } catch (error) {
    if (res.headersSent) return true; // the check of the sign-in has answered
    answerRefusal(res, error);
    return true;
  }
}
