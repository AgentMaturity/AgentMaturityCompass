import type { ProjectionSource } from "../watch/traceProjection.js";

const shellArgument = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

/** All source selectors are literal shell arguments. User and reviewer credentials stay local. */
export function traceCaseDraftCommand(source: ProjectionSource): string {
  return [
    "amc trace case draft",
    "--agent=" + shellArgument(source.agentId),
    "--project=" + shellArgument(source.projectId),
    "--lease=" + shellArgument(source.leaseId),
    "--event=" + shellArgument(source.eventId),
    '--dataset="${DATASET:?Set DATASET}"',
    '--head="${REVISION:?Set REVISION}"',
    '--prompt-file="${PROMPT_FILE:?Set PROMPT_FILE}"',
    '--reviewers="${FIRST_REVIEWER:?Set FIRST_REVIEWER},${SECOND_REVIEWER:?Set SECOND_REVIEWER}"',
    '--session-token-file="${OPERATOR_SESSION:?Set OPERATOR_SESSION}"',
  ].join(" \\\n  ");
}
