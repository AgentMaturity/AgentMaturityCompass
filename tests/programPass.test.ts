/** A pass for a program: what it reads, and everything that it and the web pages it names must not do. */
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { API_ROUTE_REGISTRY, matchApiRoute } from "../src/api/index.js";
import { resolveApiRolePolicy } from "../src/api/accessPolicy.js";
import { addUser, createSession, initUsersConfig } from "../src/auth/authApi.js";
import { runPassEnd, runPassList, runPassMake, type MakeOptions } from "../src/cli/passCommand.js";
import { openLedger } from "../src/ledger/ledger.js";
import { setMode } from "../src/mode/mode.js";
import { endPass, listPasses, makePass, PASS_READS, passAtDoor, type PassActor } from "../src/studio/programPass.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { initWorkspace } from "../src/workspace.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";

const ADMIN = "admin-token-program-pass", PAGE = "http://localhost:5173", OTHER = "http://localhost:6006";
const actor: PassActor = { by: "terminal", username: "asha" };
let folder = "", port = 0, close: () => Promise<void>, cookie = "", reader = "", web = "", beside = "";
const make = async (name: string, from: string[] = [], days = 30, now?: number): Promise<string> => (await makePass(folder, { name, days, from }, actor, undefined, now)).pass;

interface Answer { status: number; body: string; headers: Record<string, unknown>; json: { ok?: boolean; code?: string; error?: string; data?: Record<string, unknown> } }
function send(path: string, headers: Record<string, string> = {}, method = "GET", body?: unknown): Promise<Answer> {
  return new Promise((done, fail) => {
    const sent = request({ host: "127.0.0.1", port, path, method, headers: { connection: "close", ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers } }, answer => {
      let text = "";
      answer.on("data", (part: Buffer) => { text += part.toString("utf8"); });
      answer.on("end", () => {
        let json: Answer["json"] = {};
        try { json = JSON.parse(text) as Answer["json"]; } catch { /* plain words */ }
        done({ status: answer.statusCode ?? 0, body: text, headers: answer.headers, json });
      });
    });
    sent.on("error", fail);
    sent.end(body === undefined ? undefined : JSON.stringify(body));
  });
}
const shows = (pass: string, more: Record<string, string> = {}): Record<string, string> => ({ "x-amc-program-pass": pass, ...more });
const events = (): number => {
  const ledger = openLedger(folder, { readonly: true });
  try { return ledger.db.prepare("SELECT count(*) FROM evidence_events").pluck().get() as number; } finally { ledger.close(); }
};

beforeAll(async () => {
  clearAgentMarkersForTest();
  folder = realpathSync(mkdtempSync(join(tmpdir(), "amc-pass-")));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "program-pass-fixture");
  vi.stubEnv("AMC_HOME", join(folder, "home"));
  initWorkspace({ workspacePath: folder, trustBoundaryMode: "isolated" });
  await expect(makePass(folder, { name: "early", days: 1, from: [] }, actor)).rejects.toThrow("no owner's account");
  initUsersConfig({ workspace: folder, username: "asha", password: "program-pass-password" });
  const user = addUser({ workspace: folder, username: "ben", password: "program-pass-password-2", roles: ["OWNER"] });
  cookie = `amc_session=${createSession({ workspace: folder, user }).token}`;
  reader = await make("report"); web = await make("board", [PAGE]); beside = await make("beside", [OTHER]);
  const api = await startStudioApiServer({ workspace: folder, host: "127.0.0.1", port: 0, token: ADMIN });
  ({ port } = api); close = () => api.close();
}, 120_000);
afterAll(async () => { await close?.(); vi.unstubAllEnvs(); rmSync(folder, { recursive: true, force: true }); });
beforeEach(() => { clearAgentMarkersForTest(); });

describe("what a pass opens", () => {
  it("reads states and records without a sign-in, and is not a person", async () => {
    expect((await send("/api/v1/score/status", shows(reader))).json).toMatchObject({ ok: true, data: { status: "operational" } });
    expect((await send("/api/v1/runtime/now", shows(reader))).json.ok).toBe(true);
    const records = (await send("/api/v1/evidence/records", shows(reader))).json.data as { records: { id: string }[] };
    expect(records.records.length).toBeGreaterThan(0);
    const one = await send(`/api/v1/evidence/records/${records.records[0]!.id}`, shows(reader));
    expect(one.status).toBe(200);
    expect(one.json.data).not.toHaveProperty("words"); // Only an owner or an auditor reads the text of a record.
    expect((await send(`/api/v1/evidence/records/${records.records[0]!.id}/check`, shows(reader))).status).toBe(200);
    expect((await send("/api/v1/score/latest", shows(reader))).status).toBe(404); // No score yet: the router answered.
    expect(await send("/api/v1/score/status", shows(reader), "HEAD")).toMatchObject({ status: 200, body: "" });
    expect((await send("/api/v1/score/status")).status).toBe(401);
  }, 60_000);

  it("names only addresses that everybody who may sign in here can read", () => {
    for (const read of PASS_READS) {
      const path = `/api/v1/${read.replace(/\[[^\]]+\]\{[^}]+\}/, "one")}`;
      expect(resolveApiRolePolicy(path, "GET").roles, path).toContain("VIEWER");
      expect(matchApiRoute(path), path).not.toBeNull();
      expect(passAtDoor({ workspace: folder, method: "GET", pathname: path, headers: shows(reader) }), path).toEqual({ ok: true, name: "report" });
    }
  });

  it("opens nothing else", async () => {
    const closed = ["native-tasks", "program-chats", "settings", "about-you", "policy/allowed-ais", "vault/status", "vault/secret/x", "evidence/export", "evidence/sessions", "evidence/sessions/a/export",
      "evidence/sessions/a/actions", "evidence/list", "score/runsx", "score/run/a/b", "score/run/", "users", "config/logs", "a4/projects", "skills", "usage", "program-passes", "chat/completions"];
    for (const path of [...closed.map(one => `/api/v1/${one}`), ...API_ROUTE_REGISTRY.flatMap(route => route.prefixes).filter(prefix => prefix !== "/api/v1/runtime/now")]) {
      const answer = await send(path, shows(reader));
      expect([401, 403], path).toContain(answer.status);
      expect(answer.json.code, path).toBe("PASS_CLOSED");
    }
    expect((await send("/api/v1/score/run/..%2f..%2fusers", shows(reader))).status).toBe(400);
    for (const path of ["/users", "/leases", "/approvals", "/status"]) expect((await send(path, shows(reader))).status, path).toBe(401);
  }, 60_000);

  it("changes nothing, whatever it asks", async () => {
    const before = events();
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) for (const path of ["/api/v1/score/status", "/api/v1/score/run", "/api/v1/program-passes", "/api/v1/triggers/night"]) {
      const answer = await send(path, shows(reader), method, method === "DELETE" ? undefined : {});
      expect([answer.status, answer.json.error], `${method} ${path}`).toEqual([403, "This pass can only read."]);
    }
    expect(events()).toBe(before);
  }, 60_000);

  it("comes alone: with a sign-in, a key or another pass it is refused", async () => {
    for (const more of [{ cookie }, { cookie: "x=1" }, { authorization: "Bearer a.b" }, { "x-amc-lease": "a.b" }, { "x-amc-admin-token": ADMIN }, { "x-api-key": "k" }] as Record<string, string>[]) {
      expect((await send("/api/v1/score/status", shows(reader, more))).json.code, Object.keys(more)[0]).toBe("PASS_ALONE");
    }
    expect((await send(`/api/v1/score/status?x-amc-program-pass=${reader}`)).status).toBe(401); // Never from an address.
    for (const wrong of ["", "x", `${reader}x`, reader.replace(/.$/, last => last === "A" ? "B" : "A"), `${reader}, ${web}`]) expect((await send("/api/v1/score/status", shows(wrong))).json.code, wrong.slice(0, 4)).toBe("PASS_UNKNOWN");
  }, 60_000);
});

describe("web pages", () => {
  const asks = (origin: string, method = "GET", headers = "x-amc-program-pass", path = "/api/v1/score/status", more: Record<string, string> = {}) =>
    send(path, { origin, "access-control-request-method": method, "access-control-request-headers": headers, ...more }, "OPTIONS");

  it("a page that the pass names reads with it, without the sign-in of the person", async () => {
    const first = await asks(PAGE);
    expect(first.status).toBe(204);
    expect(first.headers).toMatchObject({ "access-control-allow-origin": PAGE, "access-control-allow-headers": "x-amc-program-pass", "access-control-allow-methods": "GET, HEAD", vary: "Origin" });
    const read = await send("/api/v1/score/status", shows(web, { origin: PAGE, "sec-fetch-site": "same-site" }));
    expect(read.status).toBe(200);
    expect(read.headers["access-control-allow-origin"]).toBe(PAGE);
    for (const answer of [first, read]) expect(answer.headers).not.toHaveProperty("access-control-allow-credentials");
  });

  it("such a page gets nothing else: no change, no other header, no other address, no sign-in", async () => {
    const before = events(), passes = listPasses(folder).length;
    const refused = [asks(PAGE, "POST"), asks(PAGE, "DELETE"), asks(PAGE, "GET", "x-amc-program-pass, authorization"), asks(PAGE, "GET", "content-type"), asks(PAGE, "GET", "x-amc-program-pass", "/api/v1/settings"),
      asks(PAGE, "GET", "x-amc-program-pass", "/leases"), send("/api/v1/score/status", { origin: PAGE }), send("/api/v1/score/status", { origin: PAGE, cookie }), send("/api/v1/score/status", shows(web, { origin: PAGE, cookie })),
      send("/api/v1/score/quickscore", { origin: PAGE, cookie }, "POST", {}), send("/api/v1/score/quickscore", shows(web, { origin: PAGE, cookie }), "POST", {}), send("/api/v1/score/quickscore", shows(web, { origin: PAGE }), "POST", {}),
      send("/users", shows(web, { origin: PAGE, cookie })), send("/users", shows(web, { origin: PAGE })), send("/console", shows(web, { origin: PAGE })), send("/auth/logout", { origin: PAGE, cookie }, "POST", {})];
    for (const [index, answer] of (await Promise.all(refused)).entries()) {
      expect([answer.status, answer.body], String(index)).toEqual([403, "CORS origin denied"]);
      expect(answer.headers, String(index)).not.toHaveProperty("access-control-allow-origin");
    }
    expect(events()).toBe(before);
    expect(listPasses(folder)).toHaveLength(passes);
  }, 60_000);

  it("no page uses a pass that does not name it", async () => {
    for (const origin of ["https://evil.example", "null", "http://localhost:5174", "https://localhost:5173", "http://127.0.0.1:5173"]) {
      expect((await asks(origin)).body, origin).toBe("CORS origin denied");
      expect((await send("/api/v1/score/status", shows(web, { origin }))).body, origin).toBe("CORS origin denied");
    }
    // Both pages are named, but each by the pass of the other one.
    expect((await send("/api/v1/score/status", shows(web, { origin: OTHER }))).json.code).toBe("PASS_PAGE");
    expect((await send("/api/v1/score/status", shows(beside, { origin: PAGE }))).json.code).toBe("PASS_PAGE");
    expect((await send("/api/v1/score/status", shows(reader, { origin: PAGE }))).json.code).toBe("PASS_PAGE");
    // A page of AMC itself, and an address that somebody opened.
    const own = `http://127.0.0.1:${port}`;
    expect((await send("/api/v1/score/status", shows(web, { origin: own }))).json.code).toBe("PASS_PAGE");
    for (const site of ["same-origin", "none", "cross-site"]) expect((await send("/api/v1/score/status", shows(web, { "sec-fetch-site": site }))).json.code, site).toBe("PASS_PAGE");
  }, 60_000);

  it("the person's own pages work as before", async () => {
    const own = `http://127.0.0.1:${port}`;
    const read = await send("/api/v1/score/status", { origin: own, cookie });
    expect(read.status).toBe(200);
    expect(read.headers["access-control-allow-credentials"]).toBe("true");
    expect((await send("/users", { cookie })).status).toBe(200);
  });
});

describe("the list of passes", () => {
  it("keeps fingerprints, and the pass itself nowhere", async () => {
    const list = readFileSync(join(folder, ".amc", "program-passes.json"), "utf8");
    expect(list).toContain('"name": "report"');
    const look = (at: string): void => {
      for (const entry of readdirSync(at, { withFileTypes: true })) {
        const path = join(at, entry.name);
        if (entry.isDirectory()) look(path);
        else if (entry.isFile()) for (const pass of [reader, web, beside]) expect(readFileSync(path).includes(pass), path).toBe(false);
      }
    };
    look(join(folder, ".amc"));
  });

  it("records who made and ended a pass, and a pass that ended opens nothing", async () => {
    const pass = await make("short");
    expect((await send("/api/v1/score/status", shows(pass))).status).toBe(200);
    expect(listPasses(folder).find(one => one.name === "short")).toMatchObject({ ended: false, madeBy: "asha", usedTs: expect.any(Number) });
    await expect(make("short")).rejects.toThrow("There is a pass with the name short already.");
    await endPass(folder, "short", actor);
    const refused = await send("/api/v1/score/status", shows(pass));
    expect([refused.status, refused.json.error]).toEqual([401, "This pass has ended. The owner can make a new one in AMC under Connections."]);
    await expect(endPass(folder, "short", actor)).rejects.toThrow("no pass with this name");
    const old = await make("old", [], 1, Date.now() - 86_400_000);
    expect(passAtDoor({ workspace: folder, method: "GET", pathname: "/api/v1/score/status", headers: shows(old) })).toMatchObject({ status: 401, code: "PASS_ENDED" });
    const ledger = openLedger(folder, { readonly: true });
    try {
      const rows = (ledger.db.prepare("SELECT meta_json FROM evidence_events WHERE event_type = 'audit'").pluck().all() as string[]).map(row => JSON.parse(row) as Record<string, unknown>).filter(row => row.name === "short");
      expect(rows.map(row => [row.auditType, row.username, row.by])).toEqual([["PROGRAM_PASS_MADE", "asha", "terminal"], ["PROGRAM_PASS_ENDED", "asha", "terminal"]]);
    } finally { ledger.close(); }
  }, 60_000);

  it("refuses wrong names, days and addresses", async () => {
    await expect(make("Report!")).rejects.toThrow("small letters");
    for (const days of [0, 91, 1.5]) await expect(make("x", [], days)).rejects.toThrow("1 to 90 days");
    for (const address of ["*", "http://*:5173", "https://*.example.com", "localhost:5173", "http://localhost:5173/app", "null", "file:///x", "https://a:b@example.com", "https://example.com?x"]) await expect(make("x", [address]), address).rejects.toThrow("A star is not possible.");
    await expect(make("x", ["http://example.com"])).rejects.toThrow("https");
    expect(listPasses(folder).some(one => one.name === "x")).toBe(false);
  });

  it("an agent makes no pass and ends none", async () => {
    vi.stubEnv("CLAUDECODE", "1");
    await expect(make("agent")).rejects.toThrow("only an owner decides about passes");
    await expect(endPass(folder, "report", actor)).rejects.toThrow("only an owner decides about passes");
    vi.stubEnv("CLAUDECODE", "");
    vi.stubEnv("AMC_NO_SIGN", "1");
    await expect(make("agent")).rejects.toThrow("AMC_NO_SIGN");
    vi.stubEnv("AMC_NO_SIGN", "");
    setMode(folder, "agent");
    try { await expect(make("agent")).rejects.toThrow("agent mode"); } finally { setMode(folder, "owner"); }
    expect(listPasses(folder).some(one => one.name === "agent")).toBe(false);
  });

  it("stops when the owner's sign-in ends meanwhile", async () => {
    await expect(makePass(folder, { name: "late", days: 1, from: [] }, actor, () => { throw new Error("signed out"); })).rejects.toThrow("signed out");
    expect(listPasses(folder).some(one => one.name === "late")).toBe(false);
  });

  it("a list that somebody changed refuses every pass", async () => {
    const paths = ["program-passes.json", "program-passes.json.sig"].map(name => join(folder, ".amc", name)), kept = paths.map(path => readFileSync(path));
    try {
      for (const [index, changed] of [[0, kept[0]!.toString("utf8").replace('"endedTs": null', '"endedTs":  null')], [1, "{}"]] as const) {
        writeFileSync(paths[index]!, changed);
        expect((await send("/api/v1/score/status", shows(reader))).json.code).toBe("PASSES_UNCHECKED");
        expect((await send("/api/v1/score/status", shows(web, { origin: PAGE }))).body).toBe("CORS origin denied");
        expect(() => listPasses(folder)).toThrow("refuses every pass");
        await expect(make("new")).rejects.toThrow("refuses every pass");
        writeFileSync(paths[index]!, kept[index]!);
      }
      rmSync(paths[1]!);
      expect((await send("/api/v1/score/status", shows(reader))).status).toBe(403);
    } finally { paths.forEach((path, index) => { writeFileSync(path, kept[index]!); }); }
    expect((await send("/api/v1/score/status", shows(reader))).status).toBe(200);
  }, 60_000);
});

describe("amc pass", () => {
  async function type(step: (host: { write(line: string): void; error(line: string): void; fail(): void }) => Promise<void>) {
    const out: string[] = [], errors: string[] = [];
    let failed = false;
    const from = process.cwd();
    process.chdir(folder);
    try { await step({ write: line => { out.push(line); }, error: line => { errors.push(line); }, fail: () => { failed = true; } }); } finally { process.chdir(from); }
    return { out, errors: errors.join("\n"), failed };
  }
  const wish = (more: Partial<MakeOptions> = {}): MakeOptions => ({ name: "typed", days: "7", ...more });

  it("prints the pass alone, lists it and ends it", async () => {
    const made = await type(host => runPassMake(wish({ from: ["http://localhost:7000"] }), host));
    expect(made.out).toEqual([expect.stringMatching(/^amc_pass_[A-Za-z0-9_-]{43}$/)]);
    expect(made.errors).toContain("AMC shows it only now");
    expect((await send("/api/v1/score/status", shows(made.out[0]!))).status).toBe(200);
    const listed = (await type(host => runPassList({}, host))).out.find(line => line.startsWith("typed"))!;
    expect(listed).toMatch(/^typed, until .+, last used .+, http:\/\/localhost:7000, made by /);
    expect(listed).not.toContain("amc_pass_");
    expect((await type(host => runPassEnd("typed", host))).errors).toBe("The pass typed has ended. No program can use it any more.");
    expect((await send("/api/v1/score/status", shows(made.out[0]!))).status).toBe(401);
    expect(await type(host => runPassEnd("typed", host))).toMatchObject({ failed: true, out: [] });
  }, 60_000);

  it("says in one sentence why it makes none", async () => {
    expect(await type(host => runPassMake(wish({ days: "soon" }), host))).toEqual({ out: [], errors: "A pass holds for 1 to 90 days.", failed: true });
    expect(existsSync(join(folder, ".amc", "program-passes.json"))).toBe(true);
  });
});
