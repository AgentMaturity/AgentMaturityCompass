import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { SKILLS_COUNT } from "../extensions/whenItCounts.js";
import { readNativeAddons } from "../plugins/nativeAddons.js";
import { planNativeSwitch } from "../plugins/nativeSwitch.js";
import { fetchFrom, readAddress, type GitAddress } from "../skills/gitAddress.js";
import { fetchRow, NOTHING, planPluginKeeping, planPluginRemoval, planPluginSwitch, readPlugins, refuseAddonDecisions, whatIsIn, type AddonStep, type FoundPlugin } from "../skills/pluginDesk.js";
import type { FetchedPlugin, PickedFiles } from "../skills/pluginGitFetch.js";
import { StepRefusal, type LocalOwner } from "../studio/localOwner.js";
import { writeStudioAuditEventAsync } from "../studio/studioAudit.js";
import { apiSuccess } from "./apiHelpers.js";
import { answerRefusal, ownerInput, ownerOf, type OwnerRouteContext } from "./ownerRoute.js";

/**
 * The page Add-ons in the browser (docs/PLUGINS.md): the plugins of Claude Code that a person added, off, on, away, and a
 * new one from an address. AMC fetches twice: once to show what is there, and once more, after a second yes, to keep it.
 * Before each fetch the password is checked and a signed row says the address, the version and who asked.
 */
const password = z.string().min(1).max(1_024), mark = z.string().regex(/^[a-f0-9]{64}$/), name = z.string().min(1).max(64);
const from = { address: z.string().min(1).max(2_200), version: z.string().max(200) };
const lookBody = z.strictObject({ ...from, password }), addBody = z.strictObject({ ...from, ref: z.string().max(200).optional(), mark, password });
const switchBody = z.strictObject({ decision: z.enum(["on", "off"]), id: z.string().min(1).max(200), version: z.string().min(1).max(100), password });
const decisionBody = z.strictObject({ decision: z.enum(["on", "off", "remove"]), name, mark, password });

const overview = async (workspace: string): Promise<Record<string, unknown>> => ({ plugins: await readPlugins(workspace), native: readNativeAddons(workspace), counts: SKILLS_COUNT });

/** Rows and steps in the name of one owner, for add-ons and for skills from an address. `carryOut` is false when the sign-in ended. */
export function addonDecisions(context: OwnerRouteContext, owner: LocalOwner) {
  const record = ({ auditType, payload }: AddonStep["row"]): Promise<unknown> => writeStudioAuditEventAsync({ workspace: context.workspace, auditType, severity: "MEDIUM",
    payload: { by: "page", user: owner.userId, username: owner.username, ...payload } });
  let told = false; // a change that failed inside a fetch has its row already
  const failed = async (step: string, error: unknown, about?: unknown): Promise<StepRefusal> => {
    const refused = error instanceof StepRefusal;
    if (refused && told) return error;
    told = true;
    await record({ auditType: "ADDON_DECISION_FAILED", payload: { step, ...(about !== undefined && { about }), reason: refused ? error.code : "UNKNOWN" } });
    return refused ? error : new StepRefusal(409, "ADDON_NOT_SAVED", "AMC could not finish this. Open the page again and look at the state.");
  };
  return {
    async carryOut({ row, run }: AddonStep): Promise<boolean> {
      if (context.revalidateAuthority?.() === false) return false;
      await record(row);
      try { run(); } catch (error) { throw await failed(String(row.payload.decision), error, row.payload.skill ?? row.payload.addon); }
      return true;
    },
    /** The row, then the fetch, and at last `use` with the copy. Null when the sign-in ended. */
    async withCopy<T>(source: GitAddress, kind: Parameters<typeof fetchRow>[1], use: (fetched: FetchedPlugin) => Promise<T>, pick?: PickedFiles): Promise<T | null> {
      if (context.revalidateAuthority?.() === false) return null;
      await record(fetchRow(source, kind));
      try { return await fetchFrom(source, context.workspace, use, pick); } catch (error) { throw await failed("fetch", error); }
    }
  };
}

export async function handleAddonsRoute(pathname: string, method: string, req: IncomingMessage, res: ServerResponse, context: OwnerRouteContext): Promise<boolean> {
  res.setHeader("cache-control", "no-store");
  try {
    const owner = ownerOf(context), { workspace } = context, { carryOut, withCopy } = addonDecisions(context, owner); // before anything is read
    const confirm = (given: string): Promise<void> => owner.confirm(given, { about: "add-ons", nothing: NOTHING });
    const answer = async (): Promise<void> => { const data = await overview(workspace); if (context.revalidateAuthority?.() !== false) apiSuccess(res, data); };
    if (pathname === "/api/v1/addons" && method === "GET") { await answer(); return true; }
    if (pathname === "/api/v1/addons/decision" && method === "POST") {
      const input = await ownerInput(req, context, decisionBody, NOTHING);
      try {
        const step = input.decision === "remove" ? planPluginRemoval(workspace, input.name, owner.username, input.mark) : planPluginSwitch(workspace, input.name, input.decision === "off", owner.username, input.mark);
        await confirm(input.password);
        if (await carryOut(step)) await answer();
      } finally { input.password = ""; }
      return true;
    }
    if (pathname === "/api/v1/addons/native/switch" && method === "POST") {
      const input = await ownerInput(req, context, switchBody, NOTHING);
      try {
        const step = planNativeSwitch(workspace, input.id, input.decision, owner.userId, input.version);
        await confirm(input.password);
        if (await carryOut(step)) await answer();
      } finally { input.password = ""; }
      return true;
    }
    if (pathname === "/api/v1/addons/look" && method === "POST") {
      const input = await ownerInput(req, context, lookBody, NOTHING);
      try {
        refuseAddonDecisions(workspace);
        const source = readAddress(input.address, input.version);
        await confirm(input.password);
        const found = await withCopy<FoundPlugin>(source, "claude-plugin", async fetched => whatIsIn(fetched, source));
        if (found !== null && context.revalidateAuthority?.() !== false) apiSuccess(res, found);
      } finally { input.password = ""; }
      return true;
    }
    if (pathname === "/api/v1/addons/add" && method === "POST") {
      const input = await ownerInput(req, context, addBody, NOTHING);
      try {
        refuseAddonDecisions(workspace);
        const source = readAddress(input.address, input.version, input.ref);
        await confirm(input.password);
        if (await withCopy<boolean>(source, "claude-plugin", fetched => carryOut(planPluginKeeping(fetched, source, input.mark, workspace))) === true) await answer();
      } finally { input.password = ""; }
      return true;
    }
    return false;
  } catch (error) {
    answerRefusal(res, error);
    return true;
  }
}
