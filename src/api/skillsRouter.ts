import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { listSkillsForPage, showSkill, type SkillCard } from "../skills/skillDesk.js";
import { acceptBatch, checkBatch } from "../skills/skillBatch.js";
import { planByItself, planOneByItself, type ByItselfStep } from "../skills/skillByItself.js";
import { checkSkillWords, planChangedSkill, showForEdit } from "../skills/skillEdit.js";
import { cameFrom } from "../skills/skillNewer.js";
import { planKeptSkill, planSkillDecision, type SkillStep } from "../skills/skillSteps.js";
import { StepRefusal, type LocalOwner } from "../studio/localOwner.js";
import { writeStudioAuditEventAsync } from "../studio/studioAudit.js";
import { apiSuccess, pathParam } from "./apiHelpers.js";
import { handleSkillsCarry } from "./skillsCarry.js";
import { answerRefusal, notUnderstood, ownerInput, ownerOf, type OwnerRouteContext } from "./ownerRoute.js";

/**
 * The skills of this computer in the browser (docs/NATIVE_SKILLS.md): which work, which wait and why, one of them to read,
 * the decision about it, whether an AI may start it by itself, a way of working kept from a chat, and a change of its words. The password is read from the body, checked once and
 * blanked; it stands in no answer, log or row.
 */
const digest = z.string().regex(/^[a-f0-9]{64}$/), password = z.string().min(1).max(1_024);
const decisionBody = z.strictObject({ decision: z.enum(["accept", "remove"]), digest, password });
/** A name that AMC fills with a word a person types. `ARGUMENTS` already means all of them. */
const blanks = z.array(z.string().regex(/^(?!ARGUMENTS$)[A-Za-z_][A-Za-z0-9_]{0,31}$/)).max(20).refine(all => new Set(all).size === all.length);
const words = { about: z.string(), text: z.string() };
const keptBody = z.strictObject({ name: z.string(), ...words, blanks: blanks.default([]), password });
const textBody = z.strictObject({ digest, ...words, blanks, as: z.string().optional(), password });
const checkBody = z.strictObject({ name: z.string().max(200), ...words, blanks, typed: z.string().max(4_096).default(""), from: z.strictObject({ name: z.string().min(1).max(200), digest }).optional() });

/** `shown`: the page showed every text and file of them above the field for the password. */
const batchBody = z.strictObject({ skills: z.array(z.strictObject({ name: z.string().min(1).max(200), digest })).min(1).max(1_000), shown: z.literal(true).optional(), password });
/** Closing takes something away from the AI, so it needs no password. Opening does. */
const byItselfBody = z.union([z.strictObject({ byItself: z.literal(false) }), z.strictObject({ byItself: z.literal(true), password })]);
const oneByItselfBody = z.union([z.strictObject({ byItself: z.literal(false), digest }), z.strictObject({ byItself: z.literal(true), digest, password })]);

const NOTHING_CHANGED = "Nothing was changed.", NOTHING_SAVED = "Nothing was saved.";

/** A command file in a folder is called `team:note`, so a name can arrive encoded. */
function nameIn(part: string): string {
  try { return decodeURIComponent(part); } catch { throw notUnderstood(); }
}

/** Which version is meant: two places can hold a skill of one name. */
function versionIn(req: IncomingMessage): string | undefined {
  const query = new URL(req.url ?? "/", "http://studio.invalid").searchParams;
  if ([...query.keys()].length === 0) return undefined;
  const asked = digest.safeParse(query.get("digest"));
  if ([...query.keys()].length !== 1 || !asked.success) throw notUnderstood();
  return asked.data;
}

/** What the signed rows say about a decision: never the text, never the password. */
interface Decision { readonly step: SkillStep; readonly skill: string; readonly decision: "accept" | "remove" | "keep" | "changed" | "copied"; readonly fromList?: true; readonly shown?: boolean }

/**
 * One decision of the owner. It is planned first, so what stands in its way costs no try. Then the password, then the
 * signed row, then the change itself: no change without a row, and a row of its own when the change did not work out.
 */
async function decide(context: OwnerRouteContext, owner: LocalOwner, decision: Decision, given: string, nothing: string): Promise<SkillCard | null> {
  await owner.confirm(given, { about: `skill ${decision.skill}`, nothing });
  return carryOut(context, owner, decision);
}
/** The signed row, then the change. Null when the sign-in ended. */
async function carryOut(context: OwnerRouteContext, owner: LocalOwner, { step, skill, decision, fromList, shown = false }: Decision): Promise<SkillCard | null> {
  if (context.revalidateAuthority?.() === false) return null;
  const record = (auditType: string, more: Record<string, unknown> = {}): Promise<unknown> => writeStudioAuditEventAsync({ workspace: context.workspace, auditType, severity: "MEDIUM",
    payload: { by: "page", user: owner.userId, username: owner.username, skill, decision, treeSha256: step.digest, places: step.places, ...(step.before && { before: step.before }), ...(step.copyOf && { copyOf: step.copyOf }), ...(fromList && { textOpened: shown }), ...more } });
  await record("SKILL_DECIDED");
  if (context.revalidateAuthority?.() === false) {
    await record("SKILL_DECISION_FAILED", { reason: "SIGN_IN_ENDED" });
    return null;
  }
  try { return step.run(owner, fromList && { fromList }); } catch (error) {
    const refused = error instanceof StepRefusal;
    await record("SKILL_DECISION_FAILED", { reason: refused ? error.code : (error as NodeJS.ErrnoException).code ?? "UNKNOWN" });
    throw refused ? error : new StepRefusal(409, "SKILL_NOT_SAVED", "AMC could not finish this in its own folder. Open the list again and look at its state.");
  }
}

/** Changes who may start a skill, in the same order: planned, password when something opens, then a row before each change. False when the sign-in ended. */
async function switchByItself(context: OwnerRouteContext, owner: LocalOwner, steps: readonly ByItselfStep[], given: string | undefined, about: string): Promise<boolean> {
  if (given !== undefined && steps.length > 0) await owner.confirm(given, { about, nothing: NOTHING_CHANGED });
  for (const { row, run } of steps) {
    if (context.revalidateAuthority?.() === false) return false;
    const who = { by: "page", user: owner.userId, username: owner.username };
    await writeStudioAuditEventAsync({ workspace: context.workspace, auditType: row.auditType, severity: "MEDIUM", payload: { ...who, ...row.payload } });
    if (context.revalidateAuthority?.() === false) {
      await writeStudioAuditEventAsync({ workspace: context.workspace, auditType: "SKILL_DECISION_FAILED", severity: "MEDIUM",
        payload: { ...who, ...row.payload, decision: row.auditType, reason: "SIGN_IN_ENDED" } });
      return false;
    }
    try { await run(); } catch (error) {
      const refused = error instanceof StepRefusal;
      await writeStudioAuditEventAsync({ workspace: context.workspace, auditType: "SKILL_DECISION_FAILED", severity: "MEDIUM", payload: { ...who, ...row.payload, decision: row.auditType, reason: refused ? error.code : "UNKNOWN" } });
      throw refused ? error : new StepRefusal(409, "SKILL_NOT_SAVED", "AMC could not finish this. Open the list again and look at its state.");
    }
  }
  return context.revalidateAuthority?.() !== false;
}

export async function handleSkillsRoute(pathname: string, method: string, req: IncomingMessage, res: ServerResponse, context: OwnerRouteContext): Promise<boolean> {
  res.setHeader("cache-control", "no-store");
  /** Reads the body, plans, decides and answers with the skill as it is then. */
  const answer = async <T extends { password: string }>(schema: z.ZodType<T>, nothing: string, status: 200 | 201, plan: (input: T) => Decision): Promise<true> => {
    const owner = ownerOf(context), input = await ownerInput(req, context, schema, nothing);
    try {
      const card = await decide(context, owner, plan(input), input.password, nothing);
      if (card !== null) apiSuccess(res, card, status);
    } finally { input.password = ""; }
    return true;
  };
  try {
    ownerOf(context); // before anything is read, the folder's name included
    const { workspace } = context;
    if (pathname === "/api/v1/skills" && method === "GET") {
      const list = await listSkillsForPage(workspace);
      if (context.revalidateAuthority?.() !== false) apiSuccess(res, list);
      return true;
    }
    if (pathname === "/api/v1/skills" && method === "POST") {
      return await answer(keptBody, NOTHING_SAVED, 201, ({ name, about, text, blanks }) => ({ step: planKeptSkill(workspace, { name, about, text, blanks }), skill: name, decision: "keep" }));
    }
    if (pathname === "/api/v1/skills/check" && method === "POST") {
      const { name, typed, from, ...given } = await ownerInput(req, context, checkBody, NOTHING_SAVED), checked = checkSkillWords(workspace, name, given, typed, from);
      if (context.revalidateAuthority?.() !== false) apiSuccess(res, checked);
      return true;
    }
    if (pathname === "/api/v1/skills/by-itself" && method === "POST") {
      const owner = ownerOf(context), input = await ownerInput(req, context, byItselfBody, NOTHING_CHANGED);
      try {
        const steps = planByItself(workspace, input.byItself, owner.username);
        if (await switchByItself(context, owner, steps, "password" in input ? input.password : undefined, "skills by itself")) apiSuccess(res, await listSkillsForPage(workspace));
      } finally { if ("password" in input) input.password = ""; }
      return true;
    }
    if (pathname === "/api/v1/skills/decisions" && method === "POST") {
      const owner = ownerOf(context), input = await ownerInput(req, context, batchBody, NOTHING_CHANGED);
      try {
        await checkBatch(workspace, input.skills);
        await owner.confirm(input.password, { about: `${input.skills.length} skills from the list`, nothing: NOTHING_CHANGED });
        const answer = await acceptBatch(workspace, input.skills, async (skill, step) =>
          await carryOut(context, owner, { step, skill, decision: "accept", fromList: true, shown: input.shown === true }) !== null);
        if (context.revalidateAuthority?.() !== false) apiSuccess(res, { ...await listSkillsForPage(workspace), ...answer });
      } finally { input.password = ""; }
      return true;
    }
    if (method === "POST" && await handleSkillsCarry(pathname, req, res, context)) return true;
    const changing = pathParam(pathname, "/api/v1/skills/:name/text");
    if (changing && method === "POST") {
      const skill = nameIn(changing.name!);
      return await answer(textBody, NOTHING_SAVED, 200, ({ password: _password, as, ...given }) =>
        ({ step: planChangedSkill(workspace, skill, { ...given, ...(as !== undefined && { as }) }), skill: as ?? skill, decision: as === undefined ? "changed" : "copied" }));
    }
    const switching = pathParam(pathname, "/api/v1/skills/:name/by-itself");
    if (switching && method === "POST") {
      const skill = nameIn(switching.name!), owner = ownerOf(context), input = await ownerInput(req, context, oneByItselfBody, NOTHING_CHANGED);
      try {
        const steps = planOneByItself(workspace, skill, input.digest, input.byItself, owner.username);
        if (await switchByItself(context, owner, steps, "password" in input ? input.password : undefined, `skill ${skill} by itself`)) apiSuccess(res, showSkill(workspace, skill, input.digest)?.skill);
      } finally { if ("password" in input) input.password = ""; }
      return true;
    }
    const one = pathParam(pathname, "/api/v1/skills/:name");
    if (one && method === "GET") {
      const paper = showSkill(workspace, nameIn(one.name!), versionIn(req));
      if (paper === null) throw new StepRefusal(404, "SKILL_UNKNOWN", "AMC has no skill with this name. Open the list again.");
      apiSuccess(res, { ...paper, ...showForEdit(workspace, paper.skill.name, paper.skill.digest), cameFrom: cameFrom(paper.place) });
      return true;
    }
    const decided = pathParam(pathname, "/api/v1/skills/:name/decision");
    if (decided && method === "POST") {
      const skill = nameIn(decided.name!);
      return await answer(decisionBody, NOTHING_CHANGED, 200, input => ({ step: planSkillDecision(workspace, skill, input.digest, input.decision), skill, decision: input.decision }));
    }
    return false;
  } catch (error) {
    answerRefusal(res, error);
    return true;
  }
}
