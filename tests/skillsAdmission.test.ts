/** The skills through Studio's own entrance, asked with the page's own request function: one press, and who does not get in. */
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setApiLogSink } from "../src/api/requestContext.js";
import { apiNativeRequest } from "../src/console/assets/api.js";
import { openLedger } from "../src/ledger/ledger.js";
import { handleStudioApiDelegation, type StudioApiAuthContext } from "../src/studio/apiDelegation.js";
import { createSigningThrottle, type SigningThrottle } from "../src/studio/loginThrottle.js";
import { nativeCsrfTokenForSession } from "../src/studio/nativeAdmission.js";
import type { NativeTaskService } from "../src/studio/nativeTaskTypes.js";
import { makeFixture, OWNER_PASSWORD, type EsignFixture } from "./esign/esignHarness.js";
import { homeSkillForTest } from "./helpers/homeSkill.js";

const proof = nativeCsrfTokenForSession({ nonce: "skills-session" }), realFetch = globalThis.fetch;
let clientIp = "127.0.0.1";
let fx: EsignFixture, throttle: SigningThrottle, origin = "", from = "", who: "owner" | "approver" | "admin" | null = "owner";
const signedIn = (name: "owner" | "approver"): StudioApiAuthContext => ({ isAdmin: false, agentId: null, username: fx[name].username, userId: fx[name].userId,
  roles: new Set([name.toUpperCase()]), nativeCsrfToken: proof, sessionAuthSource: "LOCAL_USER" });
const authenticate = (): StudioApiAuthContext | null => who === null ? null : who === "admin" ? { isAdmin: true, agentId: null, username: "admin", roles: new Set(["OWNER"]) } : signedIn(who);
const unlimited = () => ({ allowed: true, limit: 240, remaining: 239, resetTs: 1, retryAfterSeconds: 0 });
const json = (res: ServerResponse, status: number, value: unknown) => { res.statusCode = status; res.end(JSON.stringify(value)); };
const server = createServer((req, res) => void handleStudioApiDelegation({
  pathname: new URL(req.url ?? "/", "http://studio.invalid").pathname, method: req.method ?? "GET", req, res, workspace: fx.workspace, token: "skills-admin",
  clientIp, authenticate, json, apiLimiter: unlimited, privilegedApiLimiter: unlimited, setRateLimitHeaders: () => {},
  requireRoles: ({ auth, roles }) => { if (auth.isAdmin || roles.some(role => auth.roles.has(role))) return true; json(res, 403, { error: "This needs another role.", code: "ROLE" }); return false; },
  nativeTaskService: {} as NativeTaskService, nativeAllowedOrigins: [origin], nativeExecutionAllowed: () => true, signing: { signingThrottle: throttle, trustForwarded: false }
}).then(handled => { if (!handled) json(res, 404, { error: "no route", code: "NO_ROUTE" }); }));

beforeEach(async () => {
  clientIp = "127.0.0.1"; fx = makeFixture(); throttle = createSigningThrottle(); who = "owner";
  setApiLogSink(() => {});
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  origin = from = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  vi.stubGlobal("window", { location: { pathname: "/console/skills" } });
  // What a browser adds by itself: the address, the page's own origin and the cookie of the session.
  vi.stubGlobal("fetch", (path: string, init: RequestInit) => realFetch(new URL(path, origin), { ...init, headers: { ...init.headers as Record<string, string>, ...(from === "" ? {} : { origin: from }), cookie: `amc_session=${fx.owner.token}` } }));
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  setApiLogSink(null); vi.unstubAllGlobals(); vi.unstubAllEnvs(); fx.cleanup();
});

interface Card { name: string; state: string; digest: string; acceptedBy: string | null }
const press = (path: string, body?: object, nativeCsrfToken = proof): Promise<unknown> =>
  apiNativeRequest(`/api/v1${path}`, body === undefined ? {} : { method: "POST", body, nativeCsrfToken });
const refusal = (path: string, body?: object, token?: string) => press(path, body, token).then(() => "answered", (error: { status?: number; code?: string; message: string }) => [error.status, error.code ?? error.message]);
const cards = async () => (await press("/skills") as { skills: Card[] }).skills;
const decisions = (): string[] => {
  const ledger = openLedger(fx.workspace, { readonly: true });
  try { return (ledger.db.prepare("SELECT meta_json FROM evidence_events WHERE event_type = 'audit'").pluck().all() as string[]).filter(row => row.includes("SKILL_DECIDED")); } finally { ledger.close(); }
};

describe("the skills page through Studio's entrance", () => {
  it("lets the owner read, accept and remove a skill and keep one from a chat, each with the password", async () => {
    homeSkillForTest("letters", "Write a letter.");
    const { name, state, digest } = (await cards()).find(one => one.name === "letters")!;
    expect([name, state]).toEqual(["letters", "waiting"]);
    const decide = (decision: string, password: string) => ["/skills/letters/decision", { decision, digest, password }] as const;
    expect(await refusal(...decide("accept", "not-the-password-1"))).toEqual([403, "PASSWORD_WRONG"]);
    expect(await press(...decide("accept", OWNER_PASSWORD))).toMatchObject({ state: "ready", acceptedBy: "owner" });
    expect(await press("/skills/letters")).toMatchObject({ skill: { state: "ready" }, text: expect.stringContaining("Write a letter.") as string });
    expect(await press(...decide("remove", OWNER_PASSWORD))).toMatchObject({ state: "refused" });
    expect(await press("/skills", { name: "weekly", about: "The weekly note.", text: "Write three lines.", password: OWNER_PASSWORD })).toMatchObject({ name: "weekly", state: "ready", acceptedBy: "owner" });
    expect(decisions()).toHaveLength(3);
  }, 60_000);

  it("lets nobody else in, and nothing that did not come from the open page", async () => {
    homeSkillForTest("letters", "Write a letter.");
    const { digest } = (await cards())[0]!, decision = { decision: "accept", digest, password: OWNER_PASSWORD };
    for (const [someone, answer] of [["approver", [403, "ROLE"]], ["admin", [403, "ACCOUNT_NEEDED"]], [null, 401]] as const) {
      who = someone;
      for (const [path, body] of [["/skills"], ["/skills/letters"], ["/skills/letters/decision", decision]] as const) {
        const got = await refusal(path, body);
        expect(typeof answer === "number" ? got[0] : got, `${String(someone)} ${path}`).toEqual(answer);
      }
    }
    who = "owner";
    expect((await refusal("/skills/letters/decision", decision, "another-session"))[0]).toBe(403);
    from = "http://evil.example";
    expect((await refusal("/skills/letters/decision", decision))[0]).toBe(403);
    expect(decisions()).toEqual([]);
  }, 60_000);

  it("keeps home folders on this computer even for an owner on the network", async () => {
    clientIp = "192.168.1.20";
    for (const path of ["/skills", "/bring"]) expect(await refusal(path)).toEqual([403, "ACCOUNT_NEEDED"]);
  });

  it("has an address that the page may ask, and so has bringing things from another program", async () => {
    expect(await refusal("/skillsets")).toEqual([undefined, "Invalid native task API path"]);
    expect(await refusal("/bring")).not.toEqual([undefined, "Invalid native task API path"]);
  });
});
