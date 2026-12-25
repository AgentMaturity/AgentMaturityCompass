import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { getMode } from "../mode/mode.js";
import { FIRST_FILES, openInstruction, planInstruction, planLine, planSwitch, type PlannedInstruction, type PlannedSwitch } from "../prompt/context/folderInstructionEdit.js";
import { folderInstructions } from "../prompt/context/folderInstructions.js";
import { StepRefusal } from "../studio/localOwner.js";
import { saveInstruction, saveSwitch, type Who } from "../studio/instructionSave.js";
import { apiError, apiSuccess } from "./apiHelpers.js";
import { answerRefusal, notUnderstood, ownerInput, ownerOf, type OwnerRouteContext } from "./ownerRoute.js";

/**
 * What the folder of this AMC tells the AIs that work in it (docs/FOLDER_INSTRUCTIONS.md). Everybody who may look around
 * reads the list. Only an owner at this computer opens a file and changes it. A file is asked for by its name in the list.
 */
const PREFIX = "/api/v1/instructions";
const change = z.strictObject({ name: z.string().min(1).max(4_096), text: z.string(), sha256: z.string().regex(/^[a-f0-9]{64}$/).nullable() });
const line = z.strictObject({ text: z.string().max(10_000) });
const choice = z.strictObject({ name: z.string().min(1).max(4_096), counts: z.boolean(), sha256: z.string().regex(/^[a-f0-9]{64}$/).optional() });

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

/** One change of an owner. `apply` checks everything before the first row is written. Null: the sign-in ended meanwhile. */
async function changed<T, R>(req: IncomingMessage, context: OwnerRouteContext, schema: z.ZodType<T>, apply: (input: T, who: Who) => Promise<R>): Promise<R | null> {
  const owner = ownerOf(context), { workspace } = context;
  if (getMode(workspace) === "agent") throw new StepRefusal(403, "AGENT_MODE", "AMC is running for agents. Open it in owner mode.");
  const input = await ownerInput(req, context, schema, "Nothing was saved.");
  if (context.revalidateAuthority?.() === false) return null;
  return apply(input, { by: "page", user: owner.userId, username: owner.username });
}

async function save(workspace: string, plan: PlannedInstruction, who: Who): Promise<object> {
  await saveInstruction(workspace, plan, who);
  return { ...listFor(workspace), file: openInstruction(workspace, plan.name) };
}

async function switched(workspace: string, plan: PlannedSwitch, who: Who): Promise<object> {
  await saveSwitch(workspace, plan, who);
  return listFor(workspace);
}

export async function handleInstructionsRoute(pathname: string, method: string, req: IncomingMessage, res: ServerResponse, context: OwnerRouteContext): Promise<boolean> {
  if (pathname !== PREFIX && !pathname.startsWith(`${PREFIX}/`)) return false;
  res.setHeader("cache-control", "no-store");
  const { workspace } = context;
  try {
    if (!context.nativeTasks) throw new StepRefusal(403, "ACCOUNT_NEEDED", "Open AMC in the browser and sign in.");
    if (pathname === "/api/v1/instructions" && method === "GET") { apiSuccess(res, listFor(workspace)); return true; }
    if (pathname === "/api/v1/instructions/file" && method === "GET") {
      ownerOf(context);
      apiSuccess(res, openInstruction(workspace, nameIn(req)));
      return true;
    }
    if (pathname === "/api/v1/instructions/file" && method === "PUT") {
      const saved = await changed(req, context, change, ({ name, text, sha256 }, who) => save(workspace, planInstruction(workspace, name, text, sha256), who));
      if (saved !== null) apiSuccess(res, saved);
      return true;
    }
    if (pathname === "/api/v1/instructions/lines" && method === "POST") {
      const saved = await changed(req, context, line, ({ text }, who) => save(workspace, planLine(workspace, text), who));
      if (saved !== null) apiSuccess(res, saved);
      return true;
    }
    if (pathname === "/api/v1/instructions/counts" && method === "PUT") {
      const saved = await changed(req, context, choice, ({ name, counts, sha256 }, who) => switched(workspace, planSwitch(workspace, name, counts, sha256 ?? null), who));
      if (saved !== null) apiSuccess(res, saved);
      return true;
    }
    apiError(res, 404, "AMC does not know this address.", "NOT_FOUND");
  } catch (error) { answerRefusal(res, error); }
  return true;
}
