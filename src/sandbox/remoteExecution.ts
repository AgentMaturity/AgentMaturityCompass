import { realpathSync } from "node:fs";
import { relative } from "node:path";
import type { ToolDefinition } from "../toolhub/toolsSchema.js";
import { NON_INTERACTIVE_ENV, commandEnv } from "../utils/providerKeys.js";
import { containerBackend } from "./containerBackend.js";
import { DEFAULT_MAX_PROCESSES } from "./processCap.js";
import type { SandboxOutcome, SandboxPolicy } from "./sandboxTypes.js";

/**
 * HP-17: the remoting seam for the native shell. A remote execution backend runs a shell command somewhere other than
 * this machine (a container, an SSH host, a micro-VM). No SSH or micro-VM backend ships. This file defines the contract,
 * the one selection point, an inert reference backend (`noop-refuse`) that refuses every call, and the choice of
 * `container` (src/sandbox/containerBackend.ts), which runs the command in a local OCI container through a signed
 * docker or podman program.
 *
 * WHAT STAYS IN AMC, ON THIS MACHINE, FOR EVERY BACKEND. The backend is reached from inside the native `bash` body, which
 * runs only after the pipeline has applied every guard (signed allowlist, argv rules, firewall, budgets, managed floor),
 * asked for and bound any approval, and opened the action journal entry. After the backend returns, AMC still scrubs
 * secrets from the output, bounds it, writes the `NATIVE_SHELL_CONFINEMENT` row and fences what reaches the model. A
 * backend cannot skip any of that, and it is never told about an approval: it receives a command that is already allowed.
 *
 * SELECTION. Only the signed tools policy selects a backend: `bash.nativeSandbox.remote.backend` in `.amc/tools.yaml`.
 * The choice of backends below is private and fixed; no caller, flag, environment variable or workspace file can add one.
 * A name this build does not know refuses the call with a plain message (fail closed). Without the key the local
 * Seatbelt or Bubblewrap backend runs exactly as before.
 */

/** What a backend receives. Every field is decided by AMC before the call; none comes from the model unchecked. */
export interface RemoteExecutionRequest {
  /** The shell script, already admitted by every guard and approval. Run with `/bin/sh -c`. */
  readonly script: string;
  /** The working directory as a path relative to the workspace root ("" is the root). The backend maps it to its own copy. */
  readonly workdir: string;
  /** The allow-listed environment (the same list the local shells get). Nothing else may be added by the backend. */
  readonly env: Readonly<Record<string, string>>;
  /** Workspace-relative directories the signed policy lets the command write. Everything else must be read-only. */
  readonly writableDirectories: readonly string[];
  /** "deny" unless the signed policy lists hosts; the backend must not open any other connection for the command. */
  readonly network: { readonly kind: "deny" } | { readonly kind: "allow-hosts"; readonly hosts: readonly string[] };
  /** Wall-clock limit. At the deadline the backend stops the whole command and reports `timedOut`. */
  readonly timeoutMs: number;
  /** Per stream; output past it is dropped and counted in `droppedBytes`, never silently lost. */
  readonly maxOutputBytes: number;
  /**
   * Resource limits from the signed policy: processes from `nativeSandbox.maxProcesses`, memory and CPUs from
   * `nativeSandbox.remote` (AMC defaults otherwise). A backend that cannot apply them must refuse.
   */
  readonly limits: { readonly maxProcesses: number; readonly memoryMb: number; readonly cpus: number };
  /** Cancellation: when it aborts, the backend stops the command and reports `cancelled`. */
  readonly signal?: AbortSignal;
  /** Files are never copied in either direction by default. A future backend that transfers files must say so here. */
  readonly fileTransfer: "none";
}

/**
 * What a backend says about its isolation. `claimed` is the backend's own statement; AMC cannot check a remote boundary
 * from here, so `provenByAmc` is always false. The same honesty rule as the local sandbox receipts: AMC reports what was
 * established, and a claim stays labelled as a claim.
 */
export interface RemoteContainmentReceipt {
  readonly backend: string;
  readonly claimed: {
    readonly isolation: "container" | "micro-vm" | "ssh-host" | "none";
    readonly writes: "declared-directories-only" | "unrestricted" | "unknown";
    readonly network: "denied" | "allow-hosts" | "unrestricted" | "unknown";
  };
  readonly provenByAmc: false;
  readonly detail: string;
  /** Container backend: what AMC asked the container program for, as AMC built it. Not proof the runtime applied it. */
  readonly launch?: {
    readonly cli: string;
    readonly cliVersion: string;
    readonly image: string;
    readonly containerName: string;
    readonly argv: readonly string[];
  };
  /** Set when AMC could not confirm the container was removed after the command: its name and how to remove it. */
  readonly leftover?: string;
}

/**
 * The receipt AMC records (`remote` on the NATIVE_SHELL_CONFINEMENT row). AMC adds `outcome` itself, for every backend:
 * the exit code, timeout, cancellation, output and refusal came from the host and AMC did not observe them, so they
 * are reported by the host, not proven. The type has no proven value, so no backend can record a claimed outcome as one.
 */
export interface RecordedRemoteReceipt extends RemoteContainmentReceipt {
  readonly outcome: "reported-by-host-not-proven";
}

const recorded = (receipt: RemoteContainmentReceipt): RecordedRemoteReceipt =>
  ({ ...receipt, provenByAmc: false, outcome: "reported-by-host-not-proven" });

/** What a backend returns. A refusal never ran anything; a result carries the command's own facts. */
export type RemoteExecutionResult =
  | { readonly kind: "refused"; readonly reason: string; readonly receipt: RemoteContainmentReceipt }
  | {
    readonly kind: "ran";
    readonly exitCode: number | null;
    readonly timedOut: boolean;
    readonly cancelled: boolean;
    readonly stdout: string;
    readonly stderr: string;
    readonly droppedBytes: number;
    /** True only when the backend saw every process of the command end. */
    readonly treeExitProven: boolean;
    readonly receipt: RemoteContainmentReceipt;
  };

/** A remote execution backend. `run` must not throw for an ordinary refusal; a throw is treated as a runner failure. */
export interface RemoteExecutionBackend {
  readonly name: string;
  run(request: RemoteExecutionRequest): Promise<RemoteExecutionResult>;
}

const REMOTE_NOT_CONFIGURED = "remote execution is not configured";

/** The reference backend: implements the contract and refuses every call. Nothing runs, nothing is contacted. */
const noopRefuse: RemoteExecutionBackend = Object.freeze({
  name: "noop-refuse",
  run: (): Promise<RemoteExecutionResult> => Promise.resolve({ kind: "refused", reason: REMOTE_NOT_CONFIGURED,
    receipt: { backend: "noop-refuse", claimed: { isolation: "none", writes: "unknown", network: "unknown" }, provenByAmc: false,
      detail: "reference backend; it runs nothing" } })
});

type RemoteSettings = NonNullable<NonNullable<ToolDefinition["nativeSandbox"]>["remote"]>;

/** Private and fixed: the only backends this build has. `container` is built per call from the signed settings. */
function backendFor(remote: RemoteSettings, local: { readonly workspace: string; readonly readDeny: readonly string[] }): RemoteExecutionBackend | undefined {
  if (remote.backend === noopRefuse.name) return noopRefuse;
  if (remote.backend === "container" && remote.container) return containerBackend(remote.container, local);
  return undefined;
}

const MAX_OUTPUT_BYTES = 64_000;
const DEFAULT_MEMORY_MB = 1024;
const DEFAULT_CPUS = 1;

/** The command never ran, so nothing has to be settled afterwards. */
function refusedOutcome(reason: string, cancelled: boolean, receipt?: RemoteContainmentReceipt): SandboxOutcome {
  return { confined: false, backend: "none", notStarted: true, failure: { kind: "unavailable", reason }, exitCode: null, timedOut: false, cancelled,
    stdout: "", stderr: "", writableRoots: [], treeExitProven: false, ...(receipt ? { remote: recorded(receipt) } : {}) };
}

/**
 * Run the admitted shell script on the backend the signed policy names. Called from the native shell binding in place
 * of the local backend; the caller records the returned outcome exactly as it records a local one.
 */
export async function runRemoteShell(remote: RemoteSettings, input: {
  readonly script: string; readonly workspace: string; readonly cwd: string; readonly policy: SandboxPolicy;
}): Promise<SandboxOutcome> {
  const { policy } = input;
  const backendName = remote.backend;
  // Compared by their canonical real paths (realpath.native keeps one spelling on case-insensitive volumes).
  const root = realpathSync.native(input.workspace);
  const backend = backendFor(remote, { workspace: root, readDeny: policy.readDeny ?? [] });
  if (backend === undefined) {
    return refusedOutcome(`the signed tools policy names the remote execution backend "${backendName}", which this AMC build does not have or which lacks its settings; the command was not run. This build has "noop-refuse", which runs nothing, and "container", which needs remote.container in the signed policy.`, policy.signal?.aborted ?? false);
  }
  const request: RemoteExecutionRequest = Object.freeze({
    script: input.script,
    workdir: relative(root, realpathSync.native(input.cwd)),
    env: Object.freeze({ ...commandEnv(process.env), ...NON_INTERACTIVE_ENV }),
    writableDirectories: Object.freeze(policy.writableRoots.map(dir => relative(root, realpathSync.native(dir)))),
    network: policy.allowHosts?.length ? { kind: "allow-hosts" as const, hosts: Object.freeze([...policy.allowHosts]) } : { kind: "deny" as const },
    timeoutMs: policy.timeoutMs,
    maxOutputBytes: MAX_OUTPUT_BYTES,
    limits: Object.freeze({ maxProcesses: policy.maxProcesses ?? DEFAULT_MAX_PROCESSES,
      memoryMb: remote.memoryMb ?? DEFAULT_MEMORY_MB, cpus: remote.cpus ?? DEFAULT_CPUS }),
    ...(policy.signal ? { signal: policy.signal } : {}),
    fileTransfer: "none" as const
  });
  let result: RemoteExecutionResult;
  try { result = await backend.run(request); }
  catch (error) {
    return { ...refusedOutcome("", policy.signal?.aborted ?? false), notStarted: undefined, failure: { kind: "runner-failure",
      reason: `the remote execution backend "${backendName}" failed: ${error instanceof Error ? error.message : String(error)}; whether the command ran is unknown.` } };
  }
  if (result.kind === "refused") return refusedOutcome(`${result.reason}; the command was not run.`, policy.signal?.aborted ?? false, result.receipt);
  // Secrets are scrubbed here, on this machine, whatever the backend did.
  const scrub = (text: string): string => (policy.scrubValues ?? []).reduce((out, value) => value ? out.split(value).join("[AMC_REDACTED]") : out, text);
  // `confined` is the backend's claim: the bash body refuses any outcome that is not confined, so it carries the claim.
  // The recorded receipt says the outcome is reported by the host, and the NATIVE_SHELL_CONFINEMENT row records
  // `enforcementLevel: "claimed-by-host"` and `treeExitProven: false` for any remote outcome (src/agent/agentToolset.ts).
  return { confined: result.receipt.claimed.isolation !== "none", backend: "none", failure: null, exitCode: result.exitCode,
    timedOut: result.timedOut, cancelled: result.cancelled, stdout: scrub(result.stdout), stderr: scrub(result.stderr),
    writableRoots: policy.writableRoots, treeExitProven: result.treeExitProven, droppedBytes: result.droppedBytes, remote: recorded(result.receipt) };
}
