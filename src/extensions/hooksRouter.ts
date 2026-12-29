import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { apiSuccess } from "../api/apiHelpers.js";
import { answerRefusal, ownerInput, ownerOf, type OwnerRouteContext } from "../api/ownerRoute.js";
import { StepRefusal, type LocalOwner } from "../studio/localOwner.js";
import { writeStudioAuditEventAsync } from "../studio/studioAudit.js";
import { readHooksHere } from "./hookDesk.js";
import { hookFormBody, planNewHook } from "./hookForm.js";
import { lookForHooks } from "./hookImport.js";
import { NOTHING, planHookSwitching, planHookTrust, planHookTry, planHookUntrust, planMyHooksHere, refuseHookDecisions, type HookStep } from "./hookSteps.js";
import { hooksLeftThere } from "./hooksLeftThere.js";
import { lastImport, newHookRefusal, planImportUndo } from "./hookWrite.js";
import { personHooksLeftOut, personHooksOffHere, personHooksRoot } from "./personHooks.js";
import { formattersHere } from "./readyHooks.js";

/**
 * The hooks of this folder in the browser (docs/NATIVE_HOOKS.md): what runs, the programs, the trust, the switches, a try, a new hook by a form,
 * and hooks of Claude Code and Codex. Only the
 * owner at this computer gets here (isOwnerPath in nativeAdmission.ts). A decision is planned first, so what stands in its
 * way costs no try of the password; then the password, then the signed row, then the change.
 */
const mark = z.string().regex(/^[a-f0-9]{64}$/), password = z.string().min(1).max(1_024);
/** `everywhere`: the hooks that the person keeps for all folders, not the ones of this folder (personHooks.ts). */
const everywhere = z.boolean().default(false);
const decisionBody = z.union([z.strictObject({ decision: z.literal("trust"), mark, password, everywhere }), z.strictObject({ decision: z.literal("untrust"), password, everywhere })]);
const hook = z.string().regex(/^[A-Za-z]{1,32}:\d{1,2}$/), tryBody = z.strictObject({ hook, mark, everywhere });
const lookBody = z.strictObject({ form: hookFormBody, everywhere }), addBody = z.strictObject({ form: hookFormBody, mark, password, everywhere });
const undoBody = z.strictObject({ password, everywhere });
const switchBody = z.strictObject({ hook: hook.optional(), off: z.boolean(), mark, password, everywhere }), hereBody = z.strictObject({ on: z.boolean(), password });

const everywhereRow = <T>(everywhere: boolean, step: HookStep<T>): HookStep<T> => everywhere ? { ...step, row: { ...step.row, payload: { ...step.row.payload, everywhere } } } : step;
/** The signed row, then the step. Null when the sign-in ended. A step that did not work out leaves a row of its own. */
async function carryOut<T>(context: OwnerRouteContext, owner: LocalOwner, { row, run }: HookStep<T>): Promise<Awaited<T> | null> {
  if (context.revalidateAuthority?.() === false) return null;
  const record = (auditType: string, more: Record<string, unknown> = {}): Promise<unknown> => writeStudioAuditEventAsync({ workspace: context.workspace, auditType, severity: "MEDIUM",
    payload: { by: "page", user: owner.userId, username: owner.username, ...row.payload, ...more } });
  await record(row.auditType);
  try { return await run(); } catch (error) {
    const refused = error instanceof StepRefusal;
    await record("HOOKS_DECISION_FAILED", { step: row.auditType, reason: refused ? error.code : "UNKNOWN" });
    throw refused ? error : new StepRefusal(409, "HOOKS_NOT_SAVED", "AMC could not finish this. Open the page again and look at the state.");
  }
}

export async function handleHooksRoute(pathname: string, method: string, req: IncomingMessage, res: ServerResponse, context: OwnerRouteContext): Promise<boolean> {
  res.setHeader("cache-control", "no-store");
  try {
    const owner = ownerOf(context), { workspace } = context; // before anything is read
    /** The plan, the password, then the row and the step. The answer is the hooks as they stand after it. */
    const decide = async (input: { password: string }, plan: () => HookStep<unknown>): Promise<true> => {
      try {
        const step = plan();
        await owner.confirm(input.password, { about: "hooks", nothing: NOTHING });
        if (await carryOut(context, owner, step) !== null) apiSuccess(res, readHooksHere(workspace));
      } finally { input.password = ""; }
      return true;
    };
    if (pathname === "/api/v1/hooks" && method === "GET") {
      const list = readHooksHere(workspace);
      if (context.revalidateAuthority?.() !== false) apiSuccess(res, list);
      return true;
    }
    if (pathname === "/api/v1/hooks/form" && method === "GET") { apiSuccess(res, { not: newHookRefusal(workspace), notEverywhere: newHookRefusal(personHooksRoot()), formatters: formattersHere(workspace) }); return true; }
    if (pathname === "/api/v1/hooks/import" && method === "GET") {
      const { hooks, closed } = lookForHooks(workspace).finds, left = new Set(hooksLeftThere(workspace).left.map(one => one.id)), mine = personHooksRoot();
      const lastOf = (root: string): { hooks: number; at: number } | null => { const last = lastImport(root); return last === null ? null : { hooks: last.hooks, at: last.at }; };
      // Where the hooks of the person do not run, a copy for all folders would do nothing. So it can count in this folder only.
      const notEverywhere = personHooksLeftOut(workspace) ?? (personHooksOffHere(workspace) ? "Your hooks for all folders are switched off here." : newHookRefusal(mine));
      if (context.revalidateAuthority?.() !== false) apiSuccess(res, { notEverywhere, hooks: hooks.map(one => ({ ...one, taken: !left.has(one.id) })), closed, not: newHookRefusal(workspace), last: lastOf(workspace), lastEverywhere: lastOf(mine) });
      return true;
    }
    if (pathname === "/api/v1/hooks/form" && method === "POST") {
      const { form, everywhere } = await ownerInput(req, context, lookBody, NOTHING), { shown } = planNewHook(workspace, form, everywhere); // writes nothing
      if (context.revalidateAuthority?.() !== false) apiSuccess(res, shown);
      return true;
    }
    if ((pathname === "/api/v1/hooks/add" || pathname === "/api/v1/hooks/import/undo") && method === "POST") {
      const add = pathname.endsWith("/undo") ? null : await ownerInput(req, context, addBody, NOTHING), input = add ?? await ownerInput(req, context, undoBody, NOTHING);
      return await decide(input, () => everywhereRow(input.everywhere, add === null ? planImportUndo(workspace, input.everywhere ? personHooksRoot() : undefined) : planNewHook(workspace, add.form, add.everywhere).step(add.mark)));
    }
    if ((pathname === "/api/v1/hooks/decision" || pathname === "/api/v1/hooks/switch") && method === "POST") {
      const input = pathname.endsWith("/switch") ? await ownerInput(req, context, switchBody, NOTHING) : await ownerInput(req, context, decisionBody, NOTHING);
      return await decide(input, () => {
        if (input.everywhere) refuseHookDecisions(workspace); // the mode of this folder counts, wherever the files stand
        const root = input.everywhere ? personHooksRoot() : workspace;
        return everywhereRow(input.everywhere, "off" in input ? planHookSwitching(root, input.hook ?? null, input.off, input.mark) : input.decision === "trust" ? planHookTrust(root, input.mark) : planHookUntrust(root));
      });
    }
    if (pathname === "/api/v1/hooks/here" && method === "POST") {
      const input = await ownerInput(req, context, hereBody, NOTHING);
      return await decide(input, () => planMyHooksHere(workspace, !input.on));
    }
    if (pathname === "/api/v1/hooks/try" && method === "POST") {
      const input = await ownerInput(req, context, tryBody, NOTHING);
      const tried = await carryOut(context, owner, everywhereRow(input.everywhere, planHookTry(workspace, input.hook, input.mark, input.everywhere)));
      if (tried !== null && context.revalidateAuthority?.() !== false) apiSuccess(res, tried);
      return true;
    }
    return false;
  } catch (error) {
    answerRefusal(res, error);
    return true;
  }
}
