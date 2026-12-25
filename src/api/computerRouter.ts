import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { leaving } from "../computer/leaving.js";
import { newerVersion } from "../computer/newerVersion.js";
import { possibleRepairs, repair } from "../doctor/doctorRepairs.js";
import { helpReport } from "../doctor/helpReport.js";
import { changedMeanwhile, StepRefusal } from "../studio/localOwner.js";
import { writeStudioAuditEventAsync } from "../studio/studioAudit.js";
import { isVaultLockedError } from "../vault/vaultLockedError.js";
import { apiSuccess } from "./apiHelpers.js";
import { answerRefusal, ownerInput, ownerOf, type OwnerRouteContext } from "./ownerRoute.js";

/** The AMC on this computer, for the owner who signed in here (docs/DOCTOR.md): what it can put right by itself, a report for somebody who helps, the question for a newer version, and the way to leave. */
const chosen = z.strictObject({ ids: z.array(z.string().max(40)).min(1).max(20) });
const nothing = z.strictObject({});
const NOTHING = "Nothing was changed.";

export async function handleComputerRoute(pathname: string, method: string, req: IncomingMessage, res: ServerResponse, context: OwnerRouteContext): Promise<boolean> {
  res.setHeader("cache-control", "no-store");
  const { workspace } = context;
  try {
    const { username } = ownerOf(context);
    const assertOwner = (): void => { if (context.revalidateAuthority?.() === false) throw new StepRefusal(403, "SESSION_REQUIRED", `Your sign-in ended. ${NOTHING}`); };
    if (pathname === "/api/v1/computer/repairs" && method === "GET") { apiSuccess(res, { repairs: possibleRepairs(workspace) }); return true; }
    if (pathname === "/api/v1/computer/repairs" && method === "POST") {
      const { ids } = await ownerInput(req, context, chosen, NOTHING);
      const now = possibleRepairs(workspace).map(({ id }) => id);
      if (ids.some((id) => !now.includes(id))) throw changedMeanwhile("REPAIRS_CHANGED");
      // The record comes first: without one there is no repair.
      await writeStudioAuditEventAsync({ workspace, auditType: "WORKSPACE_REPAIRED", severity: "MEDIUM", payload: { username, repairs: ids } }, assertOwner);
      assertOwner();
      apiSuccess(res, { repairs: repair(workspace, ids) });
      return true;
    }
    // A POST, because it goes out of this computer: no picture or link on another page can start it.
    if (pathname === "/api/v1/computer/newer" && method === "POST") {
      await ownerInput(req, context, nothing, "AMC asked nobody.");
      assertOwner();
      apiSuccess(res, await newerVersion(workspace));
      return true;
    }
    if (pathname === "/api/v1/computer/leaving" && method === "GET") { apiSuccess(res, leaving(workspace)); return true; }
    if (pathname === "/api/v1/computer/report" && method === "GET") { apiSuccess(res, { text: await helpReport(workspace) }); return true; }
    return false;
  } catch (error) {
    if (!res.headersSent) answerRefusal(res, isVaultLockedError(error) ? new StepRefusal(409, "VAULT_LOCKED", `AMC is locked, so it cannot write the record of a repair. An owner opens it with the passphrase. ${NOTHING}`) : error);
    return true;
  }
}
