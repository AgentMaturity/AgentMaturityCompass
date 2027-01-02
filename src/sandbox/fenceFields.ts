/** What the signed line of the fence can say since version 4 of the list. An AMC from before refuses such a list as a whole. */
import { z } from "zod";
import { nameRefusal } from "./commandNames.js";

/** `**` counts only around a name. In the middle of one the fence could not keep to it. */
const inTheMiddle = /[^*/]\/?\*\*\/?[^*/]/;

/** Minutes. AMC's own numbers, where the signed list names none. */
export const USUAL_TIMES = { usual: 2, longest: 10 } as const;
const minutes = z.number().int().min(1).max(USUAL_TIMES.longest);

export const fenceFields = {
  /** After a chat read something from the web or another program (src/enforce/ownChatInput.ts): commands that run without a question go on without one. */
  afterWeb: z.literal("usual").optional(),
  /** After the same: commands reach no web site any more in that chat. */
  sitesAfterWeb: z.literal("closed").optional(),
  /** How long a command may run: without a word of the AI (`usual`), and at most. The checks of the folder and a command in the background have their own time. */
  times: z.strictObject({ usual: minutes, longest: minutes }).refine(({ usual, longest }) => usual <= longest, "the usual time must not be higher than the longest").optional(),
  /** Files that a command may neither read nor change, wherever they lie here, written as in `deny.paths` of the file tools. */
  hiddenNames: z.array(z.string().min(1).max(256).refine((name) => !inTheMiddle.test(name), "hiddenNames: write the name of a file or a folder, for example **/.env or **/keys/**")).min(1).max(512).optional(),
  /** Names of the environment that AMC runs in, such as DATABASE_URL. A command gets them with their values, which never stand here (commandNames.ts). */
  environmentNames: z.array(z.string().superRefine((name, ctx) => { const message = nameRefusal(name); if (message !== null) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `environmentNames: ${message}` }); })).min(1).max(32).optional(),
  /** On a Mac: a command may start a server on this computer. `reach`: ports of other programs that it may use too (localPorts.ts). */
  localServers: z.strictObject({ reach: z.array(z.number().int().min(1).max(65_535)).max(32) }).optional()
};

/** The same names for the runner of the fence. Throws where it would leave them open. */
export function hiddenNamesFor(fence: { readonly hiddenNames?: readonly string[]; readonly remote?: unknown } | undefined): { readonly hiddenNames?: readonly string[] } {
  if (fence?.hiddenNames === undefined) return {};
  if (fence.remote !== undefined) throw new Error("The rules close files for commands, and AMC cannot do that where this command would run, so it did not start.");
  return { hiddenNames: fence.hiddenNames };
}
