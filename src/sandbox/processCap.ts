import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";

/**
 * The native shell's process cap (P1-05): RLIMIT_NPROC set inside the sandbox
 * before the command starts.
 *
 * RLIMIT_NPROC counts every process the kernel charges to the user (on Linux,
 * every thread), not the command's own, so the cap is that count at launch plus
 * the signed allowance. It is never below what already runs, which would stop
 * the command from starting anything at all.
 *
 * On macOS the charged count is not what `ps` lists. On 2026-11-30 (macOS
 * 27.2.1) a `ps` baseline sat about 27 above the kernel's, matching the
 * persona processes (app extensions) `ps` lists, so the cap let about 43
 * children start for an allowance of 16. AMC therefore asks the kernel: it finds the smallest
 * limit at which a subshell can still fork, which also proves the kernel
 * enforces the limit at all.
 */
export const DEFAULT_MAX_PROCESSES = 256;

export const PROCESS_LIMIT_LIMITATION = "The process cap is RLIMIT_NPROC: it counts every process of your user that the kernel charges (threads on Linux; on macOS, measured from the kernel at launch), so it is that count at launch plus the signed allowance, not a count of the command's own processes.";

export const ROOT_PROCESS_LIMIT_LIMITATION = "No process cap applies: the shell runs as root, which the kernel exempts from RLIMIT_NPROC, so the signed allowance is not enforced.";

/** The cap cannot be applied as signed (the kernel stops no fork, or its count could not be measured), so the shell must not run. */
export class ProcessCapUnavailable extends Error {}

/** Linux charges threads of the real user id; procfs is always there, `ps` is not in slim images. */
function linuxTaskCount(uid: number): number {
  let count = 0;
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const status = readFileSync(`/proc/${entry}/status`, "utf8");
      if (Number(/^Uid:\s+(\d+)/m.exec(status)?.[1]) === uid) count += Number(/^Threads:\s+(\d+)/m.exec(status)?.[1] ?? 1);
    } catch { /* The process exited while counting. */ }
  }
  return count;
}

/**
 * The smallest RLIMIT_NPROC at which a subshell of the calibrating zsh can still
 * fork, by binary search under the hard limit. zsh, not /bin/sh: bash retries a
 * fork that fails with EAGAIN for about 15 seconds, which would stall the search.
 */
const CALIBRATE = 'ok() { ( ulimit -u $1 2>/dev/null || exit 9; /usr/bin/true || exit 1; : ) 2>/dev/null }; '
  + 'lo=0; hi=$(ulimit -H -u); [[ $hi == <-> ]] && ok $hi || exit 3; '
  + 'while (( hi - lo > 1 )); do m=$(( (lo + hi) / 2 )); if ok $m; then hi=$m; else lo=$m; fi; done; print $hi';

function smallestForkingLimit(): number {
  try {
    return Number(execFileSync("/bin/zsh", ["-f", "-c", CALIBRATE], { encoding: "utf8", timeout: 5_000, stdio: ["ignore", "pipe", "ignore"] }).trim());
  } catch {
    throw new ProcessCapUnavailable("The kernel's process count could not be measured, so the signed process cap cannot be applied; the command did not run.");
  }
}

/**
 * The limit for a command that adds `maxProcesses` to the kernel's count. While
 * the search forks, AMC, the calibrating zsh, its subshell and the forked child
 * are all charged, so an enforcing kernel answers at least 4; the command later
 * takes the place of the calibrating zsh, and the subshell and child are gone.
 */
export function limitFromCalibration(smallest: number, maxProcesses: number): number {
  if (!Number.isSafeInteger(smallest) || smallest < 4) {
    throw new ProcessCapUnavailable("The kernel did not enforce RLIMIT_NPROC on this OS, so the signed process cap cannot be applied; the command did not run.");
  }
  return smallest - 2 + maxProcesses;
}

export function processLimit(maxProcesses: number, calibrate: () => number = smallestForkingLimit): number {
  const uid = process.getuid?.();
  if (uid === undefined || !Number.isSafeInteger(maxProcesses) || maxProcesses < 1) throw new Error("The process cap needs a POSIX user id and a positive allowance.");
  if (process.platform === "linux") return linuxTaskCount(uid) + maxProcesses;
  return limitFromCalibration(calibrate(), maxProcesses);
}

/**
 * Prefix a command so it starts only under the limit. bash and zsh name the
 * limit `-u`, dash `-p`; when neither applies the command never runs.
 */
export function withProcessLimit(limit: number, command: readonly string[]): string[] {
  return ["/bin/sh", "-c", 'ulimit -u "$1" 2>/dev/null || ulimit -p "$1" 2>/dev/null || { echo "amc: the process limit could not be applied; the command did not run" >&2; exit 125; }; shift; exec "$@"',
    "amc-process-cap", String(limit), ...command];
}
