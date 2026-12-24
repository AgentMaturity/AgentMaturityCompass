/** What the signed line of the fence can say since version 4 of the list. An AMC from before refuses such a list as a whole. */
import { z } from "zod";

/** Whether the fence of this build closes `hiddenNames` for commands (src/sandbox/hiddenNames.ts). */
export const FENCE_HIDES_NAMES: boolean = true;

/** Whether the fence of this build keeps commands away from the settings of Git (src/sandbox/closedPlaces.ts). */
export const FENCE_CLOSES_GIT: boolean = true;

/** `**` counts only around a name. In the middle of one the fence could not keep to it. */
const inTheMiddle = /[^*/]\/?\*\*\/?[^*/]/;

export const fenceFields = {
  /** Files that a command may neither read nor change, wherever they lie here, written as in `deny.paths` of the file tools. */
  hiddenNames: z.array(z.string().min(1).max(256).refine((name) => !inTheMiddle.test(name), "hiddenNames: write the name of a file or a folder, for example **/.env or **/keys/**")).min(1).max(512).optional(),
  /** On a Mac: a command may start a server on this computer. `reach`: ports of other programs that it may use too (localPorts.ts). */
  localServers: z.strictObject({ reach: z.array(z.number().int().min(1).max(65_535)).max(32) }).optional()
};

/** The same names for the runner of the fence. Throws where it would leave them open. */
export function hiddenNamesFor(fence: { readonly hiddenNames?: readonly string[]; readonly remote?: unknown } | undefined, hides = FENCE_HIDES_NAMES): { readonly hiddenNames?: readonly string[] } {
  if (fence?.hiddenNames === undefined) return {};
  if (!hides || fence.remote !== undefined) throw new Error("The rules close files for commands, and AMC cannot do that where this command would run, so it did not start.");
  return { hiddenNames: fence.hiddenNames };
}
