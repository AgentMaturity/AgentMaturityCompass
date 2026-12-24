import { z } from "zod";
import { listOtherPrograms, planProgram, planProgramRemoval, type ProgramStep } from "../agent/otherPrograms.js";
import { StepRefusal } from "../studio/localOwner.js";
import { writeStudioAuditEventAsync } from "../studio/studioAudit.js";
import { apiSuccess } from "./apiHelpers.js";
import type { ApiRouteHandler } from "./index.js";
import { answerRefusal, ownerInput, ownerOf } from "./ownerRoute.js";

/**
 * The other AI programs of this computer in the browser (docs/HELPERS.md): the list, a look at a new or changed one, the
 * signature under it, and one less. Only the owner who signed in here gets an answer. Signing needs the password, because
 * such a program works with the rights of the person outside AMC's rules. Taking one off the list needs none.
 */
const digest = z.string().regex(/^[a-f0-9]{64}$/), seen = z.union([digest, z.literal("")]), name = z.string().max(64);
const putBody = z.strictObject({ seen, approve: digest.optional(), password: z.string().max(1024).optional(), program: z.strictObject({ name, place: z.string().max(4096),
  words: z.array(z.string().max(4096)).max(64), minutes: z.number().min(1).max(60), folder: z.string().min(1).max(4096).nullable(), replaces: z.boolean() }) });
const removeBody = z.strictObject({ seen, name });
const NOTHING = "Nothing was saved.";

export const handleOtherProgramsRoute: ApiRouteHandler = async (pathname, method, req, res, context) => {
  res.setHeader("cache-control", "no-store");
  try {
    const owner = ownerOf(context), { workspace } = context; // the owner first, before anything is read
    const answer = (data: unknown): true => { if (context.revalidateAuthority?.() !== false) apiSuccess(res, data); return true; };
    /** First the signed row about who did it, then the change, and a row of its own when it did not work out. */
    const save = async (what: "SAVED" | "REMOVED", { name: program, place, program: sha256, fingerprint, sign }: ProgramStep): Promise<true> => {
      const row = (auditType: string): Promise<unknown> => writeStudioAuditEventAsync({ workspace, auditType, severity: "MEDIUM",
        payload: { by: "page", user: owner.userId, username: owner.username, program, place, sha256, fingerprint } });
      await row(`OTHER_PROGRAM_${what}`);
      try { await sign(() => { if (context.revalidateAuthority?.() === false) throw new StepRefusal(403, "NO_ACCESS", "The sign-in ended."); }); }
      catch (error) { await row("OTHER_PROGRAM_FAILED"); throw error; }
      return answer(listOtherPrograms(workspace));
    };
    if (pathname === "/api/v1/other-programs" && method === "GET") return answer(listOtherPrograms(workspace));
    if (pathname === "/api/v1/other-programs" && method === "POST") {
      const input = await ownerInput(req, context, putBody, NOTHING);
      const { sign, ...look } = planProgram(workspace, input.program, input.seen);
      if (input.approve === undefined) return answer(look);
      if (input.approve !== look.fingerprint) throw new StepRefusal(409, "PROGRAMS_CHANGED", "The program or the list changed while you were reading. Look at it again.");
      if (!input.password) throw new StepRefusal(400, "PASSWORD_NEEDED", "Type your password, so that AMC knows who signs this program.");
      await owner.confirm(input.password, { about: `other program ${input.program.name}`, nothing: NOTHING });
      return await save("SAVED", { ...look, sign });
    }
    if (pathname === "/api/v1/other-programs/remove" && method === "POST") {
      const input = await ownerInput(req, context, removeBody, "Nothing changed.");
      return await save("REMOVED", planProgramRemoval(workspace, input.name, input.seen));
    }
    return false;
  } catch (error) { answerRefusal(res, error); return true; }
};
