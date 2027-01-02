import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { handleExampleRoute } from "../../src/studio/exampleRuns.js";
import { a4Workspace, serviceFor } from "../a4/a4Harness.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";
import { callRoute } from "../helpers/routeCall.js";

const LOADED_MS = 180_000;
const prefix = "/api/v1/a4/examples";
const homes: string[] = [];
afterEach(() => {
  cleanupGovernanceFixtures(); // locks the vault first
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function clinic() {
  clearAgentMarkersForTest();
  const { workspace, owner, alice } = a4Workspace();
  const home = realpathSync(mkdtempSync(join(tmpdir(), "clinic-home-")));
  homes.push(home);
  vi.stubEnv("AMC_HOME", home);
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(home, "credentials.yaml"));
  const service = serviceFor(workspace);
  const csrf = randomUUID();
  const authority = { valid: true };
  const request = (method: string, url: string, body?: object, userId = owner.userId, forwarded = false) =>
    callRoute((path, verb, req, res) => {
      // A direct Studio session on a synthetic loopback socket. No listener.
      Object.assign(req, { socket: { localPort: 0, localAddress: "127.0.0.1", remoteAddress: "127.0.0.1" } });
      req.headers = { host: "localhost:0", origin: "http://localhost:0", ...(forwarded && { forwarded: "for=localhost" }) };
      const auth = { userId, username: "fixture-owner", isAdmin: false, agentId: null, roles: new Set(["OWNER"]),
        sessionAuthSource: "LOCAL_USER" as const, nativeCsrfToken: csrf };
      return handleExampleRoute(path, verb, req, res, { workspace, revalidateAuthority: () => authority.valid, nativeTasks: {
        currentAuth: () => auth, principalId: "session:LOCAL_USER:" + userId, admissionActor: auth, service,
        nativeCsrfToken: csrf, demo: false, executionAllowed: () => true } });
    }, workspace, method, url, body);
  return { workspace, owner, alice, home, service, authority, request };
}

test("only the starting owner can approve the exact North Clinic letter and remove its unchanged folder", async () => {
  const { workspace, owner, alice, home, service, request } = clinic();
  const body = { starterId: "north-clinic", clientRequestId: randomUUID() };
  const start = () => request("POST", prefix, body);
  try {
    expect(await request("POST", prefix, body, owner.userId, true)).toMatchObject({ status: 403, json: { code: "EXAMPLE_PRIVATE" } });
    vi.stubEnv("AMC_A4_PREVIEW", "0");
    expect(await start()).toMatchObject({ status: 404, json: { code: "A4_PREVIEW_DISABLED" } });
    vi.stubEnv("AMC_A4_PREVIEW", "1");
    expect((await request("GET", prefix)).status).toBe(404);
    expect((await request("POST", prefix + "?extra=1", body)).status).toBe(400);
    expect((await request("POST", prefix, { ...body, extra: true })).status).toBe(400);
    const initial = await start();
    expect(initial.status, initial.json?.error).toBe(201);
    expect(initial.headers["cache-control"]).toBe("no-store");
    expect(initial.json?.data).toMatchObject({ revision: 1, state: "stopped", example: true, message: "Made-up data. No AI ran." });
    const id = String(initial.json?.data.id), run = prefix + "/" + id;
    const root = join(home, "examples", id), letter = join(root, "clinic", "letter.txt");
    expect(await start()).toMatchObject({ status: 200, json: { data: { id, revision: 1 } } });
    expect(await request("POST", prefix, { ...body, clientRequestId: randomUUID() })).toMatchObject({ status: 200, json: { data: { id, revision: 1, state: "stopped" } } });
    expect((await request("GET", run, undefined, alice.userId)).status).toBe(403);
    expect(await request("GET", run + "/file")).toMatchObject({ status: 409, json: { code: "NOT_SEALED" } });
    const resume = { expectedRevision: 1, clientRequestId: randomUUID(), reason: "Reviewed the appointment." };
    expect((await request("POST", run + "/continue", { ...resume, expectedRevision: 2 })).status).toBe(409);
    const next = () => request("POST", run + "/continue", resume);
    const waiting = await next();
    expect(waiting.json?.data).toMatchObject({ state: "waiting", revision: 2 });
    const approval = String(waiting.json?.data.approvalRequestId);
    expect((await next()).json?.data).toMatchObject({ approvalRequestId: approval, revision: 2 });
    const approvals = run + "/approvals/requests/";
    expect((await request("GET", approvals + "unknown/view")).status).toBe(404);
    const view = await request("GET", approvals + approval + "/view");
    expect(view.json?.data).toMatchObject({ path: "letter.txt", before: null, after: expect.stringContaining("North Clinic") });
    const decide = (expectedRequestDigestSha256: string) => request("POST", approvals + approval + "/decide",
      { decision: "APPROVE_EXECUTE", expectedRequestDigestSha256, reason: "Reviewed this letter." });
    expect(await decide("0".repeat(64))).toMatchObject({ status: 409, json: { code: "EXAMPLE_CHANGED" } });
    expect(existsSync(letter)).toBe(false);
    const digest = String(view.json?.data.requestDigestSha256);
    expect((await decide(digest)).json?.data).toMatchObject({ state: "sealed", revision: 3, checkCode: expect.any(String) });
    expect((await decide(digest)).status).toBe(409);
    expect(readFileSync(letter, "utf8")).toBe(view.json?.data.after);
    expect(existsSync(join(workspace, "letter.txt"))).toBe(false);
    const file = await request("GET", run + "/file");
    expect(file.status).toBe(200);
    expect(file.headers["content-disposition"]).toContain("north-clinic.amcaudit");
    expect(file.body.length).toBeGreaterThan(0);
    const remove = (expectedRevision: number) => request("DELETE", run, { expectedRevision });
    expect((await remove(2)).status).toBe(409);
    const unexpected = join(root, "extra.txt");
    writeFileSync(unexpected, "keep");
    expect((await request("GET", run)).status).toBe(409);
    expect((await start()).status).toBe(409);
    expect((await remove(3)).status).toBe(409);
    expect(readFileSync(unexpected, "utf8")).toBe("keep");
    unlinkSync(unexpected);
    expect((await request("GET", run)).json?.data).toMatchObject({ id, state: "sealed" });
    expect((await remove(3)).json?.data).toEqual({ removed: true });
    expect(existsSync(root)).toBe(false);
    expect((await request("GET", run)).status).toBe(404);
  } finally { await service.close(); }
}, LOADED_MS);

test("an unanswered letter ends unwritten after ten minutes, and a sign-out leaves the example as it was", async () => {
  const { home, service, authority, request } = clinic();
  // Only the ten-minute limit is held back. Every other timer runs as usual.
  const limits: (() => void)[] = [], timer = globalThis.setTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number, ...rest: unknown[]) => {
    if (ms !== 600_000) return Reflect.apply(timer, globalThis, [run, ms, ...rest]);
    limits.push(run);
    return timer(() => {}, 0);
  }) as typeof setTimeout);
  const examples = () => existsSync(join(home, "examples")) ? readdirSync(join(home, "examples")) : [];
  const start = (clientRequestId: string) => request("POST", prefix, { starterId: "north-clinic", clientRequestId });
  try {
    authority.valid = false;
    expect((await start(randomUUID())).body).toBe("");
    expect(examples()).toEqual([]);
    authority.valid = true;

    const key = randomUUID(), answers = await Promise.all([start(key), start(key)]);
    expect(answers.map(answer => answer.status).sort()).toEqual([200, 201]);
    const { id } = answers.find(answer => answer.status === 201)!.json!.data as { id: string };
    expect(examples()).toEqual([id]);
    const run = prefix + "/" + id, resume = { expectedRevision: 1, clientRequestId: randomUUID(), reason: "Reviewed the appointment." };
    authority.valid = false;
    expect((await request("POST", run + "/continue", resume)).body).toBe("");
    authority.valid = true;
    expect((await request("GET", run)).json?.data).toMatchObject({ state: "stopped", revision: 1 });
    const { approvalRequestId } = (await request("POST", run + "/continue", resume)).json!.data as { approvalRequestId: string };
    const approval = run + "/approvals/requests/" + approvalRequestId;
    const { requestDigestSha256 } = (await request("GET", approval + "/view")).json!.data as { requestDigestSha256: string };

    expect(limits).toHaveLength(2);
    limits.at(-1)!();
    await expect.poll(async () => (await request("GET", run)).json?.data?.state, { timeout: 30_000 }).toBe("refused");
    const late = await request("POST", approval + "/decide",
      { decision: "APPROVE_EXECUTE", expectedRequestDigestSha256: requestDigestSha256, reason: "Too late." });
    expect(late).toMatchObject({ status: 409, json: { code: "EXAMPLE_CHANGED" } });
    expect(existsSync(join(home, "examples", id, "clinic", "letter.txt"))).toBe(false);
    limits.at(-1)!();
    expect((await request("GET", run)).json?.data).toMatchObject({ state: "refused", revision: 3 });
    expect((await request("DELETE", run, { expectedRevision: 3 })).json?.data).toEqual({ removed: true });
    expect(examples()).toEqual([]);
  } finally { await service.close(); }
}, LOADED_MS);
