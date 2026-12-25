import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { SKILLS_COUNT } from "../extensions/whenItCounts.js";
import { readAddress, type GitAddress } from "../skills/gitAddress.js";
import { lookAtSkills, planFolder, planTaking, refuseTaking, skillCards, skillFolders, type Taking } from "../skills/skillFetch.js";
import { lookAtNewer, planNewer, skillToRenew } from "../skills/skillNewer.js";
import { packSkill } from "../skills/skillGive.js";
import { refuseBeforeDeciding } from "../skills/skillSteps.js";
import { StepRefusal } from "../studio/localOwner.js";
import { apiSuccess, pathParam } from "./apiHelpers.js";
import { ownerInput, ownerOf, notUnderstood, type OwnerRouteContext } from "./ownerRoute.js";
import { addonDecisions } from "./pluginAddons.js";

/**
 * Skills that come from somewhere else and skills that leave, in the browser (docs/NATIVE_SKILLS.md): from an address, from
 * a folder that the person opens in the browser, and one skill as a file. src/api/skillsRouter.ts hands these over.
 */
const password = z.string().min(1).max(1_024), NOTHING = "Nothing was changed.", MOST_CHOSEN = 50;
const from = { address: z.string().min(1).max(2_200), version: z.string().max(200), ref: z.string().max(200).optional(), folder: z.string().max(400) };
const lookBody = z.strictObject({ ...from, password });
const takeBody = z.strictObject({ ...from, chosen: z.array(z.string().max(400)).min(1).max(MOST_CHOSEN), password });
const newerBody = z.strictObject({ password }), renewBody = z.strictObject({ version: z.string().regex(/^[0-9a-f]{40}$/), digest: z.string().regex(/^[a-f0-9]{64}$/), password });
const folderBody = z.strictObject({ folder: z.string().min(1).max(200), files: z.array(z.strictObject({ path: z.string().min(1).max(1_000), content: z.base64() })).min(1).max(1_000), password });
const giveBody = z.strictObject({ digest: z.string().regex(/^[a-f0-9]{64}$/), sure: z.boolean() });

/** A folder that the person typed counts more than the one in the link. */
const addressOf = (input: { address: string; version: string; ref?: string; folder: string }): GitAddress => {
  const source = readAddress(input.address, input.version, input.ref);
  return input.folder.trim() === "" ? source : { ...source, folder: input.folder };
};

export async function handleSkillsCarry(pathname: string, req: IncomingMessage, res: ServerResponse, context: OwnerRouteContext): Promise<boolean> {
  const owner = ownerOf(context), { workspace } = context, { carryOut, withCopy } = addonDecisions(context, owner);
  const confirm = (given: string): Promise<void> => owner.confirm(given, { about: "skills from somewhere else", nothing: NOTHING });
  /** One row and one copy at a time. One that does not work out leaves the others as they are. Null when the sign-in ended. */
  const takeAll = async ({ taken, left }: Taking): Promise<Record<string, unknown> | null> => {
    const here: { name: string; digest: string; notes: readonly string[] }[] = [], not = [...left];
    for (const { name, digest, notes, step } of taken) {
      try { if (!await carryOut(step)) return null; here.push({ name, digest, notes }); }
      catch (error) { if (!(error instanceof StepRefusal)) throw error; not.push({ name, why: error.message }); }
    }
    return { taken: here, left: not, counts: SKILLS_COUNT };
  };
  const answer = (data: unknown): void => { if (data !== null && context.revalidateAuthority?.() !== false) apiSuccess(res, data); };

  if (pathname === "/api/v1/skills/look") {
    const input = await ownerInput(req, context, lookBody, NOTHING);
    try {
      refuseTaking(workspace);
      const source = addressOf(input), pick = skillCards(source);
      await confirm(input.password);
      answer(await withCopy(source, "skill", async fetched => lookAtSkills(fetched, source, pick, workspace), pick));
    } finally { input.password = ""; }
    return true;
  }
  if (pathname === "/api/v1/skills/take") {
    const input = await ownerInput(req, context, takeBody, NOTHING);
    try {
      refuseTaking(workspace);
      const source = addressOf(input), pick = skillFolders(source, input.chosen);
      await confirm(input.password);
      answer(await withCopy(source, "skill", fetched => takeAll(planTaking(fetched, source, input.chosen, workspace)), pick));
    } finally { input.password = ""; }
    return true;
  }
  if (pathname === "/api/v1/skills/folder") {
    const input = await ownerInput(req, context, folderBody, NOTHING);
    try {
      refuseTaking(workspace);
      const plan = planFolder(input.folder, input.files.map(({ path, content }) => ({ path, bytes: Buffer.from(content, "base64") })), workspace);
      if (plan.taken.length === 0) throw new StepRefusal(409, "SKILL_NOT_TAKEN", `${plan.left[0]?.why ?? "AMC cannot take it."} ${NOTHING}`);
      await confirm(input.password);
      answer(await takeAll(plan));
    } finally { input.password = ""; }
    return true;
  }
  const nameIn = (found: Record<string, string>): string => { try { return decodeURIComponent(found.name!); } catch { throw notUnderstood(); } };
  const newer = pathParam(pathname, "/api/v1/skills/:name/newer");
  if (newer !== null) {
    const input = await ownerInput(req, context, newerBody, NOTHING);
    try {
      const one = skillToRenew(workspace, nameIn(newer));
      await confirm(input.password);
      answer(await withCopy(one.source, "skill", async fetched => lookAtNewer(one, fetched), one.pick));
    } finally { input.password = ""; }
    return true;
  }
  const renewing = pathParam(pathname, "/api/v1/skills/:name/renew");
  if (renewing !== null) {
    const input = await ownerInput(req, context, renewBody, NOTHING);
    try {
      const one = skillToRenew(workspace, nameIn(renewing), input.version);
      await confirm(input.password);
      answer(await withCopy(one.source, "skill", fetched => takeAll({ taken: [planNewer(one, fetched, input.digest)], left: [] }), one.pick));
    } finally { input.password = ""; }
    return true;
  }
  const giving = pathParam(pathname, "/api/v1/skills/:name/file");
  if (giving === null) return false;
  const name = nameIn(giving);
  const { digest, sure } = await ownerInput(req, context, giveBody, "Nothing was saved.");
  refuseBeforeDeciding(workspace, "Nothing was saved.");
  const { file, bytes, warnings, row } = packSkill(workspace, name, digest);
  if (!sure && warnings.length > 0) answer({ file, warnings, content: null });
  else if (await carryOut({ row, run: () => {} })) answer({ file, warnings, content: bytes.toString("base64") });
  return true;
}
