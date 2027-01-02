import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createSessionAsync, listUsers } from "../../src/auth/authApi.js";
import { issueStartCode } from "../../src/auth/startCodes.js";
import { studio } from "./studio.js";

test("only a signed owner link names the person, leaving chats and their signed evidence intact", async () => {
  const f = await studio();
  try {
    const chat = await issueStartCode(f.workspace, "chat"), headers = await f.headers();
    const password = randomUUID();
    const claim = (code: string) => f.post("/auth/first-owner", {code, username:"alex", password}, headers);
    expect((await claim(chat)).status).toBe(403);
    const unsigned = await issueStartCode(f.workspace,"owner");
    const path = join(f.workspace,".amc/studio/start-codes/owner.json");
    const record = JSON.parse(readFileSync(path,"utf8")) as Record<string,unknown>;
    writeFileSync(path, JSON.stringify({...record, signature:undefined}));
    expect((await claim(unsigned)).status).toBe(403);
    const tasks = "/api/v1/native-tasks";
    const start = await f.post(tasks,{ agentId:"default", provider:"stub", tools:"none", clientRequestId:randomUUID(), prompt:"hello" }, headers);
    expect(start.status).toBe(202);
    const task = (await start.json() as {data:{taskId:string}}).data;
    const url = tasks + "/" + task.taskId;
    await expect.poll(async () => {
      const res = await fetch(f.base + url, {headers});
      return (await res.json() as {data?:{task:{state:string}}}).data?.task.state;
    }, { timeout: 45000, interval: 300 }).toBe("idle");
    const verify = async (auth: object) => {
      const res = await f.post(url + "/verify", {expectedRevision:1}, auth);
      expect(res.status).toBe(200);
      expect(await res.text()).toMatch(/anchored-prefix|externally-anchored/);
    };
    await verify(headers);
    const owner = await issueStartCode(f.workspace, "owner");
    expect((await f.post("/auth/start", {code:owner})).status).toBe(403);
    expect((await claim(owner)).status).toBe(201);
    expect((await claim(owner)).status).toBe(403);
    expect((await f.post("/auth/start", {code:chat})).status).toBe(403);
    expect((await fetch(f.base + "/auth/me",{ headers })).status).toBe(401);
    const pending = await f.post("/auth/login", {username:"alex",password,ownerSetup:owner}, headers);
    expect(pending.status).toBe(202);
    expect(pending.headers.getSetCookie().some(value => /^amc_session(?:_[0-9a-f]{10})?=/.test(value))).toBe(false);
    expect(pending.headers.getSetCookie().some(value => value.startsWith("amc_owner_check="))).toBe(true);
    const user = listUsers(f.workspace)[0]!;
    expect(user.userId).toBe(f.user.userId);
    const full = await createSessionAsync({workspace:f.workspace,user});
    const {nativeCsrfToken} = await (await fetch(f.base + "/auth/me", { headers:{cookie:"amc_session=" + full.token} })).json() as { nativeCsrfToken:string };
    await verify({...headers,cookie:"amc_session=" + full.token,"x-amc-native-csrf":nativeCsrfToken});
  } finally { await f.close(); }
}, 150000);
