import { randomBytes } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import { runProcess } from "../exec/runProcess.js";
import { resolveHookProgram } from "../extensions/nativeCommandHookArgv.js";
import { insideWorkspaceNoLinks } from "../tools/builtin/workspacePath.js";
import type { RemoteContainmentReceipt, RemoteExecutionBackend, RemoteExecutionRequest, RemoteExecutionResult } from "./remoteExecution.js";
import { afterCommand, closedMounts, closedPlacesAtOnce, placesNote } from "./closedPlaces.js";
import { shellSecretPaths } from "./shellSecretPaths.js";
import { refuseWhatLeadsOutside, writeGrant } from "./writeGrant.js";

/**
 * HP-17: the `container` remote execution backend. It runs the admitted shell script in a local OCI container through
 * the docker or podman program the signed tools policy names, with an image pinned by digest. Every container flag is
 * fixed here; nothing from the model or the workspace becomes a flag (values are single `--name=value` tokens, and `--`
 * comes before the image and its command). AMC does not prove the runtime applied any flag: the receipt records what
 * AMC asked for, and the seam stamps the outcome as reported by the host.
 *
 * Refused, never approximated: an egress host list (no container flag maps it exactly, so only no network runs), AMC
 * running as root (no non-root user to map), a mount path that traverses a symbolic link or holds characters the
 * container program's mount syntax would read, a path the shell may not read that cannot be hidden, a missing image.
 */

const IN_CONTAINER_ROOT = "/workspace";
const SCRIPT_TARGET = "/amc-run/script.sh";
const GRACE_MS = 2_000;
const HELPER_TIMEOUT_MS = 15_000;
const HELPER_OUTPUT_BYTES = 8_192;
/** Characters the CSV-style `--mount` and `--tmpfs` syntax could read as a separator, a quote or an option. */
const MOUNT_SAFE = /^\/[^\x00-\x1f\x7f,"':=]*$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
/** Allow-listed variables that name host paths or host shells: meaningless inside the container, so not forwarded. */
const HOST_ONLY_ENV = new Set(["PATH", "HOME", "TMPDIR", "TMP", "TEMP", "SHELL", "USERPROFILE", "SystemRoot", "WINDIR", "COMSPEC", "PATHEXT"]);

class Refusal extends Error {}

interface Mount { readonly source: string; readonly destination: string; readonly writable: boolean }
interface HelperResult { readonly exitCode: number | null; readonly stdout: string; readonly stderr: string }

/** macOS and Windows volumes are usually case-insensitive: compare folded paths there, and never trust a name-based mask. */
const CASE_INSENSITIVE_HOST = process.platform === "darwin" || process.platform === "win32";
const fold = (path: string): string => CASE_INSENSITIVE_HOST ? path.toLowerCase() : path;
const within = (root: string, path: string): boolean => {
  const rel = relative(fold(root), fold(path));
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
};
/** The real, canonically cased path where it exists; the literal path where it does not. Any other failure refuses. */
function canonical(path: string): string {
  try { return realpathSync.native(path); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return path;
    throw new Refusal(`${path}, which the shell may not read, cannot be checked (${code ?? message(error)})`);
  }
}
const message = (error: unknown): string => error instanceof Error ? error.message : String(error);

/** Run one bounded container-program command (version, inspect, kill, rm, ps). It never rejects. */
async function helper(cli: string, args: readonly string[], env: Readonly<Record<string, string>>, cwd: string): Promise<HelperResult> {
  try {
    const out = await runProcess({ argv: [cli, ...args], cwd, env, stdin: "ignore", stdout: "capture", stderr: "capture",
      maxCaptureBytes: HELPER_OUTPUT_BYTES, scrubValues: [], graceMs: GRACE_MS, reapOnExit: true, timeoutMs: HELPER_TIMEOUT_MS }).done;
    return { exitCode: out.terminatedBy === null ? out.exitCode : null, stdout: out.stdout.text, stderr: out.stderr.text };
  } catch (error) {
    return { exitCode: null, stdout: "", stderr: message(error) };
  }
}

const firstLine = (text: string): string => (text.trim().split("\n")[0] ?? "").slice(0, 200);

/** The signed program path, checked the way signed hook programs are; only the resolved path is run. */
function containerProgram(configured: string, workspace: string): string {
  let cli: string;
  try { cli = resolveHookProgram(configured, workspace); }
  catch (error) { throw new Refusal(`the container program ${configured} cannot be used: ${message(error)}`); }
  const name = basename(cli).toLowerCase();
  if (name !== "docker" && name !== "podman") throw new Refusal(`the container program ${configured} resolves to ${cli}, which is not docker or podman`);
  return cli;
}

function mountSource(workspace: string, rel: string): { readonly full: string; readonly rel: string } {
  let full: string;
  try { full = realpathSync.native(insideWorkspaceNoLinks(workspace, rel === "" ? "." : rel).full); }
  catch (error) { throw new Refusal(`the folder ${rel || "."} cannot be mounted: ${message(error)}`); }
  if (!statSync(full).isDirectory()) throw new Refusal(`the folder ${rel || "."} cannot be mounted: it is not a directory`);
  if (within(join(workspace, ".amc"), full)) throw new Refusal("AMC's own .amc folder cannot be mounted into a container");
  return { full, rel: relative(workspace, full).split(sep).join("/") };
}

const destinationFor = (rel: string): string => rel === "" ? IN_CONTAINER_ROOT : `${IN_CONTAINER_ROOT}/${rel}`;
const LINK_WALK_BUDGET = 200_000;

/** Refuse a mount that holds a symbolic link whose target is outside the workspace or cannot be resolved. */
function refuseOutsideLinks(workspace: string, source: string, skip: readonly string[]): void {
  const pending = [source];
  let remaining = LINK_WALK_BUDGET;
  while (pending.length > 0) {
    const dir = pending.pop()!;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (--remaining < 0) throw new Refusal(`the folder ${source} holds more than ${LINK_WALK_BUDGET} entries to check for symbolic links; mount a narrower folder`);
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        let target: string;
        try { target = realpathSync.native(path); }
        catch { throw new Refusal(`the symbolic link ${path} cannot be resolved, so the folder that holds it is not mounted`); }
        if (!within(workspace, target)) throw new Refusal(`the symbolic link ${path} points out of the workspace, so the folder that holds it is not mounted`);
      } else if (entry.isDirectory() && !skip.some(hidden => within(hidden, path))) pending.push(path);
    }
  }
}

/**
 * The workdir (read-only) and the signed writable folders (read-write), each resolved with the contained-path helper
 * that refuses symbolic links on the way, with no link inside pointing out of the workspace, and each writable folder
 * through the same look for files that lead outside as in the local backends (writeGrant.ts). A container runs only where
 * AMC found none: it does not close single files.
 *
 * Paths the shell may not read (AMC's .amc, the shell secret paths, the signed readDeny): one that is or contains a
 * mount refuses. Inside a writable mount a name-based mask could be sidestepped by renaming a parent or by creating the
 * path later, so any such path there refuses, except `.amc` directly in the mount root (its parent is the mount point
 * and it is itself a mount point, so neither can be renamed). On a case-insensitive host a mask by name cannot hide
 * every spelling, so any denied path inside any mount refuses. Otherwise (a read-only mount on a case-sensitive host)
 * the path is covered by an empty read-only folder or file.
 */
async function mountPlan(workspace: string, request: RemoteExecutionRequest, readDeny: readonly string[], scratch: string): Promise<Mount[]> {
  const granted = [...new Set(request.writableDirectories)].map(rel => mountSource(workspace, rel));
  // A folder inside another writable folder is already writable there, and mounting it apart would let the container
  // swap it between AMC's check and the mount; drop it.
  const writable = granted.filter((dir, index) => !granted.some((other, j) => j !== index && within(other.full, dir.full) && (other.full !== dir.full || j < index)));
  const work = mountSource(workspace, request.workdir);
  const mounts: Mount[] = [
    ...(writable.some(dir => within(dir.full, work.full)) ? [] : [{ source: work.full, destination: destinationFor(work.rel), writable: false }]),
    ...writable.map(dir => ({ source: dir.full, destination: destinationFor(dir.rel), writable: true }))
  ];
  const amc = join(workspace, ".amc");
  const denied = [...new Set([amc, ...shellSecretPaths(), ...readDeny].map(canonical))];
  const masks: Mount[] = [];
  const masked: string[] = [];
  for (const path of denied.sort((a, b) => a.length - b.length)) {
    const covering = mounts.find(mount => within(path, mount.source));
    if (covering) throw new Refusal(`the folder ${covering.destination} would expose ${path}, which the shell may not read`);
    const inside = mounts.filter(mount => within(mount.source, path));
    if (inside.length === 0 || masked.some(dir => within(dir, path))) continue;
    if (CASE_INSENSITIVE_HOST) {
      throw new Refusal(`${path}, which the shell may not read, lies inside a mounted folder, and on this case-insensitive file system a container cannot hide every spelling of it; use a working folder and writable folders that do not contain it`);
    }
    let kind: "dir" | "file" | "other" | null;
    try { const info = lstatSync(path); kind = info.isDirectory() ? "dir" : info.isFile() ? "file" : "other"; }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw new Refusal(`${path}, which the shell may not read, cannot be checked (${code ?? message(error)})`);
      kind = null;
    }
    const amcAtRoot = path === amc && kind === "dir" && inside.every(mount => !mount.writable || mount.source === workspace);
    if (inside.some(mount => mount.writable) && !amcAtRoot) {
      throw new Refusal(`${path}, which the shell may not read, lies inside a writable mounted folder, where hiding it by name could be sidestepped; grant writable folders that do not contain it`);
    }
    if (kind === null) continue; // absent, and only under read-only mounts: it cannot appear there from inside
    if (kind === "other") throw new Refusal(`${path}, which the shell may not read, is neither a plain file nor a folder, so it cannot be hidden in the container`);
    masks.push({ source: join(scratch, kind === "dir" ? "mask-dir" : "mask-file"), destination: destinationFor(relative(workspace, path).split(sep).join("/")), writable: false });
    if (kind === "dir") masked.push(path);
  }
  for (const mount of mounts) {
    refuseOutsideLinks(workspace, mount.source, masked);
    if (mount.writable) {
      try { refuseWhatLeadsOutside(await writeGrant({ places: [{ at: mount.source, as: mount.source }], writable: writable.map(dir => dir.full), denied, signal: request.signal })); }
      catch (error) { throw new Refusal(`the writable folder ${mount.destination} cannot be mounted: ${message(error)}`); }
    }
  }
  mkdirSync(join(scratch, "mask-dir"), { mode: 0o755 });
  writeFileSync(join(scratch, "mask-file"), "", { mode: 0o444 });
  for (const mount of [...mounts, ...masks]) {
    if (!MOUNT_SAFE.test(mount.source) || !MOUNT_SAFE.test(mount.destination)) {
      throw new Refusal(`the path ${mount.source} holds a character (comma, quote, colon, equals sign or control character) the container program's mount syntax would read; rename it or use the local sandbox`);
    }
  }
  return [...mounts, ...masks];
}

const mountFlag = (mount: Mount): string =>
  `--mount=type=bind,source=${mount.source},destination=${mount.destination}${mount.writable ? "" : ",readonly"}`;

function nonRootUser(): string {
  const uid = process.getuid?.(), gid = process.getgid?.();
  if (uid === undefined || gid === undefined) throw new Refusal("the container backend needs a POSIX user id to run the container as");
  if (uid === 0 || gid === 0) throw new Refusal("AMC is running as root, and the container backend refuses to run a container as root");
  return `${uid}:${gid}`;
}

function limitFlags(limits: RemoteExecutionRequest["limits"]): string[] {
  const { maxProcesses, memoryMb, cpus } = limits;
  if (!Number.isInteger(maxProcesses) || maxProcesses < 1 || !Number.isInteger(memoryMb) || memoryMb < 64 || !Number.isFinite(cpus) || cpus <= 0) {
    throw new Refusal("the container limits are not valid positive numbers");
  }
  return [`--pids-limit=${maxProcesses}`, `--memory=${memoryMb}m`, `--memory-swap=${memoryMb}m`, `--cpus=${cpus}`];
}

export function containerBackend(settings: { readonly cli: string; readonly image: string },
  local: { readonly workspace: string; readonly readDeny: readonly string[] }): RemoteExecutionBackend {
  return Object.freeze({ name: "container", run: (request: RemoteExecutionRequest) => runContainer(settings, local, request) });
}

async function runContainer(settings: { readonly cli: string; readonly image: string },
  local: { readonly workspace: string; readonly readDeny: readonly string[] }, request: RemoteExecutionRequest): Promise<RemoteExecutionResult> {
  let scratch: string | undefined;
  try {
    if (request.network.kind !== "deny") {
      throw new Refusal("the container backend runs only with no network, because a list of allowed hosts has no exact container setting; remove nativeSandbox.egress or use the local sandbox");
    }
    if (request.fileTransfer !== "none") throw new Refusal("the container backend does not transfer files");
    const cli = containerProgram(settings.cli, local.workspace);
    const user = nonRootUser();
    const limits = limitFlags(request.limits);
    const forwarded = Object.keys(request.env).filter(name => !HOST_ONLY_ENV.has(name));
    if (!Object.keys(request.env).every(name => ENV_NAME.test(name))) throw new Refusal("an environment variable name is not a plain name");
    // The container program gets exactly the allow-listed environment; values reach the container by name only.
    const env = { ...request.env };
    scratch = mkdtempSync(join(realpathSync(tmpdir()), "amc-container-"));
    const version = await helper(cli, ["--version"], env, scratch);
    if (version.exitCode !== 0) throw new Refusal(`the container program ${cli} did not answer --version: ${firstLine(version.stderr) || "no output"}`);
    const inspect = await helper(cli, ["image", "inspect", "--format", "{{.Id}}", "--", settings.image], env, scratch);
    if (inspect.exitCode !== 0) {
      throw new Refusal(`the image ${settings.image} is not on this machine or the container service did not answer (${firstLine(inspect.stderr) || "no output"}). AMC never pulls images; a person can fetch it with: ${cli} pull ${settings.image}`);
    }
    // What the settings of Git name is not looked up here: that needs AMC's own fence (closedPlaces.ts).
    const grants = request.writableDirectories.map(rel => mountSource(local.workspace, rel).full), closed = closedPlacesAtOnce({ workspace: local.workspace, writable: grants });
    const mounts = [...await mountPlan(local.workspace, request, local.readDeny, scratch), ...closedMounts(closed.places, grants).map(({ path, writable }): Mount =>
      ({ source: path, destination: destinationFor(relative(local.workspace, path).split(sep).join("/")), writable }))];
    for (const { source } of mounts) if (!MOUNT_SAFE.test(source)) throw new Refusal(`the path ${source} holds a character the container program's mount syntax would read; rename it or use the local sandbox`);
    const script = join(scratch, "script.sh");
    writeFileSync(script, request.script, { mode: 0o444 });
    chmodSync(script, 0o444);
    if (!MOUNT_SAFE.test(script)) throw new Refusal(`the temporary folder ${scratch} holds a character the container program's mount syntax would read`);
    const workdir = destinationFor(mountSource(local.workspace, request.workdir).rel);
    const name = `amc-${randomBytes(12).toString("hex")}`;
    const argv = [cli, "run", `--name=${name}`, "--rm", "--pull=never", "--network=none", "--read-only", "--cap-drop=ALL",
      "--security-opt=no-new-privileges", `--user=${user}`, "--ipc=private", ...limits,
      "--tmpfs=/tmp:rw,nosuid,nodev,size=256m", `--workdir=${workdir}`, "--entrypoint=/bin/sh",
      ...mounts.map(mountFlag), mountFlag({ source: script, destination: SCRIPT_TARGET, writable: false }),
      ...forwarded.map(variable => `--env=${variable}`), "--", settings.image, SCRIPT_TARGET];
    if (request.signal?.aborted) throw new Refusal("the call was cancelled before the container started");
    const launch = { cli, cliVersion: firstLine(version.stdout), image: settings.image, containerName: name, argv: Object.freeze(argv) };
    const result = await execute({ cli, env, name, argv, scratch, launch, user, limits }, request);
    return result.kind !== "ran" ? result : { ...result, stderr: placesNote(closed, local.workspace, result.exitCode !== 0, result.stderr, afterCommand(closed, local.workspace, true)) };
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return { kind: "refused", reason: error.message, receipt: { backend: "container", provenByAmc: false,
      claimed: { isolation: "none", writes: "unknown", network: "unknown" }, detail: "no container was started" } };
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}

/** Run the container under the existing process supervision; at the deadline or on cancel, kill it by name, then remove it. */
async function execute(plan: { readonly cli: string; readonly env: Readonly<Record<string, string>>; readonly name: string;
  readonly argv: readonly string[]; readonly scratch: string; readonly launch: NonNullable<RemoteContainmentReceipt["launch"]>;
  readonly user: string; readonly limits: readonly string[] }, request: RemoteExecutionRequest): Promise<RemoteExecutionResult> {
  const { cli, env, name, scratch } = plan;
  const running = runProcess({ argv: plan.argv, cwd: scratch, env, stdin: "ignore", stdout: "capture", stderr: "capture",
    maxCaptureBytes: request.maxOutputBytes, scrubValues: [], graceMs: GRACE_MS, reapOnExit: true });
  let stoppedBy: "timeout" | "cancel" | null = null;
  let stopping: Promise<unknown> = Promise.resolve();
  // Killing the container program does not stop a container its service owns, so the container is killed by name first.
  const stop = (reason: "timeout" | "cancel"): void => {
    if (stoppedBy !== null) return;
    stoppedBy = reason;
    stopping = helper(cli, ["kill", "--", name], env, scratch).finally(() => running.terminate(reason));
  };
  const timer = setTimeout(() => stop("timeout"), request.timeoutMs);
  const onAbort = (): void => stop("cancel");
  request.signal?.addEventListener("abort", onAbort, { once: true });
  if (request.signal?.aborted) onAbort();
  let outcome: Awaited<typeof running.done>;
  try { outcome = await running.done; }
  finally { clearTimeout(timer); request.signal?.removeEventListener("abort", onAbort); }
  await stopping;
  // Removal is confirmed only by a positive answer: the remove ran and a listing by the unique name is empty.
  await helper(cli, ["rm", "--force", "--", name], env, scratch);
  const listing = await helper(cli, ["ps", "--all", "--quiet", `--filter=name=${name}`], env, scratch);
  const removed = listing.exitCode === 0 && listing.stdout.trim() === "";
  const leftover = removed ? undefined
    : `AMC could not confirm that container ${name} was removed; check with: ${cli} ps --all --filter name=${name} and remove it with: ${cli} rm --force ${name}`;
  const receipt: RemoteContainmentReceipt = { backend: "container", provenByAmc: false,
    claimed: { isolation: "container", writes: "declared-directories-only", network: "denied" },
    detail: `AMC asked ${cli} (${plan.launch.cliVersion || "version unknown"}) to run the command in ${plan.launch.image} with no network, a read-only root, all capabilities dropped, no new privileges, user ${plan.user} and ${plan.limits.join(" ")}. AMC did not observe the container runtime apply these settings.`,
    launch: plan.launch, ...(leftover ? { leftover } : {}) };
  return { kind: "ran", exitCode: outcome.exitCode, timedOut: stoppedBy === "timeout", cancelled: stoppedBy === "cancel",
    stdout: outcome.stdout.text, stderr: leftover ? `${outcome.stderr.text}\n[amc: ${leftover}]` : outcome.stderr.text,
    droppedBytes: outcome.stdout.droppedBytes + outcome.stderr.droppedBytes,
    treeExitProven: removed && outcome.treeExitProven, receipt };
}
