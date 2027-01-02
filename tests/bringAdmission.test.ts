/** Bringing things over through Studio's own entrance, asked with the page's own request function: look, preview, copy, take back. */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setApiLogSink } from "../src/api/requestContext.js";
import { apiNativeRequest } from "../src/console/assets/api.js";
import { bringPlaces } from "../src/importers/bringFinder.js";
import { handleStudioApiDelegation, type StudioApiAuthContext } from "../src/studio/apiDelegation.js";
import { createSigningThrottle } from "../src/studio/loginThrottle.js";
import { nativeCsrfTokenForSession } from "../src/studio/nativeAdmission.js";
import type { NativeTaskService } from "../src/studio/nativeTaskTypes.js";
import { makeFixture, type EsignFixture } from "./esign/esignHarness.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { madeUpHome, stateOf } from "./helpers/otherPrograms.js";

const proof = nativeCsrfTokenForSession({ nonce: "bring-session" }), realFetch = globalThis.fetch;
let fx: EsignFixture, base: string, home: string, origin = "", who: "owner" | "approver" | null = "owner";
const authenticate = (): StudioApiAuthContext | null => who === null ? null : { isAdmin: false, agentId: null, username: fx[who].username, userId: fx[who].userId,
  roles: new Set([who.toUpperCase()]), nativeCsrfToken: proof, sessionAuthSource: "LOCAL_USER" };
const unlimited = () => ({ allowed: true, limit: 240, remaining: 239, resetTs: 1, retryAfterSeconds: 0 });
const json = (res: ServerResponse, status: number, value: unknown) => { res.statusCode = status; res.end(JSON.stringify(value)); };
const server = createServer((req, res) => void handleStudioApiDelegation({
  pathname: new URL(req.url ?? "/", "http://studio.invalid").pathname, method: req.method ?? "GET", req, res, workspace: fx.workspace, token: "bring-admin",
  clientIp: "127.0.0.1", authenticate, json, apiLimiter: unlimited, privilegedApiLimiter: unlimited, setRateLimitHeaders: () => {},
  requireRoles: ({ auth, roles }) => { if (roles.some(role => auth.roles.has(role))) return true; json(res, 403, { error: "This needs another role.", code: "ROLE" }); return false; },
  nativeTaskService: {} as NativeTaskService, nativeAllowedOrigins: [origin], nativeExecutionAllowed: () => true, signing: { signingThrottle: createSigningThrottle(), trustForwarded: false }
}).then(handled => { if (!handled) json(res, 404, { error: "no route", code: "NO_ROUTE" }); }));

beforeEach(async () => {
  fx = makeFixture(); who = "owner";
  clearAgentMarkersForTest();
  base = realpathSync(mkdtempSync(join(tmpdir(), "amc-bring-way-in-"))); home = join(base, "home");
  mkdirSync(home);
  for (const [name, value] of Object.entries({ HOME: home, AMC_HOME: join(base, "amc-home"), AMC_CLAUDE_HOME: join(home, ".claude") })) vi.stubEnv(name, value);
  for (const place of Object.values(bringPlaces())) expect(place.startsWith(home)).toBe(true);
  madeUpHome(home);
  setApiLogSink(() => {});
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  vi.stubGlobal("window", { location: { pathname: "/console/bring" } });
  // What a browser adds by itself: the address, the page's own origin and the cookie of the session.
  vi.stubGlobal("fetch", (path: string, init: RequestInit) => realFetch(new URL(path, origin), { ...init, headers: { ...init.headers as Record<string, string>, origin, cookie: `amc_session=${fx.owner.token}` } }));
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  setApiLogSink(null); vi.unstubAllGlobals(); vi.unstubAllEnvs(); fx.cleanup(); rmSync(base, { recursive: true, force: true });
});

const press = <T>(path: string, body?: object, nativeCsrfToken = proof): Promise<T> => apiNativeRequest(`/api/v1/bring${path}`, body === undefined ? {} : { method: "POST", body, nativeCsrfToken }) as Promise<T>;
const refusal = (path: string, body?: object, token?: string) => press(path, body, token).then(() => "answered", (error: { status?: number; code?: string }) => [error.status, error.code]);

it("lets the owner look, see what would come, copy it and take it back", async () => {
  const before = stateOf(home), { found } = await press<{ found: { id: string; items: { id: string }[] }[] }>(""), { id: from, items: all } = found[0]!, items = all.map(one => one.id);
  const { digest } = await press<{ digest: string }>("/preview", { from, items });
  const { brought, of, undo } = await press<{ brought: number; of: number; undo: string }>("/apply", { from, items, digest });
  expect([brought, of, existsSync(join(base, "amc-home", "skills", "letters", "SKILL.md"))]).toEqual([5, 7, true]);
  expect(await press("/undo", { undo })).toMatchObject({ takenBack: 5, of: 5, left: [] });
  expect(await press("/pasted", { text: "- Call me Asha." })).toMatchObject({ lines: [{ kind: "name", text: "Call me Asha." }] });
  expect([existsSync(join(base, "amc-home", "skills", "letters")), stateOf(home)]).toEqual([false, before]);
}, 60_000);

it("explains the paste limit before parsing a large request", async () => {
  expect(await refusal("/pasted", { text: "a".repeat(1_100_000) })).toEqual([413, "PASTED_TOO_LONG"]);
});

it("lets nobody else in, and nothing that did not come from the open page", async () => {
  const body = { from: "claude-code", items: ["skill:.claude/skills/letters"] };
  for (const [someone, answer] of [["approver", 403], [null, 401]] as const) {
    who = someone;
    for (const [path, sent] of [[""], ["/preview", body], ["/apply", { ...body, digest: "0".repeat(64) }], ["/undo", { undo: "0".repeat(32) }], ["/pasted", { text: "a" }]] as const) {
      expect((await refusal(path, sent))[0], `${String(someone)} ${path}`).toBe(answer);
    }
  }
  who = "owner";
  expect((await refusal("/preview", body, "another-session"))[0]).toBe(403);
}, 60_000);
