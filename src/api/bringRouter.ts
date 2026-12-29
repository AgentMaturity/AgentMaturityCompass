import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { bringThings, overAll, planTakingBack, type BringRecorder } from "../importers/bringApply.js";
import { askCodex } from "../importers/bringCodexTools.js";
import { bringPlaces, findPrograms } from "../importers/bringFinder.js";
import { folderThings } from "../importers/bringFolder.js";
import { cutLines } from "../importers/bringLines.js";
import { asShown, isCopied, planBring, previewOf } from "../importers/bringPlan.js";
import { PASTED_LIMIT, PASTED_MESSAGE, PROGRAM_IDS } from "../importers/bringTypes.js";
import { refuseBeforeDeciding } from "../skills/skillSteps.js";
import { changedMeanwhile, StepRefusal } from "../studio/localOwner.js";
import { writeStudioAuditEventAsync } from "../studio/studioAudit.js";
import { apiError, apiSuccess, bodyJsonSchema, isRequestBodyError } from "./apiHelpers.js";
import { answerRefusal, ownerInput, ownerOf, type OwnerRouteContext } from "./ownerRoute.js";

/**
 * Bringing things over from Claude Code and Codex on this computer (docs/NATIVE_SKILLS.md): what is there, what a copy
 * would be, the copy itself, taking it back, and cutting the pasted answer of another assistant into lines. Looking,
 * previewing and cutting change nothing. A copy and its way back each stand in the signed record: who, when, from where,
 * how many and one digest over all of them, never a name or a text. So does the question to Codex for its tool programs.
 */
const items = z.array(z.string().min(1).max(4_096)).min(1).max(1_000).refine(all => new Set(all).size === all.length);
const chosen = z.strictObject({ from: z.enum(PROGRAM_IDS), items });
const copied = z.strictObject({ ...chosen.shape, digest: z.string().regex(/^[a-f0-9]{64}$/) });
const pasted = z.strictObject({ text: z.string() }), undone = z.strictObject({ undo: z.string().max(200) });

const NOTHING_COPIED = "Nothing was copied.", NOTHING_CHANGED = "Nothing was changed.";

/** Writes a row about this owner's step. The step itself comes after it, so there is none without a row. */
function recorder(context: OwnerRouteContext): BringRecorder {
  const { userId, username } = ownerOf(context);
  return async (auditType, payload) => {
    await writeStudioAuditEventAsync({ workspace: context.workspace, auditType, severity: "MEDIUM", payload: { by: "page", user: userId, username, ...payload } });
  };
}

async function apply(req: IncomingMessage, res: ServerResponse, context: OwnerRouteContext): Promise<void> {
  const { workspace } = context, record = recorder(context), { from, items: ids, digest } = await ownerInput(req, context, copied, NOTHING_COPIED);
  refuseBeforeDeciding(workspace, NOTHING_COPIED);
  const plan = await planBring(workspace, from, ids);
  if (!asShown(plan, digest)) throw changedMeanwhile("BRING_CHANGED");
  const lines = plan.things.filter(one => !isCopied(one.item.kind)), things = plan.things.filter(one => isCopied(one.item.kind));
  if (context.revalidateAuthority?.() === false) return;
  const { added, left, undo } = await bringThings(workspace, from, things, record);
  apiSuccess(res, { brought: added.length, of: things.length, left, lines: lines.map(one => one.item.name), undo, stays: plan.stays });
}

/** Starts the owner's own Codex for its list. The row stands before the start. */
async function ask(req: IncomingMessage, res: ServerResponse, context: OwnerRouteContext): Promise<void> {
  await ownerInput(req, context, z.strictObject({}), NOTHING_COPIED);
  refuseBeforeDeciding(context.workspace, NOTHING_COPIED);
  const { codex } = bringPlaces();
  if (!findPrograms(bringPlaces()).some(one => one.asks !== null)) throw changedMeanwhile("BRING_CHANGED");
  if (context.revalidateAuthority?.() === false) return;
  await recorder(context)("BRING_ASKED", { from: "codex" });
  const tools = await askCodex(codex, context.workspace);
  if (context.revalidateAuthority?.() !== false) apiSuccess(res, { tools });
}

async function takeBack(req: IncomingMessage, res: ServerResponse, context: OwnerRouteContext): Promise<void> {
  const record = recorder(context), { undo } = await ownerInput(req, context, undone, NOTHING_CHANGED);
  refuseBeforeDeciding(context.workspace, NOTHING_CHANGED);
  const plan = planTakingBack(context.workspace, undo), of = plan.things.length + plan.left.length;
  if (context.revalidateAuthority?.() === false) return;
  if (plan.things.length === 0) { apiSuccess(res, { takenBack: 0, of, left: plan.left, kept: null }); return; }
  await record("BRING_UNDONE", { from: plan.from, undo, things: plan.things.length, digest: overAll(plan.things) });
  const { takenBack, left, kept } = await plan.run();
  if (takenBack < plan.things.length) await record("BRING_INCOMPLETE", { undo, step: "undo", done: takenBack, of: plan.things.length });
  apiSuccess(res, { takenBack, of, left, kept });
}

export async function handleBringRoute(pathname: string, method: string, req: IncomingMessage, res: ServerResponse, context: OwnerRouteContext): Promise<boolean> {
  res.setHeader("cache-control", "no-store");
  try {
    ownerOf(context); // before anything is read, on this computer or in the request
    if (pathname === "/api/v1/bring" && method === "GET") { apiSuccess(res, { found: findPrograms(bringPlaces(context.workspace)), here: folderThings(context.workspace) }); return true; }
    if (method !== "POST") return false;
    switch (pathname) {
      case "/api/v1/bring/preview": {
        const { from, items: ids } = await bodyJsonSchema(req, chosen);
        const plan = await planBring(context.workspace, from, ids);
        if (context.revalidateAuthority?.() !== false) apiSuccess(res, previewOf(plan));
        return true;
      }
      case "/api/v1/bring/pasted": {
        const { text } = await bodyJsonSchema(req, pasted);
        if (text.length > PASTED_LIMIT) throw new StepRefusal(400, "PASTED_TOO_LONG", PASTED_MESSAGE);
        apiSuccess(res, cutLines(text, "answers"));
        return true;
      }
      case "/api/v1/bring/codex": await ask(req, res, context); return true;
      case "/api/v1/bring/apply": await apply(req, res, context); return true;
      case "/api/v1/bring/undo": await takeBack(req, res, context); return true;
      default: return false;
    }
  } catch (error) {
    if (isRequestBodyError(error) && pathname === "/api/v1/bring/pasted" && error.statusCode === 413) {
      apiError(res, 413, PASTED_MESSAGE, "PASTED_TOO_LONG");
    } else answerRefusal(res, error);
    return true;
  }
}
