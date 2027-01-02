import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type Database from "better-sqlite3";
import type { Command } from "commander";
import { withWriterAdmission } from "../lifecycle/restoreLock.js";
import { containedExists, statStamp, writeContained } from "../utils/containedFs.js";
import { isWithin } from "../utils/pathSafety.js";
import { escapeTerminalControls, oneLineText } from "../utils/terminalEscape.js";
import { duplicate, isKnownCurrentStore, probeUpdate, readUpdateStore, updateMark, updateMessage, type UpdateProbe } from "./updateProbe.js";

const accepted = new Map<string,string>();
const changed = "The records changed while you were reading. Run the command again.";

const ENDS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

interface CommandScope {
  reading: boolean;
  readonly copies: Map<string, string>;
  readonly interrupted: (signal: NodeJS.Signals) => void;
  refusal?: string;
}
const commands = new AsyncLocalStorage<CommandScope>();
const earlierReaders = new WeakSet<Database.Database>();

export function isEarlierReader(db: Database.Database): boolean {
  return earlierReaders.has(db);
}

/** Local routes can catch a store error before it reaches the command's own error handler. */
export function commandUpdateFailure(error: unknown, refusal = commands.getStore()?.refusal): string | undefined {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (typeof code !== "string") return undefined;
  if (code.startsWith("SQLITE_READONLY")) return refusal;
  if (code === "SQLITE_ERROR" && error instanceof Error && /no such (table|column)|has no column/.test(error.message)) return refusal;
  return undefined;
}

/** Only the CLI enters this scope. Readers in a service or the SDK keep their own admission rules. */
export async function withCommandUpdates<T>(operation: () => Promise<T>): Promise<T> {
  const scope: CommandScope = { reading: false, copies: new Map(), interrupted: signal => {
    try { dropCopies(scope); }
    finally {
      for (const name of ENDS) process.off(name, scope.interrupted);
      // Another listener decides for itself what the signal does. Without one the signal ends the command.
      if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
    }
  } };
  const close = () => { dropCopies(scope); };
  process.once("exit", close);
  try { return await commands.run(scope, operation); }
  catch (error) {
    const refusal = commandUpdateFailure(error, scope.refusal);
    if (refusal) throw new Error(refusal);
    throw error;
  } finally {
    process.off("exit", close);
    close();
  }
}

/** Takes the private copy of one folder away, or every copy when the command ends. */
function dropCopies(scope: CommandScope, workspaces: readonly string[] = [...scope.copies.keys()]): void {
  for (const workspace of workspaces) {
    const folder = scope.copies.get(workspace);
    if (folder) rmSync(folder, { recursive: true, force: true });
    scope.copies.delete(workspace);
  }
  // Node hands over a signal that came during a copy when it next waits for events, so the listeners stand for one whole turn.
  setImmediate(() => setImmediate(() => { if (!scope.copies.size) for (const signal of ENDS) process.off(signal, scope.interrupted); }));
}

const noRoom = (error: unknown): boolean => /^(ENOSPC|EDQUOT)$/.test(String((error as NodeJS.ErrnoException | undefined)?.code));

/** A person can choose another temporary folder, so its faults are told with its path. */
function temporaryFault(error?: unknown): Error {
  const place = tmpdir();
  const fault = !error ? "lies inside this workspace" : (error as NodeJS.ErrnoException).code === "ENOENT" ? "does not exist"
    : noRoom(error) ? "has no room for a copy of the records" : "does not let AMC write";
  return new Error(`The temporary folder ${oneLineText(place, place.length)} ${fault}. Choose another one with ${process.platform === "win32" ? "TEMP" : "TMPDIR"}, then try again.`);
}

function privateFolder(scope: CommandScope, workspace: string): string {
  const inside = realpathSync(workspace);
  // First in the row: another listener can end the command only when it finds nobody else there.
  for (const signal of ENDS) if (!process.listeners(signal).includes(scope.interrupted)) process.prependListener(signal, scope.interrupted);
  try {
    const root = realpathSync(tmpdir());
    if (!isWithin(inside, root)) {
      const folder = mkdtempSync(join(root, "amc-reader-"));
      scope.copies.set(workspace, folder);
      return folder;
    }
  } catch (error) { throw temporaryFault(error); }
  throw temporaryFault();
}

/** Opening a live WAL read-only can write to shared memory. Keep those writes in a private folder. */
function privateReader(scope: CommandScope, workspace: string): string {
  const previous = scope.copies.get(workspace);
  if (previous) return join(previous, "records");
  const file = ".amc/evidence.sqlite";
  const paths = ["", "-wal", "-journal"].map(suffix => join(workspace, file + suffix));
  for (let tries = 1; tries <= 3; ++tries) {
    if (tries > 1) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    const dest = join(privateFolder(scope, workspace), "records"), before = statStamp(paths);
    let fault: unknown;
    try { for (const suffix of ["", "-wal"]) duplicate(workspace, file + suffix, dest + suffix); }
    catch (error) { fault = error; }
    const same = statStamp(paths) === before;
    if (same && !fault) return dest;
    dropCopies(scope, [workspace]);
    if (noRoom(fault)) throw temporaryFault(fault);
    if (same) throw fault;
  }
  throw new Error("Another program keeps writing to the records of this folder. Let it finish or close it, then try again.");
}

function commandProbe(scope: CommandScope, workspace: string, chats: boolean): UpdateProbe {
  const privateStore = isKnownCurrentStore(workspace) ? undefined : () => privateReader(scope, workspace);
  const state = probeUpdate(workspace, chats, undefined, privateStore);
  // A command that reads checks again at each step and reads an earlier folder from the copy. Nothing else needs it now.
  if (!scope.reading || (state.store === "current" && state.marked)) dropCopies(scope, [workspace]);
  if (state.store === "unknown") {
    const link = /^(.+) is a symlink; refusing to follow it$/.exec(state.reason ?? "")?.[1];
    throw new Error(escapeTerminalControls(link ? `${link} is a link. AMC keeps its records only in real files and folders. Put the original there, then try again.`
      : state.reason ?? "AMC could not check the records. Check the folder and try again."));
  }
  return state;
}

export function readsEarlierWorkspace(workspace: string): boolean {
  const scope = commands.getStore();
  if (!scope?.reading) return false;
  const state = commandProbe(scope, workspace, false);
  if (state.store !== "earlier" && !state.notice) return false;
  const copy = state.notice?.command ?? "amc backup create --out ../before-update.amcbackup";
  scope.refusal = "Nothing changed because this needs an update. Make a copy with `" + copy + "`, then `amc up` asks before updating.";
  return true;
}

/** A reader must also decline writes that would happen before the first SQL statement. */
export function commandUpdateRefusal(workspace: string): string | undefined {
  return readsEarlierWorkspace(workspace) ? commands.getStore()?.refusal : undefined;
}

export function earlierCommandStore(workspace: string, writing: boolean): Database.Database {
  const scope = commands.getStore()!;
  if (writing || !containedExists(workspace, ".amc/evidence.sqlite")) throw new Error(scope.refusal);
  const db = readUpdateStore(workspace, undefined, () => privateReader(scope, workspace));
  try {
    // Stop BEGIN IMMEDIATE before a writer prepares any files for its row.
    db.pragma("query_only = ON");
    earlierReaders.add(db);
    return db;
  } catch (error) { db.close(); throw error; }
}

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

export async function beforeCommandUpdate(path: string, command: Command): Promise<void> {
  const opts = command.optsWithGlobals();
  // Reading a copy needs an operator folder that can record the result without an update.
  if (path === "backup open" || path === "backup try") {
    const here = process.cwd(), scope = commands.getStore();
    if (!containedExists(here, ".amc/vault.amcvault")) {
      throw new Error(`AMC is not set up in ${oneLineText(here, here.length)}. Type amc init in an empty folder first, then this command there.`);
    }
    const state = scope ? commandProbe(scope, here, true) : probeUpdate(here, true);
    if (state.store === "earlier" || state.notice || !(await import("../keys/keyset.js")).keysetDeclared(here)) {
      throw new Error("This folder is from an earlier AMC. To read a copy, type this command in a folder that this AMC has set up.");
    }
    return;
  }
  // `--example` prints made-up values. It leaves the workspace alone, and even a reader touches the record's index file.
  if (path === "backup create") return;
  if (opts.demo || opts.readOnly || opts.example === true || (!path && !opts.yes) || opts.dryRun || opts.status ||
    (!opts.apply && !opts.signConfig && !opts.relabelLegacy && !opts.approve && !opts.liveProbes &&
    (/(^| )(status|show|list|verify|health|healthcheck|ping|doctor|inspect|describe|diff|print|help|search|history|view|read|explain|check|info|get|tail|logs|version|providers|models|compare|guide|preview|validate|verify-[a-z-]+)$/.test(path)
      || /^(verify all|down|look|me|agent-loop mcp-catalog|session (latest|spill-read)|connect hooks forward|policy (controls|simulate|test)|firewall events|inventory scan|passport card|rules (folders|propose|try|update)|vault (history review|unlock))$/.test(path) // rules update looks first and signs later (updateBeforeSigning)
      || /^(assurance runs|connect hooks lifecycle|corrections-verify-closure|diagnostic render|forecast latest|governor report|lifecycle reassessments|lineage-policy-intents|maintenance stats|memory-advisories|memory-report|trace stats)$/.test(path)
      || (path === "models address" && command.args.length < 2 && !opts.remove && !opts.reset && !opts.test)))) {
    const scope = commands.getStore();
    if (scope) scope.reading = true;
    return;
  }
  if (!await agreesToUpdate(path, opts)) process.exit(0);
}

/** A command that only looked until now is about to sign, so an earlier folder asks about its update here. True: that folder kept its keys closed at the start. */
export async function updateBeforeSigning(workspace: string, path: string, opts: { readonly yes?: unknown }): Promise<boolean> {
  const earlier = readsEarlierWorkspace(workspace), scope = commands.getStore();
  if (scope) { scope.reading = false; dropCopies(scope); }
  if (earlier && !await agreesToUpdate(path, { yes: opts.yes })) throw new Error("Nothing changed.");
  return earlier;
}

/** Says what the update does and how to make a copy first. False: the person went back. */
async function agreesToUpdate(path: string, opts: { readonly workspace?: unknown; readonly yes?: unknown }): Promise<boolean> {
  const service = /^(studio start|bootstrap)$/.test(path);
  const explicit = service || /^(backup restore|_studio-daemon|connect hooks )/.test(path);
  const workspace = resolve(explicit && typeof opts.workspace === "string" ? opts.workspace :
    (service && process.env.AMC_WORKSPACE_DIR) || process.cwd());
  const chats = !path || /^(up|menu|studio start|_studio-daemon|chat|ask|review|agent-loop (run|chat)|account|console)$/.test(path);
  const container = process.env.AMC_CONTAINER || process.env.KUBERNETES_SERVICE_HOST || existsSync("/.dockerenv") || existsSync("/run/.containerenv");
  const asks = process.stdin.isTTY && !opts.yes && !process.env.CI && !container && path !== "_studio-daemon";
  const review = asks && commands.getStore();
  const { notice } = review ? commandProbe(review, workspace, chats) : probeUpdate(workspace, chats);
  if (!notice) return true;
  const previous = process.env.AMC_UPDATE_REVIEW;
  if (previous && previous !== notice.digest && path !== "_studio-daemon") throw new Error(changed);
  if (previous !== notice.digest) {
    tell(notice.command);
    if (asks && !(await ask())) return false;
  }
  withWriterAdmission(workspace, () => recheck(workspace, chats, notice.digest));
  return true;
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
  const refusal = commandUpdateRefusal(workspace);
  if (refusal) throw new Error(refusal);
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
