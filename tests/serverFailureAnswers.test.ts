import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, expect, test, vi } from "vitest";
import { handleCanaryRoute } from "../src/api/canaryRouter.js";
import { handleComplianceRoute } from "../src/api/complianceRouter.js";
import { serveBenchRegistry } from "../src/bench/benchRegistryServer.js";
import { servePluginRegistry } from "../src/plugins/pluginRegistry.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { initHostDb } from "../src/workspaces/hostDb.js";
import { startWorkspaceRouter } from "../src/workspaces/workspaceRouter.js";
import { checkpointWorkspace, freshHome } from "./helpers/checkpointWorkspace.js";
import { callRoute } from "./helpers/routeCall.js";

/** A request that a server cannot fulfil gets an answer, its reason stands in the log, and the server goes on. */
const LOADED_MS = 120_000, stops: Array<() => Promise<unknown>> = [], roots: string[] = [];
const broken = vi.hoisted(() => ({ route: null as null | ((res: ServerResponse) => void | Promise<void>) }));
vi.mock("../src/studio/decisionReadRoutes.js", async (load) => {
  const actual = await load<typeof import("../src/studio/decisionReadRoutes.js")>();
  return { ...actual, handleDecisionReadRoute: async (...args: Parameters<typeof actual.handleDecisionReadRoute>) => {
    if (broken.route === null) return actual.handleDecisionReadRoute(...args);
    await broken.route(args[1]);
    throw new Error("the disk is full");
  } };
});
afterEach(async () => {
  broken.route = null;
  while (stops.length) await stops.pop()!();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function folder(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-server-answers-")));
  roots.push(root);
  return root;
}

test.each([["plugin", servePluginRegistry], ["bench", serveBenchRegistry]] as const)("the %s registry names a file that it may not read, and serves the next one", async (_kind, serve) => {
  freshHome(roots);
  const dir = folder(), file = join(dir, "index.json"), said = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  writeFileSync(file, "{}\n");
  const server = await serve({ dir, port: 0 });
  stops.push(server.close);
  const get = (method = "GET") => fetch(`http://127.0.0.1:${server.port}/index.json`, { method, headers: { connection: "close" }, signal: AbortSignal.timeout(10_000) });
  chmodSync(file, 0o000);
  for (const method of ["GET", "HEAD"]) {
    const refused = await get(method);
    expect([refused.status, await refused.text()], method).toEqual([500, method === "HEAD" ? "" : "This registry cannot read the file. Ask the person who runs it to check who may read it."]);
  }
  expect(said.mock.calls.map(([line]) => String(line)).join("")).toContain(`AMC cannot read ${file}: EACCES`);
  chmodSync(file, 0o600);
  const served = await get();
  expect([served.status, await served.text()]).toEqual([200, "{}\n"]);
}, LOADED_MS);

test("the workspace host answers 400 to an id that no workspace can have, and goes on", async () => {
  freshHome(roots);
  const hostDir = folder(), logged = vi.spyOn(console, "error").mockReturnValue(undefined);
  initHostDb(hostDir);
  const host = await startWorkspaceRouter({ hostDir, host: "127.0.0.1", port: 0 });
  stops.push(host.close);
  const ask = async (path: string) => {
    const answer = await fetch(`http://127.0.0.1:${host.port}${path}`, { headers: { connection: "close" }, signal: AbortSignal.timeout(10_000) });
    return [answer.status, await answer.text()];
  };
  for (const id of ["%E0%A4%A", "North_Team", "a"]) expect(await ask(`/w/${id}/`), id).toEqual([400, expect.stringContaining("That is not a workspace id.")]);
  expect(logged).not.toHaveBeenCalled();
  expect((await ask("/healthz"))[0]).toBe(200);
}, LOADED_MS);

test("Studio ends the connection of an answer that stops halfway, and keeps a finished answer", async () => {
  freshHome(roots);
  const logged = vi.spyOn(console, "error").mockReturnValue(undefined), workspace = checkpointWorkspace(roots);
  const studio = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: "server-answers-fixture" });
  stops.push(studio.close);
  const get = () => fetch(`${studio.url}/half`, { headers: { connection: "close" }, signal: AbortSignal.timeout(10_000) });
  let finish!: () => void;
  const received = new Promise<void>(resolve => { finish = resolve; });
  broken.route = (res) => { res.writeHead(200, { "content-type": "text/plain" }); res.write("the first half"); return received; };
  const partial = await get().finally(finish);
  expect(partial.status).toBe(200);
  await expect(partial.text()).rejects.toThrow("terminated");
  expect(logged).toHaveBeenCalledWith("[studio] %s %s ended early:", "GET", "/half", expect.objectContaining({ message: "the disk is full" }));
  logged.mockClear();
  broken.route = (res) => { res.writeHead(200, { "content-type": "text/plain" }); res.end("the whole answer"); };
  expect(await (await get()).text()).toBe("the whole answer");
  expect(logged).not.toHaveBeenCalled();
}, LOADED_MS);

test("a time span that AMC cannot read is refused with an example, and none is chosen in its place", async () => {
  freshHome(roots);
  const workspace = checkpointWorkspace(roots), start = (duration?: unknown) => callRoute(handleCanaryRoute, workspace, "POST", "/api/v1/canary/policy-mode/start", { packId: "baseline", duration });
  const report = (window: string) => callRoute(handleCanaryRoute, workspace, "GET", `/api/v1/canary/micro/report${window}`);
  for (const duration of ["next week", "7", "0d", "", 7]) expect(await start(duration), String(duration)).toMatchObject({ status: 400, json: { ok: false, error: expect.stringContaining("such as 7d, 12h, 30m or 45s") } });
  const lasts = async (duration?: string) => { const { status, json } = await start(duration); expect(status).toBe(201); return json!.data.expiresTs - json!.data.startedTs; };
  expect([await lasts(), await lasts("12h"), await lasts("45s")]).toEqual([604_800_000, 43_200_000, 45_000]);
  for (const window of ["today", "0", "1x"]) expect((await report(`?window=${window}`)).status, window).toBe(400);
  for (const window of ["", "?window=24", "?window=7d"]) expect((await report(window)).status, window).toBe(200);
}, LOADED_MS);

test.each([["policy/pack/apply", handleComplianceRoute], ["policy/debt/add", handleComplianceRoute], ["canary/policy-mode/start", handleCanaryRoute]] as const)("%s answers a body that is not JSON with 400", async (route, handler) => {
  freshHome(roots);
  const workspace = checkpointWorkspace(roots), url = `/api/v1/${route}`;
  const asJson = (handled: string, method: string, _req: IncomingMessage, res: ServerResponse, root: string) =>
    handler(handled, method, Object.assign(Readable.from([Buffer.from("{not json")]), { method, url, headers: {} }) as unknown as IncomingMessage, res, root);
  expect((await callRoute(asJson, workspace, "POST", url)).status).toBe(400);
}, LOADED_MS);
