/**
 * AMC's own calls of Git. Each one runs inside the fence of the shell: no network, no writing unless the caller asks for
 * it, and then only in the folder. A command that an agent ran may have left a hook, a filter or a setting in the Git
 * folder. It can do no more here than that command could. Hooks and the file monitor stay off, paths are taken
 * letter by letter, and arguments never pass through a shell.
 */
import { DEFAULT_MAX_PROCESSES } from "../sandbox/processCap.js";
import { bwrapBackend } from "../sandbox/bwrapBackend.js";
import { SandboxRunner } from "../sandbox/sandboxRunner.js";
import type { SandboxBackend } from "../sandbox/sandboxTypes.js";
import { seatbeltNativeShell } from "../sandbox/seatbeltNativeShell.js";

/** The end of both sentences, for the terminal. The page Changes shows one list at a time and has its own end. */
export const SHOWN_ANYWAY = "The changes of this chat are shown all the same.";
export const NO_FENCE = `AMC looks at Git only inside its fence, and there is none on this computer. ${SHOWN_ANYWAY}`;
export const NO_GIT = `This folder is not a Git folder, or Git is not installed. ${SHOWN_ANYWAY}`;
const SAFE = ["--literal-pathspecs", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"];
const GIT_TIMEOUT_MS = 30_000;

/** Its words are for the person. */
export class GitRefused extends Error { constructor(message: string) { super(message); this.name = "GitRefused"; } }

export interface GitAnswer {
  readonly code: number;
  readonly text: string;
  readonly problem: string;
  /** Git said more than the fence keeps (64,000 bytes). */
  readonly cut: boolean;
}

/** `backend` is for tests. */
export async function runGit(workspace: string, args: readonly string[], { write = false, backend = process.platform === "darwin" ? seatbeltNativeShell() : bwrapBackend() }:
{ readonly write?: boolean; readonly backend?: SandboxBackend } = {}): Promise<GitAnswer> {
  const outcome = await new SandboxRunner({ backends: [backend] }).run(["/usr/bin/env", "GIT_OPTIONAL_LOCKS=0", "git", ...SAFE, ...args], workspace,
    { writableRoots: write ? [workspace] : [], timeoutMs: GIT_TIMEOUT_MS, network: "deny", maxProcesses: DEFAULT_MAX_PROCESSES });
  if (!outcome.confined || outcome.failure !== null) throw new GitRefused(outcome.failure?.kind === "unavailable" ? NO_FENCE : "AMC could not start Git inside its fence. Nothing was changed.");
  if (outcome.timedOut || outcome.exitCode === null) throw new GitRefused("Git took too long, so AMC stopped it.");
  return { code: outcome.exitCode, text: outcome.stdout, problem: outcome.stderr, cut: (outcome.droppedBytes ?? 0) > 0 };
}
