import { scheduleTreeTermination } from "./processTree.js";

// This trusted Node program runs outside the sandbox in a fresh process group.
// The launcher keeps its own confinement argv and fds. It does not inherit IPC.
// Signals originate from inside the owned group, even after the launcher exits.
export const SHELL_GROUP_SUPERVISOR = String.raw`
import { spawn, spawnSync } from "node:child_process";

const terminate = (${scheduleTreeTermination.toString()});
const group = process.pid;
if (group <= 1 || group === process.ppid) throw new Error("Invalid shell process group.");
const sendSignal = signal => process.kill(-group, signal);
sendSignal(0);
for (const signal of ["SIGCONT", "SIGTERM", "SIGHUP", "SIGINT"]) process.on(signal, () => {});

function countMembers() {
  const probe = spawnSync("/bin/ps", ["-A", "-o", "pid=,pgid=,stat="], {
    env: { LC_ALL: "C" }, encoding: "utf8", timeout: 250, killSignal: "SIGKILL", maxBuffer: 262144,
    stdio: ["ignore", "pipe", "ignore"]
  });
  if (probe.status !== 0) return null;
  let count = 0;
  let foundOwner = false;
  for (const line of probe.stdout.trim().split("\n")) {
    const row = /^\s*(\d+)\s+(\d+)\s+(\S+)\s*$/.exec(line);
    if (!row) return null;
    const [, pid, pgid, state] = row;
    if (Number(pgid) !== group) continue;
    if (Number(pid) === group) foundOwner = true;
    else if (Number(pid) !== probe.pid && !state.startsWith("Z")) count++;
  }
  return foundOwner ? count : null;
}

let release;
let finished = false;
function finish() {
  finished = true;
  release?.();
  if (process.connected) process.disconnect();
}

function stop(grace) {
  if (release || finished) return;
  release = terminate(sendSignal, () => {
    if (countMembers() !== 0) return true;
    finish();
    return false;
  }, grace);
  if (process.connected) process.send({ stopRequested: true }, () => {});
}

process.once("message", ({ argv, env, fds, grace }) => {
  const subprocess = spawn(argv[0], argv.slice(1), { env, stdio: [0, 1, 2, ...fds] });
  process.on("message", message => {
    if (message === "stop") stop(grace);
    else if (["SIGINT", "SIGTERM", "SIGHUP"].includes(message)) sendSignal(message);
  });
  process.once("disconnect", () => stop(grace));
  subprocess.once("error", () => {
    if (!process.connected) finish();
    else process.send({ error: true }, finish);
  });
  subprocess.once("exit", (code, signal) => {
    const count = countMembers();
    if (count !== 0) stop(grace);
    if (process.connected) process.send({ code, signal, count }, () => { if (count === 0) finish(); });
    else if (count === 0) finish();
  });
});
`;

export type ShellGroupExit =
  | { readonly error: true }
  | { readonly code: number | null; readonly signal: string | null; readonly count: number | null };
