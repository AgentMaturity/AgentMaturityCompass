/**
 * One shell command inside the fence of this folder, with the limits of its signed list: the folders that commands may
 * change, the sites that they may reach, the places that they may not read. The commands of the AI go through
 * nativeSandboxBinding.ts, which also holds the admission of a tool call. Everything else of AMC that starts a program in
 * the folder of a person starts it here.
 */
import { realpathSync } from "node:fs";
import type { ToolDefinition } from "../toolhub/toolsSchema.js";
import { bwrapBackend } from "./bwrapBackend.js";
import { withCommandHome } from "./commandHome.js";
import { watchedNetwork } from "./egress/sessionEgress.js";
import { quoteEntries } from "./egress/shellEgressProxy.js";
import { runRemoteShell } from "./remoteExecution.js";
import { SandboxRunner } from "./sandboxRunner.js";
import type { SandboxBackend, SandboxOutcome, SandboxPolicy, ShellEgressRow } from "./sandboxTypes.js";
import { seatbeltNativeShell } from "./seatbeltNativeShell.js";

/** The fence of this system: Seatbelt on a Mac, Bubblewrap elsewhere. Its `available()` says whether it is there. */
export const shellFence = (): SandboxBackend => process.platform === "darwin" ? seatbeltNativeShell() : bwrapBackend();

interface FencedRun {
  readonly workspace: string;
  readonly command: string;
  readonly timeoutMs: number;
  /** The signed line of the tool `bash`, and the fingerprint of the list that it was read from. */
  readonly tool: ToolDefinition;
  readonly policySha256: string;
  /** Whose traffic the filter judges. */
  readonly agentId: string;
  /** Writes down each connection before it opens. When it throws, the connection does not open. */
  readonly onEgress: (row: ShellEgressRow) => void;
  readonly signal?: AbortSignal | undefined;
  /** For the commands of a person: the home folder that stays, and their tools (commandHome.ts). Not for a call of AMC itself. */
  readonly withHome?: boolean | undefined;
  /** Only for tests. */
  readonly backend?: SandboxBackend | undefined;
}

export async function fencedRun({ workspace, command, timeoutMs, tool, policySha256, agentId, onEgress, signal, withHome = false, backend = shellFence() }: FencedRun): Promise<SandboxOutcome> {
  // Loaded late: the check of the signed list reads files that import the fence.
  const { nativeShellSandboxPolicy } = await import("./nativeSandboxPolicy.js");
  const root = realpathSync(workspace);
  const policy: SandboxPolicy = { ...nativeShellSandboxPolicy(workspace, timeoutMs, signal, [], policySha256), egressScope: { workspace, agentId }, onEgress,
    egressHowToAllow: entries => `add ${quoteEntries(entries)} under bash, nativeSandbox, egress, allowHosts in .amc/tools.yaml, then sign the file again: amc tools sign` };
  const remote = tool.nativeSandbox?.remote;
  if (remote !== undefined) return runRemoteShell(remote, { script: command, workspace, cwd: root, policy });
  const run = (extra: Partial<SandboxPolicy>) => new SandboxRunner({ backends: [backend] }).run(["/bin/sh", "-c", command], root, { ...policy, ...extra });
  return withHome ? withCommandHome(root, policy.readDeny ?? [], extra => run({ ...watchedNetwork(policy), ...extra })) : run({});
}
