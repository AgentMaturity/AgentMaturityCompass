/** What the signed line of the fence can say since version 4 of the list. An AMC from before refuses such a list as a whole. */
import { z } from "zod";

/**
 * Whether the fence of this build closes `hiddenNames` for commands (src/sandbox/hiddenNames.ts). While it does not, AMC
 * offers no switch for it, and a list with the key starts no command.
 */
export const FENCE_HIDES_NAMES: boolean = false;

/**
 * Whether the fence of this build keeps commands away from the settings of Git (src/sandbox/closedPlaces.ts). While it
 * does not, a rule never takes the question away before a git command.
 */
export const FENCE_CLOSES_GIT: boolean = false;

export const fenceFields = {
  /** Files that a command may neither read nor change, wherever they lie here, written as in `deny.paths` of the file tools. */
  hiddenNames: z.array(z.string().min(1).max(256)).min(1).max(512).optional()
};

/** The same names for the runner of the fence. Throws where it would leave them open. */
export function hiddenNamesFor(fence: { readonly hiddenNames?: readonly string[]; readonly remote?: unknown } | undefined, hides = FENCE_HIDES_NAMES): { readonly hiddenNames?: readonly string[] } {
  if (fence?.hiddenNames === undefined) return {};
  if (!hides || fence.remote !== undefined) throw new Error("The rules close files for commands, and AMC cannot do that where this command would run, so it did not start.");
  return { hiddenNames: fence.hiddenNames };
}
