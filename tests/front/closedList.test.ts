import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { dispatchNames, requestInventory } from "../helpers/routeSources.js";
import { NativeTaskDescriptors, nativeTaskId } from "../../src/studio/nativeTaskDescriptors.js";
import { studio } from "./studio.js";

const chats = "/api/v1/native-tasks";
const id = "a".repeat(64);
const allowed = new Set([
  "GET /auth/me", "POST /auth/logout", "POST /auth/login", "POST /auth/start", "GET /auth/first-owner", "POST /auth/first-owner",
  "GET /auth/owner-check", "POST /auth/owner-check", "GET /auth/organisation", "GET /api/v1/account/organisation", "GET /api/v1/folders/here", "GET /health", "GET /healthz", "GET /readyz",
  "GET /agents", "GET /status", "GET /onboarding/status", "GET /benchmarks/stats", "GET /industry-packs/list",
  "GET /api/v1/a4/options", "GET /api/v1/a4/projects", "GET /api/v1/settings", "GET /api/v1/settings/chat", "GET /api/v1/leaves", "GET /api/v1/surfaces",
  // About you, in the file that the terminal of this computer uses too.
  ...["GET ", "PATCH ", "DELETE "].map(method => method + "/api/v1/about-you"), "PUT /api/v1/about-you/always", "PUT /api/v1/about-you/way", "GET /api/v1/about-you/used", "POST /api/v1/about-you/lines", "POST /api/v1/about-you/signals",
  ...["keys","chatgpt","local-models"].map(name => "POST /api/v1/a4/connections/" + name),
  "POST " + chats, "POST " + chats + "/pdf-words", ...["","/options","/{}","/{}/timeline","/{}/live","/{}/memory"].map(path => "GET " + chats + path),
  ...["turn","cancel","release","resume","shorten","go-past","fork","title","archive","verify"].map(action => "POST " + chats + "/{}/" + action)
]);

test("every other Studio operation refuses the computer cookie before dispatch", async () => {
  const f = await studio();
  try {
    const headers = await f.headers();
    const operations = dispatchNames(requestInventory());
    // A floor, not a count: a new route joins the walk by itself and must be refused like the others.
    expect(operations.length).toBeGreaterThanOrEqual(1_027);
    for (const operation of [...operations, "GET /AUTH/me", "GET /auth//me", "GET /auth/me/", "GET /auth%2fme",
      "DELETE /auth/me", "GET " + chats + "//options", "POST " + chats + "/{}/steer", "POST /api/v1/a4/projects/{}/comments"]) {
      if (allowed.has(operation) || ["GET /console", "GET /console/", "GET /console/home", "GET /console/dashboard", "GET /console/dashboard.html", "GET /console/score", "GET /favicon.ico"].includes(operation)) continue;
      const [method, path] = operation.split(" ");
      const answer = await fetch(f.base + path!.replaceAll("{}", id), { method, headers, redirect: "manual" });
      expect(answer.status, operation).toBe(403);
      expect((await answer.json() as {code: string}).code, operation).toBe("ACCOUNT_NEEDED");
    }
    expect((await fetch(f.base + chats, { headers: await f.headers("a4_comment") })).status).toBe(401);
    expect((await fetch(f.base + "/users", { headers: { ...headers, "x-amc-admin-token": f.token } })).status).toBe(200);
  } finally { await f.close(); }
}, 300000);

test("a computer can chat but cannot start tools or background work", async () => {
  const f = await studio();
  try {
    const headers = await f.headers();
    const me = await fetch(f.base + "/auth/me", { headers });
    expect(await me.json()).toMatchObject({ roles: ["OPERATOR"], thisComputer: true, account: false });
    for (const mode of [{ tools: "workspace", toolsDigest: id }, { tools: "none", detached: true }]) {
      const result = await f.post(chats, { clientRequestId: randomUUID(), agentId: "default", prompt: "hello", provider: "stub", ...mode }, headers);
      expect(result.status).toBe(403);
      expect(await result.json()).toMatchObject({code: "ACCOUNT_NEEDED"});
    }
    const made = await f.post(chats, { clientRequestId: randomUUID(), agentId: "default", prompt: "Hello", provider: "stub", tools: "none" }, headers);
    expect(made.status).toBe(202);
    const { data: { taskId } } = await made.json();
    const store = new NativeTaskDescriptors(f.workspace), own = store.read(taskId)!;
    const principalId = "session:LOCAL_USER:another", foreign = nativeTaskId(principalId, own.submissions[0]!.clientRequestId);
    store.write({ ...own, taskId: foreign, principalId });
    for (const [action, body] of [["title", { title: "My chat" }], ["release", { expectedRevision: 1 }]] as const) {
      const send = (key: string) => f.post(chats + "/" + key + "/" + action + "?agentId=default", body, headers);
      expect((await send(foreign)).status).toBe(404);
      expect((await send(taskId)).status).toBe(200);
    }
    expect(store.read(foreign)?.name).toBeUndefined();
    expect(store.read(taskId)?.name).toBeDefined();
    // A Studio that starts ends the sessions that an earlier link opened.
    const next = await f.start();
    try { expect((await fetch(next.url + "/auth/me", { headers: { cookie: headers.cookie } })).status).toBe(401); }
    finally { await next.close(); }
  } finally { await f.close(); }
}, 300000);
