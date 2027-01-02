import { loadManagedState } from "../managed/managedPolicy.js";
import { startValuesLeftOut } from "../settings/startValues.js";
import type { DoctorCheck } from "./doctorRules.js";

/** Names the start values of the organisation that do not count here. Null when all of them do, or when there are none. */
export function startValuesCheck(): DoctorCheck | null {
  const left = startValuesLeftOut(loadManagedState());
  return left.length === 0 ? null : { id: "organisation-start-settings", status: "WARN", message: `Your organisation chose values to begin with that do not count here: ${left.join(", ")}`,
    fixHint: "Everything else in the organisation's file counts. Whoever looks after that file can correct person.startSettings (docs/MANAGED_POLICY.md), or this AMC needs an update." };
}
