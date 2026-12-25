import { randomUUID } from "node:crypto";
import { bindTrialWorker, type AcpReviewedTask, type TrialGuard } from "./acpTrial.js";
import { closeSync, readSync } from "node:fs";
import type { SteeringOwner } from "../agent/steering.js";
import { NativeTaskDescriptors } from "../studio/nativeTaskDescriptors.js";
import { sha256Hex } from "../utils/hash.js";
import { agentMarker } from "../vault/operatorContext.js";
import { NATIVE_TASK_STEERING_FD, NATIVE_TASK_STEERING_FD_ENV } from "./acpRuntimeContracts.js";

/** The fixed-size task reference arrives on the private launch pipe, never in an ACP request. */
export function takeNativeTaskSteeringId(): string | undefined {
  const fd = process.env[NATIVE_TASK_STEERING_FD_ENV];
  delete process.env[NATIVE_TASK_STEERING_FD_ENV];
  if (fd === undefined) return undefined;
  if (fd !== String(NATIVE_TASK_STEERING_FD)) throw new Error("The native task steering pipe is invalid.");
  const bytes = Buffer.alloc(65);
  let offset = 0;
  try {
    while (offset < bytes.length) {
      const count = readSync(NATIVE_TASK_STEERING_FD, bytes, offset, bytes.length - offset, null);
      if (count === 0) break;
      offset += count;
    }
  } finally { closeSync(NATIVE_TASK_STEERING_FD); }
  const taskId = bytes.toString("utf8", 0, offset);
  if (!/^[a-f0-9]{64}$/.test(taskId)) throw new Error("The native task steering pipe did not carry one task identity.");
  return taskId;
}

export function bindAcpSteering(input: { readonly workspace: string; readonly agentId: string; readonly sdk?: boolean;
    readonly taskId?: string; readonly review?: AcpReviewedTask }): {
  readonly trialGuard?: TrialGuard;
  readonly steeringOwner?: SteeringOwner;
  readonly steeringSessionAllowed?: (sessionId: string) => boolean;
} {
  if (input.review && (!input.taskId || agentMarker() !== null)) throw new Error("Only Studio may launch a reviewed example.");
  if (agentMarker() !== null) return {};
  if (!input.taskId) {
    // Even an SDK launch annotation changes only the surface name. This exclusive
    // connection's writer binding is the principal for both local surfaces.
    return { steeringOwner: { surface: input.sdk ? "sdk" : "acp", principalRef: `connection:${randomUUID()}` } };
  }
  const descriptors = new NativeTaskDescriptors(input.workspace), taskId = input.taskId;
  const original = descriptors.read(taskId);
  if (original?.trial || input.review) {
    if (!input.review || !original?.trial || original.agentId !== input.agentId) throw new Error("The reviewed task did not match this worker.");
    return { trialGuard: bindTrialWorker(input.workspace, descriptors, original, input.review) };
  }
  if (!original || original.agentId !== input.agentId || original.closed) throw new Error("The native task steering owner did not authenticate.");
  // Reserve the digest prefix so a literal principal cannot impersonate an encoded reference.
  const prefix = "sha256:";
  const principalRef = /^[\x21-\x7e]{1,256}$/.test(original.principalId) && !original.principalId.startsWith(prefix)
    ? original.principalId : prefix + sha256Hex(JSON.stringify(original.principalId));
  return { steeringOwner: { surface: "studio", principalRef },
    steeringSessionAllowed: sessionId => {
      const current = descriptors.read(taskId);
      return current !== null && current.agentId === input.agentId && current.principalId === original.principalId
        && current.sessionId === sessionId && current.pendingTurn && !current.closed;
    } };
}
