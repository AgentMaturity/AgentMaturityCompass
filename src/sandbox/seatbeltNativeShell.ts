import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { runProcess } from "../exec/runProcess.js";
import { commandCertificates } from "./egress/commandCertificates.js";
import { EgressUnavailable, proxyEnvironment, startPolicyEgress, withoutProxyNote, withRefusals } from "./egress/sessionEgress.js";
import type { ShellEgressProxy } from "./egress/shellEgressProxy.js";
import { PROCESS_LIMIT_LIMITATION, ProcessCapUnavailable, ROOT_PROCESS_LIMIT_LIMITATION, processLimit, withProcessLimit } from "./processCap.js";
import { closedInside, lookAfter, placesForRecord, placesNote } from "./closedPlaces.js";
import { seatbeltHiddenNames } from "./hiddenNames.js";
import { closedHomes, homeNote, openInHome } from "./homeReading.js";
import { realOrLiteral } from "./seatbeltBackend.js";
import { LEFTOVERS_LIMITATION, LEFTOVERS_NOT_LOOKED, endLeftovers } from "./seatbeltLeftovers.js";
import { SEATBELT_NO_OUTSIDE_HELPERS, sbplString, seatbeltNetworkRules, seatbeltOwnSocketRules, seatbeltSocketFileRules } from "./seatbeltRules.js";
import { DIRECT, localServers, mayNotListen, portsStayClosed, RULES_UNSURE, runningGroups } from "./localPorts.js";
import { shellSecretPaths } from "./shellSecretPaths.js";
import { homeForRecord } from "./toolHomes.js";
import { NON_INTERACTIVE_ENV } from "../utils/providerKeys.js";
import type { SandboxBackend, SandboxOutcome, SandboxPolicy } from "./sandboxTypes.js";
import { FenceStop, WRITE_GRANT_LIMITATION, closedForRecord, closedNote, outermost, within, writeGrant, type WriteGrant } from "./writeGrant.js";

/**
 * The macOS native shell (P1-05): `/bin/sh` under a Seatbelt profile.
 *
 * Writes are confined to the signed roots, a per-call private TMPDIR and
 * /dev/null. Reads stay open except a deny-list of credential stores, AMC's
 * authority directories and the signed `readDeny`; a toolchain loads from all
 * over the filesystem, so a read allowlist is not a boundary worth claiming.
 * All networking is denied, Unix sockets included, except socket files in the
 * per-call TMPDIR, through which tools such as tsx talk to themselves. With a
 * signed egress allowlist AMC's per-call proxy port on localhost is open too, and
 * with signed `localServers` the servers of commands (localPorts.ts).
 *
 * `(allow default)` would also let the command ask launchd, LaunchServices or
 * another app to start a process outside the profile, so Mach lookups are
 * limited to five system services, and opening apps, AppleEvents, launchd job
 * creation, signals to and inspection of processes outside the shell's group,
 * and hard-link creation are denied. Measured on macOS 26.6.2 with /bin/sh,
 * git, node and curl.
 *
 * Seatbelt matches resolved paths only (`/var` is `/private/var`), so every
 * path is resolved first. `sandbox-exec` reports nothing when it applies a
 * profile, so confinement is measured: before the command starts, a wrapper
 * inside the profile must fail to write a launcher-owned probe and succeed in
 * writing a marker to its private TMPDIR. Without both, the command never ran
 * and the outcome is not confined.
 */
const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

// `true`, not `:`: a failed redirection on a special builtin ends a POSIX shell such as dash.
const PROBE_WRAPPER = '{ true >"$1"; } 2>/dev/null && exit 125; true >"$2" || exit 125; shift 2; exec "$@"';
const MARKER = ".amc-seatbelt-applied";

export function seatbeltPrerequisites(): { ok: true } | { ok: false; reason: string } {
  if (process.platform !== "darwin") return { ok: false, reason: "Seatbelt requires macOS." };
  try {
    const info = statSync(SANDBOX_EXEC);
    return info.isFile() && info.uid === 0 && (info.mode & 0o6022) === 0 && (info.mode & 0o111) !== 0 ? { ok: true }
      : { ok: false, reason: `${SANDBOX_EXEC} must be a root-owned, non-setuid executable without group or other write permission.` };
  } catch {
    return { ok: false, reason: `${SANDBOX_EXEC} is missing.` };
  }
}

export interface SeatbeltShellProfileInput {
  /** All paths real (resolved). */
  readonly workspace: string;
  readonly writableRoots: readonly string[];
  readonly privateTmp: string;
  /** The home folder that stays (commandHome.ts). */
  readonly home?: string | undefined;
  readonly denied: readonly string[];
  readonly proxyPort: number | null;
  /** The ports that stay closed when the command may start servers (localPorts.ts); null, it may not. */
  readonly closedPorts?: readonly number[] | null | undefined;
  /** What AMC found in the writable roots (writeGrant.ts); left out, nothing was found. */
  readonly grant?: WriteGrant;
  /** What a command may read and not change (closedPlaces.ts), and names that it may do neither with (hiddenNames.ts). */
  readonly places?: readonly string[];
  readonly names?: readonly string[];
  /** The home folders that are closed for reading, and what is open in them (homeReading.ts); left out, they are open. */
  readonly homeReading?: { readonly closed: readonly string[]; readonly open: readonly string[] } | undefined;
}

export function buildSeatbeltShellProfile(input: SeatbeltShellProfileInput): string {
  const subpaths = (paths: readonly string[]): string => paths.map(path => `(subpath "${sbplString(path)}")`).join(" ");
  const { files = [], folders = [], hidden = [], sockets = [], pipes = [] } = input.grant ?? {};
  const denied = [join(input.workspace, ".amc"), ...input.denied, ...hidden], closed = [...folders, ...input.places ?? []];
  const protectedParents = new Set<string>();
  // Closed by name too: the files that lead outside. A socket file must stay where no rule opens it, so its folders keep their names.
  for (const path of [...denied, ...closed, ...files, ...sockets, ...pipes]) {
    for (let parent = dirname(path); input.writableRoots.some(root => within(root, parent)); parent = dirname(parent)) {
      protectedParents.add(parent);
      if (parent === dirname(parent)) break;
    }
  }
  const { home } = input, homes = home === undefined ? [] : [home];
  return [
    "(version 1)",
    ";; Reads stay open except the deny-list below.",
    "(allow default)",
    // One rule that opens nothing: for reading a file, a rule for file-read-data counts before each one for file-read*, also before those below that close files.
    ...(input.homeReading === undefined ? [] : [
      `(deny file-read-data file-read-xattr (require-all (require-any ${subpaths(input.homeReading.closed)}) (require-not (require-any ${subpaths([...input.homeReading.open, input.privateTmp, ...homes])}))))`]),
    "(deny file-write*)",
    `(allow file-write* ${subpaths([...input.writableRoots, input.privateTmp, ...homes])} (literal "/dev/null"))`,
    `(deny file-read* file-write* ${subpaths(denied)})`,
    // The folder of AMC itself, nothing in it: a list of the workspace shows its size and its times, so `ls -la` ends as usual.
    `(allow file-read-metadata (literal "${sbplString(join(input.workspace, ".amc"))}"))`,
    ...seatbeltHiddenNames(input.workspace, input.names ?? []),
    ...(closed.length + files.length === 0 ? [] : [`(deny file-write* ${[subpaths(closed), ...files.map(path => `(literal "${sbplString(path)}")`)].filter(Boolean).join(" ")})`]),
    ";; A terminal of the person holds what the person types. Only one that the command made itself is open.",
    '(deny file-read-data (regex #"^/dev/(tty|pty)"))',
    '(allow file-read-data (require-all (regex #"^/dev/(tty|pty)") (extension "com.apple.sandbox.pty")))',
    ...seatbeltSocketFileRules([...input.writableRoots, ...homes]),
    // Denied paths are name-based. Renaming a writable parent would otherwise move the secret out of the deny-list.
    // The home folder keeps its place too, so that no command puts a link there for the next one.
    ...homes.map(path => `(deny file-write-unlink (literal "${sbplString(path)}"))`),
    ...(protectedParents.size === 0 ? [] : [
      `(deny file-write-unlink ${[...protectedParents].map(path => `(literal "${sbplString(path)}")`).join(" ")})`
    ]),
    ";; A hard link in a writable root to an outside file would write through to it.",
    "(deny file-link)",
    ...seatbeltNetworkRules(input.proxyPort, input.closedPorts),
    ...seatbeltOwnSocketRules(input.privateTmp),
    ...SEATBELT_NO_OUTSIDE_HELPERS.slice(0, 6),
    "(deny signal (target others))",
    "(allow signal (target pgrp))",
    "(deny process-info* (target others))",
    SEATBELT_NO_OUTSIDE_HELPERS[6]!,
    ";; Host state outside the write grants: named POSIX shared memory and System V IPC outlive the shell and reach other processes. The kernel still lets a System V segment be created; attaching it is denied.",
    "(deny ipc-posix-shm-write-create ipc-posix-shm-write-data ipc-posix-shm-write-unlink)",
    "(deny ipc-sysv*)",
    ";; Kernel driver user clients (power management, displays, devices) are host state too; registry reads stay open.",
    "(deny iokit-open)",
    ""
  ].join("\n");
}

const READS_OPEN = "Reads outside the deny-list stay open: the command can read any other file your user can.";
const READS_HOME_CLOSED = "The command reads nothing in the home folders of this Mac except the workspace, its own home and the person's tools. It can still learn that a file with an exact name exists there. Places outside the home folders, such as another disk, stay open for reading.";
const LIMITATIONS = [
  "Mach lookups are limited to the temp-directory helper, logging, notifications and user and group lookups; tools that need another system service fail closed: keychain lookups (`security`, keychain credential helpers), Security.framework certificate trust through trustd, and LaunchServices.",
  "Named POSIX shared memory cannot be created or written and IOKit user clients cannot be opened. System V shared memory segments can still be created, empty, but not attached, written or removed from inside; POSIX semaphores and IOKit registry reads stay available.",
  "sandbox-exec is deprecated by Apple; the profile is checked on the macOS versions AMC's CI runs, not on every release.",
  "This confines a shell subprocess, not AMC or worker-thread Code Mode.",
  `Hard-link creation is denied. ${WRITE_GRANT_LIMITATION}`,
  "A command may use socket files of its own in its private temporary folder. A folder with a socket file that another program makes while the command runs, or in the minute after AMC looked, could be moved there and reached.",
  LEFTOVERS_LIMITATION,
  "A successful command does not establish a count of denied operations."
];

const SERVERS_LIMITATION = "The command may start servers on this Mac and reach servers of other commands that still run. A program outside that began to listen after this command started can be reached too, and a server that listens on every address of this Mac may be reached from the network.";

export function seatbeltNativeShell(): SandboxBackend {
  return {
    kind: "seatbelt",
    // A prerequisite check, not proof that the kernel applied a profile.
    available: seatbeltPrerequisites,
    async run(command: readonly string[], cwd: string, policy: SandboxPolicy): Promise<SandboxOutcome> {
      const declined = (reason: string, kind: "unavailable" | "runner-failure" = "runner-failure"): SandboxOutcome => ({
        confined: false, backend: "seatbelt", failure: { kind, reason }, exitCode: null,
        timedOut: false, stdout: "", stderr: "", writableRoots: [], treeExitProven: true, notStarted: true
      });
      const available = seatbeltPrerequisites();
      if (!available.ok) return declined(available.reason, "unavailable");
      if (!command.length || command.some(argument => argument.includes("\0"))) return declined("Invalid confined command.");
      if (!Number.isFinite(policy.timeoutMs) || policy.timeoutMs <= 0) return declined("A positive finite shell deadline is required.");
      if (policy.allowHosts && !policy.onEgress) return declined("A shell egress allowlist requires an egress audit recorder.");
      if (policy.allowHosts && !policy.egressScope) return declined("A shell egress allowlist requires the call's workspace and agent for egress checks.");
      if (policy.signal?.aborted) return { ...declined("The shell was cancelled before launch."), cancelled: true };
      let launcher: string | undefined;
      let proxy: ShellEgressProxy | undefined;
      let launched = false;
      let leftoverCleanup: SandboxOutcome["leftoverCleanup"];
      try {
        const workspace = realpathSync(cwd);
        if (!statSync(workspace).isDirectory() || workspace === "/") return declined("The macOS shell workspace must be a directory other than /.");
        const writableRoots = [...new Set(policy.writableRoots.map(path => {
          const real = realpathSync(path);
          if (resolve(path) !== real || !within(workspace, real) || !statSync(real).isDirectory() || within(join(workspace, ".amc"), real)) {
            throw new Error("Invalid macOS shell directory grant.");
          }
          return real;
        }))];
        const taskParent = realpathSync(tmpdir());
        if (within(workspace, taskParent)) return declined("Launcher state must be outside the exposed workspace.");
        const denied = [...shellSecretPaths(), ...(policy.readDeny ?? [])].map(realOrLiteral);
        const grant = await writeGrant({ writable: writableRoots, places: outermost(writableRoots).map(root => ({ at: root, as: root })),
          denied: [join(workspace, ".amc"), ...denied], policySha256: policy.sourcePolicySha256, signal: policy.signal });
        const closed = await closedInside(this, workspace, writableRoots, policy);
        if (policy.signal?.aborted) return { ...declined("The shell was cancelled before launch."), cancelled: true };
        // Short names: a socket file of the command has room for 103 characters in all.
        launcher = mkdtempSync(join(taskParent, "amc-sb-"));
        const privateTmp = join(launcher, "t");
        mkdirSync(privateTmp, { mode: 0o700 });
        const env: Record<string, string> = { PATH: process.env["PATH"] ?? "/usr/bin:/bin", ...policy.toolNames, HOME: policy.home ?? privateTmp, TMPDIR: privateTmp, LANG: "en_US.UTF-8", ...NON_INTERACTIVE_ENV };
        try { proxy = await startPolicyEgress(policy) ?? undefined; }
        catch (error) { return declined(error instanceof EgressUnavailable ? error.message : "AMC's network filter could not start; nothing was run."); }
        if (proxy?.url) Object.assign(env, proxyEnvironment(proxy.url), commandCertificates(launcher));
        let servers = await localServers(workspace, policy.localServers);
        const homeReading = policy.homeReading === undefined ? undefined : { closed: closedHomes(), open: openInHome({ workspace, writable: writableRoots, also: policy.readAlso }) };
        const profilePath = join(launcher, "profile.sb");
        const writeProfile = (closedPorts: readonly number[] | null): void => writeFileSync(profilePath, buildSeatbeltShellProfile({ workspace, writableRoots, privateTmp, home: policy.home, denied,
          proxyPort: proxy?.port ?? null, closedPorts, grant, places: closed.places, names: closed.names, homeReading }), { mode: 0o600 });
        writeProfile(servers.closed);
        if (servers.closed !== null && !await portsStayClosed(profilePath, servers.closed, proxy?.port ?? null)) {
          servers = { closed: null, note: RULES_UNSURE };
          writeProfile(null);
        }
        if (servers.closed !== null) Object.assign(env, DIRECT);
        // The kernel exempts root from RLIMIT_NPROC, so a root shell gets no cap and no calibration (which would find none).
        const capped = policy.maxProcesses === undefined || process.geteuid?.() === 0 ? null : processLimit(policy.maxProcesses);
        const probe = join(launcher, "probe");
        const marker = join(privateTmp, MARKER);
        // The preparation above takes a moment. A person who stopped meanwhile leaves nothing to settle.
        if (policy.signal?.aborted) return { ...declined("The shell was cancelled before launch."), cancelled: true };
        launched = true;
        const startedAt = Date.now();
        const running = runProcess({
          argv: [SANDBOX_EXEC, "-f", profilePath, "/bin/sh", "-c", PROBE_WRAPPER, "amc-seatbelt-probe", probe, marker,
            ...(capped === null ? command : withProcessLimit(capped, command))],
          cwd: workspace, env, stdin: "ignore", stdout: "capture", stderr: "capture", maxCaptureBytes: policy.outputBytes ?? 64_000,
          namedValues: policy.namedValues, scrubValues: [...(policy.scrubValues ?? []), ...(proxy ? [proxy.token] : [])], graceMs: 2_000, timeoutMs: policy.timeoutMs, reapOnExit: true,
          ...(policy.onOutput ? { onOutput: policy.onOutput } : {}),
          ...(policy.signal ? { signal: policy.signal } : {})
        });
        if (running.pid !== null && servers.closed !== null) runningGroups.set(running.pid, workspace);
        const outcome = await running.done.finally(() => { if (running.pid !== null) runningGroups.delete(running.pid); });
        leftoverCleanup = outcome.leftoverCleanup;
        const left = await endLeftovers({ startedAt, privateTmp, folders: [workspace, privateTmp, ...(policy.home ? [policy.home] : [])] });
        // A profile sandbox-exec refused never reaches the wrapper, so no marker covers that case too.
        const applied = existsSync(marker) && !existsSync(probe), failed = outcome.exitCode !== 0, looked = await lookAfter(this, closed, workspace, policy, false);
        const serverNote = servers.note !== null ? `amc: ${servers.note}\n` : servers.closed === null && failed ? mayNotListen(`${outcome.stdout.text}\n${outcome.stderr.text}`) : "";
        const after = { ...looked, notes: [...left.notes, ...looked.notes] };
        return {
          confined: applied, backend: "seatbelt",
          failure: !applied ? { kind: "runner-failure", reason: "Seatbelt did not confirm the profile before the command; the command did not run under it and no unconfined fallback was attempted." }
            : !outcome.treeExitProven ? { kind: "runner-failure", reason: "The launcher exited but process-group cleanup could not be confirmed." } : null,
          exitCode: applied ? outcome.exitCode : null, timedOut: outcome.terminatedBy === "timeout", cancelled: outcome.terminatedBy === "cancel",
          stdout: withoutProxyNote(outcome.stdout.text, proxy ?? null), stderr: placesNote(closed, workspace, failed, closedNote(grant, workspace, failed, withRefusals(homeReading === undefined ? outcome.stderr.text : homeNote(failed, outcome.stderr.text), proxy ?? null)), after) + serverNote, writableRoots: applied ? writableRoots : [],
          // Not a failure: the command itself ran and ended as the outcome says.
          treeExitProven: outcome.treeExitProven && left.clear, leftoverCleanup, droppedBytes: outcome.stdout.droppedBytes + outcome.stderr.droppedBytes,
          ...(applied ? { enforcement: {
            boundary: "macos-seatbelt" as const, hostWrites: "declared-roots-only" as const, reads: homeReading === undefined ? "open-except-denylist" as const : "home-closed" as const,
            network: proxy ? "proxy-allowlist" as const : "denied" as const, allowHosts: [...(policy.allowHosts ?? [])],
            ...(servers.closed === null ? {} : { localServers: { closedPorts: servers.closed.length } }),
            processLimit: capped === null ? null : { mechanism: "rlimit-nproc" as const, max: capped },
            ...closedForRecord(grant, workspace), ...placesForRecord(closed, after), ...homeForRecord(policy), readonlyRoots: ["/"], privateWritableRoots: [privateTmp, ...(policy.home ? [policy.home] : []), "/dev/null"], launcherStatus: "command-exited" as const,
            sourcePolicySha256: policy.sourcePolicySha256 ?? null, limitations: [homeReading === undefined ? READS_OPEN : READS_HOME_CLOSED, ...LIMITATIONS, ...(servers.closed === null ? [] : [SERVERS_LIMITATION]), ...(left.looked ? [] : [LEFTOVERS_NOT_LOOKED]), ...(policy.maxProcesses === undefined ? [] : [capped !== null ? PROCESS_LIMIT_LIMITATION : ROOT_PROCESS_LIMIT_LIMITATION])]
          } } : {})
        };
      } catch (error) {
        if (error instanceof ProcessCapUnavailable) return declined(error.message, "unavailable");
        if (error instanceof FenceStop) return { ...declined(error.message), cancelled: policy.signal?.aborted ?? false };
        // Do not put arbitrary host paths, command text or launcher exceptions into an audit reason.
        return { ...declined("macOS shell admission or launcher execution failed; no unconfined fallback was attempted."), treeExitProven: !launched, notStarted: launched ? undefined : true, leftoverCleanup };
      } finally {
        proxy?.close();
        if (launcher) rmSync(launcher, { recursive: true, force: true });
      }
    }
  };
}
