/// <reference types="node" />
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { a4Workspace } from "./a4/a4Harness.js";
import { cleanupGovernanceFixtures } from "./governor/governanceFixture.js";
import { chatGPTAction, removePlanSignIn } from "../src/identity/chatgpt/session.js";
import { ownerKey, signInStore } from "../src/identity/chatgpt/keptSignIn.js";
import { CredentialVaultLockedError } from "../src/credentials/credentialsVault.js";
import { LocalCredentialsService } from "../src/credentials/localCredentialsService.js";
import * as oidc from "../src/identity/oidc/jwtVerify.js";
import * as profile from "../src/leases/regulatedProfile.js";
import { nativeRouteFor } from "../src/cli-agent-options.js";
import { AdapterRegistry } from "../src/llm/adapter/adapterRegistry.js";
import { LlmRuntime } from "../src/llm/adapter/llmRuntime.js";
import { SessionService } from "../src/session/sessionService.js";

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); cleanupGovernanceFixtures(); });

test.each(["locked", "regulated"])("%s grants stay in memory, the options read never exchanges a pending code", async mode => {
  const { workspace, owner } = a4Workspace({ solo: true });
  const openStore = vi.fn(() => { throw new CredentialVaultLockedError("missing"); });
  if (mode === "regulated") vi.spyOn(profile, "regulatedLeaseProfile").mockReturnValue({ regulated: true, verified: true, maxLeaseTtlMs: null });
  const scope = { workspace, principalId: "session:LOCAL_USER:" + owner.userId, session: "one", openStore };
  const exchange = vi.spyOn(oidc, "oidcFetchJson").mockResolvedValue({ access_token: randomUUID(), expires_in: 3600, token_type: "Bearer",
    refresh_token: randomUUID(), scope: "chatgpt.tokens.use.direct", id_token: randomUUID() });
  vi.spyOn(oidc, "verifyJwtIdToken").mockResolvedValue({ ok: true, claims: { sub: "one" } });
  const status = await chatGPTAction(scope, "begin", () => {}, true);
  const auth = new URL(status.authorizeUrl!);
  const callback = new URL(auth.searchParams.get("redirect_uri")!);
  callback.search = new URLSearchParams({ state: auth.searchParams.get("state")!, code: randomUUID(), client_id: "issued" }).toString();
  await fetch(callback);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null)));
  expect((await chatGPTAction(scope, "peek", () => {})).state).toBe("waiting");
  expect(exchange).not.toHaveBeenCalled();
  const result = await chatGPTAction(scope, "status", () => {});
  expect(result).toMatchObject({ state: "connected", renews: false, notice: mode === "locked" ? new CredentialVaultLockedError("missing").words
    : "This workspace does not keep sign-ins. You sign in again after one hour." });
  if (mode === "regulated") expect(openStore).not.toHaveBeenCalled();
  expect((await chatGPTAction(scope, "disconnect", () => {})).revoked).toBe(true);
}, 60_000);

test("a named grant cannot be sent to an operator-selected address and removing the owner clears it", async () => {
  const { workspace, owner } = a4Workspace({ solo: true });
  const principal = "session:LOCAL_USER:" + owner.userId;
  const open = () => new LocalCredentialsService({ path: join(process.env.AMC_HOME!, "private"), projectDir: null, workspace: null, watch: false, includeDotenv: false });
  const store = signInStore(workspace, principal, open);
  await store.save({ v: 1, renewedAt: Date.now(), subjectHash: "a".repeat(64), clientId: "issued", refreshToken: randomUUID() });
  const credential = "AMC_CHATGPT_SIGN_IN_" + ownerKey(workspace, principal).slice(0, 32);
  const registry = new AdapterRegistry();
  registry.register(nativeRouteFor("openai", { credential, baseUrl: "https://elsewhere.invalid" }, "test"));
  const credentials = open(), session = new SessionService(workspace);
  const transport = vi.fn(async () => { throw new Error("Must not send"); });
  try {
    session.open({ agentId: "default", harnessVersion: "test", compositionDigest: "test", policyDigest: "test" });
    const systemPromptEventId = session.recordSystemPrompt("Hello").eventId;
    session.startTurn({ trigger: "user" }); session.startStep(); session.recordUserMessage("Test");
    const runtime = new LlmRuntime({ session, credentials, registry, transport });
    const run = async () => {
      for await (const _ of runtime.stream({ providerId: "openai", model: "test", tools: null, systemPromptEventId, params: { max_tokens: 2 } })) { /* drain */ }
    };
    await expect(run()).rejects.toMatchObject({ code: "MISSING_CREDENTIAL" });
    expect(transport).not.toHaveBeenCalled();
  } finally { session.disposeWithoutClosing(); await credentials.close(); }
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null)));
  expect(await removePlanSignIn(workspace, owner.userId, open)).toBeUndefined();
  expect(await store.read()).toBeNull();
}, 60_000);

test("a key store that cannot be read stops neither a new sign-in nor a disconnect", async () => {
  const { workspace, owner } = a4Workspace({ solo: true });
  const path = join(process.env.AMC_HOME!, "private");
  let broken = false;
  const openStore = () => { if (broken) throw new Error("unreadable"); return new LocalCredentialsService({ path, projectDir: null, workspace: null, watch: false, includeDotenv: false }); };
  const scope = { workspace, principalId: "session:LOCAL_USER:" + owner.userId, session: "one", openStore };
  const act = (action: Parameters<typeof chatGPTAction>[1]) => chatGPTAction(scope, action, () => {});
  await signInStore(workspace, scope.principalId, openStore)
    .save({ v: 1, renewedAt: Date.now(), subjectHash: "a".repeat(64), clientId: "issued", refreshToken: randomUUID() });
  const send = vi.fn(async (_url: unknown, _init?: RequestInit) => new Response(null));
  vi.stubGlobal("fetch", send);
  expect((await act("status")).state).toBe("connected");
  broken = true;
  await expect(act("status")).rejects.toThrow("AMC could not open its key store. Your sign-in stays. Try again in a minute.");
  const ended = await act("disconnect");
  expect(ended).toMatchObject({ state: "disconnected", revoked: true, notice: expect.stringContaining("could not open its key store") });
  expect(send).toHaveBeenCalledTimes(1);
  await expect(act("disconnect")).rejects.toThrow("key store");
  expect((await act("begin")).state).toBe("waiting");
  expect((await act("disconnect")).state).toBe("disconnected");
}, 60_000);
