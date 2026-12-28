import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { studio } from "./studio.js";
import { initApprovalPolicy } from "../../src/approvals/approvalPolicyEngine.js";
import { issueStartCode } from "../../src/auth/startCodes.js";
import { LocalCredentialsService } from "../../src/credentials/localCredentialsService.js";
import { signInStore } from "../../src/identity/chatgpt/keptSignIn.js";

async function signIn(f: Awaited<ReturnType<typeof studio>>) {
  const start = await f.post("/auth/start", { code: await issueStartCode(f.workspace, "chat") });
  expect(start.status).toBe(200);
  const cookie = start.headers.get("set-cookie")!.split(";")[0]!;
  const me = await (await fetch(f.base + "/auth/me", { headers: { cookie } })).json() as { nativeCsrfToken: string };
  return { cookie, "x-amc-native-intent": "task-workspace-v1", "x-amc-native-csrf": me.nativeCsrfToken };
}

test("the first person connects an AI, only the saving session can change its key", async () => {
  vi.stubEnv("TOGETHER_API_KEY", undefined);
  const f = await studio();
  try {
    const path = "/api/v1/a4/connections/";
    const a = await signIn(f);
    expect((await f.post(path + "chatgpt", {action:"status"}, a)).status).toBe(200);
    const key = (headers: typeof a, action: string) => f.post(path + "keys",
      { action, provider: "together", confirmed: true, ...(action === "save" && {key: randomUUID()}) }, headers);
    expect((await key(a, "save")).status).toBe(200);
    expect((await key(a, "save")).status).toBe(200);
    expect((await key(a, "remove")).status).toBe(200);
    expect((await key(a, "save")).status).toBe(200);
    const b = await signIn(f);
    for (const action of ["save","remove"]) {
      const response = await key(b, action);
      expect(response.status).toBe(403);
      expect(await response.text()).toContain("ACCOUNT_NEEDED");
    }
    expect((await key(a, "remove")).status).toBe(401);
  } finally { await f.close(); }
}, 300000);

test("a new link cannot end the ChatGPT sign-in of an earlier one and put another account in its place", async () => {
  const f = await studio();
  initApprovalPolicy(f.workspace);
  // The registration of AMC at OpenAI is kept in the operator folder, which is never inside the workspace.
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(mkdtempSync(join(tmpdir(), "operator-")), "credentials.json"));
  const real = globalThis.fetch;
  // No request leaves this computer: every other address gets an empty answer.
  vi.stubGlobal("fetch", (url: string | URL, init?: RequestInit) =>
    String(url).startsWith("http://127.0.0.1:") ? real(url, init) : Promise.resolve(new Response(null, { status: 200 })));
  try {
    const chatgpt = async (headers: Awaited<ReturnType<typeof signIn>>, action: string) => {
      const response = await f.post("/api/v1/a4/connections/chatgpt", { action }, headers);
      const body = await response.json() as { code?: string; error?: string; data?: { state?: string; authorizeUrl?: string } };
      return { status: response.status, ...body };
    };
    const store = signInStore(f.workspace, "session:LOCAL_USER:" + f.user.userId,
      () => new LocalCredentialsService({ homeDir: f.workspace, path: join(f.workspace, "credentials.json"), projectDir: null, workspace: null, includeDotenv: false, watch: false }));
    const connect = async (headers: Awaited<ReturnType<typeof signIn>>) => {
      const auth = new URL((await chatgpt(headers, "begin")).data!.authorizeUrl!), back = new URL(auth.searchParams.get("redirect_uri")!);
      back.search = new URLSearchParams({ state: auth.searchParams.get("state")!, error: "access_denied" }).toString();
      await fetch(back);
      expect((await chatgpt(headers, "status")).data?.state).toBe("denied");
      await store.save({ v: 1, clientId: "oaiapp_test-amc", subjectHash: "a".repeat(64), refreshToken: randomUUID(), renewedAt: Date.now() });
      expect((await chatgpt(headers, "status")).data?.state).toBe("connected");
    };
    await connect(await signIn(f));
    const other = await signIn(f);
    expect(await chatgpt(other, "disconnect")).toMatchObject({ status: 403, code: "ACCOUNT_NEEDED",
      error: "ACCOUNT_NEEDED: ChatGPT is connected already. To disconnect it, make an account." });
    expect((await chatgpt(other, "begin")).status).toBe(409);
    expect((await chatgpt(other, "status")).data?.state).toBe("connected");
    // The session that connected it can also end it.
    await store.take();
    expect((await chatgpt(other, "status")).data?.state).toBe("disconnected");
    await connect(other);
    expect(await chatgpt(other, "disconnect")).toMatchObject({ status: 200, data: { state: "disconnected" } });
    expect(await store.read()).toBeNull();
  } finally { vi.unstubAllGlobals(); await f.close(); }
}, 300000);
