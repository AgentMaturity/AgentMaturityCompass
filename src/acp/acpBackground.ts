import type { BackgroundCommand } from "../agent/nativeBackground.js";
import type { SteeringOwner } from "../agent/steering.js";
import { ACP_ERROR, AcpFailure } from "./acpErrors.js";
import type { AcpAgentSession } from "./acpRuntimeContracts.js";

/** The commands of this chat that run on in the background. `stop` ends one of them first. Only the person who may steer this chat sees them. */
export function backgroundCommands(params: unknown, entry: { readonly session: AcpAgentSession; readonly releasing?: unknown } | null | undefined,
  init: { readonly steeringOwner?: SteeringOwner }): { readonly commands: readonly BackgroundCommand[]; readonly stopped: boolean } {
  if (!init.steeringOwner) throw new AcpFailure(ACP_ERROR.methodNotFound, "This ACP launch shows no background commands.");
  const { stop, ...rest } = params && typeof params === "object" && !Array.isArray(params) ? params as { stop?: unknown; sessionId?: unknown } : { stop: null };
  if ((stop !== undefined && typeof stop !== "string") || Object.keys(rest).some(key => key !== "sessionId")) throw new AcpFailure(ACP_ERROR.invalidParams, "Background commands take sessionId and stop only.");
  if (!entry || entry.releasing) throw new AcpFailure(ACP_ERROR.invalidParams, "Background commands require an owned usable native session.");
  const stopped = stop === undefined ? false : entry.session.stopBackgroundCommand?.(stop, init.steeringOwner) ?? false;
  return { commands: entry.session.backgroundCommands?.() ?? [], stopped };
}
