/** Starts Git without a fence, for a computer that has none, and notes what AMC asked the fence for. */
import { spawnSync } from "node:child_process";
import type { SandboxBackend, SandboxOutcome } from "../../src/sandbox/sandboxTypes.js";

export interface Fenced { readonly command: readonly string[]; readonly writable: readonly string[]; readonly network: unknown; readonly closed?: readonly string[] | undefined }
/** The real one keeps 64,000 bytes of what a program prints. */
const KEEPS = 64_000;

export function openFence(asked: Fenced[] = [], over: Partial<SandboxOutcome> = {}): SandboxBackend {
  return { kind: "seatbelt", available: () => ({ ok: true }), async run(command, cwd, policy) {
    asked.push({ command, writable: policy.writableRoots, network: policy.network, closed: policy.readDeny });
    const done = spawnSync(command[0]!, command.slice(1), { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    return { confined: true, backend: "seatbelt", failure: null, exitCode: done.status, timedOut: false, stdout: done.stdout.slice(0, KEEPS), stderr: done.stderr,
      ...(done.stdout.length > KEEPS ? { droppedBytes: done.stdout.length - KEEPS } : {}), writableRoots: policy.writableRoots, ...over };
  } };
}
export const noFence = (): SandboxBackend => ({ ...openFence(), available: () => ({ ok: false, reason: "none here" }) });
