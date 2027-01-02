import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { handleA4Route } from "../../src/a4/a4Router.js";
import { listUsers } from "../../src/auth/authApi.js";
import { ensureFirstPerson } from "../../src/auth/firstPerson.js";
import { signInStore } from "../../src/identity/chatgpt/keptSignIn.js";
import { endChatGPTConnections } from "../../src/identity/chatgpt/session.js";
import * as oidc from "../../src/identity/oidc/jwtVerify.js";
import { cleanupGovernanceFixtures, governanceFixture } from "../governor/governanceFixture.js";
import { a4, a4Workspace, serviceFor } from "./a4Harness.js";

const LOADED_MS = 120_000;
const path = "/api/v1/a4/connections/chatgpt";
let used: string | undefined;
afterEach(async () => {
  if (used) await endChatGPTConnections(used);
  used = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  cleanupGovernanceFixtures();
});

/** The operator's key store with a sign-in that an earlier Studio kept. No request leaves this process. */
async function kept(workspace: string, userId: string) {
  used = workspace;
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(process.env.AMC_HOME!, "plan-keys"));
  const network = vi.fn(async () => new Response(null, { status: 200 }));
  vi.stubGlobal("fetch", network);
  const store = signInStore(workspace, "session:LOCAL_USER:" + userId, serviceFor(workspace).openKeyStore);
  await store.save({ v: 1, clientId: "oaiapp_test-amc", subjectHash: "a".repeat(64), refreshToken: randomUUID(), renewedAt: Date.now() });
  return { store, network };
}

test("an outage keeps the ChatGPT sign-in, a refusal by OpenAI removes it and asks for a new one", async () => {
  const { workspace, owner } = a4Workspace({ solo: true });
  const { store, network } = await kept(workspace, owner.userId);
  const call = (action: string) => a4(workspace, owner, "POST", path, { action }, { local: true });
  const exchange = vi.spyOn(oidc, "oidcFetchJson").mockRejectedValue(new oidc.OAuthRefusal(503, "temporarily_unavailable"));
  expect(await call("models")).toMatchObject({ status: 503, body: { code: "A4_CHATGPT_LATER" } });
  expect((await call("status")).body.data?.state).toBe("connected");
  expect(await call("begin")).toMatchObject({ status: 409, body: { code: "A4_CHATGPT_UNAVAILABLE" } });
  expect(await store.read()).not.toBeNull();
  exchange.mockRejectedValue(new oidc.OAuthRefusal(400, "invalid_grant"));
  expect(await call("models")).toMatchObject({ status: 409, body: { code: "A4_CHATGPT_SIGN_IN", error: expect.stringContaining("Sign in to ChatGPT again.") } });
  expect(await store.read()).toBeNull();
  expect((await call("status")).body.data?.state).toBe("disconnected");
  expect(exchange).toHaveBeenCalledTimes(2);
  expect(network).not.toHaveBeenCalled();
}, LOADED_MS);

test("before there is an account, a link that did not make the ChatGPT connection cannot end it", async () => {
  const { workspace } = governanceFixture();
  vi.stubEnv("AMC_A4_PREVIEW", "1");
  await ensureFirstPerson(workspace);
  const person = { userId: listUsers(workspace)[0]!.userId };
  const { store } = await kept(workspace, person.userId);
  // Studio marks the session of a start link; the shared harness only knows accounts.
  const marked: typeof handleA4Route = (pathname, method, req, res, options) => handleA4Route(pathname, method, req, res,
    { ...options, nativeTasks: { ...options.nativeTasks!, admissionActor: { ...options.nativeTasks!.admissionActor!, thisComputer: true } } });
  const call = (action: string, router = marked) => a4(workspace, person, "POST", path, { action }, { local: true, router });
  expect((await call("status", handleA4Route)).status).toBe(403);
  expect((await call("status")).body.data?.state).toBe("connected");
  expect(await call("disconnect")).toMatchObject({ status: 403, body: { code: "ACCOUNT_NEEDED" } });
  expect(await store.read()).not.toBeNull();
  expect((await call("status")).body.data?.state).toBe("connected");
}, LOADED_MS);
