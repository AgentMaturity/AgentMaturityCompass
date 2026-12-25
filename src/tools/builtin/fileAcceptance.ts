import type { ToolExecution } from "../toolTypes.js";

/** A declaration in an operator's frozen validation plan. Nothing here executes a project program. */
export function fileExpectation(command: string) {
  if (!command.startsWith("amc:sha256")) return null;
  const match = /^amc:sha256 ([a-f0-9]{64}) ([\p{L}\p{N}_][\p{L}\p{N}_. /-]{0,511})$/u.exec(command);
  if (!match || match[0] !== command || match[2]!.split("/").some(part => !part || part === "." || part === ".." || part.trim() !== part))
    throw new Error("Use amc:sha256 followed by a lowercase SHA-256 digest and a relative file name.");
  return { expected: match[1]!, path: match[2]! };
}

export const fileCheckArguments = (path: string) => ({ path, maxBytes: 1 });

interface ReadRequest {
  readonly workspace: string;
  readonly sessionId: string;
  readonly turn: number;
  readonly step: number;
  readonly callId: string;
  readonly path: string;
}
const active = new Map<string, ReadRequest & { observed?: string }>();

/** The in-process built-in reader supplies the digest. Never trust arbitrary tool output or a remote reader. */
export function beginFileCheck(request: ReadRequest) {
  if (active.has(request.callId)) throw new Error("Duplicate validation read.");
  const entry: ReadRequest & { observed?: string } = { ...request };
  active.set(entry.callId, entry);
  return () => {
    active.delete(entry.callId);
    return entry.observed;
  };
}

export function recordCheckedDigest(execution: ToolExecution, path: string, digest: string): boolean {
  const entry = active.get(execution.callId);
  if (!entry) return false;
  const step = execution.ownerStep;
  if (entry.observed || execution.parentToken !== null || execution.name !== "fs.read" || path !== entry.path ||
    execution.workspace !== entry.workspace || !step || step.callId !== entry.callId || step.sessionId !== entry.sessionId ||
    step.turn !== entry.turn || step.step !== entry.step || !/^[a-f0-9]{64}$/.test(digest)) {
    throw new Error("The validation read differs from the reviewed target.");
  }
  entry.observed = digest;
  return true;
}
