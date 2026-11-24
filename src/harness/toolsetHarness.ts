import type { EvidenceEvent } from "../types.js";
import type { GovernedSkill } from "../skills/skillTiers.js";
import { recheckHarnessRecord, type CallerHarnessInputs, type ToolsetHarnessInputs } from "./harnessEvidence.js";

/**
 * HP-35 review (H2, M4): what one native toolset hands the harness record (the skill roots it reads, the skills it
 * offers, its shell decision), and the re-check it runs before each later model request. The composition binds its
 * caller inputs once (credentials home, run extras) so a re-check reads exactly what the first record read.
 */
export interface ToolsetHarness extends ToolsetHarnessInputs {
  /** Called by the composition when it writes the first record; later re-checks use the same caller inputs. */
  bindCaller(caller: CallerHarnessInputs | undefined): void;
  /** Before each model request after the first record: a new row when the workspace part moved. */
  recheck(): void;
}

export function composeToolsetHarness(init: { readonly workspace: string; readonly sessionId: () => string;
  readonly skillRoots: readonly string[]; readonly offered: () => readonly GovernedSkill[];
  readonly shell: { readonly decision: string; readonly optInSource: string | null };
  readonly session: (() => { readEvents(): readonly EvidenceEvent[]; recordProjectedEvidence(row: { eventType: "audit"; payload: string; meta: Record<string, unknown> }): unknown } | null) }): ToolsetHarness {
  let caller: CallerHarnessInputs | undefined;
  let bound = false;
  const inputs: ToolsetHarnessInputs = { skillRoots: init.skillRoots, offeredSkills: init.offered, shell: init.shell };
  return {
    ...inputs,
    bindCaller: value => { caller = value; bound = true; },
    recheck: () => {
      const session = init.session();
      if (!bound || session === null) return; // no record yet, or no session writer to read the last one from
      recheckHarnessRecord({ workspace: init.workspace, sessionId: init.sessionId(), readEvents: () => session.readEvents(),
        recordProjectedEvidence: row => session.recordProjectedEvidence(row) }, inputs, caller);
    }
  };
}
