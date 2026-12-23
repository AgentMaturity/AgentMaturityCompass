import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { authenticateUser, addUserAsync, createSessionAsync, initUsersConfigAsync, revokeUserAsync } from "../../src/auth/authApi.js";
import { issueStartCode } from "../../src/auth/startCodes.js";
import { NativeTaskDescriptors, nativeTaskId } from "../../src/studio/nativeTaskDescriptors.js";
import { studio } from "./studio.js";

test("a link after naming opens only chats and tells the owner, and cannot demote a full session", async () => {
  const f = await studio();
  const workspace = f.workspace;
  try {
    const chat = () => issueStartCode(workspace, "chat");
    const use = (code: string, headers = {}) => f.post("/auth/start", {code}, headers);
    const old = await chat();
    const { owner } = await initUsersConfigAsync({ workspace, username:"alex", password:randomUUID() });
    expect((await use(old)).status).toBe(403);
    await expect(issueStartCode(workspace, "owner")).rejects.toThrow();
    const full = { cookie:"amc_session=" + (await createSessionAsync({workspace,user:owner})).token };
    const code = await chat(), kept = await use(code, full);
    expect(await kept.json()).toEqual({ok:true, kept:true});
    expect(kept.headers.has("set-cookie")).toBe(false);
    expect((await use(code)).status).toBe(403);

    // Another program can write the file, and it cannot sign it.
    const file = join(workspace, ".amc/studio/start-codes/chat.json"), forged = await chat();
    const { signature, ...unsigned } = JSON.parse(readFileSync(file, "utf8")) as { signature?: string };
    expect(signature).toBeTruthy();
    writeFileSync(file, JSON.stringify(unsigned));
    expect((await use(forged)).status).toBe(403);

    const opened = await use(await chat());
    expect(opened.status).toBe(200);
    const cookie = opened.headers.get("set-cookie")!.split(";")[0]!;
    const get = (path: string, headers = {cookie}) => fetch(f.base + path, {headers});
    const me = await (await get("/auth/me")).json() as {nativeCsrfToken:string};
    expect(me).toMatchObject({roles:["OPERATOR"], thisComputer:true, account:true});
    expect(me).not.toHaveProperty("ownerNotices");
    expect(await (await get("/auth/me", full)).json()).toMatchObject({roles:["OWNER"], ownerNotices:[{kind:"chat-link"}]});
    const headers = {cookie, "x-amc-native-intent":"task-workspace-v1", "x-amc-native-csrf":me.nativeCsrfToken};
    for (const name of ["projects","options"]) expect((await get("/api/v1/a4/" + name)).status).toBe(403);
    for (const name of ["keys","chatgpt","local-models"]) {
      const res = await f.post("/api/v1/a4/connections/" + name, {action:"status"}, headers);
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({code:"ACCOUNT_NEEDED"});
    }
    for (const mode of [{tools:"workspace", toolsDigest:"a".repeat(64)}, {tools:"none", detached:true}]) {
      const denied = await f.post("/api/v1/native-tasks",
        {clientRequestId:randomUUID(), provider:"stub", agentId:"default", prompt:"hello", ...mode}, headers);
      expect(denied.status).toBe(403);
      expect(await denied.json()).toMatchObject({code:"ACCOUNT_NEEDED"});
    }
    const tasks = "/api/v1/native-tasks", descriptors = new NativeTaskDescriptors(workspace);
    const principalId = "session:LOCAL_USER:" + owner.userId;
    for (const detached of [true, false]) {
      const clientRequestId = randomUUID(), taskId = nativeTaskId(principalId, clientRequestId);
      descriptors.lock(() => descriptors.write({ kind:"amc/studio-native-task/v1", taskId, principalId, agentId:"default", demo:false,
        sessionId:null, provider:"stub", model:null, tools:detached ? "none" : "workspace", toolsDigest:detached ? null : taskId,
        ...(detached && {detached:true as const}), maxSteps:1, maxTokens:256, createdAt:Date.now(), updatedAt:Date.now(),
        revision:1, pendingTurn:false, closed:true, submissions:[{clientRequestId, bodyHash:taskId, revision:1}] }));
      const path = tasks + "/" + taskId;
      for (const suffix of ["","/timeline","/live"]) expect((await get(path + suffix)).status, suffix).toBe(404);
      for (const action of ["verify","archive","resume","cancel","turn","fork"]) {
        const body = {expectedRevision:1, ...(action === "turn" && {prompt:"hello", clientRequestId:randomUUID()}), ...(action === "fork" && {clientRequestId:randomUUID()})};
        const res = await f.post(path + "/" + action, body, headers);
        const result = await res.json() as {code?: string};
        expect([res.status,result.code], action).toEqual([404,"NATIVE_TASK_NOT_FOUND"]);
      }
    }
    expect(await (await get(tasks)).json()).toMatchObject({data:{tasks:[]}});
    expect((await (await get(tasks,full)).json() as {data:{tasks:unknown[]}}).data.tasks).toHaveLength(2);
    expect((await get("/auth/me")).status).toBe(200);
    await addUserAsync({workspace, username:"other", roles:["OWNER"], password:randomUUID()});
    expect((await get("/auth/me")).status).toBe(401);
    // Two accounts: the terminal cannot tell who sits there.
    await expect(chat()).rejects.toThrow("Sign in");
    await revokeUserAsync({workspace, username:owner.username});
    expect((await get("/auth/me")).status).toBe(401);
    await expect(chat()).rejects.toThrow();
  } finally { await f.close(); }
}, 300000);

test("a chat link for an existing account cannot set its password", async () => {
  const f = await studio();
  try {
    const account = { workspace: f.workspace, username: "alex", password: randomUUID() };
    await initUsersConfigAsync(account);
    const code = await issueStartCode(f.workspace, "chat");
    const change = { code, username: account.username, password: randomUUID() };
    expect((await f.post("/auth/first-owner", change)).status).toBe(403);
    expect((await f.post("/auth/start", change)).status).toBe(403);
    expect((await f.post("/auth/start", { code })).status).toBe(200);
    expect(authenticateUser(account).ok).toBe(true);
    expect(authenticateUser({ ...account, password: change.password }).ok).toBe(false);
  } finally { await f.close(); }
}, 60_000);
