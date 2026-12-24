import type { ForkOptions } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test, vi } from "vitest";
import { handleExampleRoute } from "../../src/studio/exampleRuns.js";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";
import { callRoute } from "../helpers/routeCall.js";

// The built worker runs AMC itself. This one answers as the plan says, so that a step can fail on purpose.
const worker = vi.hoisted(() => ({ file: "", pid: 0, plan: {} as Record<string, "stopped" | "failed" | "gone" | "locked" | "link" | "shared"> }));
vi.mock("node:child_process", async load => {
  const real = await load<typeof import("node:child_process")>();
  return { ...real, fork: (_file: URL, _args: string[], options: ForkOptions) => {
    const child = real.fork(worker.file, [JSON.stringify(worker.plan)], options);
    worker.pid = child.pid!;
    return child;
  } };
});
const locks = new URL("../../dist/lifecycle/controlFileLock.js", import.meta.url).href;
const script = `import { linkSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { acquireControlFileLock } from "${locks}";
const plan = JSON.parse(process.argv[2]);
process.on("message", ({ action }) => {
  mkdirSync("clinic", { recursive: true });
  writeFileSync("clinic/" + action + ".txt", "Made-up data. No AI ran.");
  if (plan[action] === "gone") process.exit(1);
  if (plan[action] === "locked") acquireControlFileLock({ root: "clinic", name: "amc-open", queueInRoot: true });
  if (plan[action] === "link") symlinkSync("../..", "clinic/link");
  if (plan[action] === "shared") linkSync("clinic/start.txt", "../../shared.txt");
  process.send(plan[action] === "stopped" ? { state: "stopped", taskId: "session", killId: "stop",
    incidentId: "incident", reason: "Check the time." } : { state: "failed" });
});`;

const LOADED_MS = 60_000, BUILT_MS = 180_000;
const prefix = "/api/v1/a4/examples";
const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function clinic(plan: typeof worker.plan) {
  clearAgentMarkersForTest();
  const home = realpathSync(mkdtempSync(join(tmpdir(), "clinic-failure-")));
  homes.push(home);
  vi.stubEnv("AMC_HOME", home);
  vi.stubEnv("AMC_A4_PREVIEW", "1");
  Object.assign(worker, { file: join(home, "worker.mjs"), plan });
  writeFileSync(worker.file, script);
  const nativeCsrfToken = randomUUID();
  const request = (method: string, url: string, body?: object, userId = "owner") => callRoute((path, verb, req, res) => {
    // A direct Studio session on a synthetic loopback socket. No listener.
    Object.assign(req, { socket: { localPort: 0, localAddress: "127.0.0.1", remoteAddress: "127.0.0.1" } });
    req.headers = { host: "localhost:0", origin: "http://localhost:0" };
    const auth = { userId, username: userId, isAdmin: false, agentId: null, roles: new Set(["OWNER"]),
      sessionAuthSource: "LOCAL_USER" as const, nativeCsrfToken };
    return handleExampleRoute(path, verb, req, res, { workspace: home, revalidateAuthority: () => true, nativeTasks: {
      currentAuth: () => auth, principalId: "session:LOCAL_USER:" + userId, nativeCsrfToken, demo: false, executionAllowed: () => true } as never });
  }, home, method, url, body);
  const start = (clientRequestId: string) => request("POST", prefix, { starterId: "north-clinic", clientRequestId });
  const examples = () => readdirSync(join(home, "examples"));
  return { home, request, start, examples };
}
const resume = { expectedRevision: 1, clientRequestId: randomUUID(), reason: "Checked the time." };
const unfinished = { status: 503, json: { code: "EXAMPLE_UNAVAILABLE" } }, changed = { status: 409, json: { code: "EXAMPLE_CHANGED" } };

test.each(["failed", "gone", "locked"] as const)("a start that ends as %s can be opened again as failed, and its owner removes what it left", async end => {
  const { home, request, start, examples } = clinic({ start: end });
  const key = randomUUID();
  expect(await start(key)).toMatchObject(unfinished);
  const [id] = examples(), run = prefix + "/" + id, root = join(home, "examples", id!);
  expect(existsSync(join(root, "manifest.json"))).toBe(false);

  const again = await start(key);
  expect(again, again.body).toMatchObject({ status: 200, json: { data: { id, state: "failed", revision: 1, example: true, taskId: "", approvalRequestId: null } } });
  expect(examples()).toEqual([id]);
  expect((await request("GET", run)).json?.data).toEqual(again.json?.data);
  // A lock of AMC is one file under two names. The program that held it has ended, so one name is left.
  expect(readdirSync(join(root, "clinic")).filter(name => name.startsWith(".amc-open"))).toHaveLength(end === "locked" ? 1 : 0);
  expect(await request("GET", run + "/file")).toMatchObject({ status: 409, json: { code: "NOT_SEALED" } });
  expect(await request("POST", run + "/continue", resume)).toMatchObject(changed);

  const remove = (expectedRevision = 1, userId?: string) => request("DELETE", run, { expectedRevision }, userId);
  expect(await remove(1, "someone-else")).toMatchObject({ status: 403, json: { code: "EXAMPLE_PRIVATE" } });
  expect(await remove(2)).toMatchObject(changed);
  // Neither a new file nor a list of files that somebody else wrote belongs to the example.
  for (const name of ["note.txt", "manifest.json"]) {
    const mine = join(root, name);
    writeFileSync(mine, "keep");
    expect(await remove()).toMatchObject(changed);
    expect(readFileSync(mine, "utf8")).toBe("keep");
    expect(existsSync(join(root, "clinic", "start.txt"))).toBe(true);
    unlinkSync(mine);
  }
  expect((await remove()).json?.data).toEqual({ removed: true });
  expect(examples()).toEqual([]);
  expect(await request("GET", run)).toMatchObject({ status: 404, json: { code: "EXAMPLE_MISSING" } });
}, LOADED_MS);

test("an example whose later step fails keeps its number, can be removed, and leaves room for a new one", async () => {
  const { home, request, start, examples } = clinic({ start: "stopped", continue: "failed" });
  const first = await start(randomUUID());
  expect(first, first.body).toMatchObject({ status: 201, json: { data: { state: "stopped", revision: 1 } } });
  const { id, taskId, killId } = first.json!.data as Record<string, string>, run = prefix + "/" + id;
  expect(await request("POST", run + "/continue", resume)).toMatchObject(unfinished);
  expect(await request("GET", run)).toMatchObject({ status: 200, json: { data: { state: "failed", revision: 1, taskId, killId } } });

  const list = join(home, "examples", id!, "manifest.json"), signed = readFileSync(list);
  writeFileSync(list, "{}");
  expect(await request("DELETE", run, { expectedRevision: 1 })).toMatchObject(changed);
  writeFileSync(list, signed);
  expect((await start(randomUUID())).status).toBe(201);
  expect((await request("DELETE", run, { expectedRevision: 1 })).json?.data).toEqual({ removed: true });
  expect(examples()).toHaveLength(1);
  expect(examples()).not.toContain(id);
}, LOADED_MS);

test.each(["link", "shared"] as const)("an example with a %s to something outside its folder is never removed", async end => {
  const { home, request, start, examples } = clinic({ start: end });
  const key = randomUUID();
  expect(await start(key)).toMatchObject(unfinished);
  const [id] = examples(), run = prefix + "/" + id;
  expect(await start(key)).toMatchObject(unfinished);
  expect(await request("DELETE", run, { expectedRevision: 1 })).toMatchObject(unfinished);
  expect(lstatSync(join(home, "examples", id!, "clinic", "start.txt")).nlink).toBe(end === "shared" ? 2 : 1);
  expect(existsSync(join(home, "shared.txt"))).toBe(end === "shared");
  expect(existsSync(worker.file)).toBe(true);
}, LOADED_MS);

test("an example whose program ended while it waited is shown as failed and can be removed", async () => {
  const { request, start, examples } = clinic({ start: "stopped" });
  const key = randomUUID(), first = await start(key);
  const { id } = first.json!.data as Record<string, string>, run = prefix + "/" + id;
  process.kill(worker.pid);
  await expect.poll(async () => (await request("GET", run)).json?.data?.state, { timeout: 20_000 }).toBe("failed");
  expect(await start(key)).toMatchObject({ status: 200, json: { data: { id, state: "failed", revision: 1 } } });
  expect(await request("POST", run + "/continue", resume)).toMatchObject(unfinished);
  expect((await request("DELETE", run, { expectedRevision: 1 })).json?.data).toEqual({ removed: true });
  expect(examples()).toEqual([]);
}, LOADED_MS);

test("the built worker leaves a waiting example as AMC signed it when it is killed, so it can be removed", async () => {
  const { request, start, examples } = clinic({});
  worker.file = fileURLToPath(new URL("../../dist/studio/clinicWorker.js", import.meta.url));
  const first = await start(randomUUID());
  expect(first, first.body).toMatchObject({ status: 201 });
  const run = prefix + "/" + String(first.json!.data.id), waiting = await request("POST", run + "/continue", resume);
  expect(waiting.json?.data, waiting.body).toMatchObject({ state: "waiting", revision: 2 });
  process.kill(worker.pid, "SIGKILL");
  await expect.poll(async () => (await request("GET", run)).json?.data?.state, { timeout: 20_000 }).toBe("failed");
  expect((await request("DELETE", run, { expectedRevision: 2 })).json?.data).toEqual({ removed: true });
  expect(examples()).toEqual([]);
}, BUILT_MS);

test("an example that nobody answers can be removed after a file of somebody else kept AMC from signing its end", async () => {
  const { home, request, start, examples } = clinic({ start: "stopped" });
  // Only the ten-minute limit is held back. Every other timer runs as usual.
  const limits: (() => void)[] = [], timer = globalThis.setTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number, ...rest: unknown[]) => {
    if (ms !== 600_000) return Reflect.apply(timer, globalThis, [run, ms, ...rest]);
    limits.push(run);
    return timer(() => {}, 0);
  }) as typeof setTimeout);
  const { id } = (await start(randomUUID())).json!.data as { id: string }, run = prefix + "/" + id;
  const link = join(home, "examples", id, "link");
  symlinkSync(home, link);
  expect(limits).toHaveLength(1);
  limits[0]!();
  // While AMC ends the example every answer is 409. After that it cannot go on.
  await expect.poll(async () => (await request("POST", run + "/continue", resume)).status, { timeout: 20_000 }).toBe(503);
  const remove = () => request("DELETE", run, { expectedRevision: 1 });
  expect(await remove()).toMatchObject(changed);
  expect(existsSync(link)).toBe(true);
  unlinkSync(link);
  expect((await request("GET", run)).json?.data).toMatchObject({ state: "failed", revision: 1 });
  expect((await remove()).json?.data).toEqual({ removed: true });
  expect(examples()).toEqual([]);
}, LOADED_MS);
