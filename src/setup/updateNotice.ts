import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import type { Command } from "commander";
import { withWriterAdmission } from "../lifecycle/restoreLock.js";
import { writeContained } from "../utils/containedFs.js";
import { probeUpdate, updateMark, updateMessage, type UpdateProbe } from "./updateProbe.js";

const accepted = new Map<string,string>();
const changed = "The records changed while you were reading. Run the command again.";

function tell(command: string): void {
  process.stderr.write(updateMessage + "\n" + command + "\n");
}

async function ask(): Promise<boolean> {
  const lines = createInterface({ input: process.stdin, terminal: false });
  try {
    process.stderr.write("Back [Enter] / Go on [y] ");
    for await (const line of lines) return /^(y|yes|go on)$/i.test(line.trim());
    return false;
  } finally { lines.close(); }
}

function recheck(workspace: string, chats: boolean, digest: string): boolean {
  const current = probeUpdate(workspace, chats);
  if (current.store === "unknown") return false;
  if (current.notice && current.notice.digest !== digest) throw new Error(changed);
  if (!current.notice && !current.marked && !current.reviewed) throw new Error(changed);
  accepted.set(resolve(workspace), digest);
  return true;
}

export async function beforeCommandUpdate(path: string, command: Command, frontDoor: boolean): Promise<void> {
  const opts = command.optsWithGlobals();
  // `--example` prints made-up values. It leaves the workspace alone, and even a reader touches the record's index file.
  if (opts.demo || opts.readOnly || opts.example === true) return;
  if ((!path && !frontDoor && !opts.yes) || opts.dryRun || opts.status) return;
  if (!opts.apply && !opts.signConfig && !opts.relabelLegacy && !opts.approve && !opts.liveProbes &&
    (/(^| )(status|show|list|verify|health|healthcheck|ping|doctor|inspect|describe|diff|print|help|search|history|view|read|explain|check|info|get|tail|logs|version|providers|models|compare|guide|preview|validate|verify-[a-z-]+)$/.test(path)
      || /^(verify all|down|me|agent-loop mcp-catalog|session (latest|spill-read)|connect hooks forward|policy (controls|simulate|test)|firewall events|passport card|vault history review)$/.test(path))) return;

  const service = /^(studio start|bootstrap)$/.test(path);
  const explicit = service || /^(backup (create|restore)|_studio-daemon|connect hooks )/.test(path);
  const workspace = resolve(explicit && typeof opts.workspace === "string" ? opts.workspace :
    (service && process.env.AMC_WORKSPACE_DIR) || process.cwd());
  const chats = !path || /^(up|studio start|_studio-daemon|chat|ask|review|agent-loop (run|chat)|account|console)$/.test(path);
  const { notice } = probeUpdate(workspace, chats);
  if (!notice) return;
  const previous = process.env.AMC_UPDATE_REVIEW;
  if (previous && previous !== notice.digest && path !== "_studio-daemon") throw new Error(changed);
  if (previous !== notice.digest) {
    tell(notice.command);
    const container = process.env.AMC_CONTAINER || process.env.KUBERNETES_SERVICE_HOST || existsSync("/.dockerenv") || existsSync("/run/.containerenv");
    if (process.stdin.isTTY && !opts.yes && !process.env.CI && !container &&
        path !== "_studio-daemon" && !(await ask())) process.exit(0);
  }
  withWriterAdmission(workspace, () => recheck(workspace, chats, notice.digest));
}

// Services can start without the CLI. Never read service stdin or mix the notice with machine output.
export function beforeServiceUpdate(workspace: string, chats = true): void {
  if (accepted.has(resolve(workspace))) return;
  const { notice } = probeUpdate(workspace, chats);
  if (!notice) return;
  tell(notice.command);
  withWriterAdmission(workspace, () => recheck(workspace, chats, notice.digest));
}

export function studioUpdateEnv(workspace: string): NodeJS.ProcessEnv {
  return { ...process.env, AMC_UPDATE_REVIEW: accepted.get(resolve(workspace)) };
}

// A manual history review can span four CLI invocations before the first ledger open.
// Consume this acknowledgement before migrating so even an interrupted update asks again.
export function withHistoryUpdate<T>(workspace: string, operation: () => T): T {
  return withWriterAdmission(workspace, () => {
    const key = resolve(workspace), digest = accepted.get(key);
    const reviewed = digest && recheck(workspace, false, digest);
    const result = operation();
    if (reviewed) writeContained(workspace, updateMark, "reviewed\n", 0o600);
    return result;
  });
}

// The caller already holds the restore/open lock or the descriptor admission lock.
// A failed migration or chat publication never earns a completion mark.
export function withUpdateNotice<T>(workspace: string, chat: boolean, operation: () => T): T {
  const state: UpdateProbe = probeUpdate(workspace, chat);
  if (state.store === "unknown" || (state.marked && state.store === "current")) return operation();
  const key = resolve(workspace);
  if (state.notice) {
    const digest = accepted.get(key);
    if (digest && state.store === "earlier" && digest !== state.notice.digest) throw new Error(changed);
    if (!digest) tell(state.notice.command);
  }
  if ((state.reviewed || (state.marked && state.store === "earlier")) && !chat) writeContained(workspace, updateMark, "pending\n", 0o600);
  let value: T;
  try { value = operation(); }
  catch (error) { accepted.delete(key); throw error; }
  if (state.store === "earlier" && chat) return value;
  if (state.reviewed || state.store === "earlier" || (!state.marked && (chat || state.store === "missing"))) {
    writeContained(workspace, updateMark, "done\n", 0o600);
    accepted.delete(key);
  }
  return value;
}
