import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { inEachCopy } from "../toolhub/copyPlaces.js";
import { findToolDefinition, loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { managedShellEgressHosts } from "../managed/managedFloor.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { commandValues, soundsLikeKey } from "./commandNames.js";
import { DEFAULT_MAX_PROCESSES } from "./processCap.js";
import { hiddenNamesFor, USUAL_TIMES } from "./fenceFields.js";
import type { SandboxPolicy } from "./sandboxTypes.js";
import { FenceStop, within } from "./writeGrant.js";

/** Exact relative directories only; path globs keep their separate per-call meaning. */
function writableDirectory(workspace: string, path: string): string {
  if (/[\x00-\x1f\x7f*?\[\]{}\\]/.test(path) || isAbsolute(path)) throw new Error("Native shell writableDirectories require exact relative directories without wildcards.");
  const resolved = resolve(workspace, path);
  if (!within(workspace, resolved)) throw new Error("Native shell scopes cannot escape the selected workspace.");
  return resolved;
}

/** Workspace-relative, absolute or `~/` exact paths; real where they exist, since Seatbelt matches real paths. */
function readDenyPath(workspace: string, path: string): string {
  if (/[\x00-\x1f\x7f*?\[\]{}\\]/.test(path)) throw new Error("Native shell readDeny entries are exact paths without wildcards.");
  const absolute = path === "~" || path.startsWith("~/") ? join(homedir(), path.slice(1)) : resolve(workspace, path);
  let real = absolute;
  try { real = realpathSync(absolute); } catch { /* A missing path is denied by name should it appear. */ }
  // Denying a parent of the workspace would deny the workspace itself.
  if (within(real, workspace)) throw new Error("Native shell readDeny cannot name the workspace or a parent of it.");
  return real;
}

/** The signed times of a command, in milliseconds. A list that AMC cannot read starts no command anyway. */
export function signedTimes(workspace: string): { readonly usual: number; readonly longest: number } {
  const { config } = loadVerifiedToolsConfigSnapshot(workspace), { usual, longest } = (config === null ? null : findToolDefinition(config, "bash"))?.nativeSandbox?.times ?? USUAL_TIMES;
  return { usual: usual * 60_000, longest: longest * 60_000 };
}

export function nativeShellSandboxPolicy(workspace: string, timeoutMs: number, signal?: AbortSignal, scrubValues?: readonly string[], expectedPolicySha256?: string): SandboxPolicy {
  let root: string;
  try { root = realpathSync(workspace); }
  catch { throw new Error("Native shell requires an existing selected workspace."); }
  const snapshot = loadVerifiedToolsConfigSnapshot(workspace);
  if (!snapshot.signatureValid || !snapshot.config || !snapshot.digestSha256) throw new Error("Native shell requires a verifiable signed tools policy.");
  if (expectedPolicySha256 !== undefined && snapshot.digestSha256 !== expectedPolicySha256) throw new Error("Signed tools policy changed after shell admission; review and retry the call.");
  const definition = findToolDefinition(snapshot.config, "bash");
  if (!definition) throw new Error("Native shell is absent from the signed tools policy.");
  let home = homedir();
  try { home = realpathSync(home); } catch { /* compare the literal path */ }
  // Never migrate allow.paths into mounts. The generic validator still
  // requires actual path arguments whenever ordinary path rules are declared.
  const writableRoots = (definition.nativeSandbox?.writableDirectories ?? []).map(path => {
    const logical = writableDirectory(root, path);
    let real: string;
    try {
      real = realpathSync(logical);
      if (logical !== real || !within(root, real) || !statSync(real).isDirectory()) throw new Error("invalid directory");
    } catch { throw new FenceStop("The rules of this folder let commands write in a folder that is not there, or that is a link. Make that folder again, then commands work."); }
    if (within(resolve(root, ".amc"), real)) throw new Error("AMC authority paths cannot be granted to a shell.");
    // Startup files and launch agents there would run the shell's writes outside the sandbox later.
    if (within(real, home)) throw new Error("Native shell write grants cannot contain your home directory.");
    return real;
  });
  const sandbox = definition.nativeSandbox;
  if (sandbox?.homeReading === "closed" && within(root, home)) throw new Error("This folder is your home folder, so AMC cannot close it for commands. Work in a folder of its own.");
  // A command on another machine gets none of them. A short value, such as 1 or test, stands in many a text that has nothing to do with it, so AMC hides one only when its name sounds like a key.
  const values = sandbox?.remote === undefined ? commandValues(sandbox?.environmentNames) : {}, namedValues = Object.entries(values).filter(([name, value]) => value.length >= 8 || soundsLikeKey(name)).map(([, value]) => value);
  return { writableRoots: [...new Set(writableRoots)], timeoutMs, network: "deny", signal, scrubValues, ...(Object.keys(values).length === 0 ? {} : { namedValues, toolNames: values }),
    sourcePolicySha256: snapshot.digestSha256,
    // What is closed in the folder is closed in every copy of it too.
    readDeny: (sandbox?.readDeny ?? []).map(path => readDenyPath(root, path)).flatMap(path => within(root, path) ? inEachCopy(root, relative(root, path)).map(place => join(root, place)) : [path]),
    ...(sandbox?.homeReading === undefined ? {} : { homeReading: sandbox.homeReading }),
    maxProcesses: sandbox?.maxProcesses ?? DEFAULT_MAX_PROCESSES,
    ...hiddenNamesFor(sandbox), ...(sandbox?.localServers === undefined ? {} : { localServers: sandbox.localServers }),
    ...shellAllowHosts(sandbox?.egress?.allowHosts) };
}

/**
 * HP-22: the floor's shellEgress false is denied by its guard first, and this keeps a raced call off the network too.
 * Phase 2: the effective host list is the intersection of the signed grant and the floor's `tools.shellEgressHosts`;
 * a refused floor leaves none. An empty result omits the list, so the shell has no network at all.
 */
function shellAllowHosts(granted: readonly string[] | undefined): { allowHosts?: string[] } {
  if (granted === undefined) return {};
  const hosts = managedShellEgressHosts(loadManagedState(), granted);
  return hosts.length === 0 ? {} : { allowHosts: [...hosts] };
}
