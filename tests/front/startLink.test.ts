import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { endThisComputerSessions } from "../../src/auth/sessionRecords.js";
import { issueStartCode } from "../../src/auth/startCodes.js";
import { mayStartHere, sameLinuxUser } from "../../src/studio/startLink.js";
import { studio } from "./studio.js";

test("a link is direct, short lived, single use and replaces only a marked sign-in", async () => {
  const f = await studio();
  try {
    const link = () => issueStartCode(f.workspace, "chat");
    const use = (code: string, headers = {}) => f.post("/auth/start", { code }, headers);
    const first = await link(), code = await link();
    expect(readFileSync(join(f.workspace, ".amc/studio/start-codes/chat.json"), "utf8").includes(code)).toBe(false);
    for (const headers of [{ forwarded: "for=127.0.0.1" }, { "x-forwarded-for": "127.0.0.1" }, { origin: "http://another.invalid" },
      { "sec-fetch-site": "cross-site" }, { "content-type": "text/plain" }]) {
      const denied = await use(code, headers);
      expect(denied.status).toBe(403);
      expect(await denied.json()).toMatchObject({code:"START_LINK_DONE"});
    }
    expect((await use(first)).status).toBe(403);
    const attempts = await Promise.all([use(code), use(code)]);
    expect(attempts.map(r => r.status).sort()).toEqual([200,403]);
    expect(attempts.find(r => r.status === 403)!.headers.has("set-cookie")).toBe(false);
    const cookie = attempts.find(r => r.ok)!.headers.get("set-cookie")!.split(";")[0]!;
    const me = () => fetch(f.base + "/auth/me", { headers: { cookie } });
    const identity = await (await me()).json() as {issuedTs: number; expiresTs: number};
    expect(identity).toMatchObject({ thisComputer: true, roles: ["OPERATOR"] });
    expect(identity.expiresTs - identity.issuedTs).toBe(28800000);
    expect((await use(code, { cookie })).status).toBe(403);
    expect((await me()).status).toBe(200);
    const old = await link();
    expect((await me()).status).toBe(401);
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 600000);
    try { expect((await use(old)).status).toBe(403); } finally { clock.mockRestore(); }
    // A page file is public for HEAD as for GET, and the refusal of an account link names the command that makes a new one.
    expect((await fetch(f.base + "/console/", { method: "HEAD" })).status).toBe(200);
    const owner = await f.post("/auth/first-owner", { code: old, username: "alex", password: randomUUID() });
    expect(owner.status).toBe(403);
    expect(await owner.json()).toEqual({ error: "This link has done its work. Type amc account again." });
    // The terminal learns from the running Studio whether it takes links at all.
    const takesLinks = async () => (await fetch(f.base + "/healthz", { headers: { "x-amc-challenge": "a".repeat(48) } })).headers.get("x-amc-links");
    expect(await takesLinks()).toBe("1");
    vi.stubEnv("CI", "1");
    expect(await takesLinks()).toBeNull();
    vi.stubEnv("CI", undefined);
    const next = await use(await link());
    expect(next.status).toBe(200);
    endThisComputerSessions(f.workspace);
    expect((await fetch(f.base + "/auth/me", { headers: {cookie: next.headers.get("set-cookie")!.split(";")[0]!} })).status).toBe(401);
  } finally { await f.close(); }
}, 300000);

test("Linux peer uid, local listener, signed policy and the regulated starter", async () => {
  expect(sameLinuxUser("0: 0100007F:AA00 0100007F:BB00 01 0 0 0 503", 0xaa00, 0xbb00, 501)).toBe(false);
  const f = await studio();
  try {
    for (const extra of [{ host: "0.0.0.0" }, { routerSecret: "present" }, { trustedProxyHops: 1 }, { trustedProxyCidrs: ["127.0.0.1/32"] }])
      expect(mayStartHere({ workspace: f.workspace, host: "127.0.0.1", ...extra })).toBe(false);
    const code = await issueStartCode(f.workspace, "chat"), headers = await f.headers();
    const get = (path: string) => fetch(f.base + path, { headers });
    for (const path of ["/api/v1/native-tasks", "/agents"]) expect((await get(path)).status, path).toBe(200);
    mkdirSync(join(f.workspace, "amc-control-plans", "regulated-starter"), {recursive:true});
    // A session that was open before the rule came asks for the account too, and can still sign in.
    for (const path of ["/api/v1/native-tasks", "/agents"]) {
      const refused = await get(path);
      expect(refused.status, path).toBe(403);
      expect(await refused.json()).toMatchObject({ code: "ACCOUNT_NEEDED" });
    }
    expect((await get("/auth/me")).status).toBe(200);
    expect((await f.post("/auth/start", { code })).status).toBe(403);
  } finally { await f.close(); }
}, 300000);
