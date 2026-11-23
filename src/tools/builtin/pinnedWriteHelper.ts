/**
 * The helper process every native file tool writes through (fs.write, fs.edit, apply_patch).
 *
 * Node has no openat, so a folder can only be held as a process's working folder, and that belongs to the whole
 * process: pinning it in the agent loop would redirect every relative path its worker threads and queued asynchronous
 * fs calls use. So the parent plans and checks as before, then runs this file as a short-lived child (`process.execPath`
 * with this file and the entry flag only, no shell, an empty environment, the workspace root as its working folder) and
 * sends it one job on stdin: a JSON header line (a fresh job id; for each change the folder names below the root, the
 * plain file name, the size, the mode, the SHA-256 of the bytes the change was planned on or that the file must be
 * absent; the root's device and inode), then the bytes themselves, raw, so a file's size is bounded by memory only.
 *
 * The child checks that it started in that root, then for each change enters the root by identity and each folder by a
 * relative name, checking after each step that it is where it expected (./pinnedDirectory.ts), makes missing folders
 * one at a time when asked, and right before the system call checks again that the folder it holds is still the folder
 * at the planned place (device and inode) and that the file still holds the planned bytes. The create, replace (temp
 * file, mode, fsync, rename) or removal then names the file relative to the folder held, so a folder swapped for a link
 * afterwards cannot redirect it outside the workspace. A move is a create in one folder and a removal in another, each
 * pinned on its own, exactly as the tool did before: no rename ever crosses folders, so no path is needed for it.
 *
 * It answers one line per change that landed (`{"done":i}`, written before the next change starts) and one final line
 * naming the job id. Failures cross as a closed code, never as text, so no host path reaches the model. The parent
 * treats a killed child, a non-zero exit, a timeout or an answer it cannot read as an unknown outcome and never retries
 * by absolute path; a child that could not be started at all ran nothing, which is a definite failure.
 *
 * This file loads only Node built-ins and two small modules of its own, never the application, so it starts quickly.
 * It refuses on Windows (pinnedDirectory has not been checked there); the file tools never start it there and keep
 * their earlier in-process writes instead (fsWritePrimitives.ts commitInProcess).
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync, statSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readRegularFile } from "./fsRegularFile.js";
import { withPinnedDirectory } from "./pinnedDirectory.js";

export interface PinnedOp {
  /** discard: remove a temp file a helper that died may have left (`name` is that temp name), if it is there. */
  readonly kind: "write" | "remove" | "discard";
  /** Folder names below the root, each a plain name. */
  readonly folders: readonly string[];
  readonly name: string;
  /** The planned folder's absolute path (the root joined with `folders`): only read (lstat), to check the folder held. */
  readonly folder: string;
  /** Make missing folders on the way (one name at a time). */
  readonly makeFolders: boolean;
  /** SHA-256 of the bytes there now; null: the file must not exist (a write that creates). */
  readonly expect: string | null;
  /** A write: the bytes. */
  readonly data?: Buffer;
  /** A write: the permission bits the file gets (a create without one takes the default, a replace keeps its own). */
  readonly mode?: number;
  /** A replace: the temp file's name, chosen by the parent so it can remove it after an unknown outcome. */
  readonly temp?: string;
}

export interface PinnedJob {
  /** A fresh id the final answer must name, so an answer is known to be for this job. */
  readonly id: string;
  readonly root: { readonly path: string; readonly dev: string; readonly ino: string };
  readonly ops: readonly PinnedOp[];
  /**
   * Tests only: a script the child runs (`node <hook> <point>`) at each point between a check and the system call it
   * guards. The child accepts it only when started with TEST_HOOK_FLAG, which the parent passes only when the test seam
   * `PinnedRunOptions.hook` is set: production callers never set it, tool arguments cannot reach it, and a job on stdin
   * cannot turn it on by itself.
   */
  readonly hook?: string;
}

/** The argument that makes this file run as the helper, however its path was spelled or resolved. */
const ENTRY_FLAG = "--amc-pinned-write";
const TEST_HOOK_FLAG = "--amc-pinned-test-hook";

/** Why a change did not land: closed codes, mapped to fixed wording by the parent. */
const PINNED_FAILURES = ["moved", "changed", "not-regular", "system", "refused", "invalid"] as const;
type PinnedFailure = (typeof PINNED_FAILURES)[number];
export type PinnedLine = { readonly done: number } | { readonly ok: true; readonly id: string }
  | { readonly ok: false; readonly at: number; readonly code: PinnedFailure; readonly errno?: string; readonly id: string };

const coded = (code: string, message: string): Error => Object.assign(new Error(message), { code });
const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");
const plain = (value: unknown): value is string => typeof value === "string" && value !== "" && value !== "." && value !== ".." && !value.includes("/") && !value.includes("\0");
const digits = (value: unknown): value is string => typeof value === "string" && /^\d+$/.test(value);
const tempName = (value: unknown): value is string => typeof value === "string" && /^\.amc-tmp-[0-9a-f-]{36}$/.test(value);
const onlyKeys = (value: object, allowed: readonly string[]): boolean => Object.keys(value).every((key) => allowed.includes(key));

/** The bytes the parent sends: the header as one JSON line (each write's size instead of its bytes), then the bytes. */
export function encodePinnedJob(job: PinnedJob): Buffer {
  const ops = job.ops.map(({ data, ...op }) => (data === undefined ? op : { ...op, size: data.length }));
  const header = Buffer.from(`${JSON.stringify({ ...job, ops })}\n`, "utf8");
  return Buffer.concat([header, ...job.ops.flatMap((op) => (op.data === undefined ? [] : [op.data]))]);
}

type WireOp = Omit<PinnedOp, "data"> & { readonly size?: number };

function validOp(op: unknown, root: string): op is WireOp {
  const o = op as Partial<WireOp> | null;
  if (o === null || typeof o !== "object" || (o.kind !== "write" && o.kind !== "remove" && o.kind !== "discard")) return false;
  const keys = ["kind", "folders", "name", "folder", "makeFolders", "expect", ...(o.kind === "write" ? ["size", "mode", "temp"] : [])];
  if (!onlyKeys(o, keys)) return false;
  if (!Array.isArray(o.folders) || !o.folders.every(plain) || !plain(o.name) || typeof o.makeFolders !== "boolean") return false;
  if (o.folder !== join(root, ...o.folders)) return false;
  if (o.expect !== null && !(typeof o.expect === "string" && /^[0-9a-f]{64}$/.test(o.expect))) return false;
  if (o.kind === "remove") return o.expect !== null;
  if (o.kind === "discard") return o.expect === null && tempName(o.name);
  return Number.isSafeInteger(o.size) && o.size! >= 0 && (o.mode === undefined || (Number.isInteger(o.mode) && o.mode >= 0 && o.mode <= 0o7777))
    && (o.temp === undefined || tempName(o.temp));
}

/** The job, or null when it is not exactly one this helper accepts (unknown fields refuse; a hook needs `allowHook`). */
export function parsePinnedJob(input: Buffer, allowHook = false): PinnedJob | null {
  const end = input.indexOf(10);
  if (end < 0) return null;
  let job: Partial<PinnedJob> & { ops?: unknown };
  try { job = JSON.parse(input.subarray(0, end).toString("utf8")) as typeof job; } catch { return null; }
  if (job === null || typeof job !== "object" || !onlyKeys(job, ["id", "root", "ops", ...(allowHook ? ["hook"] : [])])) return null;
  if (typeof job.id !== "string" || !/^[0-9a-f-]{36}$/.test(job.id) || (job.hook !== undefined && typeof job.hook !== "string")) return null;
  const root = job.root;
  if (root === null || typeof root !== "object" || !onlyKeys(root, ["path", "dev", "ino"]) || typeof root.path !== "string" || !digits(root.dev) || !digits(root.ino)) return null;
  if (!Array.isArray(job.ops) || job.ops.length === 0 || !job.ops.every((op) => validOp(op, root.path))) return null;
  let offset = end + 1;
  const ops: PinnedOp[] = [];
  for (const { size, ...op } of job.ops as WireOp[]) {
    if (size === undefined) { ops.push(op); continue; }
    if (offset + size > input.length) return null;
    ops.push({ ...op, data: input.subarray(offset, offset + size) });
    offset += size;
  }
  if (offset !== input.length) return null;
  return { id: job.id, root, ops, ...(job.hook === undefined ? {} : { hook: job.hook }) };
}

/** The check right before the system call: the folder held is the one at the planned place, the file holds the planned bytes. */
function checkPlanned(op: PinnedOp): void {
  const held = statSync(".", { bigint: true });
  const there = lstatSync(op.folder, { bigint: true, throwIfNoEntry: false });
  if (there === undefined || !there.isDirectory() || there.dev !== held.dev || there.ino !== held.ino) throw coded("ERR_AMC_PIN_MOVED", "the folder moved");
  if (op.expect === null) {
    if (lstatSync(`./${op.name}`, { throwIfNoEntry: false }) !== undefined) throw coded("ERR_AMC_CHANGED", "the file appeared");
    return;
  }
  let now: Buffer;
  try { now = readRegularFile(`./${op.name}`); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ERR_AMC_NON_REGULAR_FILE") throw error;
    throw coded("ERR_AMC_CHANGED", "the file changed");
  }
  if (sha256(now) !== op.expect) throw coded("ERR_AMC_CHANGED", "the file changed");
}

function classify(id: string, at: number, phase: "enter" | "check" | "act", error: unknown): PinnedLine {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === "ERR_AMC_PIN_REFUSED") return { ok: false, at, code: "refused", id };
  if (code === "ERR_AMC_NON_REGULAR_FILE") return { ok: false, at, code: "not-regular", id };
  if (phase === "enter" || code === "ERR_AMC_PIN_MOVED") return { ok: false, at, code: "moved", id };
  if (phase === "check" || code === "EEXIST" || code === "ENOENT" || code === "ERR_AMC_TEMP_CHANGED") return { ok: false, at, code: "changed", id };
  return { ok: false, at, code: "system", errno: typeof code === "string" && /^E[A-Z]+$/.test(code) ? code : "EUNKNOWN", id };
}

/**
 * Run a job in this process, which must be a throwaway one: it changes the working folder and leaves it changed.
 * `emit` gets each line as it happens; `hook` runs at each named point between a check and its system call.
 */
export function runPinnedJob(job: PinnedJob, emit: (line: PinnedLine) => void, hook: (point: string) => void = () => undefined): void {
  const identity = { dev: BigInt(job.root.dev), ino: BigInt(job.root.ino) };
  const start = statSync(".", { bigint: true });
  if (start.dev !== identity.dev || start.ino !== identity.ino) { emit({ ok: false, at: 0, code: "moved", id: job.id }); return; }
  for (const [at, op] of job.ops.entries()) {
    let phase: "enter" | "check" | "act" = "enter";
    const beforeCommit = (): void => { hook(`${at}:check`); phase = "check"; checkPlanned(op); phase = "act"; hook(`${at}:commit`); };
    try {
      withPinnedDirectory(job.root.path, op.folders, op.makeFolders, (dir) => {
        phase = "act";
        if (op.kind === "remove") { dir.remove(op.name, beforeCommit); return; }
        if (op.kind === "discard") {
          if (lstatSync(`./${op.name}`, { throwIfNoEntry: false })?.isFile() === true) dir.remove(op.name, () => hook(`${at}:commit`));
          return;
        }
        dir.write(op.name, op.data ?? Buffer.alloc(0), { createOnly: op.expect === null, ...(op.mode === undefined ? {} : { mode: op.mode }),
          ...(op.temp === undefined ? {} : { temporary: op.temp }), beforeStage: () => hook(`${at}:stage`), beforeCommit });
      }, { rootIdentity: identity, restore: false, beforeStep: (step, folder) => hook(`${at}:${step}:${folder}`) });
    } catch (error) { emit(classify(job.id, at, phase, error)); return; }
    emit({ done: at });
  }
  emit({ ok: true, id: job.id });
}

/** The child: one job on stdin, one line per landed change and a final line on stdout, written synchronously. */
function main(): void {
  const emit = (line: PinnedLine): void => { writeSync(1, `${JSON.stringify(line)}\n`); };
  if (process.platform === "win32") { emit({ ok: false, at: 0, code: "refused", id: "" }); return; }
  const input = readFileSync(0);
  const job = parsePinnedJob(input, process.argv[3] === TEST_HOOK_FLAG);
  if (job === null) {
    // Name the job when its header names one, so the parent can tell this refusal is for its job.
    const id = /"id":"([0-9a-f-]{36})"/.exec(input.subarray(0, Math.max(0, input.indexOf(10))).toString("utf8"))?.[1] ?? "";
    emit({ ok: false, at: 0, code: "invalid", id });
    return;
  }
  const hook = job.hook;
  runPinnedJob(job, emit, hook === undefined ? undefined : (point) => {
    const ran = spawnSync(process.execPath, [hook, point], { stdio: "ignore", env: {} });
    if (ran.status !== 0) throw new Error("the test hook failed");
  });
}

const HERE = fileURLToPath(import.meta.url);
/** The helper runs only when started with its entry flag; the realpath comparison keeps a stray flag elsewhere inert. */
function startedAsHelper(): boolean {
  if (process.argv[2] !== ENTRY_FLAG || process.argv[1] === undefined) return false;
  try { return realpathSync(process.argv[1]) === realpathSync(HERE); } catch { return false; }
}
if (startedAsHelper()) main();

/** A test seam (production passes nothing): the hook, a shorter timeout, another child command or Node, the platform. */
export interface PinnedRunOptions {
  readonly hook?: string; readonly timeoutMs?: number; readonly args?: readonly string[]; readonly node?: string; readonly platform?: NodeJS.Platform;
}

/** How a job ended: how many changes landed (in order), and why the next one did not. `unknown`: it may have landed. */
export type PinnedOutcome =
  | { readonly landed: number; readonly failure: null }
  | { readonly landed: number; readonly failure: { readonly code: PinnedFailure; readonly errno?: string } }
  | { readonly landed: number; readonly failure: { readonly unknown: string } }
  | { readonly landed: 0; readonly failure: { readonly notStarted: string } };

/** The write's own limit when the caller gives none; commitPlanned passes its share of the call's budget. */
const DEFAULT_TIMEOUT_MS = 6_000;

/** Read the child's lines: done lines in order, then exactly one final line, nothing else. */
function readLines(stdout: string, ops: number, id: string): { landed: number; final: Exclude<PinnedLine, { readonly done: number }> | null; garbled: boolean } {
  let landed = 0;
  let final: Exclude<PinnedLine, { readonly done: number }> | null = null;
  for (const text of stdout.split("\n").filter((line) => line !== "")) {
    let line: Partial<{ done: unknown; ok: unknown; at: unknown; code: unknown; errno: unknown; id: unknown }>;
    try { line = JSON.parse(text) as typeof line; } catch { return { landed, final: null, garbled: true }; }
    if (final !== null || line === null || typeof line !== "object") return { landed, final: null, garbled: true };
    if (line.done === landed && landed < ops) { landed++; continue; }
    if (line.ok === true && landed === ops && line.id === id) { final = { ok: true, id }; continue; }
    if (line.ok === false && line.at === landed && landed < ops && line.id === id && PINNED_FAILURES.includes(line.code as PinnedFailure)
      && (line.errno === undefined || (typeof line.errno === "string" && /^E[A-Z]+$/.test(line.errno)))) {
      final = { ok: false, at: landed, code: line.code as PinnedFailure, ...(typeof line.errno === "string" ? { errno: line.errno } : {}), id };
      continue;
    }
    return { landed, final: null, garbled: true };
  }
  return { landed, final, garbled: false };
}

/**
 * In the parent: run one job in a fresh child and wait for it. The bytes go over stdin only, never in argv or the
 * environment. Anything but a clean exit with a well-formed answer is an unknown outcome for the change in progress.
 */
export function runPinnedHelper(job: PinnedJob, options: PinnedRunOptions = {}): PinnedOutcome {
  const input = encodePinnedJob(options.hook === undefined ? job : { ...job, hook: options.hook });
  const out = spawnSync(options.node ?? process.execPath, [...(options.args ?? pinnedHelperArgs(options.hook !== undefined))], { cwd: job.root.path, input,
    env: {}, encoding: "utf8", timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS, killSignal: "SIGKILL", maxBuffer: 1024 * 1024,
    stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  const error = out.error as NodeJS.ErrnoException | undefined;
  // Never started (no process: ENOENT, EACCES, EAGAIN for the Node program): nothing ran, a definite failure.
  if (error !== undefined && !out.pid) return { landed: 0, failure: { notStarted: typeof error.code === "string" && /^E[A-Z]+$/.test(error.code) ? error.code : "EUNKNOWN" } };
  const { landed, final, garbled } = readLines(String(out.stdout ?? ""), job.ops.length, job.id);
  const unknown = (why: string): PinnedOutcome => ({ landed, failure: { unknown: why } });
  if (error?.code === "ETIMEDOUT") return unknown("did not finish in time and was stopped");
  if (error !== undefined) return unknown("stopped before it answered");
  if (out.signal !== null) return unknown(`was stopped (${out.signal})`);
  if (out.status !== 0) return unknown(`ended with exit status ${out.status}`);
  if (garbled || final === null) return unknown("gave an answer AMC could not read");
  if (final.ok === true) return { landed, failure: null };
  return { landed, failure: { code: final.code, ...(final.errno === undefined ? {} : { errno: final.errno }) } };
}

/**
 * How to start the child. Built, it is this file. Loaded from the TypeScript sources (only the test runner does that),
 * the child runs the same sources through the repository's tsx loader, so what the tests exercise is the current code.
 */
function pinnedHelperArgs(testHook: boolean): readonly string[] {
  const entry = [HERE, ENTRY_FLAG, ...(testHook ? [TEST_HOOK_FLAG] : [])];
  if (!HERE.endsWith(".ts")) return entry;
  return ["--import", pathToFileURL(join(dirname(HERE), "..", "..", "..", "node_modules", "tsx", "dist", "loader.mjs")).href, ...entry];
}
