import { z } from "zod";
import { listHelperKinds, planHelperKind, planHelperSwitch, type HelperKind, type HelperKindStep } from "../agent/agentDefinitionWriter.js";
import { claudeHelpers } from "../agent/agentDefinitionImport.js";
import { READING_TOOLS, READY_HELPERS } from "../agent/readyHelpers.js";
import { APPROVAL_MODES } from "../approvals/approvalModes.js";
import { admitFolderContent } from "../security/workspaceTrust.js";
import { changedMeanwhile, StepRefusal } from "../studio/localOwner.js";
import { writeStudioAuditEventAsync } from "../studio/studioAudit.js";
import { apiSuccess } from "./apiHelpers.js";
import type { ApiRouteHandler } from "./index.js";
import { answerRefusal, ownerInput, ownerOf } from "./ownerRoute.js";

/**
 * The kinds of helper of this folder in the browser (docs/HELPERS.md): which there are, a new or changed one, off and on
 * again. Only the owner who signed in here gets an answer. The signed row about a change holds its name, its place and its
 * fingerprint, and never its words.
 */
const digest = z.string().regex(/^[a-f0-9]{64}$/), name = z.string().max(128), words = z.string().max(256);
/** `from`: the fingerprint of the file of Claude Code that the person looked at, for a helper that is copied. */
const kindBody = z.strictObject({ seen: digest.nullable(), from: digest.optional(), kind: z.strictObject({ name, description: z.string().max(4_000), body: z.string().max(100_000),
  tools: z.array(words).max(64).nullable(), maxSteps: z.number().nullable(), minutes: z.number().nullable(), permissionMode: z.enum(APPROVAL_MODES).nullable(), skills: z.array(words).max(64).nullable() }) });
const switchBody = z.strictObject({ name, on: z.boolean(), seen: digest });

const NOTHING = "Nothing was saved.";

/** First the signed row, then the change: no change without a row, and a row of its own when the change did not work out. */
async function save(workspace: string, owner: { readonly userId: string; readonly username: string }, what: "SAVED" | "ON" | "OFF", { name, place, sha256, before, run }: HelperKindStep, copied: { readonly copiedFrom?: string } = {}): Promise<HelperKind> {
  const record = (auditType: string, more: Record<string, unknown> = {}): Promise<unknown> => writeStudioAuditEventAsync({ workspace, auditType, severity: "LOW",
    payload: { by: "page", user: owner.userId, username: owner.username, helper: name, place, sha256, before, ...copied, ...more } });
  await record(`HELPER_KIND_${what}`);
  try { return run(); } catch (error) {
    await record("HELPER_KIND_FAILED", { what });
    if (error instanceof StepRefusal) throw error;
    throw new StepRefusal(409, "HELPER_NOT_SAVED", "AMC could not write the file in .amc/agents. The computer account that runs AMC must be able to write there.");
  }
}

export const handleHelperKindsRoute: ApiRouteHandler = async (pathname, method, req, res, context) => {
  res.setHeader("cache-control", "no-store");
  try {
    const owner = ownerOf(context), { workspace } = context; // the owner first, before anything is read
    if (pathname === "/api/v1/helper-kinds" && method === "GET") {
      const kinds = listHelperKinds(workspace), used = admitFolderContent(workspace).loaded;
      if (context.revalidateAuthority?.() !== false) apiSuccess(res, { kinds, ready: READY_HELPERS, tools: READING_TOOLS, modes: APPROVAL_MODES, used });
      return true;
    }
    if (pathname === "/api/v1/helper-kinds/claude-code" && method === "GET") {
      const found = claudeHelpers(workspace);
      if (context.revalidateAuthority?.() !== false) apiSuccess(res, { found });
      return true;
    }
    if (method !== "POST") return false;
    let step: () => HelperKindStep, what: "SAVED" | "ON" | "OFF" = "SAVED", copied = {};
    if (pathname === "/api/v1/helper-kinds") {
      const { kind, seen, from } = await ownerInput(req, context, kindBody, NOTHING);
      if (from !== undefined && !claudeHelpers(workspace).some(one => one.kind !== null && one.sha256 === from)) throw changedMeanwhile("HELPER_CHANGED");
      if (from !== undefined) copied = { copiedFrom: from };
      step = () => planHelperKind(workspace, kind, seen);
    } else if (pathname === "/api/v1/helper-kinds/switch") {
      const input = await ownerInput(req, context, switchBody, NOTHING);
      what = input.on ? "ON" : "OFF";
      step = () => planHelperSwitch(workspace, input.name, input.on, input.seen);
    } else return false;
    if (context.revalidateAuthority?.() === false) return true;
    apiSuccess(res, await save(workspace, owner, what, step(), copied));
    return true;
  } catch (error) { answerRefusal(res, error); return true; }
};
