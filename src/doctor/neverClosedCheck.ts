import { hasNeverClosedPart } from "../ledger/neverClosedPart.js";
import { NEVER_CLOSED_FINDING, NEVER_CLOSED_NEXT_STEP } from "../session/startRefusal.js";
import type { DoctorCheck } from "./doctorRules.js";

/** Names a part of the record that a program left open, because no chat starts in the folder until it is closed. */
export const neverClosedCheck = (workspace: string): DoctorCheck | null => !hasNeverClosedPart(workspace) ? null
  : { id: "record-never-closed", status: "FAIL", message: `${NEVER_CLOSED_FINDING} AMC starts no chat here before it is closed.`, fixHint: NEVER_CLOSED_NEXT_STEP };
