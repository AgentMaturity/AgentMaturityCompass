import type { IncomingMessage, ServerResponse } from "node:http";
import { fork, type ChildProcess } from "node:child_process";
import { generateKeyPairSync, randomUUID, sign, verify } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, realpathSync, rmdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { apiError, apiSuccess } from "../api/apiHelpers.js";
import { bodyJsonSchema, type NativeTaskApiContext } from "../api/nativeTasksRouter.js";
import { stopReason } from "../api/stopInput.js";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { NativeTaskServiceError } from "./nativeTaskTypes.js";
import { ensureContainedDir, readContained, removeContained, writeContained } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { directChatPerson } from "./chatDraft.js";

const start = z.strictObject({ starterId: z.literal("north-clinic"), clientRequestId: z.string().uuid() });
const remove = z.strictObject({ expectedRevision: z.number().int().positive() });
const resume = remove.extend({ clientRequestId: z.string().uuid(), reason: stopReason });
const vote = z.strictObject({ expectedRequestDigestSha256: z.string().regex(/^[a-f0-9]{64}$/), reason: stopReason,
  decision: z.enum(["APPROVE_EXECUTE", "APPROVE_SIMULATE", "DENY"]) });
type Person = { id: string; name: string };
export type ClinicCommand = { action: "start"; id: string; actor: Person } | { action: "continue"; reason: string }
  | ({ action: "decide" } & z.infer<typeof vote>);
export interface ClinicResult {
  state: "stopped" | "waiting" | "refused" | "sealed" | "failed";
  taskId: string; killId: string; incidentId: string; reason: string;
  approvalRequestId?: string;
  view?: { requestDigestSha256: string; path: string; before: null; after: string };
  download?: string; sha256?: string; checkCode?: string;
}

const message = "Made-up data. No AI ran.";
// A question here waits for fifteen minutes. An example that nobody answers ends before that, so that it can be removed or started again.
const UNANSWERED_MS = 10 * 60_000;
const open = (result?: ClinicResult): boolean => result?.state === "stopped" || result?.state === "waiting";
const prefix = "/api/v1/a4/examples";
const runs = new Map<string, Run>();
let signing: ReturnType<typeof exampleKey> | undefined;
const exampleKey = () => generateKeyPairSync("ed25519");

interface Run {
  id: string; root: string; workspace: string; actor: Person; clientRequestId: string;
  child: ChildProcess; busy: boolean; revision: number; result?: ClinicResult;
  signature?: string; continued?: string; unanswered?: NodeJS.Timeout;
  /** The step that runs now, or the last one. */
  step?: Promise<void>;
  /** What a failed step left in the folder. The signed list may be older than that, or missing. */
  left?: string;
}

function launch(id: string, workspace: string, actor: Person, clientRequestId: string): Run {
  const home = realpathSync(resolveAmcHome());
  const root = join(ensureContainedDir(home, "examples"), id);
  mkdirSync(root, { mode: 0o700 });
  const child = fork(new URL("../../dist/studio/clinicWorker.js", import.meta.url), [], {
    cwd: root, execArgv: [], stdio: ["ignore", "ignore", "ignore", "ipc"],
    env: { HOME: root, USERPROFILE: root, TMPDIR: root, TEMP: root, TMP: root,
      AMC_HOME: join(root, "amc"), AMC_CREDENTIALS_FILE: join(root, "credentials.yaml"), AMC_NO_AUTO_REBUILD: "1" }
  });
  child.on("error", () => { /* ask observes failures during transitions. */ });
  child.unref();
  child.channel?.unref();
  const run = { id, root, workspace, actor, clientRequestId, child, busy: false, revision: 0 };
  runs.set(id, run);
  return run;
}

function ask(run: Run, command: ClinicCommand): Promise<ClinicResult> {
  return new Promise((resolve, reject) => {
    const worker = run.child;
    const timer = setTimeout(failed, 60_000);
    function finish(): void {
      clearTimeout(timer);
      worker.off("exit", failed).off("error", failed).off("message", done);
    }
    function failed(): void { finish(); reject(new Error("Clinic worker stopped.")); }
    function done(reply: ClinicResult): void {
      if (reply.state === "failed") return failed();
      finish();
      resolve(reply);
    }
    worker.once("exit", failed).once("error", failed).once("message", done);
    worker.send(command, error => { if (error) failed(); });
  });
}

async function stopWorker(run: Run): Promise<void> {
  const worker = run.child;
  if (worker.exitCode === null && worker.signalCode === null) await new Promise<void>(resolve => {
    worker.once("exit", () => resolve());
    worker.kill();
  });
  releaseLocks(ownFolder(run));
}

/**
 * A worker that ends in the middle can leave a lock it held: one file under two names, and AMC removes no file that has a
 * second name. One of the names stays. A file that has a name outside the folder keeps them all, and with it the example.
 */
function releaseLocks(root: string): void {
  const linked = new Map<string, { links: number; names: string[] }>();
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const name = join(entry.parentPath, entry.name), { dev, ino, nlink } = lstatSync(name);
    if (nlink > 1) linked.set(`${dev}:${ino}`, { links: nlink, names: [...linked.get(`${dev}:${ino}`)?.names ?? [], name] });
  }
  for (const { links, names } of linked.values()) if (names.length === links) for (const name of names.slice(1)) unlinkSync(name);
}

function ownFolder(run: Run): string {
  const root = run.root, uid = process.getuid?.();
  if (realpathSync(root) !== root || root !== join(realpathSync(resolveAmcHome()), "examples", run.id)) throw new Error("Folder changed");
  if (uid !== undefined && lstatSync(root).uid !== uid) throw new Error("Owner changed");
  return root;
}

// The signing key and the trusted owner binding live in Studio, outside the disposable tree.
function snapshot(run: Run, whole = false): { path: string; sha256: string | null }[] {
  const files: { path: string; sha256: string | null }[] = [];
  const root = ownFolder(run), uid = process.getuid?.();
  function walk(dir: string): void {
    for (const name of readdirSync(join(root, dir)).sort()) {
      if (!whole && !dir && name === "manifest.json") continue;
      const path = dir ? dir + "/" + name : name, info = lstatSync(join(root, path));
      if ((uid !== undefined && info.uid !== uid) || info.isSymbolicLink() || (!info.isDirectory() && (!info.isFile() || info.nlink !== 1))) throw new Error("Unexpected member");
      if (info.isDirectory()) { files.push({ path, sha256: null }); walk(path); }
      else files.push({ path, sha256: sha256Hex(readContained(root, path, 64 * 1024 * 1024)) });
    }
  }
  walk("");
  return files;
}

function manifest(run: Run, files: ReturnType<typeof snapshot>): Buffer {
  return Buffer.from(JSON.stringify({ v: 1, id: run.id, ownerId: run.actor.id, starterId: "north-clinic", stationId: "north-clinic",
    revision: run.revision, state: run.result?.state, example: true, message, files }));
}

function remember(run: Run): void {
  const bytes = manifest(run, snapshot(run));
  signing ??= exampleKey();
  const signature = sign(null, bytes, signing.privateKey).toString("base64");
  writeContained(run.root, "manifest.json", Buffer.from(JSON.stringify({ manifest: JSON.parse(bytes.toString()), signature })),
    0o600, run.signature ? "replace" : "create");
  run.signature = signature;
}

function checked(run: Run): ReturnType<typeof snapshot> {
  if (run.left !== undefined) {
    const all = snapshot(run, true);
    if (JSON.stringify(all) !== run.left) throw new Error("Example changed");
    return all;
  }
  const files = snapshot(run), bytes = manifest(run, files);
  const saved = JSON.parse(readContained(run.root, "manifest.json", 1024 * 1024).toString());
  if (!signing || !run.signature || saved.signature !== run.signature || JSON.stringify(saved.manifest) !== bytes.toString()
      || !verify(null, bytes, signing.publicKey, Buffer.from(run.signature, "base64"))) throw new Error("Example changed");
  return files;
}

async function removeRun(run: Run): Promise<void> {
  checked(run);
  await stopWorker(run);
  const members = checked(run);
  // Never recursively delete an unlisted member, even if one appears after the final check.
  for (const entry of members.reverse()) {
    if (entry.sha256 === null) rmdirSync(join(run.root, entry.path));
    else removeContained(run.root, entry.path);
  }
  removeContained(run.root, "manifest.json");
  rmdirSync(run.root);
  runs.delete(run.id);
}

async function endUnanswered(run: Run): Promise<void> {
  const { result, revision } = run;
  if (run.busy || !result || !open(result)) return;
  run.busy = true;
  try {
    await stopWorker(run);
    run.result = { ...result, state: "refused" };
    run.revision++;
    remember(run);
  } catch {
    // The list that AMC signed last still says what belongs to the example.
    run.result = result;
    run.revision = revision;
  } finally { run.busy = false; }
}

function advance(run: Run, command: ClinicCommand): Promise<void> {
  run.step = takeStep(run, command);
  return run.step;
}

async function takeStep(run: Run, command: ClinicCommand): Promise<void> {
  const { result, revision } = run;
  run.busy = true;
  clearTimeout(run.unanswered);
  try {
    run.result = await ask(run, command);
    if (open(run.result)) run.unanswered = setTimeout(() => void endUnanswered(run), UNANSWERED_MS).unref();
    else await stopWorker(run);
    run.revision++;
    remember(run);
  } catch (error) {
    run.result = undefined;
    await stopWorker(run);
    // The worker has ended, so this is all that the step left. A removal takes these files and no other.
    run.left = JSON.stringify(snapshot(run, true));
    run.result = { taskId: "", killId: "", incidentId: "", reason: "AMC could not finish the example.", ...result, state: "failed" };
    run.revision = revision || 1;
    throw error;
  } finally { run.busy = false; }
}

/** An example that waits for an answer cannot go on once its worker has ended. */
const ended = (run: Run): boolean => !run.child.connected && open(run.result);

function show(run: Run): object {
  const { taskId, approvalRequestId, killId, incidentId, reason, checkCode } = run.result!;
  const state = ended(run) ? "failed" : run.result!.state;
  return { id: run.id, revision: run.revision, example: true, message, state, taskId,
    approvalRequestId: approvalRequestId ?? null, killId, incidentId, reason, ...(checkCode && { checkCode }) };
}

function endpoint(pathname: string, method: string) {
  if (method === "POST" && pathname === prefix) return "start";
  if (method === "GET" && /^\/api\/v1\/a4\/examples\/[^/]+$/.test(pathname)) return "progress";
  if (method === "DELETE" && /^\/api\/v1\/a4\/examples\/[^/]+$/.test(pathname)) return "remove";
  if (method === "GET" && /^\/api\/v1\/a4\/examples\/[^/]+\/file$/.test(pathname)) return "file";
  if (method === "POST" && /^\/api\/v1\/a4\/examples\/[^/]+\/continue$/.test(pathname)) return "continue";
  if (method === "GET" && /^\/api\/v1\/a4\/examples\/[^/]+\/approvals\/requests\/[^/]+\/view$/.test(pathname)) return "view";
  if (method === "POST" && /^\/api\/v1\/a4\/examples\/[^/]+\/approvals\/requests\/[^/]+\/decide$/.test(pathname)) return "decide";
  return null;
}

export async function handleExampleRoute(pathname: string, method: string, req: IncomingMessage, res: ServerResponse,
  context: { workspace: string; nativeTasks?: NativeTaskApiContext; revalidateAuthority?: () => boolean }): Promise<boolean> {
  res.setHeader("cache-control", "no-store");
  const refuse = (status: number, code: string, text: string): true => { apiError(res, status, text, code); return true; };
  const changed = () => refuse(409, "EXAMPLE_CHANGED", "It changed while you were reading. Open it again.");
  const absent = () => refuse(404, "EXAMPLE_MISSING", "AMC could not find this example.");
  const denied = () => refuse(403, "EXAMPLE_PRIVATE", "Sign in as the owner who started this example on this computer.");
  const unavailable = () => refuse(503, "EXAMPLE_UNAVAILABLE", "AMC could not finish the example. Check the example folder.");
  const invalid = () => refuse(400, "INPUT_INVALID", "Open the example and check what you entered.");
  const native = context.nativeTasks, auth = native?.currentAuth?.();
  if (!native || !auth?.roles.has("OWNER") || !auth.userId || !auth.username || !directChatPerson(req, native)
    || auth.thisComputer || !native.executionAllowed()) return denied();
  if (process.env.AMC_A4_PREVIEW === "0") return refuse(404, "A4_PREVIEW_DISABLED", "This preview is turned off.");
  const actor = { id: auth.userId, name: auth.username };
  const action = endpoint(pathname, method);
  if (!action) return absent();
  const [, id, , , approvalId] = pathname.slice(prefix.length).split("/");
  if (req.url?.includes("?")) return invalid();
  try {
    if (action === "start") {
      const body = await bodyJsonSchema(req, start);
      if (context.revalidateAuthority?.() !== true) return true;
      // One example for each person at a time. Whoever comes back, or opens another window, goes on with the one that waits.
      const mine = [...runs.values()].filter(r => r.workspace === context.workspace && r.actor.id === actor.id);
      const existing = mine.find(r => r.clientRequestId === body.clientRequestId) ?? mine.find(r => r.child.connected);
      // Nothing may wait between this look and `launch`, or a double press starts two.
      if (existing?.step) await existing.step.catch(() => { /* its result says so below */ });
      if (existing?.busy) return changed();
      if (existing) {
        if (!existing.result) return unavailable();
        try { checked(existing); } catch { return changed(); }
      }
      const run = existing ?? launch(randomUUID(), context.workspace, actor, body.clientRequestId);
      if (!existing) await advance(run, { action: "start", actor, id: run.id });
      if (context.revalidateAuthority?.() === true) apiSuccess(res, show(run), existing ? 200 : 201);
      return true;
    }
    const run = id && runs.get(id);
    if (!run || run.workspace !== context.workspace) return absent();
    if (run.actor.id !== actor.id) return denied();
    const result = run.result;
    if (run.busy) return changed();
    if (!result || (method === "POST" && ended(run))) return unavailable();
    if (approvalId && approvalId !== result.approvalRequestId) return absent();
    if (method === "GET") {
      try { checked(run); } catch { return changed(); }
      if (action === "progress") apiSuccess(res, show(run));
      else if (action === "view" && result.view) apiSuccess(res, { ...show(run), ...result.view });
      else if (action === "file") {
        if (result.state !== "sealed" || !result.download) return refuse(409, "NOT_SEALED", "The example has no sealed file yet.");
        const bytes = readContained(run.root, result.download, 64 * 1024 * 1024);
        if (sha256Hex(bytes) !== result.sha256) return changed();
        res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": 'attachment; filename="north-clinic.amcaudit"' });
        res.end(bytes);
      } else return absent();
      return true;
    }
    const schema = action === "remove" ? remove : action === "continue" ? resume : vote;
    const input = await bodyJsonSchema(req, schema);
    if (context.revalidateAuthority?.() !== true) return true;
    if (run.busy || run.result !== result) return changed();
    try { checked(run); } catch { return changed(); }
    if (method === "DELETE") {
      if (!("expectedRevision" in input) || input.expectedRevision !== run.revision) return changed();
      run.busy = true;
      try { await removeRun(run); } catch { run.busy = false; return changed(); }
      apiSuccess(res, { removed: true });
      return true;
    }
    if (action === "continue") {
      const body = resume.parse(input), key = sha256Hex(JSON.stringify(body));
      if (run.continued !== key) {
        if (body.expectedRevision !== run.revision || result.state !== "stopped") return changed();
        await advance(run, { action: "continue", reason: body.reason });
        run.continued = key;
      }
    } else {
      const decision = vote.parse(input);
      if (result.state !== "waiting" || result.view?.requestDigestSha256 !== decision.expectedRequestDigestSha256) return changed();
      await advance(run, { action: "decide", ...decision });
    }
    if (context.revalidateAuthority?.() === true) apiSuccess(res, show(run));
    return true;
  } catch (error) {
    return error instanceof z.ZodError || error instanceof NativeTaskServiceError ? invalid() : unavailable();
  }
}
