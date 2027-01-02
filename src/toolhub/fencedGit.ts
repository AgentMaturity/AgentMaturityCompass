/**
 * AMC's own calls of Git. Each one runs inside the fence of the shell: no network, no writing unless the caller asks for
 * it, and then only in the folder. A command that an agent ran may have left a hook, a filter or a setting in the Git
 * folder. It can do no more here than that command could. Hooks, the file monitor and filters stay off, paths are taken
 * letter by letter, and arguments never pass through a shell.
 */
import { lstatSync, realpathSync } from "node:fs";
import { DEFAULT_MAX_PROCESSES } from "../sandbox/processCap.js";
import { bwrapBackend } from "../sandbox/bwrapBackend.js";
import { SandboxRunner } from "../sandbox/sandboxRunner.js";
import type { SandboxBackend } from "../sandbox/sandboxTypes.js";
import { seatbeltNativeShell } from "../sandbox/seatbeltNativeShell.js";
import { copyEntry, copyTop } from "./copyPlaces.js";

/** The end of both sentences, for the terminal. The page Changes shows one list at a time and has its own end. */
export const SHOWN_ANYWAY = "The changes of this chat are shown all the same.";
export const NO_FENCE = `AMC looks at Git only inside its fence, and there is none on this computer. ${SHOWN_ANYWAY}`;
export const NO_GIT = `This folder is not a Git folder, or Git is not installed. ${SHOWN_ANYWAY}`;
const SAFE = ["--literal-pathspecs", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "log.showSignature=false"];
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

interface GitOptions { readonly index?: string; readonly write?: boolean; /** Places outside the folder that stay closed to Git and to what it starts. */ readonly readDeny?: readonly string[]; /** For tests. */ readonly backend?: SandboxBackend }
/** One call of Git in the folder that `gitIn` was asked for. */
export type Git = (...args: readonly string[]) => Promise<GitAnswer>;

async function start(workspace: string, args: readonly string[], { write = false, index, readDeny, backend = process.platform === "darwin" ? seatbeltNativeShell() : bwrapBackend() }: GitOptions): Promise<GitAnswer> {
  const outcome = await new SandboxRunner({ backends: [backend] }).run(["/usr/bin/env", "GIT_OPTIONAL_LOCKS=0", ...(index === undefined ? [] : [`GIT_INDEX_FILE=${index}`]), "git", ...SAFE, ...args], workspace,
    { writableRoots: write ? [workspace] : [], timeoutMs: GIT_TIMEOUT_MS, network: "deny", maxProcesses: DEFAULT_MAX_PROCESSES, ...(readDeny && { readDeny }) });
  if (!outcome.confined || outcome.failure !== null) throw new GitRefused(outcome.failure?.kind === "unavailable" ? NO_FENCE : "AMC could not start Git inside its fence. Nothing was changed.");
  if (outcome.timedOut || outcome.exitCode === null) throw new GitRefused("Git took too long, so AMC stopped it.");
  return { code: outcome.exitCode, text: outcome.stdout, problem: outcome.stderr, cut: (outcome.droppedBytes ?? 0) > 0 };
}

/** Git in a copy of this folder. AMC names the place and the entry itself, so nothing that stands in the copy can lead Git elsewhere. */
function inCopy(workspace: string, name: string): readonly string[] {
  const root = realpathSync.native(workspace), entry = copyEntry(root, name), top = copyTop(root, name);
  if (entry === null || lstatSync(top, { throwIfNoEntry: false })?.isDirectory() !== true || realpathSync.native(top) !== top) throw new GitRefused("This copy of the folder is gone. Start a new chat for work in a copy.");
  return ["-C", top, `--git-dir=${entry}`, `--work-tree=${top}`];
}

/**
 * Git for one step in this folder, or in a copy of it (`copy`, by its name). A filter is a program that changes the text of a file on its way into Git, so AMC asks
 * for the names of all filters first and switches each of them off in every call of this step.
 */
export async function gitIn(workspace: string, { copy, ...options }: GitOptions & { readonly copy?: string | undefined } = {}): Promise<Git> {
  const place = copy === undefined ? [] : inCopy(workspace, copy), found = await start(workspace, [...place, "config", "-z", "--name-only", "--get-regexp", "^filter\\..*\\.(clean|smudge|process|required)$"], options);
  if (found.code === 127) throw new GitRefused(NO_GIT);
  const names = [...new Set(found.text.split("\0").filter(Boolean).map((key) => key.slice(0, key.lastIndexOf("."))))];
  // 1: there is none. A sign of equality would end the name in the call.
  if (![0, 1].includes(found.code) || found.cut || names.some((name) => name.includes("="))) throw new GitRefused("AMC could not read the Git settings of this folder, so it starts no Git here. Nothing was changed.");
  const off = names.flatMap((name) => ["clean=", "smudge=", "process=", "required=false"].flatMap((end) => ["-c", `${name}.${end}`]));
  return (...args) => start(workspace, [...place, ...off, ...args], options);
}

/** The files that a filter would change on their way into Git, such as those of Git LFS. What Git does not answer for counts as one of them. */
export async function withFilter(git: Git, paths: readonly string[]): Promise<ReadonlySet<string>> {
  const plain = new Set<string>();
  for (let at = 0; at < paths.length;) {
    const some: string[] = [];
    for (let size = 0; at < paths.length && (some.length === 0 || size + paths[at]!.length < 16_000); at++) { some.push(paths[at]!); size += paths[at]!.length + 24; }
    const { code, text } = await git("check-attr", "-z", "filter", "--", ...some), parts = text.split("\0");
    if (code === 0) for (let one = 0; one + 3 < parts.length; one += 3) if (["unspecified", "unset"].includes(parts[one + 2]!)) plain.add(parts[one]!);
  }
  return new Set(paths.filter((path) => !plain.has(path)));
}
