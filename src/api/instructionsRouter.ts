import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { getMode } from "../mode/mode.js";
import { FIRST_FILES, openInstruction, planInstruction } from "../prompt/context/folderInstructionEdit.js";
import { folderInstructions } from "../prompt/context/folderInstructions.js";
import { StepRefusal } from "../studio/localOwner.js";
import { writeStudioAuditEventAsync } from "../studio/studioAudit.js";
import { apiError, apiSuccess } from "./apiHelpers.js";
import { answerRefusal, notUnderstood, ownerInput, ownerOf, type OwnerRouteContext } from "./ownerRoute.js";

/**
 * What the folder of this AMC tells the AIs that work in it (docs/FOLDER_INSTRUCTIONS.md). Everybody who may look around
 * reads the list. Only an owner at this computer opens a file and changes it. A file is asked for by its name in the list.
 */
const PREFIX = "/api/v1/instructions";
const change = z.strictObject({ name: z.string().min(1).max(4_096), text: z.string(), sha256: z.string().regex(/^[a-f0-9]{64}$/).nullable() });

const listFor = (workspace: string) => {
  const list = folderInstructions(workspace);
  return { ...list, first: FIRST_FILES.filter(name => !list.files.some(file => file.name === name)) };
};

/** The one value the address of a file carries. */
function nameIn(req: IncomingMessage): string {
  const query = new URL(req.url ?? "/", "http://studio.invalid").searchParams, name = query.get("name");
  if (name === null || [...query.keys()].length !== 1) throw notUnderstood();
  return name;
}

/** Checked first. Then the signed row, then the file: no change without a row, and a row of its own when it did not work out. */
async function save(req: IncomingMessage, context: OwnerRouteContext): Promise<object | null> {
  const owner = ownerOf(context), { workspace } = context;
  if (getMode(workspace) === "agent") throw new StepRefusal(403, "AGENT_MODE", "AMC is running for agents. Open it in owner mode.");
  const { name, text, sha256 } = await ownerInput(req, context, change, "Nothing was saved.");
  if (context.revalidateAuthority?.() === false) return null;
  const plan = planInstruction(workspace, name, text, sha256);
  if (plan.before !== plan.after) {
    const record = (auditType: string): Promise<unknown> => writeStudioAuditEventAsync({ workspace, auditType, severity: "MEDIUM",
      payload: { by: "page", user: owner.userId, username: owner.username, file: name, beforeSha256: plan.before, afterSha256: plan.after } });
    await record("INSTRUCTION_FILE_CHANGED");
    try { plan.run(); } catch (error) { await record("INSTRUCTION_FILE_NOT_CHANGED"); throw error; }
  }
  return { ...listFor(workspace), file: openInstruction(workspace, name) };
}

export async function handleInstructionsRoute(pathname: string, method: string, req: IncomingMessage, res: ServerResponse, context: OwnerRouteContext): Promise<boolean> {
  if (pathname !== PREFIX && !pathname.startsWith(`${PREFIX}/`)) return false;
  res.setHeader("cache-control", "no-store");
  try {
    if (!context.nativeTasks) throw new StepRefusal(403, "ACCOUNT_NEEDED", "Open AMC in the browser and sign in.");
    if (pathname === "/api/v1/instructions" && method === "GET") { apiSuccess(res, listFor(context.workspace)); return true; }
    if (pathname === "/api/v1/instructions/file" && method === "GET") {
      ownerOf(context);
      apiSuccess(res, openInstruction(context.workspace, nameIn(req)));
      return true;
    }
    if (pathname === "/api/v1/instructions/file" && method === "PUT") {
      const saved = await save(req, context);
      if (saved !== null) apiSuccess(res, saved);
      return true;
    }
    apiError(res, 404, "AMC does not know this address.", "NOT_FOUND");
  } catch (error) { answerRefusal(res, error); }
  return true;
}
