import type { SteeringOwner } from "../agent/steering.js";
import { ACP_ERROR, AcpFailure } from "./acpErrors.js";
import type { AcpAgentSession } from "./acpRuntimeContracts.js";

/** Ends one helper of a running answer. The answer itself goes on. Only the person who may steer this chat may do it. */
export function stopHelper(params: unknown, entry: { readonly session: AcpAgentSession; readonly releasing?: unknown } | null | undefined,
  init: { readonly steeringOwner?: SteeringOwner; readonly steeringSessionAllowed?: (sessionId: string) => boolean }): { readonly status: "stopped" | "finished" } {
  if (!init.steeringOwner) throw new AcpFailure(ACP_ERROR.methodNotFound, "This ACP launch does not let anybody stop a helper.");
  if (!params || typeof params !== "object" || Array.isArray(params) || Object.keys(params).some(key => key !== "sessionId" && key !== "helperId")
    || typeof (params as { helperId?: unknown }).helperId !== "string") throw new AcpFailure(ACP_ERROR.invalidParams, "Stopping a helper takes sessionId and helperId only.");
  if (!entry || entry.releasing) throw new AcpFailure(ACP_ERROR.invalidParams, "Stopping a helper requires an owned usable native session.");
  // The chat has no helpers, or its answer has ended: either way none of them works any more.
  if (!entry.session.stopHelper || init.steeringSessionAllowed?.(entry.session.sessionId) === false) return { status: "finished" };
  return { status: entry.session.stopHelper((params as { helperId: string }).helperId, init.steeringOwner) };
}
