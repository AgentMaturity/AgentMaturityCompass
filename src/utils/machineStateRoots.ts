/**
 * Where this machine keeps its own state: the AMC home (high-water marks: head anchor, path and transition records,
 * session start and seal cutover marks, the quarantine journal floor; trust lists and roots; credentials) and the
 * control checkpoint store. Every one is derived from the variables below.
 *
 * `amc config run` copies a workspace file's `env` into its own process before it verifies evidence. While it does,
 * these variables are pinned to their values from before (`withPinnedMachineStateRoots`), and every root reads the
 * pinned value, so nothing a workspace supplies can move where a mark is read (a fresh AMC home would read as "anchor
 * unavailable"). The config loader also refuses these names outright.
 */
import { homedir } from "node:os";

export const MACHINE_STATE_ROOT_ENV = ["AMC_HOME", "AMC_CONTROL_CHECKPOINT_DIR", "HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH"] as const;

let pinned: { readonly env: Readonly<Record<string, string | undefined>>; readonly home: string } | null = null;

/** Run `operation` with the state roots resolved from the environment as it is now, whatever it sets meanwhile. */
export async function withPinnedMachineStateRoots<T>(operation: () => Promise<T>): Promise<T> {
  if (pinned !== null) return operation();
  pinned = { env: Object.fromEntries(MACHINE_STATE_ROOT_ENV.map(name => [name, process.env[name]])), home: homedir() };
  try { return await operation(); } finally { pinned = null; }
}

/** The environment a state root is derived from: the pinned values while pinned, unless a caller passed its own. */
export function stateRootEnv(env?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (pinned === null || (env !== undefined && env !== process.env)) return env ?? process.env;
  return { ...process.env, ...pinned.env };
}

/** The account home a default root sits under (os.homedir() reads HOME at call time on POSIX). */
export function stateRootHome(): string {
  return pinned?.home ?? homedir();
}
